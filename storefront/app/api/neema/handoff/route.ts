import { durableHandoffEnabled, verifiedCartCode, webSession } from "@/lib/neemaHandoffServer";
import { SITE } from "@/lib/site";

const REFERENCE = /^ENQ-[0-9A-F]{16}$/;
const PROOF = /^BHWEB-[a-f0-9]{32}\.[a-f0-9]{64}$/;
const NO_STORE = { "Cache-Control": "no-store" };

function fail(error: string, status: number) {
  return Response.json({ error }, { status, headers: NO_STORE });
}

export async function POST(request: Request) {
  if (!durableHandoffEnabled()) return fail("Website handoff is unavailable.", 404);
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host || !["https://", "http://"].some(scheme => origin === scheme + host)
      || request.headers.get("sec-fetch-site") === "cross-site") {
    return fail("Open this form from the Bethany House website.", 403);
  }

  try {
    const body = await request.json();
    if (typeof body?.sessionId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(body.sessionId)
        || typeof body.phone !== "string" || body.phone.length > 40
        || typeof body.enquiry !== "string" || !body.enquiry.trim() || body.enquiry.length > 2000) {
      return fail("Enter your WhatsApp number with country code.", 422);
    }
    const sessionId = await webSession(body.sessionId);
    const cart = await verifiedCartCode(body.cartCode);
    const reply = await fetch(new URL("handoff", process.env.NEEMA_AGENT_URL!), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Storefront-Key": process.env.NEEMA_AGENT_KEY! },
      body: JSON.stringify({
        session_id: sessionId,
        phone: body.phone,
        enquiry: body.enquiry,
        cart_code: cart,
        renew: body.renew === true,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (reply.status === 422) return fail("Enter your WhatsApp number with country code.", 422);
    if (!reply.ok) return fail("We couldn’t save your enquiry. Try again.", 503);
    const saved = await reply.json();
    if (!REFERENCE.test(saved?.reference)) return fail("We couldn’t verify the enquiry. Try again.", 503);
    if (saved.status === "linked") {
      return Response.json({ reference: saved.reference, status: saved.status, href: SITE.whatsapp },
        { headers: NO_STORE });
    }
    if (saved.status !== "pending" || !PROOF.test(saved.proof) || Date.parse(saved.expires_at) <= Date.now()
        || !Number.isFinite(Date.parse(saved.expires_at))) {
      return fail("We couldn’t prepare a WhatsApp link. Try again.", 503);
    }
    const url = new URL(SITE.whatsapp);
    const lines = ["Hello Bethany House! I’d like to continue my website enquiry.", saved.reference];
    if (cart) lines.push(`Cart ${cart}.`);
    lines.push(saved.proof);
    url.searchParams.set("text", lines.join("\n"));
    return Response.json({ reference: saved.reference, status: saved.status, href: url.href,
      expiresAt: saved.expires_at, cartSaved: Boolean(cart) }, { headers: NO_STORE });
  } catch {
    return fail("We couldn’t prepare a WhatsApp link. Try again.", 503);
  }
}

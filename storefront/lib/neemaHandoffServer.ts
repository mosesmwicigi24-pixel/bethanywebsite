import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const durableHandoffEnabled = () =>
  process.env.NEEMA_DURABLE_HANDOFF === "true"
  && Boolean(process.env.NEEMA_AGENT_URL && process.env.NEEMA_AGENT_KEY);

const secure = process.env.NODE_ENV === "production";
const browserCookie = secure ? "__Host-bh_neema_browser" : "bh_neema_browser";
const cartCookie = secure ? "__Host-bh_neema_saved_cart" : "bh_neema_saved_cart";
const cookieOptions = { path: "/", httpOnly: true, sameSite: "lax" as const, secure };
const CART = /^BH-[0-9A-HJKMNP-TV-Z]{8}$/;
const BROWSER = /^[a-f0-9-]{36}$/;
const CART_PROOF_AGE = 10 * 60;

function mac(text: string) {
  return createHmac("sha256", process.env.NEEMA_AGENT_KEY!).update(text).digest("hex");
}

async function browser() {
  const jar = await cookies();
  const existing = jar.get(browserCookie)?.value;
  if (existing && BROWSER.test(existing)) return { jar, id: existing };
  const id = randomUUID();
  jar.set(browserCookie, id, { ...cookieOptions, maxAge: 60 * 60 * 24 * 90 });
  return { jar, id };
}

/** A session submitted by browser JS alone cannot select an existing chat. */
export async function webSession(session: string) {
  const { id } = await browser();
  return "bhw1-" + mac(`web-session:v1:${id}:${session}`);
}

export async function rememberSavedCart(token: string) {
  if (!CART.test(token)) return;
  const { jar, id } = await browser();
  const issued = Math.floor(Date.now() / 1000);
  const signature = mac(`saved-cart:v1:${id}:${token}:${issued}`);
  jar.set(cartCookie, [token, issued, signature].join("."), { ...cookieOptions, maxAge: CART_PROOF_AGE });
}

export async function verifiedCartCode(token: unknown) {
  if (typeof token !== "string" || !CART.test(token)) return undefined;
  const { id, jar } = await browser();
  const [saved, issued, signature] = (jar.get(cartCookie)?.value ?? "").split(".");
  const age = Math.floor(Date.now() / 1000) - Number(issued);
  if (saved !== token || !/^\d{10}$/.test(issued) || age < 0 || age > CART_PROOF_AGE
      || !/^[a-f0-9]{64}$/.test(signature)) return undefined;
  const expected = mac(`saved-cart:v1:${id}:${token}:${issued}`);
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? token : undefined;
}

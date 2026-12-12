import { SITE } from "./site";

// Website enquiries go to the WhatsApp line connected to Neema.
export const NEEMA_HANDOFF_WHATSAPP = `https://wa.me/${SITE.phone2.replace(/\D/g, "")}`;

const SHORT_PROOF = /^EQ-[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){2}$/;
const LEGACY_PROOF = /^BHWEB-[a-f0-9]{32}\.[a-f0-9]{64}$/;

export function websiteHandoffHref(proof: unknown): string | null {
  // Keep supporting an older Neema API during a staggered rollout.
  if (typeof proof !== "string" || proof !== proof.trim()) return null;
  if (!SHORT_PROOF.test(proof) && !LEGACY_PROOF.test(proof)) return null;
  const url = new URL(NEEMA_HANDOFF_WHATSAPP);
  url.searchParams.set("text", `Hello Bethany House! I’d like to continue my website enquiry.\n${proof}`);
  return url.href;
}

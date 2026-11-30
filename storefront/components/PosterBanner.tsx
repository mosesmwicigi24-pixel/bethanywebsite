import type { Product } from "@/lib/products";

export interface PosterOverride {
  eyebrow?: string;
  tagline?: string;
  specs?: string;
  img?: string;
}

/* Stock and price are facts of the moment; a poster's spec strip is copy
   written once. Typed into the copy they go stale — a sold-out tray still
   announcing "In stock · KES 22,000". So any segment of CMS copy that states
   either is dropped, and availability is printed from the live catalogue. */
const STATES_STOCK_OR_PRICE =
  /\b(in stock|out of stock|sold out|ready to ship|ships today)\b|\b(KES|KSh|USD|ZMW)\s*[\d,.]+|\$\s*[\d,.]+/i;

/** Availability as the catalogue has it right now. */
function availability(p: Product): string {
  if (p.producible) return "Ready in 5–7 days";
  return p.inStock === false ? "Out of stock — ask us on WhatsApp" : "In stock — ships today";
}

/** The spec strip: the copy's own points, then live availability. */
export function posterSpecs(p: Product, cmsSpecs?: string): string {
  const points = cmsSpecs !== undefined
    ? cmsSpecs.split("|").map((x) => x.trim()).filter((x) => x && !STATES_STOCK_OR_PRICE.test(x))
    : p.chips.map((c) => c.text);
  // CMS copy for a made-to-order piece already says how it is made.
  const tail = cmsSpecs !== undefined && p.producible ? [] : [availability(p)];
  return [...points, ...tail].join("  |  ");
}

/** oraimo-style product poster: campaign tagline, spec strip, hero image
    on a warm gradient. Content comes from the curated overlay by default, or
    from the CMS (`override`) when a product_poster block exists. */
export default function PosterBanner({ p, override }: { p: Product; override?: PosterOverride }) {
  const tagline = override?.tagline ?? p.tagline;
  if (!tagline) return null;
  const img = override?.img ?? p.gallery?.[1] ?? p.img;
  const dark = p.category === "Communion Elements" || p.category === "Gifts & Accessories";
  const eyebrow = override?.eyebrow ?? `${p.short} · Bethany House`;
  const specs = posterSpecs(p, override?.specs);

  return (
    <section className={`poster ${dark ? "dark" : "warm"}`}>
      <span className="poster-eyebrow">{eyebrow}</span>
      <h2>{tagline}</h2>
      <p className="poster-specs">{specs}</p>
      <div className="poster-art"><img src={img} alt={p.name} /></div>
    </section>
  );
}

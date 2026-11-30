import Link from "next/link";
import Rail from "./Rail";
import { MiniCard, ProductCard } from "./cards";
import type { Product } from "@/lib/products";

/** A titled horizontal product carousel — used on home, product pages, etc.
    Its cards are the catalogue's own (photo, name, price, one button), so a
    product looks and behaves the same in a row as it does in the shop grid.
    `compact` keeps the small, button-less card of the product page's
    "You May Also Like" shelf. */
export default function ProductRail({
  title,
  products,
  cta,
  href = "/shop",
  small = false,
  tight = false,
  compact = false,
  eyebrow,
  className = "",
}: {
  title: string;
  products: Product[];
  cta?: string;
  href?: string;
  small?: boolean;
  tight?: boolean;
  compact?: boolean;
  /** small tracked label above the title */
  eyebrow?: string;
  className?: string;
}) {
  return (
    <section className={`section wrap ${tight ? "section-tight" : ""} ${className}`}>
      <div className="section-head">
        <div>
          {eyebrow ? <span className="section-eyebrow">{eyebrow}</span> : null}
          <h2 className={small ? "sm" : ""}>{title}</h2>
        </div>
        {cta && <Link href={href}>{cta} →</Link>}
      </div>
      <Rail navInWrap>
        {products.map((p) => compact
          ? <MiniCard key={p.slug} p={p} />
          : <div className="rail-card" key={p.slug}><ProductCard p={p} /></div>)}
      </Rail>
    </section>
  );
}

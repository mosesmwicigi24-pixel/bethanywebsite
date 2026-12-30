import Link from "next/link";
import { Suspense } from "react";
import type { Metadata } from "next";
import Crumbs from "@/components/Crumbs";
import ShopSort from "@/components/ShopSort";
import { ProductCard } from "@/components/cards";
import { getCatalog } from "@/lib/catalog";
import { byPopularity, getInsights } from "@/lib/insights";
import { getSiteContent } from "@/lib/theme";
import { hasKesPrice, type Product } from "@/lib/products";
import { ROOT_CATEGORIES, categoryHref, rootCategory, type RootCategory } from "@/lib/categories";

// Self-referencing canonical: /shop previously inherited the layout's "/"
// canonical, telling Google the whole catalogue duplicated the homepage.
// Filtered views (?category=…) also canonicalise here, which is intended.
export async function generateMetadata({ searchParams }: { searchParams: Promise<Query> }): Promise<Metadata> {
  const query = await searchParams;
  const filtered = Object.keys(query).some((key) => ["category", "price", "avail", "sort", "search"].includes(key));
  return { title: "Shop", alternates: { canonical: "/shop" }, ...(filtered ? { robots: { index: false, follow: true } } : {}) };
}
export const revalidate = 300; // ISR — catalog refreshes without a rebuild

/* Every control on this page does something: each filter and sort order is a
   query parameter the page reads, so a filtered view is a link that can be
   shared, bookmarked or reached from the phone tab bar ("Hot Now", "New
   Arrivals"). Nothing is offered that the catalogue's data cannot answer —
   there is no colour or garment-size data, so there are no such filters. */

const SORTS = [
  { key: "", label: "Recommended" },
  { key: "hot", label: "Best selling" },
  { key: "new", label: "Newest" },
  { key: "price-asc", label: "Price: low to high" },
  { key: "price-desc", label: "Price: high to low" },
] as const;
type SortKey = (typeof SORTS)[number]["key"];

/** Headline wording for the two orders the tab bar links to. */
const SORT_LEDE: Partial<Record<SortKey, { label: string; lede: string }>> = {
  hot: { label: "Hot now", lede: "What parishes are ordering most this season" },
  new: { label: "New arrivals", lede: "The latest additions to the shelves" },
};

/** Price bands, in the shop's base currency. */
const PRICE_BANDS = [
  { key: "under-1k", label: "Under KES 1,000", test: (k: number) => k < 1000 },
  { key: "1k-5k", label: "KES 1,000 – 5,000", test: (k: number) => k >= 1000 && k <= 5000 },
  { key: "5k-15k", label: "KES 5,000 – 15,000", test: (k: number) => k > 5000 && k <= 15000 },
  { key: "over-15k", label: "Over KES 15,000", test: (k: number) => k > 15000 },
] as const;

const AVAILABILITY = [
  { key: "in", label: "In stock now", test: (p: Product) => !p.producible && p.inStock !== false && hasKesPrice(p) },
  { key: "mto", label: "Made to measure", test: (p: Product) => Boolean(p.producible) },
] as const;

const time = (iso?: string) => (iso ? Date.parse(iso) || 0 : 0);
const hasPhoto = (p: { img: string }) => Boolean(p.img) && !p.img.includes("placeholder");

interface Query { category?: string; sort?: string; price?: string; avail?: string }

/** /shop with the given filters; an empty value drops that parameter. */
function shopHref(q: Query): string {
  const p = new URLSearchParams();
  for (const k of ["category", "price", "avail", "sort"] as const) {
    const v = q[k];
    if (v) p.set(k, v);
  }
  const s = p.toString();
  return s ? `/shop?${s}` : "/shop";
}

export default async function Shop({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const sort: SortKey = SORTS.find((s) => s.key === q.sort)?.key ?? "";
  const band = PRICE_BANDS.find((b) => b.key === q.price) ?? null;
  const avail = AVAILABILITY.find((a) => a.key === q.avail) ?? null;

  // Show parents + simple products only — variants are selected in place on
  // the product page, not listed as their own cards.
  const all = (await getCatalog()).filter((p) => !p.variantId);

  // Fold every product onto its root department, count across the whole catalog.
  const counts = new Map<RootCategory, number>();
  for (const p of all) {
    const root = rootCategory(p.category);
    counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  const roots = ROOT_CATEGORIES.filter((r) => (counts.get(r) ?? 0) > 0);
  const active = roots.find((r) => r === q.category) ?? null;

  // What is applied now, as link-ready values.
  const now: Query = { category: active ?? undefined, price: band?.key, avail: avail?.key, sort: sort || undefined };

  const inCategory = active ? all.filter((p) => rootCategory(p.category) === active) : all;
  const inBand = (p: Product) => !band || (hasKesPrice(p) && band.test(p.price));
  const isAvail = (p: Product) => !avail || avail.test(p);
  const filtered = inCategory.filter((p) => inBand(p) && isAvail(p));

  const products =
    sort === "new" ? [...filtered].sort((a, b) => time(b.createdAt) - time(a.createdAt))
      : sort === "price-asc" || sort === "price-desc"
        // Unpriced products ("price on request") go last either way.
        ? [...filtered].sort((a, b) =>
          Number(!hasKesPrice(a)) - Number(!hasKesPrice(b)) || (sort === "price-asc" ? a.price - b.price : b.price - a.price))
        : sort === "hot"
          // What the receipts say sells most leads; products the hub has no
          // ranking for follow in the old order (featured, clips, reviews).
          ? byPopularity([...filtered].sort((a, b) =>
            Number(b.badge === "best") - Number(a.badge === "best")
            || Number(Boolean(b.video)) - Number(Boolean(a.video))
            || b.reviews - a.reviews), (await getInsights()).popular)
          // Default view: products with a real photo first (stable — the hub's
          // order is kept within each group), so the grid never opens on blanks.
          : [...filtered].sort((a, b) => Number(hasPhoto(b)) - Number(hasPhoto(a)));

  const filtering = Boolean(active || band || avail);
  const lede = SORT_LEDE[sort];

  // The banner over the grid is the hub's (Home Front Customization → Shop
  // Page Hero), so it can follow the church year; a season-neutral one stands
  // in when that slot is empty. It leads the plain catalogue only — once a
  // shopper filters or sorts, the results come first.
  const hero = !filtering && !sort ? (await getSiteContent("shop")).shop_hero?.[0] : undefined;
  const heroEyebrow = typeof hero?.styles?.eyebrow === "string" ? hero.styles.eyebrow : "";
  const showBanner = !filtering && !sort;

  return (
    <main className="wrap">
      <Crumbs items={[{ label: "Home", href: "/" }, { label: active ?? lede?.label ?? "Communion & Clergy Store" }]} />
      <header className="cat-head">
        <h1>Church Supplies, Communion Ware &amp; Clergy Vestments</h1>
        <p>
          {lede ? <><b>{lede.label}.</b> {lede.lede} — </> : "The full Bethany House catalogue — "}
          {all.length} products from our Nairobi store, delivered across Kenya, East Africa and worldwide.
        </p>
      </header>

      <div className="toolbar">
        <div className="results" aria-live="polite">
          <b>{products.length}</b> {products.length === 1 ? "product" : "products"}
          {filtering && (
            <span className="chips">
              {active && <Link className="fchip" rel="nofollow" href={shopHref({ ...now, category: undefined })} aria-label={`Remove filter: ${active}`}>{active} <i>×</i></Link>}
              {band && <Link className="fchip" rel="nofollow" href={shopHref({ ...now, price: undefined })} aria-label={`Remove filter: ${band.label}`}>{band.label} <i>×</i></Link>}
              {avail && <Link className="fchip" rel="nofollow" href={shopHref({ ...now, avail: undefined })} aria-label={`Remove filter: ${avail.label}`}>{avail.label} <i>×</i></Link>}
              <Link className="fclear" rel="nofollow" href={shopHref({ sort: now.sort })}>Clear all</Link>
            </span>
          )}
        </div>
        <Suspense fallback={null}>
          <ShopSort options={SORTS.map((s) => ({ key: s.key, label: s.label }))} value={sort} />
        </Suspense>
      </div>

      <div className="catalog">
        <aside className="filters" aria-label="Filter products">
          <div className="count">Shopping Options</div>

          <h4>Shop by Category</h4>
          <Link className={`f-row cat-link${!active ? " active" : ""}`} rel="nofollow" href={shopHref({ ...now, category: undefined })}>
            <span className="cbox" /> All Products <span className="fcount">{all.length}</span>
          </Link>
          {roots.map((r) => (
            <Link className={`f-row cat-link${active === r ? " active" : ""}`} key={r}
              rel="nofollow" href={shopHref({ ...now, category: active === r ? undefined : r })}>
              <span className="cbox" /> {r} <span className="fcount">{counts.get(r)}</span>
            </Link>
          ))}

          <h4>Shop by Price</h4>
          {PRICE_BANDS.map((b) => {
            const n = inCategory.filter((p) => hasKesPrice(p) && b.test(p.price) && isAvail(p)).length;
            const on = band?.key === b.key;
            return (
              <Link className={`f-row cat-link${on ? " active" : ""}${n === 0 && !on ? " none" : ""}`} key={b.key}
                rel="nofollow" href={shopHref({ ...now, price: on ? undefined : b.key })} aria-current={on ? "true" : undefined}>
                <span className="cbox" /> {b.label} <span className="fcount">{n}</span>
              </Link>
            );
          })}

          <h4>Availability</h4>
          {AVAILABILITY.map((a) => {
            const n = inCategory.filter((p) => a.test(p) && inBand(p)).length;
            const on = avail?.key === a.key;
            return (
              <Link className={`f-row cat-link${on ? " active" : ""}${n === 0 && !on ? " none" : ""}`} key={a.key}
                rel="nofollow" href={shopHref({ ...now, avail: on ? undefined : a.key })} aria-current={on ? "true" : undefined}>
                <span className="cbox" /> {a.label} <span className="fcount">{n}</span>
              </Link>
            );
          })}
        </aside>

        <div className="grid-products">
          {showBanner && (
            <div className="cat-banner">
              <div>
                {hero ? (
                  <>
                    <h3>{heroEyebrow ? <>{heroEyebrow}<br /></> : null}{hero.title}</h3>
                    {hero.subtitle ? <p>{hero.subtitle}</p> : null}
                  </>
                ) : (
                  <>
                    <h3>The Lord&apos;s Table,<br />fully supplied.</h3>
                    <p>Hosts, wine, cups, trays and chalices — everything for Communion in one order, delivered across Kenya and beyond.</p>
                  </>
                )}
              </div>
              <img src={hero?.image_url || "/products/gold-wares.jpg"} alt="" />
              <Link className="pill pill-gold" href={hero?.link_url || categoryHref("Communion Elements")}>
                {hero?.link_text || "Shop communion"}
              </Link>
            </div>
          )}
          {products.map((p) => <ProductCard key={p.slug} p={p} />)}
          {products.length === 0 && (
            <div className="shop-empty">
              <p>No products match those filters.</p>
              <Link className="pill pill-solid" rel="nofollow" href={shopHref({ sort: now.sort })}>Clear filters</Link>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

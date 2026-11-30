import type { Product, Measurement, VariantOption, Chip } from "./products";
import { curated } from "./products";

/* ============================================================
   Hub catalog — the storefront's live product source.

   Fetches every published product from the hub's public API
   (GET /api/v1/products), expands each variant of a variable product
   into its own independent Product (slug "parent--v{id}"), and merges
   the curated design overlay (local photography, chips, taglines,
   "closer look" stories, measurement templates) by slug so the
   flagship products keep their rich pages while every other hub
   product gets a clean, correct default.

   Server-only (uses fetch with ISR). Pages call getCatalog()/
   getProductBySlug(); the client gets the result via <CatalogProvider>.
   ============================================================ */

const HUB = process.env.NEXT_PUBLIC_HUB_API; // https://hub.bethanyhouse.co.ke/api/v1
const REVALIDATE = 300; // seconds — catalog refreshes without a rebuild
/** Cache tag on every hub catalogue fetch. The hub pings /api/revalidate when a
    product changes, which busts this tag so an edit shows up immediately
    instead of waiting out the 300s window. */
export const CATALOG_TAG = "catalog";
const USD_PER_KES = 1 / 100; // shop rate: USD = KES ÷ 100
const PLACEHOLDER = "/brand/placeholder.svg";
/** Upper bound on hub product pages read per refresh (100 products each). */
const MAX_PAGES = 20;

interface HubPrice { currency_code: string; regular_price: string; sale_price: string | null; product_variant_id: number | null }
interface HubImage { image_url: string; is_primary?: boolean; sort_order?: number }
interface HubTranslation { language_code: string; name: string; short_description?: string | null }
interface HubCategory { name_en?: string | null; slug?: string | null; show_in_storefront?: boolean }
interface HubProduct {
  id: number; slug: string; sku: string; product_type: string; status: string;
  is_producible: boolean; is_featured?: boolean; measurements?: Measurement[] | null;
  category?: HubCategory | null; images?: HubImage[]; translations?: HubTranslation[]; prices?: HubPrice[];
  in_stock?: boolean; available_qty?: number; updated_at?: string; created_at?: string;
  /** hub: products.aliases JSON — synonyms/Swahili/misspellings for search + Neema */
  aliases?: string[] | null;
  /** hub: products.features JSON — selling points {icon, text}, owner-edited in admin */
  features?: { icon?: string | null; text: string }[] | null;
  /** hub: products.video_url — the short silent clip the admin converts on
      upload. It IS on the products payload (checked against the live feed);
      what has been missing is uploaded clips, because until bethany-house#359
      the conversion ran inside the upload request and the browser gave up
      before ffmpeg finished. */
  video_url?: string | null;
}
interface HubVariant {
  id: number; product_id: number; sku: string; variant_name: string;
  attributes?: Record<string, string>; is_active: boolean; is_default?: boolean;
  prices?: HubPrice[]; images?: HubImage[];
}

async function hubGet<T>(path: string): Promise<T | null> {
  if (!HUB) return null;
  try {
    const r = await fetch(`${HUB}${path}`, { next: { revalidate: REVALIDATE, tags: [CATALOG_TAG] }, headers: { Accept: "application/json" } });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

const priceOf = (rows: HubPrice[] | undefined, code: string): number | undefined => {
  const row = rows?.find((p) => p.currency_code === code);
  if (!row) return undefined;
  const v = Number(row.sale_price ?? row.regular_price);
  return Number.isFinite(v) && v > 0 ? v : undefined;
};
const oldPriceOf = (rows: HubPrice[] | undefined, code: string): number | undefined => {
  const row = rows?.find((p) => p.currency_code === code);
  if (!row?.sale_price) return undefined;
  const reg = Number(row.regular_price), sale = Number(row.sale_price);
  return reg > sale ? reg : undefined;
};

const imagesOf = (imgs: HubImage[] | undefined): string[] =>
  (imgs ?? [])
    .slice()
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((i) => i.image_url)
    .filter(Boolean);

/** Hub Features + curated highlights, de-duplicated by their leading phrase
    (a hub "24K gold-plated brass — …" and a curated "24K gold-plated brass"
    are the same claim).

    The hub wins that collision. These are owner-edited selling points, so when
    the owner rewrites one in the hub the shopper should read the new wording —
    previously the curated copy was seeded first and the hub's version was
    dropped as the duplicate. Curated chips with no hub counterpart are kept
    and appended, so nothing is lost. */
function mergeChips(
  features: { icon?: string | null; text: string }[] | null | undefined,
  curated: Chip[] | undefined,
): Chip[] {
  const key = (t: string) =>
    t.split(/\s[—–]\s/)[0].toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const out: Chip[] = [];
  const seen = new Set<string>();
  for (const f of features ?? []) {
    const text = f?.text?.trim();
    if (!text || seen.has(key(text))) continue;
    seen.add(key(text));
    out.push({ icon: f.icon || "✦", text });
  }
  for (const chip of curated ?? []) {
    const text = chip?.text?.trim();
    if (!text || seen.has(key(text))) continue;
    seen.add(key(text));
    out.push(chip);
  }
  return out;
}

/** Map a hub product (optionally a specific variant) to a storefront Product,
    then layer the curated overlay on top when one exists for the slug. */
function toProduct(hp: HubProduct, variant?: HubVariant): Product {
  const baseSlug = hp.slug;
  const slug = variant ? `${baseSlug}--v${variant.id}` : baseSlug;
  const c = curated[baseSlug]; // curated overlay (may be undefined)

  const hubT = hp.translations?.find((t) => t.language_code === "en") ?? hp.translations?.[0];

  // Naming, like imagery, follows the hub. A curated name is the fallback for
  // a product the hub has no translation row for — not an override of one.
  // Renaming a product in the hub previously changed nothing on the storefront
  // for any of the fourteen curated products.
  const hubName  = hubT?.name?.trim() || undefined;
  const baseName = hubName ?? c?.name ?? hp.slug;
  const name = variant ? `${baseName} — ${variant.variant_name}` : baseName;

  // The hub's short_description is owner-editable and enriched per product.
  // It is the card line plus the search/Neema text.
  const hubShort = hubT?.short_description?.trim() || undefined;

  const priceRows = variant?.prices ?? hp.prices;
  const kes = priceOf(priceRows, "KES") ?? c?.price ?? 0;
  const usd = priceOf(priceRows, "USD") ?? (kes ? Math.round(kes * USD_PER_KES) : (c?.priceUsd ?? 0));
  const oldKes = oldPriceOf(priceRows, "KES") ?? c?.oldPrice;
  const oldUsd = oldPriceOf(priceRows, "USD") ?? c?.oldPriceUsd;

  const variantImgs = variant ? imagesOf(variant.images) : [];
  const hubImgs = imagesOf(hp.images);
  // Images: the hub is the source of truth, full stop. Whatever the hub holds
  // for this product wins, so replacing a photo in the hub changes the
  // storefront — that is the whole contract the owner relies on.
  //
  // This used to be opt-in (`preferHub`), and only one of fourteen curated
  // products had opted in. The other thirteen pinned their curated gallery
  // forever: nine of them already had hub images that no edit could ever
  // surface. A curated entry is now a FALLBACK for products the hub has no
  // photo for, plus an explicit `preferCurated` escape hatch.
  const curatedGallery = c?.gallery ?? (c?.img ? [c.img] : undefined);
  const gallery = variantImgs.length ? variantImgs
    : c?.preferCurated && curatedGallery?.length ? curatedGallery
    : hubImgs.length ? hubImgs
    : curatedGallery ?? [PLACEHOLDER];

  return {
    slug,
    baseSlug,
    variantId: variant?.id,
    variantAttributes: variant?.attributes,
    name,
    short: variant ? variant.variant_name : (hubShort ?? c?.short ?? baseName),
    aliases: hp.aliases ?? undefined,
    img: gallery[0],
    gallery,
    // Clip: hub first (owner-uploaded), curated local clip as the fallback.
    video: hp.video_url?.trim() || c?.video,
    price: kes,
    oldPrice: oldKes,
    priceUsd: usd,
    oldPriceUsd: oldUsd,
    producible: hp.is_producible,
    measurements: (hp.measurements && hp.measurements.length ? hp.measurements : c?.measurements) ?? undefined,
    sizes: c?.sizes,
    tagline: c?.tagline,
    closerLook: c?.closerLook,
    // Selling points: curated highlights first (hand-written for flagships),
    // then the owner-edited hub Features from the admin's Features tab, minus
    // duplicates. Cards show the first two; the product page shows them all.
    chips: mergeChips(hp.features, c?.chips),
    rating: c?.rating ?? 5,
    reviews: c?.reviews ?? 0,
    badge: hp.is_featured ? "best" : c?.badge,
    seller: c?.seller,
    category: hp.category?.name_en ?? c?.category ?? "Church Supplies",
    // Made-to-measure products are sewn to order, so a zero stock count never
    // makes them unorderable — they must not advertise out-of-stock to Google.
    inStock: hp.in_stock || hp.is_producible,
    updatedAt: hp.updated_at,
    createdAt: hp.created_at,
  };
}

/** A saved hub variant as a selectable option on its parent product. */
function toVariantOption(hp: HubProduct, v: HubVariant): VariantOption {
  const kes = priceOf(v.prices, "KES") ?? 0;
  const usd = priceOf(v.prices, "USD") ?? (kes ? Math.round(kes * USD_PER_KES) : 0);
  const vg = imagesOf(v.images);
  const pg = imagesOf(hp.images);
  const gallery = vg.length ? vg : (pg.length ? pg : [PLACEHOLDER]);
  return {
    id: v.id,
    slug: `${hp.slug}--v${v.id}`,
    attributes: v.attributes ?? {},
    name: v.variant_name,
    price: kes,
    priceUsd: usd,
    oldPrice: oldPriceOf(v.prices, "KES"),
    oldPriceUsd: oldPriceOf(v.prices, "USD"),
    img: gallery[0],
    gallery,
    // The clip belongs to the PRODUCT, so every variant of it shows the same
    // one. Without this a variable product's variants each render as
    // video-less — the parent plays a clip, and picking a size silently loses
    // it, which reads as a broken card rather than a deliberate difference.
    video: hp.video_url?.trim() || undefined,
    sku: v.sku,
  };
}

let _cache: { at: number; list: Product[] } | null = null;

/** Drop the in-process memo below. Busting the fetch tag is not enough on its
    own: a warm server would keep answering from this memo for up to REVALIDATE
    seconds after the hub told us the catalogue changed. Called by
    /api/revalidate alongside revalidateTag(). */
export function clearCatalogMemo(): void {
  _cache = null;
}

/** Every published product from the hub, with variants expanded to their
    own independent products. Curated overlay applied by slug. */
export async function getCatalog(): Promise<Product[]> {
  // in-process memo so a single render doesn't refetch per component
  if (_cache && Date.now() - _cache.at < REVALIDATE * 1000) return _cache.list;

  // The hub pages its product list (it caps per_page, whatever is asked for),
  // so read every page: stopping at the first silently drops the rest of the
  // catalogue from the storefront — product pages, search and cart alike.
  type Page = { data: HubProduct[]; last_page?: number };
  const first = await hubGet<Page>("/products?per_page=200");
  const pages = Math.min(first?.last_page ?? 1, MAX_PAGES);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pages - 1) }, (_, i) => hubGet<Page>(`/products?per_page=200&page=${i + 2}`)),
  );
  // A later page failing must not replace a whole catalogue with a partial
  // one: keep the last good list. (With none yet, serve what did load.)
  if (rest.some((r) => !r) && _cache) return _cache.list;
  const all = [first, ...rest].flatMap((r) => r?.data ?? []);
  // Never surface archived products (the hub API already excludes them; explicit for safety).
  const hubProducts = all.filter((p) => p.status !== "archived");
  if (!hubProducts.length) {
    // Hub unreachable — fall back to the curated set so the site still serves.
    // (De-duplicated: a product can sit under two keys while its slug is renamed.)
    return [...new Set(Object.values(curated))] as Product[];
  }

  const out: Product[] = [];
  const variableIds = hubProducts.filter((p) => p.product_type === "variable");

  // fetch variants for variable products in parallel
  const variantMap = new Map<number, HubVariant[]>();
  await Promise.all(
    variableIds.map(async (p) => {
      const v = await hubGet<{ data: HubVariant[] }>(`/products/${p.id}/variants`);
      variantMap.set(p.id, (v?.data ?? []).filter((x) => x.is_active));
    }),
  );

  for (const hp of hubProducts) {
    const variants = variantMap.get(hp.id);
    if (hp.product_type === "variable" && variants && variants.length) {
      // Parent product carries its variants, selectable in place on the PDP,
      // and shows the "from" (cheapest) price on the shop card.
      const opts = variants.map((v) => toVariantOption(hp, v));
      const parent = toProduct(hp);
      const priced = opts.filter((o) => o.price > 0);
      const cheapest = priced.length
        ? priced.reduce((a, b) => (b.price < a.price ? b : a))
        : opts[0];
      // Variants of one garment cost the same; some hub rows just lack a price.
      // Backfill from the cheapest so nothing ever renders KES 0 (PDP or cart).
      if (cheapest) {
        for (const o of opts) {
          if (o.price <= 0) { o.price = cheapest.price; o.priceUsd = cheapest.priceUsd; }
        }
      }
      parent.variants = opts;
      if (cheapest) {
        parent.price = cheapest.price;
        parent.priceUsd = cheapest.priceUsd;
        parent.oldPrice = cheapest.oldPrice;
        parent.oldPriceUsd = cheapest.oldPriceUsd;
        if (!parent.gallery?.length || parent.gallery[0] === PLACEHOLDER) {
          parent.gallery = cheapest.gallery;
          parent.img = cheapest.img;
        }
      }
      out.push(parent);
      // Keep each variant resolvable too (cart/bySlug lines + old deep links).
      for (const v of variants) {
        const vp = toProduct(hp, v);
        if (vp.price <= 0 && cheapest) { vp.price = cheapest.price; vp.priceUsd = cheapest.priceUsd; }
        out.push(vp);
      }
    } else {
      out.push(toProduct(hp));
    }
  }

  _cache = { at: Date.now(), list: out };
  return out;
}

/** Resolve a storefront slug (simple product or "parent--v{id}" variant). */
export async function getProductBySlug(slug: string): Promise<Product | null> {
  const all = await getCatalog();
  return all.find((p) => p.slug === slug) ?? null;
}

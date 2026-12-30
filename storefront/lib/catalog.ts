import type { Product, Measurement, MeasurementProfiles, MeasurementProfileVersions, VariantOption, Chip, CurrencyPrices } from "./products";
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
const PLACEHOLDER = "/brand/placeholder.svg";
/** Upper bound on hub product pages read per refresh (100 products each). */
const MAX_PAGES = 20;

interface HubPrice { currency_code: string; regular_price: string; sale_price: string | null; effective_price?: string | number | null; product_variant_id: number | null }
// Laravel collections with gaps in their numeric keys can arrive as JSON
// objects. Treat only numeric-keyed, well-formed entries as price rows.
type HubPriceCollection = HubPrice[] | Record<string, HubPrice> | null;
interface HubImage { image_url: string; is_primary?: boolean; sort_order?: number }
interface HubTranslation { language_code: string; name: string; short_description?: string | null }
interface HubCategory { name_en?: string | null; slug?: string | null; show_in_storefront?: boolean }
interface HubProduct {
  id: number; slug: string; sku: string; product_type: string; status: string;
  is_producible: boolean; is_featured?: boolean; measurements?: Measurement[] | null;
  measurement_profiles?: MeasurementProfiles | null; measurement_profile_versions?: MeasurementProfileVersions | null;
  category?: HubCategory | null; images?: HubImage[]; translations?: HubTranslation[]; prices?: HubPriceCollection;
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
  prices?: HubPriceCollection; images?: HubImage[];
}

async function hubGet<T>(path: string): Promise<T | null> {
  if (!HUB) return null;
  try {
    const r = await fetch(`${HUB}${path}`, { next: { revalidate: REVALIDATE, tags: [CATALOG_TAG] }, headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

// Hub supplies the checkout-resolved, sale-window-aware amount. A missing
// effective value is not safe to reconstruct using the storefront's clock.
function priceRows(rows: HubPriceCollection | undefined): HubPrice[] {
  if (!rows || typeof rows !== "object") return [];
  const entries = Array.isArray(rows) ? rows : Object.entries(rows)
    .filter(([key]) => /^(0|[1-9]\d*)$/.test(key))
    .map(([, value]) => value);
  return entries.filter((row): row is HubPrice => !!row && typeof row === "object" && typeof row.currency_code === "string");
}

// Number() accepts empty strings, booleans and other non-price values. Only
// accept actual finite numbers or decimal strings from the Hub contract.
function moneyNumber(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value.trim()))) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const priceOf = (rows: HubPriceCollection | undefined, code: string): number | undefined => {
  const row = priceRows(rows).find((p) => p.currency_code === code);
  const value = moneyNumber(row?.effective_price);
  const regular = moneyNumber(row?.regular_price);
  return regular !== undefined && regular > 0 && value !== undefined && value >= 0 && value <= regular ? value : undefined;
};
const oldPriceOf = (rows: HubPriceCollection | undefined, code: string): number | undefined => {
  const row = priceRows(rows).find((p) => p.currency_code === code);
  const current = priceOf(rows, code);
  const regular = moneyNumber(row?.regular_price);
  return current !== undefined && regular !== undefined && regular > current ? regular : undefined;
};

function currencyPrices(rows: HubPriceCollection | undefined, old = false): CurrencyPrices {
  const result: CurrencyPrices = {};
  for (const code of ["KES", "USD", "ZMW"] as const) {
    const value = old ? oldPriceOf(rows, code) : priceOf(rows, code);
    if (value !== undefined) result[code] = value;
  }
  return result;
}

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

  const rows = variant ? variant.prices : priceRows(hp.prices).filter((row) => row.product_variant_id === null);
  const prices = currencyPrices(rows);
  const oldPrices = currencyPrices(rows, true);
  const kes = prices.KES ?? 0;
  const usd = prices.USD ?? 0;
  const oldKes = oldPrices.KES;
  const oldUsd = oldPrices.USD;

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
    prices, oldPrices,
    oldPrice: oldKes,
    priceUsd: usd,
    oldPriceUsd: oldUsd,
    producible: hp.is_producible,
    measurements: (hp.measurements && hp.measurements.length ? hp.measurements : c?.measurements) ?? undefined,
    measurementProfiles: hp.measurement_profiles,
    measurementProfileVersions: hp.measurement_profile_versions,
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
  const prices = currencyPrices(v.prices);
  const oldPrices = currencyPrices(v.prices, true);
  const kes = prices.KES ?? 0;
  const usd = prices.USD ?? 0;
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
    prices, oldPrices,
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

type CatalogSnapshot = { at: number; list: Product[]; enquiryOnly: Product[]; complete: boolean };
let _cache: CatalogSnapshot | null = null;


/** Drop the in-process memo below. Busting the fetch tag is not enough on its
    own: a warm server would keep answering from this memo for up to REVALIDATE
    seconds after the hub told us the catalogue changed. Called by
    /api/revalidate alongside revalidateTag(). */
export function clearCatalogMemo(): void {
  _cache = null;
}

/** Every published product from the hub, with variants expanded to their
    own independent products. Curated overlay applied by slug. */
async function loadCatalog(requireComplete = false): Promise<CatalogSnapshot> {
  // The shopping catalog keeps its existing fallback behavior. Indexing must
  // distinguish an unavailable Hub from an authoritative empty catalog.
  if (_cache && Date.now() - _cache.at < REVALIDATE * 1000) {
    if (!requireComplete || _cache.complete) return _cache;
  }

  // The hub pages its product list (it caps per_page, whatever is asked for),
  // so read every page: stopping at the first silently drops the rest of the
  // catalogue from the storefront — product pages, search and cart alike.
  type Page = { data: HubProduct[]; last_page?: number };
  const first = await hubGet<Page>("/products?per_page=200");
  const reportedPages = first?.last_page ?? 1;
  const pages = Math.min(reportedPages, MAX_PAGES);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pages - 1) }, (_, i) => hubGet<Page>(`/products?per_page=200&page=${i + 2}`)),
  );
  // A later page failing must not replace a whole catalogue with a partial
  // one: keep the last good list. (With none yet, serve what did load.)
  const completePages = Number.isInteger(reportedPages) && reportedPages >= 1 && reportedPages <= MAX_PAGES && [first, ...rest].every((r) => Array.isArray(r?.data));
  if (!completePages && requireComplete) throw new Error("Hub catalogue pages unavailable");
  if (rest.some((r) => !r) && _cache) return { ..._cache, complete: false };
  const all = [first, ...rest].flatMap((r) => Array.isArray(r?.data) ? r.data : []);
  // Never surface archived products (the hub API already excludes them; explicit for safety).
  const hubProducts = all.filter((p) => p.status !== "archived");
  if (!hubProducts.length && !requireComplete) {
    // Hub unreachable — fall back to the curated set so the site still serves.
    // (De-duplicated: a product can sit under two keys while its slug is renamed.)
    return { at: Date.now(), list: [...new Set(Object.values(curated))] as Product[], enquiryOnly: [], complete: false };
  }

  const out: Product[] = [];
  const enquiryOnly: Product[] = [];
  let completeVariants = true;
  const variableIds = hubProducts.filter((p) => p.product_type === "variable");

  // fetch variants for variable products in parallel
  const variantMap = new Map<number, HubVariant[]>();
  await Promise.all(
    variableIds.map(async (p) => {
      const v = await hubGet<{ data: HubVariant[] }>(`/products/${p.id}/variants`);
      if (!Array.isArray(v?.data)) completeVariants = false;
      else variantMap.set(p.id, v.data.filter((x) => x.is_active));
    }),
  );

  for (const hp of hubProducts) {
    const variants = variantMap.get(hp.id);
    // Never sell a variable parent without a concrete, priced selection.
    // A failed or empty variants response makes it unavailable until refresh.
    if (hp.product_type === "variable" && !variants?.length) {
      // A published product with zero active variants is still a real page.
      // Keep it out of the sellable catalog and expose it only for enquiries.
      if (variants) enquiryOnly.push({ ...toProduct(hp), prices: {}, oldPrices: {}, price: 0, priceUsd: 0, oldPrice: undefined, oldPriceUsd: undefined, inStock: false, enquiryOnly: true });
      continue;
    }
    if (hp.product_type === "variable" && variants && variants.length) {
      // Parent product carries its variants, selectable in place on the PDP,
      // and shows the "from" (cheapest) price on the shop card.
      const opts = variants.map((v) => toVariantOption(hp, v));
      const parent = toProduct(hp);
      const priced = opts.filter((o) => o.prices?.KES !== undefined);
      const cheapest = priced.length
        ? priced.reduce((a, b) => (b.price < a.price ? b : a))
        : opts[0];
      parent.variants = opts;
      if (cheapest) {
        parent.prices = {};
        parent.oldPrices = {};
        for (const code of ["KES", "USD", "ZMW"] as const) {
          const pricedForCurrency = opts.filter((option) => option.prices?.[code] !== undefined);
          const lowest = pricedForCurrency.sort((a, b) => a.prices![code]! - b.prices![code]!)[0];
          if (lowest) {
            parent.prices[code] = lowest.prices![code];
            parent.oldPrices[code] = lowest.oldPrices?.[code];
          }
        }
        parent.price = parent.prices.KES ?? 0;
        parent.priceUsd = parent.prices.USD ?? 0;
        parent.oldPrice = parent.oldPrices.KES;
        parent.oldPriceUsd = parent.oldPrices.USD;
        if (!parent.gallery?.length || parent.gallery[0] === PLACEHOLDER) {
          parent.gallery = cheapest.gallery;
          parent.img = cheapest.img;
        }
      }
      out.push(parent);
      // Keep each variant resolvable too (cart/bySlug lines + old deep links).
      for (const v of variants) {
        const vp = toProduct(hp, v);
        out.push(vp);
      }
    } else {
      out.push(toProduct(hp));
    }
  }

  const complete = completePages && completeVariants;
  if (requireComplete && !complete) throw new Error("Hub catalogue variants unavailable");
  _cache = { at: Date.now(), list: out, enquiryOnly, complete };
  return _cache;
}

export async function getCatalog(): Promise<Product[]> {
  return (await loadCatalog()).list;
}

/** Public product pages and sitemap: require an authoritative snapshot, so an
    outage never masquerades as a deleted product or a shrunken sitemap. */
export async function getIndexableCatalog(): Promise<Product[]> {
  const snapshot = await loadCatalog(true);
  return [...snapshot.list, ...snapshot.enquiryOnly];
}

/** Resolve a storefront slug (simple product or "parent--v{id}" variant). */
export async function getProductBySlug(slug: string): Promise<Product | null> {
  const all = await getCatalog();
  return all.find((p) => p.slug === slug) ?? null;
}

/** Established products remain available through the normal catalog fallback.
    Only an unknown slug needs a complete snapshot before it can become a 404. */
export async function getPublicProductBySlug(slug: string): Promise<Product | null> {
  const snapshot = await loadCatalog();
  const known = [...snapshot.list, ...snapshot.enquiryOnly].find((product) => product.slug === slug);
  if (known) return known;
  if (snapshot.complete) return null;
  return (await getIndexableCatalog()).find((product) => product.slug === slug) ?? null;
}

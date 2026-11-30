import type { Product } from "./products";
import type { ProductReviews } from "./hub";
import { SITE } from "./site";

/* ============================================================
   Structured-data (JSON-LD) builders — plain objects the pages
   render inside <JsonLd>. Everything here is derived from the
   live Product model (lib/products.ts) and the business facts in
   lib/site.ts, so schema stays in step with the hub catalog.

   aggregateRating / review markup is EARNED, never assumed: it is
   emitted only when the caller passes live hub-verified reviews
   (opts.reviews, count > 0) — the same reviews rendered on the page.
   Emitting rating schema for sample/unverified reviews risks a Google
   manual action (see docs/AI_INTEGRATION_ADVISORY.md §7).
   ============================================================ */

/** Absolute URL from an app-relative path or a possibly-absolute image URL. */
export function abs(pathOrUrl: string): string {
  if (!pathOrUrl) return SITE.url;
  if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) return pathOrUrl;
  return `${SITE.url}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

const imagesOf = (p: Pick<Product, "gallery" | "img">): string[] =>
  (p.gallery?.length ? p.gallery : [p.img]).filter(Boolean).map(abs);

const availabilityOf = (p: Pick<Product, "inStock">): string =>
  p.inStock === false ? "https://schema.org/OutOfStock" : "https://schema.org/InStock";

/** Known variant attributes → schema.org properties; the rest become
    additionalProperty PropertyValue entries so nothing is lost. */
const ATTR_TO_SCHEMA: Record<string, string> = {
  colour: "color",
  color: "color",
  size: "size",
  material: "material",
  pattern: "pattern",
};

function attributesToSchema(attrs: Record<string, string> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const extra: { "@type": "PropertyValue"; name: string; value: string }[] = [];
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (!v) continue;
    const mapped = ATTR_TO_SCHEMA[k.toLowerCase()];
    if (mapped) out[mapped] = v;
    else extra.push({ "@type": "PropertyValue", name: k, value: v });
  }
  if (extra.length) out.additionalProperty = extra;
  return out;
}

const seller = { "@type": "Organization", name: SITE.name } as const;

/* Delivery + returns facts carried on every Offer — mirrors the live
   /policies/shipping and /policies/returns pages (same-day/next-day Nairobi,
   2–4 working days countrywide; 7-day returns on unused ready-made goods,
   return carriage on the customer unless the item arrived faulty). Keeping
   them in the Offer makes merchant listings eligible for the richer
   shipping/returns result treatments. */
const shippingDetails = {
  "@type": "OfferShippingDetails",
  shippingDestination: { "@type": "DefinedRegion", addressCountry: "KE" },
  deliveryTime: {
    "@type": "ShippingDeliveryTime",
    handlingTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 1, unitCode: "DAY" },
    transitTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 4, unitCode: "DAY" },
  },
} as const;

const returnPolicy = {
  "@type": "MerchantReturnPolicy",
  applicableCountry: "KE",
  returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
  merchantReturnDays: 7,
  returnMethod: ["https://schema.org/ReturnInStore", "https://schema.org/ReturnByMail"],
  returnFees: "https://schema.org/ReturnFeesCustomerResponsibility",
} as const;

function offer(price: number, currency: "KES" | "USD", url: string, availability: string) {
  return {
    "@type": "Offer",
    priceCurrency: currency,
    price: Math.round(price),
    availability,
    url,
    seller,
    shippingDetails,
    hasMerchantReturnPolicy: returnPolicy,
  };
}

/** Product / ProductGroup structured data for a PDP.
    Variable products (with saved variants) emit a ProductGroup whose
    hasVariant lists each variant Product + Offer — mirroring how the
    catalog already models parents and variants. */
export function productJsonLd(
  p: Product,
  opts: { sku: string; path: string; reviews?: ProductReviews | null },
): Record<string, unknown> {
  const url = abs(opts.path);
  const availability = availabilityOf(p);

  // Earned stars only: rating markup exists solely when live hub-verified
  // reviews exist, and mirrors the reviews visible on the page.
  const rv = opts.reviews;
  const ratingBits: Record<string, unknown> =
    rv && rv.count > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: Number(rv.average.toFixed(1)),
            reviewCount: rv.count,
            bestRating: 5,
          },
          review: rv.reviews.slice(0, 10).map((r) => ({
            "@type": "Review",
            reviewRating: { "@type": "Rating", ratingValue: r.rating, bestRating: 5 },
            author: { "@type": "Person", name: r.author || "Verified Customer" },
            ...(r.createdAt ? { datePublished: r.createdAt } : {}),
            ...(r.title ? { name: r.title } : {}),
            ...(r.body ? { reviewBody: r.body } : {}),
          })),
        }
      : {};

  const offersFor = (kes: number, usd: number | undefined, itemUrl: string) => {
    const list = kes > 0 ? [offer(kes, "KES", itemUrl, availability)] : [];
    if (usd && usd > 0) list.push(offer(usd, "USD", itemUrl, availability));
    return list.length === 1 ? list[0] : list;
  };

  if (p.variants?.length) {
    const variesBy = Array.from(
      new Set(
        p.variants.flatMap((v) =>
          Object.keys(v.attributes ?? {})
            .map((k) => ATTR_TO_SCHEMA[k.toLowerCase()])
            .filter(Boolean),
        ),
      ),
    ).map((prop) => `https://schema.org/${prop}`);

    return {
      "@context": "https://schema.org",
      "@type": "ProductGroup",
      name: p.name,
      description: p.short,
      image: imagesOf(p),
      brand: { "@type": "Brand", name: SITE.name },
      category: p.category,
      productGroupID: opts.sku,
      ...ratingBits,
      ...(variesBy.length ? { variesBy } : {}),
      hasVariant: p.variants.map((v) => ({
        "@type": "Product",
        name: v.name,
        sku: v.sku ?? `${opts.sku}-${v.id}`,
        image: (v.gallery?.length ? v.gallery : [v.img]).filter(Boolean).map(abs),
        ...attributesToSchema(v.attributes),
        offers: offersFor(v.price, v.priceUsd, abs(`/product/${v.slug}`)),
      })),
    };
  }

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    description: p.short,
    image: imagesOf(p),
    sku: opts.sku,
    brand: { "@type": "Brand", name: SITE.name },
    category: p.category,
    offers: offersFor(p.price, p.priceUsd, url),
    ...ratingBits,
  };
}

/** VideoObject for a product's clip. The PDP is the clip's watch page —
    without this markup Search Console's video report flags every clip as
    "Video isn't on a watch page" and it can't appear in video results. */
export function videoJsonLd(p: Product): Record<string, unknown> | null {
  if (!p.video) return null;
  const poster = (p.gallery?.length ? p.gallery : [p.img]).filter(Boolean)[0];
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: `${p.name} — product clip`,
    description: p.short || p.name,
    contentUrl: abs(p.video),
    ...(poster ? { thumbnailUrl: [abs(poster)] } : {}),
    ...(p.updatedAt ? { uploadDate: p.updatedAt } : {}),
  };
}

/** BreadcrumbList from the visible crumb trail. Items without a path
    (the current page) omit `item`, per Google guidance. */
export function breadcrumbJsonLd(items: { name: string; path?: string }[]): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.name,
      ...(it.path ? { item: abs(it.path) } : {}),
    })),
  };
}

/** ItemList for a category landing page — tells engines exactly which
    products the page lists, in order. */
export function itemListJsonLd(
  name: string,
  path: string,
  products: Pick<Product, "slug" | "name">[],
): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    url: abs(path),
    numberOfItems: products.length,
    itemListElement: products.map((p, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: p.name,
      url: abs(`/product/${p.slug}`),
    })),
  };
}

/** FAQPage markup — emit ONLY for questions genuinely visible on the page
    (Google policy); the category pages render every entry they mark up. */
export function faqPageJsonLd(faqs: { q: string; a: string }[]): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}

/** Site-wide Organization + physical Store (a LocalBusiness) identity.
    Rendered once in the root layout. Lets Google build a knowledge panel
    and lets AI assistants answer "where do I buy communion supplies in
    Nairobi" with Bethany House. */
export function organizationJsonLd(): Record<string, unknown> {
  const org = {
    "@type": "Organization",
    "@id": `${SITE.url}/#organization`,
    name: SITE.name,
    // Entity disambiguation for search and AI assistants: the registered
    // company, the former trading name (bethanygiftshop.com era) and the
    // social handle spelling all resolve to this one organization.
    legalName: "Bethany House Creations Limited",
    alternateName: ["Bethany Gift Shop", "Bethany House Creative"],
    url: SITE.url,
    logo: abs("/brand/logo-light.png"),
    email: SITE.email,
    telephone: SITE.phone,
    description:
      "Church-supplies store in Nairobi, Kenya — Holy Communion elements, made-to-measure clergy vestments, covenant rings, Bibles and church gifts, delivered across Kenya, East Africa and worldwide.",
    slogan: SITE.tagline,
    foundingDate: "2019",
    founder: { "@type": "Person", "@id": `${SITE.url}/#founder`, name: "Moses Mwicigi", honorificPrefix: "Pastor", jobTitle: "Founder, Bethany House", url: abs("/about") },
    areaServed: ["Kenya", "East Africa", "Worldwide"],
    knowsAbout: [
      "Holy Communion elements",
      "communion wafers and altar wine",
      "clergy vestments and cassocks",
      "made-to-measure church garments",
      "covenant rings and episcopal regalia",
      "church supplies",
      "Bibles and devotionals",
      "anointing oil",
    ],
    sameAs: [...SITE.socials],
    contactPoint: [
      {
        "@type": "ContactPoint",
        telephone: SITE.phone,
        contactType: "sales",
        areaServed: "Worldwide",
        availableLanguage: ["English", "Swahili"],
      },
    ],
    address: {
      "@type": "PostalAddress",
      streetAddress: SITE.address,
      addressLocality: "Nairobi",
      addressCountry: "KE",
    },
  };

  const store = {
    "@type": "Store",
    "@id": `${SITE.url}/#store`,
    name: SITE.name,
    image: abs("/brand/logo-light.png"),
    url: SITE.url,
    telephone: SITE.phone,
    email: SITE.email,
    description:
      "The Bethany House store — Sonalux Building, 7th Floor, Room 18, Moi Avenue, Nairobi CBD. Communion elements, clergy wear and church gifts over the counter, with in-person fittings.",
    areaServed: ["Kenya", "East Africa", "Worldwide"],
    priceRange: "$$",
    currenciesAccepted: "KES, USD",
    paymentAccepted: SITE.payments,
    hasMap: SITE.mapsUrl,
    address: {
      "@type": "PostalAddress",
      streetAddress: SITE.address,
      addressLocality: "Nairobi",
      addressRegion: "Nairobi",
      addressCountry: "KE",
    },
    openingHoursSpecification: [
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
        opens: "08:00",
        closes: "17:00",
      },
    ],
    parentOrganization: { "@id": `${SITE.url}/#organization` },
  };

  return { "@context": "https://schema.org", "@graph": [org, store] };
}

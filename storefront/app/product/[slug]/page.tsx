import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { resolveLegacySlug } from "@/lib/slug-redirects";
import type { Metadata } from "next";
import type { Product } from "@/lib/products";
import Crumbs from "@/components/Crumbs";
import ProductRail from "@/components/ProductRail";
import FitTitle from "@/components/FitTitle";
import { Gallery, StickyChrome, RateInput, Helpful, BundleAdd, BuyButtons, ReadMore } from "@/components/pdp";
import LookCard from "@/components/LookCard";
import { MeasureProvider } from "@/components/measure";
import Highlights from "@/components/Highlights";
import CloserLook from "@/components/CloserLook";
import PosterBanner from "@/components/PosterBanner";
import EditorialChapter from "@/components/EditorialChapter";
import WhyBuy from "@/components/WhyBuy";
import { Money, Price, OldPrice } from "@/components/Money";
import Img from "@/components/Img";
import { boughtWith } from "@/lib/pairings";
import { getInsights, hubSlug } from "@/lib/insights";
import ProductStudio from "@/components/ProductStudio";
import { getCatalog, getIndexableCatalog, getPublicProductBySlug } from "@/lib/catalog";
import { getSiteContent } from "@/lib/theme";
import { getProductReviews } from "@/lib/hub";
import { bySlug as curatedBySlug, isFlagshipSlug } from "@/lib/products";
import { SITE } from "@/lib/site";
import { rootCategory, categoryHref } from "@/lib/categories";
import { GUIDES_FOR_ROOT, guideBySlug } from "@/lib/guides";
import { productJsonLd, breadcrumbJsonLd, videoJsonLd } from "@/lib/seo";
import JsonLd from "@/components/JsonLd";
import ViewItem from "@/components/ViewItem";

export const revalidate = 300; // ISR — pages rebuild as the hub catalog changes

/** "June 2, 2026" — deterministic (fixed locale) so ISR output is stable. */
function reviewDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

/** 1–5 → "★★★★☆" (rounded, clamped). */
function starStr(n: number): string {
  const k = Math.max(0, Math.min(5, Math.round(n)));
  return "★★★★★☆☆☆☆☆".slice(5 - k, 10 - k);
}

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const { slug } = await params;
  const p = await getPublicProductBySlug(slug);
  if (!p) return { title: "Product not found", robots: { index: false } };

  // Variant deep-links canonicalise to their parent so variant, filter and
  // campaign URLs don't dilute the primary product page.
  const canonicalSlug = p.variantId ? (p.baseSlug ?? p.slug) : p.slug;
  const path = `/product/${canonicalSlug}`;
  // The description is the SERP pitch: lead with the live price (refreshes
  // with the catalog via ISR), close with the delivery + payment promise —
  // the two facts Kenyan "price"/"near me" searchers are deciding on.
  const priceBit = p.prices?.KES !== undefined || (!p.prices && p.price > 0)
    ? `${p.variants?.length ? "From " : ""}KES ${Math.round(p.price).toLocaleString("en-KE")} · `
    : "";
  const pitch = " · Same-day Nairobi delivery — M-Pesa & card.";
  const core = p.tagline || p.short || `${p.name} from ${SITE.name}.`;
  const budget = Math.max(40, 160 - priceBit.length - pitch.length);
  const cut = core.length > budget
    ? core.slice(0, budget).replace(/\s+\S*$/, "").replace(/[,;:—·-]$/, "")
    : core;
  const description = `${priceBit}${cut}${pitch}`;
  const images = (p.gallery?.length ? p.gallery : [p.img]).filter(Boolean);

  return {
    title: p.name,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      title: p.name,
      description,
      url: path,
      images,
    },
    twitter: { card: "summary_large_image", title: p.name, description, images },
  };
}

export default async function ProductPage(
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const p = await getPublicProductBySlug(slug);
  if (!p) {
    const live = new Set((await getIndexableCatalog()).map((product) => product.slug));
    const target = resolveLegacySlug(slug, (candidate) => live.has(candidate));
    if (target) permanentRedirect(`/product/${target}`);
    notFound();
  }

  if (p.enquiryOnly) {
    return (
      <main className="wrap pdp-page">
        <Crumbs items={[{ label: "Home", href: "/" }, { label: "Shop", href: "/shop" }, { label: p.name }]} />
        <div className="pdp">
          <Gallery images={p.gallery ?? [p.img]} video={p.video} name={p.name} />
          <div className="buy">
            <h1>{p.name}</h1>
            <p>{p.short}</p>
            <p>This product is currently available for enquiry. Contact us to confirm availability and options.</p>
            <a className="pill pill-solid" href={`${SITE.whatsapp}?text=${encodeURIComponent(`Hello Bethany House, I would like to enquire about ${p.name}.`)}`}>Enquire on WhatsApp</a>
            <Link className="pill" href={categoryHref(rootCategory(p.category))}>Browse related products</Link>
          </div>
        </div>
      </main>
    );
  }

  const catalog = await getCatalog();
  // If we landed on a variant slug, switch to its parent (which carries the
  // selectable .variants); otherwise `p` is already the parent / a simple product.
  const parent = p.variants?.length
    ? p
    : p.variantId
      ? catalog.find((x) => x.slug === p.baseSlug && x.variants?.length) ?? p
      : p;
  const isVariable = Boolean(parent.variants?.length);

  // CMS-managed PDP sections (Home Front Customization → Product Pages), keyed by
  // the base product slug. An empty slot → the built-in curated content is used.
  const pdp = await getSiteContent(`product:${parent.baseSlug ?? parent.slug}`);
  const cmsFeatures = (pdp.product_feature ?? []).map((b) => ({
    label: b.title || "", text: b.subtitle || "", img: b.image_url || undefined,
  }));
  const features = cmsFeatures.length ? cmsFeatures : (parent.closerLook ?? []);
  const posterB = pdp.product_poster?.[0];
  const posterOverride = posterB
    ? {
        eyebrow: (posterB.styles as Record<string, string> | null)?.eyebrow,
        tagline: posterB.title ?? undefined,
        specs: posterB.subtitle ?? undefined,
        img: posterB.image_url ?? undefined,
      }
    : undefined;
  const cmsPillars = (pdp.product_pillar ?? []).map((b) => ({
    icon: (b.styles as Record<string, string> | null)?.icon || "✦",
    title: b.title || "", text: b.subtitle || "",
  }))
    // A pillar written as "Ready to ship — in stock…" is only true while the
    // product is; on a sold-out product it is dropped, not shown as a promise.
    .filter((x) => parent.inStock !== false || !/\b(in stock|ready to ship)\b/i.test(`${x.title} ${x.text}`));
  const cmsHighlights = (pdp.product_highlight ?? []).map((b) => ({
    label: (b.styles as Record<string, string> | null)?.eyebrow || b.title || "",
    title: b.title || "", text: b.subtitle || "", img: b.image_url || "",
  }));
  const chapters = (pdp.product_chapter ?? []).map((b) => ({
    eyebrow: (b.styles as Record<string, string> | null)?.eyebrow,
    title: b.title || "", copy: b.subtitle || "",
    img: b.image_url || undefined, theme: (b.styles as Record<string, string> | null)?.theme,
  }));

  // related: same category first, then fill from the rest — parents/simples only
  const related = catalog.filter((x) => !x.variantId && x.slug !== parent.slug);
  const sameCat = related.filter((x) => x.category === parent.category);
  const others = related.filter((x) => x.category !== parent.category);
  // Photographed products first — a placeholder tile reads as a gap in the shelf.
  const photographed = (q: { img: string }) => Boolean(q.img) && !q.img.includes("placeholder");
  const isFlagship = isFlagshipSlug(parent.slug);
  // What the receipts say sells with this product (empty when unknown).
  const soldWith = (await getInsights()).together[hubSlug(parent)] ?? [];
  // The bundle box: this product plus one or two real catalogue partners —
  // from real orders when there are any, else the communion-table rule.
  const { partners, fromSales } = boughtWith(parent, catalog, soldWith);
  const bundle = partners.length ? [parent, ...partners] : [];
  // The rail leads with what customers really bought alongside (minus what the
  // bundle already shows), then the same-category shelf as before.
  const shown = new Set(partners.map((x) => x.slug));
  const paired = soldWith
    .map((sl) => related.find((x) => x.slug === sl))
    .filter((x): x is Product => Boolean(x) && !shown.has(x!.slug));
  const rest = [...sameCat, ...others]
    .filter((x) => !paired.includes(x))
    .sort((a, b) => Number(photographed(b)) - Number(photographed(a)));
  const also = [...paired, ...rest].slice(0, 8);
  const isCurated = Boolean(curatedBySlug(parent.baseSlug ?? parent.slug));
  const sku = `BH-${(parent.baseSlug ?? parent.slug).slice(0, 3).toUpperCase()}-01`;

  // Live reviews from the Hub, keyed to the base product (variants share them).
  // EARNED ONLY: when there are no hub-verified reviews, no stars, no counts
  // and no review cards render anywhere on the page — the section invites the
  // first review instead. Nothing is sampled or simulated.
  const reviewSlug = parent.baseSlug ?? parent.slug;
  const hubReviews = await getProductReviews(reviewSlug);
  const reviewCount = hubReviews?.count ?? 0;
  const ratingAvg = hubReviews?.average ?? 0;
  const starLabels = ["★★★★★", "★★★★☆", "★★★☆☆", "★★☆☆☆", "★☆☆☆☆"];
  const distRows: [string, number, number][] = (hubReviews?.distribution ?? []).map(
    (n, i): [string, number, number] => [
      starLabels[i], reviewCount ? Math.round((n / reviewCount) * 100) : 0, n,
    ],
  );

  const body = (
    <main className="pdp-page">
      <JsonLd data={productJsonLd(parent, { sku, path: `/product/${parent.slug}`, reviews: hubReviews })} />
      {parent.video ? <JsonLd data={videoJsonLd(parent)!} /> : null}
      <JsonLd data={breadcrumbJsonLd([
        { name: "Home", path: "/" },
        { name: "Shop", path: "/shop" },
        { name: rootCategory(parent.category), path: categoryHref(rootCategory(parent.category)) },
        { name: parent.name },
      ])} />
      {!isVariable && (
        <StickyChrome prices={parent.prices} name={parent.name} sku={sku} kes={parent.price} usd={parent.priceUsd} img={parent.img} slug={parent.slug} inStock={parent.inStock} />
      )}
      <ViewItem slug={parent.slug} name={parent.name} price={parent.price} category={parent.category} />

      <div className="wrap">
        <Crumbs items={[
          { label: "Home", href: "/" },
          { label: "Shop", href: "/shop" },
          { label: rootCategory(parent.category), href: categoryHref(rootCategory(parent.category)) },
          { label: parent.name },
        ]} />

        {isVariable ? (
          <ProductStudio product={parent} preselect={p.slug} sku={sku} />
        ) : (
          <div className="pdp">
            <Gallery images={parent.gallery ?? [parent.img]} video={parent.video} name={parent.name} />

            <div className="buy">
              <div className="crumb-pills">
                <span className="cp cp-gold">{parent.category}</span>
                <span className="cp">{parent.producible
                  ? parent.sizes ? "Ready-made & made to measure" : "Made to measure"
                  : parent.inStock === false ? "Out of stock · WhatsApp us for availability" : "In stock · ships today"}</span>
              </div>
              <div className="buy-title">
                <FitTitle>{parent.name}</FitTitle>
                <button className="wish" aria-label="Save to wishlist">♡</button>
              </div>
              <div className="rrow">
                {reviewCount > 0 && (
                  <><span className="stars">{starStr(ratingAvg)}</span><b>{ratingAvg.toFixed(1)}</b><span className="muted">({reviewCount})</span></>
                )}
                <a className="add" href="#reviews">
                  {reviewCount > 0 ? "Read reviews ›" : "Be the first to review ›"}
                </a>
              </div>
              {parent.seller && (
                <div><Link className="seller" href="/shop"><span className="tag tag-top"></span>&nbsp;{parent.seller} ›</Link></div>
              )}
              <div className="pricerow">
                <b><Price p={parent} /></b>
                <OldPrice p={parent} />
                {parent.oldPrice && parent.oldPrice > parent.price && (
                  <span className="save-tag">Save {Math.round((1 - parent.price / parent.oldPrice) * 100)}%</span>
                )}
              </div>

              <LookCard
                kes={parent.price}
                usd={parent.priceUsd}
                prices={parent.prices}
                producible={parent.producible}
                swatches={isCurated
                  ? rootCategory(parent.category) === "Clergy Apparel"
                    ? [
                        { label: "White", css: "#f4f4f6" },
                        { label: "Black", css: "#15181e" },
                        { label: "Purple", css: "#6b3fa0" },
                        { label: "Red", css: "#b0312f" },
                        { label: "Green", css: "#2f7d4f" },
                      ]
                    : [
                        { label: "Gold", css: "linear-gradient(135deg,#e6bf47,#a97f13)" },
                        { label: "Silver", css: "linear-gradient(135deg,#e6e8ee,#9aa2b1)" },
                      ]
                  : undefined}
                swatchLabel={rootCategory(parent.category) === "Clergy Apparel" ? "Colour" : "Finish"}
                footnote={parent.producible
                  ? <>Sewn in Nairobi · <b>5–7 days</b> · free Nairobi CBD delivery over KES 10,000</>
                  : <>Order before <b>2 PM</b> for same-day Nairobi delivery · free in the CBD over KES 10,000</>}
              />

              {parent.chips.map((c) => (
                <div className="feat" key={c.text}><span className="ic">{c.icon}</span>{c.text}</div>
              ))}
              {isFlagship && <div className="feat"><span className="ic">◎</span>450ml cup with fitted paten lid</div>}
              <div className="deliver">
                <span aria-hidden="true">🚚</span>
                <span>{parent.producible
                  ? parent.sizes
                    ? <>Ready-made sizes ship <b>today in Nairobi</b> — made to measure in <b>5–7 days</b>.</>
                    : <>Made to order — <b>5–7 days</b> from measurements to delivery, anywhere in Kenya.</>
                  : <>Order before <b>2 PM</b> — delivered <b>today in Nairobi</b>, 2–4 days across East Africa.</>}</span>
              </div>

              <BuyButtons slug={parent.slug} />

              {(() => {
                const text = [parent.short, parent.tagline]
                  .find((t) => t && t.trim() && t.trim().toLowerCase() !== parent.name.trim().toLowerCase());
                return text ? <ReadMore text={text} /> : null;
              })()}

              <div className="assure">
                <div className="a"><svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></svg>M-Pesa &amp; Card</div>
                <div className="a"><svg viewBox="0 0 24 24"><path d="M3 7h11v10H3zM14 10h4l3 3v4h-7zM7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm11 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" /></svg>Nationwide Delivery</div>
                <div className="a"><svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 3.4 7.7 8 9 4.6-1.3 8-4 8-9V6l-8-3z" /><path d="m9 12 2 2 4-4" /></svg>Quality Guarantee</div>
              </div>
            </div>
          </div>
        )}

        {bundle.length >= 2 && (
          <section className="bundle" aria-label={fromSales ? "Frequently bought together" : "Complete the table"}>
            <span className="section-eyebrow">{fromSales ? "From real orders" : "Bethany House suggests"}</span>
            <h2>{fromSales ? "Frequently bought together" : "Complete the table"}</h2>
            <div className="row">
              {bundle.map((b, i) => (
                <div className="bcell" key={b.slug}>
                  {i > 0 && <span className="plus-sign" aria-hidden="true">+</span>}
                  <Link className="bitem" href={`/product/${b.slug}`}>
                    <span className="im"><Img src={b.img} alt={b.name} /></span>
                    <span className="btxt">
                      <b>{b.name}</b>
                      <span><Price p={b} />{i === 0 ? " · this item" : ""}</span>
                    </span>
                  </Link>
                </div>
              ))}
              <div className="sum">
                <small>{bundle.length === 3 ? "All three together" : "Both together"}</small>
                <div className="tot"><Money prices={Object.fromEntries((["KES", "USD", "ZMW"] as const).flatMap((code) => { const values = bundle.map((b) => b.prices ? b.prices[code] : code === "KES" ? b.price : code === "USD" ? b.priceUsd : undefined); return values.every((v) => v !== undefined && v >= 0) ? [[code, values.reduce<number>((sum, v) => sum + Math.round(v! * 100), 0) / 100]] : []; }))} /></div>
                <BundleAdd slugs={bundle.map((b) => b.slug)} />
              </div>
            </div>
          </section>
        )}
      </div>

      <ProductRail eyebrow="Complete the altar" title="You May Also Like" products={also} small tight compact className="pdp-related" />

        {(GUIDES_FOR_ROOT[rootCategory(parent.category)] ?? []).length > 0 && (
          <section className="cat-related wrap">
            <span>Buying guides:</span>
            {(GUIDES_FOR_ROOT[rootCategory(parent.category)] ?? []).map((s) => {
              const g = guideBySlug(s);
              return g ? <Link key={s} href={`/guides/${g.slug}`}>{g.title}</Link> : null;
            })}
          </section>
        )}

      <PosterBanner p={parent} override={posterOverride} />
      {cmsHighlights.length > 0 && <Highlights items={cmsHighlights} />}
      {features.length > 0 && (
        <CloserLook features={features} fallbackImg={parent.img} />
      )}
      {chapters.map((ch, i) => (
        <EditorialChapter key={i} c={ch} />
      ))}

      {isFlagship && (
        <div className="story" style={{ marginTop: 10 }}>
          <Highlights items={[
            { label: "24K Finish", title: "Hand-polished 24K gold.", text: "Electroplate over solid brass, sealed with an anti-tarnish coat — six hours of hand-polishing per piece.", img: "/products/Chalice_Cup.jpg" },
            { label: "450ml Cup", title: "A full communion cup.", text: "450ml capacity with a precisely fitted paten lid that keeps the elements covered until the moment of service.", img: "/products/Chalice_Cup21.jpg" },
            { label: "The Set", title: "One finish, whole altar.", text: "Pair with the matching thurible and communion ware for a single finish across the sanctuary.", img: "/products/gold-wares.jpg" },
          ]} />
        </div>
      )}
      {isFlagship && <FlagshipStory />}

      <WhyBuy pillars={cmsPillars.length ? cmsPillars : undefined} />

      <div id="reviews" className="story">
        {reviewCount > 0 ? (
          <div className="rev-summary">
            <div className="big">
              <small style={{ fontSize: 13, color: "var(--muted)" }}>Overall Rating</small><br />
              <b>{ratingAvg.toFixed(1)}</b>
              <span className="stars">{starStr(ratingAvg)}</span>
              <span>({reviewCount} reviews)</span>
            </div>
            <div>
              <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 10 }}>Rating breakdown</div>
              {distRows.map(([s, w, n]) => (
                <div className="bar-row" key={s}>{s}<div className="bar"><i style={{ width: `${w}%` }} /></div>{n}</div>
              ))}
            </div>
            <RateInput slug={reviewSlug} />
          </div>
        ) : (
          <div className="rev-summary" style={{ gridTemplateColumns: "1fr auto", alignItems: "center" }}>
            <div>
              <h2 className="serif" style={{ fontSize: 26, fontWeight: 600 }}>Be the first to review.</h2>
              <p className="muted-cap">Bought this for your church? Share how it served you.</p>
            </div>
            <RateInput slug={reviewSlug} />
          </div>
        )}

        {hubReviews?.reviews.map((rv, i) => (
          <div key={rv.id ?? i}>
            <article className="review">
              {reviewDate(rv.createdAt) && <div className="date">{reviewDate(rv.createdAt)}</div>}
              <div className="stars">{starStr(rv.rating)}</div>
              {rv.title && <h5>{rv.title}</h5>}
              {rv.body && <p>{rv.body}</p>}
              <div className="byline">Reviewed by <b>{rv.author || "Verified Buyer"}</b> {rv.verified && <span className="ok">✓ Verified</span>}</div>
              {rv.photos && rv.photos.length > 0 && (
                <div className="shots">{rv.photos.map((src) => <img key={src} src={src} alt="" />)}</div>
              )}
            </article>
            <Helpful up={rv.helpfulUp ?? 0} down={rv.helpfulDown ?? 0} />
          </div>
        ))}
      </div>
    </main>
  );

  // Variable products manage their own measurement state inside ProductStudio;
  // only the simple-product path needs the shared MeasureProvider + sticky bar.
  return !isVariable && parent.producible
    ? <MeasureProvider template={parent.measurements ?? []} profiles={parent.measurementProfiles} versions={parent.measurementProfileVersions} sizes={parent.sizes} garment={parent.name}>{body}</MeasureProvider>
    : body;
}

/** Apple-style long-scroll story for the flagship chalice. */
function FlagshipStory() {
  return (
    <div id="description" className="story">
      <div className="story-lede">
        <h4>Product Notes</h4>
        <p>Model: BH-CHL-01 · Cup capacity: 450ml · Material: brass, 24K gold electroplate · Includes fitted paten lid · Hand-wash only</p>
      </div>

      <div className="banner dark">
        <div className="eyebrow">Craftsmanship</div>
        <h3>Set apart<br />for the sacred.</h3>
        <p className="sub">Hand-polished 24K gold plate over solid brass — made to hold the most important cup your church will ever serve.</p>
        <div className="art"><img src="/products/Chalice_Cup.jpg" alt="" /></div>
      </div>

      <div className="stats">
        <div className="s"><small>Finish</small><b>24K</b><span>gold electroplate</span></div>
        <div className="s"><small>Capacity</small><b>450ml</b><span>full communion cup</span></div>
        <div className="s"><small>Hand-polish</small><b>6h</b><span>per piece, by hand</span></div>
      </div>

      <div className="trio">
        <div className="cell"><h4>Jewelled node.</h4><p>Four hand-set stones mark the cross at the stem — a detail seen up close, at the rail.</p><img src="/products/Chalice_Cup21.jpg" alt="" /></div>
        <div className="cell"><h4>The full sanctuary set.</h4><p>Pair it with the matching thurible and communion ware — one finish across the whole altar.</p><img src="/products/gold-wares.jpg" alt="" /></div>
        <div className="cell wide">
          <div><h4>From one cup to the whole congregation.</h4><p>Add the matching 40-cup communion tray, so the whole table shares one finish.</p></div>
          <img src="/products/gold0_72.jpg" alt="" />
        </div>
      </div>

      <div className="banner ivory">
        <div className="eyebrow gn">In Service</div>
        <h3>Serve with reverence.</h3>
        <div className="art"><img src="/products/gold-wares.jpg" alt="" /></div>
      </div>

      <div className="story-lede">
        <div className="lede-eyebrow bl">Care</div>
        <h4>Built for every Sunday</h4>
        <p>The gold electroplate is sealed with an anti-tarnish coat, so weekly service — and weekly washing — keeps its lustre. A soft cloth is all it needs.</p>
      </div>

      <div className="inbox">
        <h4>What&apos;s in the Box?</h4>
        <p>Gold chalice ×1<br />Fitted paten lid ×1<br />Velvet-lined presentation case ×1<br />Polishing cloth ×1<br />Care card ×1</p>
      </div>

      <div className="faqs">
        <h4>Questions, answered.</h4>
        <details>
          <summary>How should the chalice be cleaned?</summary>
          <p>Hand-wash with warm water and a soft cloth only. The anti-tarnish seal keeps the lustre through weekly service; avoid abrasives and dishwashers.</p>
        </details>
        <details>
          <summary>Can our diocese order in quantity?</summary>
          <p>Yes — parish and diocese accounts get quantity quotes, consolidated delivery and invoicing. Call +254 727 891 989 or ask in-store on Moi Avenue.</p>
        </details>
        <details>
          <summary>What if it arrives damaged?</summary>
          <p>Every piece is inspected and packed in a velvet-lined case. If anything arrives less than perfect, we replace it — that is the quality guarantee.</p>
        </details>
      </div>
    </div>
  );
}

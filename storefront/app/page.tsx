import Link from "next/link";
import type { Metadata } from "next";
import Rail from "@/components/Rail";
import HomeReel from "@/components/HomeReel";
import DeskHero, { type HeroSlide } from "@/components/DeskHero";
import { buildReelShelves } from "@/lib/reel";
import Reveal from "@/components/Reveal";
import ProductRail from "@/components/ProductRail";
import ClipStrip from "@/components/ClipStrip";
import { ProductCard, LineupCard, EditorialCard } from "@/components/cards";
import { getCatalog } from "@/lib/catalog";
import { getInsights } from "@/lib/insights";
import { reviewsFrom, HOME_REVIEWS, GOOGLE_REVIEWS_URL } from "@/lib/reviews";
import { getSiteContent } from "@/lib/theme";
import { categoryHref } from "@/lib/categories";
import { SITE } from "@/lib/site";
import { flagshipSlug, priceFor, hasKesPrice, type Product } from "@/lib/products";

export const revalidate = 300;

// The homepage's canonical lives here (not on the layout) so it can't cascade
// onto child routes — see the note in app/layout.tsx.
export const metadata: Metadata = { alternates: { canonical: "/" } };

export default async function Home() {
  const [catalogRaw, content, insights] = await Promise.all([getCatalog(), getSiteContent(), getInsights()]);
  const catalog = catalogRaw.filter((p) => !p.variantId);
  const reviews = reviewsFrom(content.home_testimonial).slice(0, HOME_REVIEWS);
  const bySlug = (s: string) => catalog.find((p) => p.slug === s);
  const pick = (...slugs: string[]) =>
    slugs.map(bySlug).filter((p): p is Product => Boolean(p));
  const chalice = flagshipSlug(catalog); // its address, before or after the hub's rename

  // curated picks first; if any are missing, top up from the live catalog
  const topUp = (seed: Product[], n: number) => {
    const have = new Set(seed.map((p) => p.slug));
    return [...seed, ...catalog.filter((p) => !have.has(p.slug))].slice(0, n);
  };
  // Best sellers: what the receipts say sells most (photographed, priced),
  // then the curated flagships for any place the sales history can't fill.
  const sold = pick(...insights.popular)
    .filter((p) => hasKesPrice(p) && Boolean(p.img) && !p.img.includes("placeholder"));
  const bestSellers = topUp(
    [...new Set([...sold, ...pick(chalice, "preaching-gown-843glv9rc", "altar-wine", "pectoral-cross")])], 4);
  // ---- The opening reel: "All" plus a story ring per department.
  const shelves = buildReelShelves(
    catalog,
    [chalice, "ornate-chasuble", "preaching-gown-843glv9rc", "clergy-cassock", "tallit-prayer-shawl-medium", "altar-wine", "golden-communion-tray", "pectoral-cross"],
    content.home_hero,
  );

  // ---- Tablet/desktop slider: designed wide photos of real Bethany pieces;
  // titles and "From" prices come live from the catalogue.
  const live = (slug: string) => catalog.find((p) => p.slug === slug);
  const gowns = catalog.filter((p) => /gown/i.test(p.name) && hasKesPrice(p));
  const fromGown = gowns.length ? Math.min(...gowns.map((p) => p.price)) : undefined;
  const fromGownPrices = Object.fromEntries((["KES", "USD", "ZMW"] as const).flatMap((code) => {
    const prices = gowns.map((p) => priceFor(p, code)).filter((p): p is number => p !== undefined);
    return prices.length ? [[code, Math.min(...prices)]] : [];
  }));
  const heroSlides: HeroSlide[] = [
    { key: "chalice", eyebrow: "Communion", title: live(chalice)?.name ?? "The Golden Chalice",
      line: "A gold chalice with its fitted paten — the centre of the Lord's Table.",
      from: live(chalice)?.price, fromPrices: live(chalice)?.prices, href: `/product/${chalice}`,
      collection: categoryHref("Communion Elements"), img: "/hero/chalice.jpg", thumb: "/hero/chalice-thumb.jpg",
      alt: "Golden chalice with paten on a grey studio set" },
    { key: "cope", eyebrow: "Vestments", title: live("cope-complete-set")?.name ?? "The Cope, complete",
      line: "Embroidered copes and mitres, made for the high days of the church year.",
      from: live("cope-complete-set")?.price, fromPrices: live("cope-complete-set")?.prices, href: live("cope-complete-set") ? "/product/cope-complete-set" : categoryHref("Clergy Apparel"),
      collection: categoryHref("Clergy Apparel"), img: "/hero/cope.jpg", thumb: "/hero/cope-thumb.jpg",
      alt: "Bishop in a red and gold cope and mitre with a thurible" },
    { key: "gown", eyebrow: "Made to measure", title: "Preaching Gowns",
      line: "Measured in Nairobi, sewn to your order, ready in 5–7 days.",
      from: fromGown, fromPrices: fromGownPrices, href: categoryHref("Clergy Apparel"),
      collection: categoryHref("Clergy Apparel"), img: "/hero/preaching-gown.jpg", thumb: "/hero/preaching-gown-thumb.jpg",
      alt: "Minister seated in a white embroidered preaching gown" },
    { key: "thurible", eyebrow: "Church essentials", title: live("incense-burner")?.name ?? "The Thurible",
      line: "Gold-finished censers for incense at the altar — chain and stand included.",
      from: live("incense-burner")?.price, fromPrices: live("incense-burner")?.prices, href: live("incense-burner") ? "/product/incense-burner" : categoryHref("Church Essentials"),
      collection: categoryHref("Church Essentials"), img: "/hero/thurible.jpg", thumb: "/hero/thurible-thumb.jpg",
      alt: "Gold thurible with its chain on a grey studio set" },
  ];

  const fresh = topUp(pick("ornate-chasuble", "clergy-shirt", "communion-hosts", "altar-bell", "devotional-365", "tallit-prayer-shawl"), 8);

  return (
    <main>
      <h1 className="sr-only">Bethany House — Holy Communion elements, clergy apparel and Christian gifts, Nairobi</h1>
      {/* ---- Opening reel: one product per screen, feed-app style ---- */}
      <HomeReel shelves={shelves} />
      <DeskHero slides={heroSlides} />
      <div className="creed">
        <div className="wrap">
          <span><i>✦</i> Free Nairobi CBD delivery over KES 10,000</span>
          <span><i>✦</i> Sonalux Building, Moi Avenue</span>
          <span><i>✦</i> Parish &amp; diocese accounts</span>
          <span><i>✦</i> M-Pesa, card &amp; cash on delivery</span>
        </div>
      </div>

      {/* ---- Clips: every product with a clip, opening the /clips feed ---- */}
      <Reveal><ClipStrip products={catalog} /></Reveal>

      {/* ---- Shop by category: full-width tile grid ---- */}
      <Reveal as="section" className="section wrap">
        <div className="section-head">
          <h2>Shop by category.</h2>
          <Link href="/shop">All products →</Link>
        </div>
        <div className="cat-tiles">
          <Link className="cat-tile" href={categoryHref("Communion Elements")}>
            <span className="im"><img src="/products/Chalice_Cup.jpg" alt="Communion elements" loading="lazy" decoding="async" /></span>
            <span className="lbl">Communion <i>›</i></span>
            <span className="sub">Chalices · wine · hosts</span>
          </Link>
          <Link className="cat-tile" href={categoryHref("Clergy Apparel")}>
            <span className="im"><img src="/products/preaching_gown1.jpg" alt="Clergy apparel" loading="lazy" decoding="async" /></span>
            <span className="lbl">Clergy Apparel <i>›</i></span>
            <span className="newdot">New arrivals</span>
          </Link>
          <Link className="cat-tile" href={categoryHref("Bibles & Devotionals")}>
            <span className="im"><img src="/products/niv_bible.jpg" alt="Bibles" loading="lazy" decoding="async" /></span>
            <span className="lbl">Bibles <i>›</i></span>
            <span className="sub">Study · children's · gift</span>
          </Link>
          <Link className="cat-tile" href={categoryHref("Gifts & Accessories")}>
            <span className="im"><img src="/products/cross1.jpg" alt="Gifts" loading="lazy" decoding="async" /></span>
            <span className="lbl">Gifts <i>›</i></span>
            <span className="sub">Crosses · keepsakes</span>
          </Link>
          <Link className="cat-tile" href={categoryHref("Church Essentials")}>
            <span className="im"><img src="/products/bell.jpg" alt="Church essentials" loading="lazy" decoding="async" /></span>
            <span className="lbl">Essentials <i>›</i></span>
            <span className="sub">Bells · linens · ware</span>
          </Link>
          {/* Prayer wear is a leaf of Clergy Apparel in lib/categories.ts, so it
              links to that department's category page rather than a root of its own. */}
          <Link className="cat-tile" href={categoryHref("Clergy Apparel")}>
            <span className="im"><img src="/products/tallit.jpg" alt="Prayer wear" loading="lazy" decoding="async" /></span>
            <span className="lbl">Prayer Wear <i>›</i></span>
            <span className="sub">Tallits · shawls</span>
          </Link>
        </div>
      </Reveal>

      {/* ---- Promo banner duo ---- */}
      <Reveal as="section" className="wrap">
        <div className="promo-duo">
          <div className="promo-b navy">
            <div className="txt">
              <span className="eyebrow">Communion</span>
              <h3>The Lord&apos;s Table, complete.</h3>
              <p>Chalice, altar wine and hosts — everything the altar calls for, in one order.</p>
              <Link className="pill pill-gold" href={categoryHref("Communion Elements")}>Shop communion</Link>
            </div>
            <img src="/products/gold-wares.jpg" alt="" loading="lazy" decoding="async" />
          </div>
          <div className="promo-b ivory">
            <div className="txt">
              <span className="eyebrow">Made to Measure</span>
              <h3>Tailored for the pulpit.</h3>
              <p>Gowns, cassocks and chasubles measured in Nairobi — ready in 5–7 days.</p>
              <Link className="pill pill-solid" href="/shop">Book a fitting</Link>
            </div>
            <img src="/products/preaching_gown1.jpg" alt="" loading="lazy" decoding="async" />
          </div>
        </div>
      </Reveal>

      {/* ---- Explore the collection ---- */}
      <section className="band">
        <Reveal>
          <div className="wrap"><h2>Explore the collection.</h2></div>
          <Rail>
            <LineupCard href={`/product/${chalice}`} img="/products/Chalice_Cup.jpg"
              dots={["#c9a227", "#cfd3da"]} title="Golden Chalice Cup"
              blurb="Gold chalice with a fitted paten. The centrepiece of the Lord's Table." />
            <LineupCard href="/shop" img="/products/preaching_gown1.jpg"
              dots={["#111", "#6b3fa0", "#b0312f", "#fff"]} title="Preaching Gowns"
              blurb="Tailored in Nairobi. Made to measure for every pulpit." />
            <LineupCard href="/shop" img="/products/gold-wares.jpg"
              dots={["#c9a227", "#cfd3da"]} title="Communion Sets"
              blurb="Complete ware for congregations of 50 to 5,000." />
            <LineupCard href="/shop" img="/products/Stoles5.jpg"
              dots={["#2f7d4f", "#6b3fa0", "#b0312f", "#c9a227"]} title="Stoles & Vestments"
              blurb="Every liturgical colour, embroidered by hand." />
            <LineupCard href="/shop" img="/products/365days.jpg"
              dots={["#16355e"]} title="Bibles & Devotionals"
              blurb="From children's Bibles to 365-day devotionals." />
          </Rail>
        </Reveal>
      </section>

      {/* ---- Best sellers ---- */}
      <Reveal as="section" className="section wrap">
        <div className="section-head"><h2>Best sellers.</h2><Link href="/shop">View all →</Link></div>
        <div className="grid-products">
          {bestSellers.map((p) => <ProductCard key={p.slug} p={p} />)}
        </div>
      </Reveal>

      {/* ---- Get to know ---- */}
      <section className="dark-band">
        <Reveal>
          <div className="wrap"><h2>Get to know Bethany House.</h2></div>
          <Rail dark>
            <EditorialCard eyebrow="Craft" title={["Set apart", "for the sacred."]} img="/products/gold-wares.jpg" focus="center 42%" />
            <EditorialCard eyebrow="Tailoring" title={["Vestments,", "made to measure."]} img="/products/cassock212.jpg" focus="center 12%" />
            <EditorialCard eyebrow="Delivery" title={["Nairobi today.", "East Africa this week."]} img="/products/usher.jpg" focus="center 14%" />
            <EditorialCard eyebrow="Heritage" title={["Serving the church,", "faithfully."]} img="/products/bishop.jpeg" focus="center 12%" />
            <EditorialCard eyebrow="Prayer Wear" title={["The tallit,", "woven with meaning."]} img="/products/tallit.jpg" focus="center 45%" />
          </Rail>
        </Reveal>
      </section>

      {/* ---- Fresh on the shelves ---- */}
      <Reveal>
        <ProductRail title="Fresh on the shelves." cta="Shop new arrivals" products={fresh} />
      </Reveal>

      {/* ---- What customers say: genuine reviews, kept in the hub (lib/reviews.ts).
            With none there, no quotes are shown — just the way to read them. ---- */}
      <section className="testis">
        <Reveal className="wrap">
          {reviews.length > 0 ? (
            <>
              <div className="section-head">
                <h2>What our customers say.</h2>
                <a href={GOOGLE_REVIEWS_URL} target="_blank" rel="noopener">All reviews on Google →</a>
              </div>
              <div className="grid">
                {reviews.map((r) => (
                  <article className="testi" key={r.id}>
                    <div className="stars" role="img" aria-label={`${r.rating} out of 5 stars`}>
                      {"★".repeat(r.rating)}<i>{"★".repeat(5 - r.rating)}</i>
                    </div>
                    <q>{r.text}</q>
                    <div className="who">
                      <span className="av">{r.author.charAt(0).toUpperCase()}</span>
                      <span><b>{r.author}</b>{r.source ? <span>{r.source}</span> : null}</span>
                    </div>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <div className="testis-cta">
              <h2>See what churches say about us.</h2>
              <p>Our customers review Bethany House on Google. Read their words there — and if we have served your church, we would be grateful for yours.</p>
              <a className="pill pill-solid" href={GOOGLE_REVIEWS_URL} target="_blank" rel="noopener">Read our reviews on Google</a>
            </div>
          )}
        </Reveal>
      </section>

      {/* ---- Why Bethany ---- */}
      <section className="why">
        <Reveal className="wrap">
          <div className="section-head"><h2>Why Bethany House.</h2></div>
          <div className="grid">
            <article className="pillar"><div className="ico">✦</div><h3>Sanctuary-grade craft</h3><p>Communion ware in 24K electroplate, vestments embroidered by hand — chosen to be worthy of their use.</p></article>
            <article className="pillar"><div className="ico">✂</div><h3>Made to measure</h3><p>Cassocks, gowns and chasubles tailored in Nairobi to your measurements, in every liturgical colour.</p></article>
            <article className="pillar"><div className="ico">🚚</div><h3>Delivery you can plan on</h3><p>Same-day within Nairobi, days across East Africa — with delivery dates you can schedule services around.</p></article>
            <article className="pillar"><div className="ico">🤝</div><h3>With you after the sale</h3><p>Parish accounts, replacements for faulty items, and repairs or alterations on your order within 14 days of receiving it.</p></article>
          </div>
        </Reveal>
      </section>

      {/* ---- Newsletter vesper ---- */}
      <section className="vespers">
        <Reveal>
          <h2>Grace in <em>every</em> detail.</h2>
          <p>New arrivals, seasonal collections and parish offers — a short letter, once a month, on WhatsApp.</p>
          <div className="newsletter"><a href={`${SITE.whatsapp}?text=${encodeURIComponent("Hello Bethany House! Please send me your monthly letter — new arrivals, seasonal collections and parish offers.")}`} target="_blank" rel="noopener">Get the monthly letter on WhatsApp</a></div>
        </Reveal>
      </section>
    </main>
  );
}

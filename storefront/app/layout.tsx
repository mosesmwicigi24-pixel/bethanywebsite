import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Plus_Jakarta_Sans, Fraunces, Manrope } from "next/font/google";
import { UtilityBar, Nav, Footer, ChatFab } from "@/components/chrome";
import SeasonRibbon from "@/components/SeasonRibbon";
import { CartProvider } from "@/lib/cart";
import { CurrencyProvider } from "@/lib/currency";
import { CatalogProvider } from "@/lib/catalogClient";
import { getCatalog } from "@/lib/catalog";
import { flagshipSlug } from "@/lib/products";
import { getInsights } from "@/lib/insights";
import { getSiteTheme } from "@/lib/theme";
import CartDrawer from "@/components/CartDrawer";
import TabBar from "@/components/TabBar";
import { NavScroll } from "@/components/NavExtras";
import MediaGuard from "@/components/MediaGuard";
import ContactClicks from "@/components/ContactClicks";
import { GoogleAnalytics } from "@next/third-parties/google";
import JsonLd from "@/components/JsonLd";
import { SITE } from "@/lib/site";
import { organizationJsonLd } from "@/lib/seo";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-jakarta",
});

// Tablet/desktop header and hero type (jojosfashion.com's face).
const manrope = Manrope({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-manrope",
});

const fraunces = Fraunces({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
  variable: "--font-fraunces",
});

// viewport-fit=cover enables iOS safe-area insets (Dynamic Island +
// home indicator); themeColor matches the navy nav behind the status bar.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0a1425",
};

export const metadata: Metadata = {
  // Absolute-URL base for canonical/OG links across every route.
  metadataBase: new URL(SITE.url),
  title: {
    default: "Bethany House — Communion Elements, Clergy Apparel & Christian Gifts",
    template: "%s | Bethany House",
  },
  description:
    "The #1 supplier of Holy Communion elements, clergy apparel and Christian gifts — serving churches across East Africa from Nairobi.",
  // No layout-level canonical: it would cascade onto every child route that
  // doesn't set its own, mislabelling them all as copies of the homepage
  // (exactly what happened to /shop). Each indexable page declares its own.
  // Google Search Console ownership verification (renders the
  // google-site-verification meta tag on every page).
  verification: { google: "XX06y0sNp15afuxPMyq_8CCAQQdQEqROUFB9r8IAwBE" },
  openGraph: {
    type: "website",
    siteName: SITE.name,
    title: "Bethany House — Communion Elements, Clergy Apparel & Christian Gifts",
    description:
      "The #1 supplier of Holy Communion elements, clergy apparel and Christian gifts — worldwide shipping from Nairobi.",
    url: SITE.url,
    locale: "en_KE",
    images: [{ url: "/products/gold-wares.jpg", width: 1200, height: 630, alt: SITE.name }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Bethany House — Communion Elements, Clergy Apparel & Christian Gifts",
    description: "The #1 supplier of Holy Communion elements, clergy apparel and Christian gifts.",
    images: ["/products/gold-wares.jpg"],
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [catalog, siteTheme, insights] = await Promise.all([getCatalog(), getSiteTheme(), getInsights()]);
  return (
    <html lang="en" className={`${jakarta.variable} ${fraunces.variable} ${manrope.variable}`}>
      <body>
        <JsonLd data={organizationJsonLd()} />
        <CurrencyProvider>
        <CatalogProvider catalog={catalog} together={insights.together}>
        <CartProvider>
          <Suspense fallback={null}><SeasonRibbon site={siteTheme} /></Suspense>
          <UtilityBar />
          <Nav chalice={flagshipSlug(catalog)} />
          {children}
          <Footer />
          <ChatFab />
          <Suspense fallback={null}><TabBar /></Suspense>
          <NavScroll />
          <CartDrawer />
          <MediaGuard />
          <ContactClicks />
        </CartProvider>
        </CatalogProvider>
        </CurrencyProvider>
      </body>
      {/* GA4 loads after hydration (never delays the page); events in lib/analytics.ts */}
      <GoogleAnalytics gaId={SITE.gaId} />
    </html>
  );
}

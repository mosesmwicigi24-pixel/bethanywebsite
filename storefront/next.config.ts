import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image (node server.js)
  output: "standalone",
  // Two lockfiles exist up-tree (legacy CI3 app) — pin the workspace root
  // so the standalone bundle isn't nested under storefront/.
  turbopack: { root: path.join(__dirname) },
  outputFileTracingRoot: path.join(__dirname),

  async redirects() {
    return [
      // www → apex. The canonical origin is bethanyhouse.co.ke; www currently
      // serves the site as a duplicate host. 308 = permanent.
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.bethanyhouse.co.ke" }],
        destination: "https://bethanyhouse.co.ke/:path*",
        permanent: true,
      },

      // Legacy-site URLs still in Google's index hard-404 today, discarding
      // rankings the old site earned. Forward them to their nearest live page.
      //
      // Known legacy category slugs map to the real department pages.
      // Unknown categories return 404.
      {
        source: "/category/clergy-vestments-fofem6",
        destination: "/category/clergy-vestments",
        permanent: true,
      },

      { source: "/category/wines-g2btz0", destination: "/category/communion-elements", permanent: true },
      { source: "/category/bibles-fpsdxd", destination: "/category/bibles-devotionals", permanent: true },
      { source: "/category/gifts-accessories-mf3av8", destination: "/category/church-gifts", permanent: true },
      { source: "/category/children-bible-xo4oio", destination: "/category/bibles-devotionals", permanent: true },
      { source: "/category/bread-and-hosts-4ghitl", destination: "/category/communion-elements", permanent: true },
      { source: "/category/books-gifts-vwini8", destination: "/category/bibles-devotionals", permanent: true },
      { source: "/category/wafers-hhxfe2", destination: "/category/communion-elements", permanent: true },
      { source: "/category/clergy-accessories-ug0tfr", destination: "/category/clergy-vestments", permanent: true },
      { source: "/category/communion-items-o2zok9", destination: "/category/communion-elements", permanent: true },
      { source: "/category/gowns-akq27w", destination: "/category/clergy-vestments", permanent: true },
      { source: "/category/trays-sd1nl3", destination: "/category/communion-elements", permanent: true },
      { source: "/category/ring-dask2l", destination: "/guides/covenant-rings", permanent: true },
      { source: "/category/shirts-phv4up", destination: "/category/clergy-vestments", permanent: true },
      { source: "/category/silver-communion-wares-mtplqd", destination: "/category/communion-elements", permanent: true },
      { source: "/category/silver-cup-holders-vs04wr", destination: "/category/communion-elements", permanent: true },
      { source: "/category/gold-communion-wares-lelt5r", destination: "/category/communion-elements", permanent: true },
      { source: "/category/tallit-a8xrya", destination: "/category/clergy-vestments", permanent: true },
      { source: "/category/pectoral-cross-ownwdj", destination: "/category/clergy-vestments", permanent: true },
      { source: "/category/re-usable-plastic-cups-5jpqc6", destination: "/category/communion-elements", permanent: true },
      { source: "/return-policy", destination: "/policies/returns", permanent: true },

      // Legacy listing page still in Google's index (was 404ing away its equity).
      { source: "/new-arrivals", destination: "/shop", permanent: true },

      // Old-site static pages (Search Console 404 report, 2026-08-23) →
      // their new-site equivalents.
      { source: "/about-us", destination: "/about", permanent: true },
      { source: "/contact-us", destination: "/contact", permanent: true },
      { source: "/faqs", destination: "/faq", permanent: true },
      { source: "/how-to-shop", destination: "/faq", permanent: true },
      { source: "/privacy-policy", destination: "/policies/privacy", permanent: true },
      { source: "/terms-and-conditions", destination: "/policies/terms", permanent: true },
      { source: "/special-offers", destination: "/shop", permanent: true },
      { source: "/featured", destination: "/shop", permanent: true },
      { source: "/home", destination: "/", permanent: true },
      { source: "/index.html", destination: "/", permanent: true },
      { source: "/shops", destination: "/shop", permanent: true },
      { source: "/shop.I", destination: "/shop", permanent: true },
      { source: "/account/track", destination: "/orders", permanent: true },
      // Old-site brand landing pages only. The pattern must not swallow the
      // storefront's own /brand/*.png|svg assets — it did, and 308'd the nav
      // logo and Neema's mark to /shop on every page.
      { source: "/brand/:slug([^.]+)", destination: "/shop", permanent: true },
      // Natural guess-URL (people type it; /categories/ covered via slash strip).
      { source: "/categories", destination: "/shop", permanent: true },
      // Short shareable URLs for the covenant rings guide (WhatsApp, print,
      // and a net for covenant-family type-ins).
      { source: "/covenant-rings", destination: "/guides/covenant-rings", permanent: true },
      { source: "/covenant", destination: "/guides/covenant-rings", permanent: true },

    ];
  },
};

export default nextConfig;

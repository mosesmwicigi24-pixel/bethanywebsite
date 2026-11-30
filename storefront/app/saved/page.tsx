import type { Metadata } from "next";
import Crumbs from "@/components/Crumbs";
import SavedClient from "@/components/SavedClient";

// A personal list kept in the visitor's own browser: nothing for a search
// engine to index.
export const metadata: Metadata = {
  title: "Saved items",
  robots: { index: false, follow: true },
  alternates: { canonical: "/saved" },
};

/** The products this browser has hearted. */
export default function SavedPage() {
  return (
    <main className="wrap saved-page">
      <Crumbs items={[{ label: "Home", href: "/" }, { label: "Saved items" }]} />
      <h1 className="serif cart-title">Saved items.</h1>
      <SavedClient />
    </main>
  );
}

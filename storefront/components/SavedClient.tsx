"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { ProductCard } from "./cards";
import { useCatalog } from "@/lib/catalogClient";
import { useWishlist } from "@/lib/wishlist";

/** True once the browser has taken over — the saved list lives in
    localStorage, so the server can only ever render "nothing saved". */
const mounted = { sub: () => () => {}, client: () => true, server: () => false };

/** /saved — the products this browser has hearted, newest first. */
export default function SavedClient() {
  const { slugs } = useWishlist();
  const { bySlug } = useCatalog();
  const ready = useSyncExternalStore(mounted.sub, mounted.client, mounted.server);

  // A saved slug the catalogue no longer has (unpublished, renamed) is skipped.
  const products = [...slugs].reverse().map((s) => bySlug(s)).filter((p) => p !== undefined);

  if (!ready) return <div className="saved-empty" aria-busy="true" />;

  if (products.length === 0) {
    return (
      <div className="saved-empty">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z" /></svg>
        <p>Nothing saved yet. Tap the heart on any product and it will wait for you here.</p>
        <Link className="pill pill-solid" href="/shop">Browse the shop</Link>
      </div>
    );
  }

  return (
    <>
      <p className="saved-count">{products.length} saved {products.length === 1 ? "item" : "items"} · kept on this device</p>
      <div className="grid-products">
        {products.map((p) => <ProductCard key={p.slug} p={p} />)}
      </div>
    </>
  );
}

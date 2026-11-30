"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

/* ============================================================
   Saved items — the heart on a product.

   One list for the whole site: the product cards, the product page's Save
   button, the clips feed and the home reel's "Like" all read and write it,
   and /saved shows it. It is a list of product slugs in this browser's
   localStorage — no account, nothing sent anywhere — read as an external
   store so the server render (nothing saved) and the first client paint
   agree.
   ============================================================ */

const KEY = "bh-wish-v1";
const EVENT = "bh:wish";

const store = {
  sub: (cb: () => void) => {
    window.addEventListener("storage", cb); // another tab
    window.addEventListener(EVENT, cb);     // this tab
    return () => { window.removeEventListener("storage", cb); window.removeEventListener(EVENT, cb); };
  },
  get: () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } },
  set: (slugs: string[]) => {
    try { localStorage.setItem(KEY, JSON.stringify(slugs)); } catch { /* storage blocked */ }
    window.dispatchEvent(new Event(EVENT));
  },
};

const parse = (raw: string): string[] => {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
};

export interface Wishlist {
  /** saved slugs, oldest first */
  slugs: string[];
  has: (slug: string) => boolean;
  /** flip a slug, or force it on/off */
  toggle: (slug: string, force?: boolean) => void;
}

export function useWishlist(): Wishlist {
  const raw = useSyncExternalStore(store.sub, store.get, () => "");
  const slugs = useMemo(() => parse(raw), [raw]);
  const has = useCallback((slug: string) => slugs.includes(slug), [slugs]);
  const toggle = useCallback((slug: string, force?: boolean) => {
    // Read the latest list, not the render's: two quick taps must not race.
    const now = parse(store.get());
    const on = force ?? !now.includes(slug);
    if (on === now.includes(slug)) return;
    store.set(on ? [...now, slug] : now.filter((s) => s !== slug));
  }, []);
  return { slugs, has, toggle };
}

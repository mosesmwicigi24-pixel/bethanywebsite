"use client";

import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useCatalog } from "./catalogClient";
import { cartToken, postInterest, neemaSession } from "./interest";
import { track } from "./analytics";
import { externalId, needsVariantSelection, type CurrencyPrices } from "./products";
import { cartPrices } from "./cartPricing";
import { CART_STORAGE_KEY, CART_GENERATION_KEY, cartGeneration, readCart, mutateStoredCart } from "./checkoutGuard";

export interface CartItem {
  /** unique line key — producible items with measurements get their own line */
  key: string;
  slug: string;
  qty: number;
  /** hub: production order measurements captured from the customer */
  measurements?: Record<string, string>;
  /** ready-made standard size (stocked line, no production) */
  size?: string;
}

interface CartCtx {
  items: CartItem[];
  count: number;
  subtotal: number;      // KES
  subtotalUsd: number;   // USD
  totals: CurrencyPrices;
  open: boolean;
  hydrated: boolean;
  /** cross-channel interest token (BH-XXXX) for this browser's cart */
  token: string;
  generation: string;
  add: (slug: string, qty?: number, measurements?: Record<string, string>, size?: string) => void;
  setQty: (key: string, qty: number) => void;
  remove: (key: string) => void;
  clear: () => void;
  setOpen: (o: boolean) => void;
}

const Ctx = createContext<CartCtx | null>(null);

export function useCart(): CartCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCart must be used inside <CartProvider>");
  return c;
}

const KEY = CART_STORAGE_KEY;

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [open, setOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [token, setToken] = useState("");
  const [generation, setGeneration] = useState("");
  const itemsRef = useRef<CartItem[]>([]);
  const mutationQueue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    try {
      const currentGeneration = cartGeneration(localStorage);
      setGeneration(currentGeneration);
      const savedCart = readCart(localStorage, currentGeneration);
      if (savedCart) { itemsRef.current = savedCart as CartItem[]; setItems(itemsRef.current); }
    } catch { /* corrupted storage — start fresh */ }
    setToken(cartToken());
    setHydrated(true);
  }, []);

  const { bySlug } = useCatalog();

  const mutate = useCallback((update: (items: CartItem[]) => CartItem[], onSuccess?: () => void) => {
    if (!hydrated || !generation || !navigator.locks) {
      window.alert("We cannot safely update this cart in this browser. Please contact us for help.");
      return;
    }
    mutationQueue.current = mutationQueue.current.then(async () => {
      const result = await mutateStoredCart(localStorage, navigator.locks, generation, itemsRef.current, update);
      if (result.status === "updated") { itemsRef.current = result.items; setItems(result.items); onSuccess?.(); return; }
      if (result.status === "stale") {
        window.alert("Your cart changed in another tab. This page will refresh so you can try again.");
        window.location.reload();
      } else {
        window.alert("Checkout is in progress or needs confirmation. Please wait or contact us before changing the cart.");
      }
    }).catch(() => window.alert("We could not safely save your cart. Please contact us for help."));
  }, [generation, hydrated]);

  const add = useCallback((slug: string, qty = 1, measurements?: Record<string, string>, size?: string) => {
    const p = bySlug(slug);
    if (!p) return;
    if (needsVariantSelection(p)) {
      window.location.assign(`/product/${encodeURIComponent(p.slug)}#look`);
      return;
    }
    mutate((prev) => {
      if (measurements && Object.keys(measurements).length > 0) {
        return [...prev, { key: `${slug}#${prev.length}-${Math.random().toString(36).slice(2, 7)}`, slug, qty, measurements }];
      }
      const key = size ? `${slug}@${size}` : slug;
      const found = prev.find((i) => i.key === key);
      return found
        ? prev.map((i) => (i === found ? { ...i, qty: i.qty + qty } : i))
        : [...prev, { key, slug, qty, size }];
    }, () => {
      track("add_to_cart", {
        currency: "KES", value: p.price * qty,
        items: [{ item_id: externalId(slug), item_name: p.name, price: p.price, quantity: qty, item_variant: size }],
      });
      setOpen(true);
    });
  }, [bySlug, mutate]);

  const setQty = useCallback((key: string, qty: number) => {
    mutate((prev) => qty <= 0 ? prev.filter((i) => i.key !== key) : prev.map((i) => i.key === key ? { ...i, qty } : i));
  }, [mutate]);

  const remove = useCallback((key: string) => {
    mutate((prev) => prev.filter((i) => i.key !== key));
  }, [mutate]);

  const clear = useCallback(() => {
    // Clear durable cart before a checkout releases its duplicate-order guard.
    localStorage.removeItem(KEY);
    const nextGeneration = crypto.randomUUID();
    localStorage.setItem(CART_GENERATION_KEY, nextGeneration);
    setGeneration(nextGeneration);
    itemsRef.current = [];
    setItems([]);
  }, []);
  const { count, subtotal, subtotalUsd, totals } = useMemo(() => {
    const count = items.reduce((sum, item) => sum + item.qty, 0);
    const totals = cartPrices(items, bySlug);
    return { count, totals, subtotal: totals.KES ?? 0, subtotalUsd: totals.USD ?? 0 };
  }, [items, bySlug]);

  // Mirror the cart to the Hub interest ledger (server-side, via /api/cart),
  // debounced so a burst of edits sends one write. Keyed by the cross-channel
  // token so WhatsApp/Messenger can resume the same cart. Best-effort — a
  // failure just means this beat isn't mirrored; the cart still works locally.
  useEffect(() => {
    if (!hydrated || !token || items.length === 0) return;
    const id = setTimeout(() => {
      postInterest({
        token,
        sessionId: neemaSession(),
        items: items.map((i) => ({ slug: i.slug, quantity: i.qty, measurements: i.measurements, size: i.size })),
        subtotal,
        currency: "KES",
        sourcePath: typeof location !== "undefined" ? location.pathname : undefined,
      });
    }, 1200);
    return () => clearTimeout(id);
  }, [items, hydrated, token, subtotal]);

  return (
    <Ctx.Provider value={{ items, count, subtotal, subtotalUsd, totals, open, hydrated, token, generation, add, setQty, remove, clear, setOpen }}>
      {children}
    </Ctx.Provider>
  );
}

/** Free Nairobi CBD delivery threshold (KES). */
export const FREE_DELIVERY_AT = 10000;
export const DELIVERY_FEE = 300;

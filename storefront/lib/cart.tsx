"use client";

import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useCatalog } from "./catalogClient";
import { cartToken, rotateCartToken, saveInterestForHandoff, neemaSession } from "./interest";
import { track } from "./analytics";
import { externalId, needsVariantSelection, type CurrencyPrices, type MeasurementProfile } from "./products";
import { cartPrices } from "./cartPricing";
import { cartGeneration, readCart, mutateStoredCart, coordinateCart } from "./checkoutGuard";

export interface CartItem {
  /** unique line key — producible items with measurements get their own line */
  key: string;
  slug: string;
  qty: number;
  /** hub: production order measurements captured from the customer */
  measurements?: Record<string, string>;
  measurement_profile?: MeasurementProfile;
  measurement_profile_version?: string;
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
  add: (slug: string, qty?: number, measurements?: Record<string, string>, size?: string, profile?: { name: MeasurementProfile; version: string }) => void;
  setQty: (key: string, qty: number) => void;
  remove: (key: string) => void;
  clear: (nextGeneration: string) => void;
  setOpen: (o: boolean) => void;
  saveForHandoff: () => Promise<string | null>;
}

const Ctx = createContext<CartCtx | null>(null);

export function useCart(): CartCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCart must be used inside <CartProvider>");
  return c;
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [open, setOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [token, setToken] = useState("");
  const [generation, setGeneration] = useState("");
  const itemsRef = useRef<CartItem[]>([]);
  const mutationQueue = useRef<Promise<void>>(Promise.resolve());
  const interestQueue = useRef<Promise<string | null>>(Promise.resolve(null));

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
    if (!hydrated || !generation) {
      window.alert("We cannot safely update this cart in this browser. Please contact us for help.");
      return;
    }
    mutationQueue.current = mutationQueue.current.then(async () => {
      const result = await mutateStoredCart(localStorage, coordinateCart, generation, itemsRef.current, update);
      if (result.status === "updated") { itemsRef.current = result.items; setItems(result.items); onSuccess?.(); return; }
      if (result.status === "stale") {
        window.alert("Your cart changed in another tab. This page will refresh so you can try again.");
        window.location.reload();
      } else {
        window.alert("Checkout is in progress or needs confirmation. Please wait or contact us before changing the cart.");
      }
    }).catch(() => window.alert("We could not safely save your cart. Please contact us for help."));
  }, [generation, hydrated]);

  const add = useCallback((slug: string, qty = 1, measurements?: Record<string, string>, size?: string, profile?: { name: MeasurementProfile; version: string }) => {
    const p = bySlug(slug);
    if (!p) return;
    if (needsVariantSelection(p)) {
      window.location.assign(`/product/${encodeURIComponent(p.slug)}#look`);
      return;
    }
    mutate((prev) => {
      if (profile || (measurements && Object.keys(measurements).length > 0)) {
        return [...prev, { key: `${slug}#${prev.length}-${Math.random().toString(36).slice(2, 7)}`, slug, qty, measurements: measurements ?? {}, measurement_profile: profile?.name, measurement_profile_version: profile?.version }];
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

  const clear = useCallback((nextGeneration: string) => {
    // Checkout already cleared durable state inside the IDB-coordinated
    // transaction; update React only after it commits.
    setGeneration(nextGeneration);
    setToken(rotateCartToken());
    itemsRef.current = [];
    setItems([]);
  }, []);
  const { count, subtotal, subtotalUsd, totals } = useMemo(() => {
    const count = items.reduce((sum, item) => sum + item.qty, 0);
    const totals = cartPrices(items, bySlug);
    return { count, totals, subtotal: totals.KES ?? 0, subtotalUsd: totals.USD ?? 0 };
  }, [items, bySlug]);

  const saveForHandoff = useCallback(() => {
    const save = interestQueue.current.then(async () => {
      await mutationQueue.current;
      if (!hydrated || !token || !items.length) return null;
      const snapshot = JSON.stringify(items);
      const current = () => items === itemsRef.current
        && cartGeneration(localStorage) === generation && cartToken() === token
        && JSON.stringify(readCart(localStorage, generation)) === snapshot;
      if (!current()) return null;

      const savedToken = await saveInterestForHandoff({
        token,
        sessionId: neemaSession(),
        items: items.map((i) => ({ slug: i.slug, quantity: i.qty, measurements: i.measurements, size: i.size })),
        subtotal,
        currency: "KES",
        sourcePath: window.location.pathname,
      });
      return savedToken && current() ? savedToken : null;
    });
    // Complete any earlier mirror before writing this snapshot for the handoff.
    interestQueue.current = save.catch(() => null);
    return interestQueue.current;
  }, [generation, hydrated, items, subtotal, token]);

  useEffect(() => {
    if (!hydrated || !token || items.length === 0) return;
    const timer = setTimeout(() => { void saveForHandoff(); }, 1200);
    return () => clearTimeout(timer);
  }, [hydrated, items, saveForHandoff, token]);

  return (
    <Ctx.Provider value={{ items, count, subtotal, subtotalUsd, totals, open, hydrated, token, generation, add, setQty, remove, clear, setOpen, saveForHandoff }}>
      {children}
    </Ctx.Provider>
  );
}

/** Free Nairobi CBD delivery threshold (KES). */
export const FREE_DELIVERY_AT = 10000;
export const DELIVERY_FEE = 300;

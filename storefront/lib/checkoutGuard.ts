/** All new clients coordinate cart writes using one IndexedDB transaction. */
export const PENDING_CHECKOUT_KEY = "bh-checkout-pending";
export const CART_STORAGE_KEY = "bh-cart-v2";
export const CART_GENERATION_KEY = "bh-cart-generation";
export const INITIAL_CART_GENERATION = "initial";
export type ClaimResult = "claimed" | "pending" | "stale";
export function cartGeneration(store: Storage): string {
  return store.getItem(CART_GENERATION_KEY) ?? INITIAL_CART_GENERATION;
}
export function writeCartIfCurrent(store: Storage, generation: string, items: unknown): boolean {
  if (cartGeneration(store) !== generation) return false;
  store.setItem(CART_STORAGE_KEY, JSON.stringify({ generation, items }));
  return true;
}
export function readCart(store: Storage, generation: string): unknown[] | null {
  const raw = store.getItem(CART_STORAGE_KEY);
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  // Previous releases stored a plain array; migrate on first normal write.
  if (Array.isArray(parsed)) return generation === INITIAL_CART_GENERATION ? parsed : null;
  if (!parsed || typeof parsed !== "object") return null;
  const saved = parsed as { generation?: unknown; items?: unknown };
  return saved.generation === generation && Array.isArray(saved.items) ? saved.items : null;
}
export function claimCheckout(store: Storage, generation: string, items: unknown, requestId: string): ClaimResult {
  if (cartGeneration(store) !== generation || JSON.stringify(readCart(store, generation)) !== JSON.stringify(items)) return "stale";
  if (store.getItem(PENDING_CHECKOUT_KEY)) return "pending";
  store.setItem(PENDING_CHECKOUT_KEY, requestId);
  return "claimed";
}
export function clearCheckoutClaim(store: Storage, requestId?: string): void {
  if (requestId && store.getItem(PENDING_CHECKOUT_KEY) !== requestId) throw new Error("Checkout claim changed");
  store.removeItem(PENDING_CHECKOUT_KEY);
}

export interface CartGuard {
  pending: string | null;
  setPending: (requestId: string | null) => void;
}

export function claimCoordinatedCheckout(store: Storage, guard: CartGuard, generation: string, items: unknown, requestId: string): ClaimResult {
  if (guard.pending) return "pending";
  const claim = claimCheckout(store, generation, items, requestId);
  if (claim === "claimed") guard.setPending(requestId);
  return claim;
}

export function clearCoordinatedCheckoutClaim(store: Storage, guard: CartGuard, requestId: string): void {
  if (guard.pending !== requestId || store.getItem(PENDING_CHECKOUT_KEY) !== requestId) throw new Error("Checkout claim changed");
  // If the IDB write fails, the old IDB marker still fences the cart even
  // after localStorage was cleared. Never clear an unrelated attempt.
  clearCheckoutClaim(store, requestId);
  guard.setPending(null);
}

/**
 * A readwrite transaction locks this object store across same-origin tabs.
 * The callback must be synchronous: never hold this transaction over network
 * requests. A durable pending marker fences mutations while checkout runs.
 */
export async function coordinateCart<T>(action: (guard: CartGuard) => T): Promise<T> {
  if (typeof indexedDB === "undefined") throw new Error("IndexedDB unavailable");
  return new Promise<T>((resolve, reject) => {
    let result: T;
    let cancelled = false;
    let actionError: unknown;
    let activeTx: IDBTransaction | null = null;
    let activeDb: IDBDatabase | null = null;
    const timer = setTimeout(() => fail(new Error("Cart coordination timed out")), 15000);
    function fail(error: unknown): void {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(timer);
      try { activeTx?.abort(); } catch { /* already completed */ }
      activeDb?.close();
      reject(error);
    }
    let open: IDBOpenDBRequest;
    try { open = indexedDB.open("bethany-cart-coordination", 1); }
    catch (error) { fail(error); return; }
    open.onupgradeneeded = () => { if (cancelled) open.transaction?.abort(); else open.result.createObjectStore("mutex"); };
    open.onerror = () => fail(open.error ?? new Error("Cannot open cart coordination"));
    open.onblocked = () => fail(new Error("Cart coordination blocked"));
    open.onsuccess = () => {
      const db = open.result;
      if (cancelled) { db.close(); return; }
      activeDb = db;
      db.onversionchange = () => db.close();
      try {
        const tx = db.transaction("mutex", "readwrite", { durability: "strict" });
        activeTx = tx;
        const store = tx.objectStore("mutex");
        const request = store.get("cart");
        request.onsuccess = () => {
          if (cancelled) { try { tx.abort(); } catch { /* already aborted */ } return; }
          try {
            const pending: unknown = request.result?.pending ?? null;
            if (pending !== null && (typeof pending !== "string" || !pending)) throw new Error("Invalid checkout coordination state");
            const guard: CartGuard = { pending, setPending: (requestId) => { store.put({ pending: requestId }, "cart"); guard.pending = requestId; } };
            result = action(guard);
            if (result && typeof (result as { then?: unknown }).then === "function") throw new Error("Cart transaction callback must be synchronous");
          } catch (error) { actionError = error; tx.abort(); }
        };
        tx.oncomplete = () => { if (cancelled) { db.close(); return; } cancelled = true; clearTimeout(timer); db.close(); resolve(result); };
        tx.onabort = () => fail(actionError ?? tx.error ?? new Error("Cart transaction aborted"));
        tx.onerror = () => { /* onabort reports transaction failure */ };
      } catch (error) { fail(error); }
    };
  });
}

/** Serialize cart mutations with the durable checkout claim across tabs. */
export async function mutateStoredCart<T>(
  store: Storage,
  coordinate: <R>(action: (guard: CartGuard) => R) => Promise<R>,
  generation: string,
  expected: T[],
  update: (items: T[]) => T[],
): Promise<{ status: "updated"; items: T[] } | { status: "pending" | "stale" }> {
  return coordinate((guard) => {
    if (guard.pending || store.getItem(PENDING_CHECKOUT_KEY)) return { status: "pending" as const };
    if (cartGeneration(store) !== generation) return { status: "stale" as const };
    const current = (readCart(store, generation) ?? []) as T[];
    if (JSON.stringify(current) !== JSON.stringify(expected)) return { status: "stale" as const };
    const next = update(current);
    if (!writeCartIfCurrent(store, generation, next)) return { status: "stale" as const };
    return { status: "updated" as const, items: next };
  });
}

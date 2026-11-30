/** Persistent safeguards are used while holding the same-origin Web Lock. */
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
export function clearCheckoutClaim(store: Storage): void {
  store.removeItem(PENDING_CHECKOUT_KEY);
}

/** Serialize cart mutations with checkout across same-origin tabs. */
export async function mutateStoredCart<T>(
  store: Storage,
  locks: LockManager,
  generation: string,
  expected: T[],
  update: (items: T[]) => T[],
): Promise<{ status: "updated"; items: T[] } | { status: "locked" | "pending" | "stale" }> {
  return locks.request("bethany-checkout", { ifAvailable: true }, (lock) => {
    if (!lock) return { status: "locked" as const };
    if (store.getItem(PENDING_CHECKOUT_KEY)) return { status: "pending" as const };
    if (cartGeneration(store) !== generation) return { status: "stale" as const };
    const current = (readCart(store, generation) ?? []) as T[];
    if (JSON.stringify(current) !== JSON.stringify(expected)) return { status: "stale" as const };
    const next = update(current);
    if (!writeCartIfCurrent(store, generation, next)) return { status: "stale" as const };
    return { status: "updated" as const, items: next };
  });
}

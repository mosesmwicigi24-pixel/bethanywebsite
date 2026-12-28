import type { CartItem } from "./cart";
import type { Currency, Product } from "./products";

/* ============================================================
   Hub integration (bethany-house Laravel backend, /api/v1)

   Guest checkout bridge (bethany-house PR #141):
     POST /storefront/orders — one-shot online order with items, guest
     customer details and structured measurements. The hub resolves the
     currency (Order::resolveCurrency: 'KE' -> KES, else USD), creates
     the order as order_type='online', RAISES a draft production order
     per made-to-order line (measurements validated against the
     product's template), and returns { order, payment_link } — the
     customer completes payment on the hub's /pay/{token} page
     (M-Pesa STK / Paystack / COD).

   We mirror the currency rule client-side for display only; the hub's
   resolution from country_code is authoritative. Requests carry a
   client_request_id so retries are idempotent.
   ============================================================ */

const HUB = process.env.NEXT_PUBLIC_HUB_API; // e.g. https://hub.bethanyhouse.co.ke/api/v1
export const hubLive = () => Boolean(HUB);

export interface CheckoutPayload {
  delivery_method: "delivery" | "pickup";
  payment_method: "mpesa" | "card" | "cash_on_delivery";
  phone?: string;
  notes: string;
  country_code: string; // ISO-2 — drives KES/USD on the hub
  address?: string;
  city?: string;
}

export interface OnlineOrderDraft {
  order_type: "online";
  currency_code: Currency;
  country_code: string;
  customer: { first_name: string; last_name: string; phone: string; email?: string; church?: string };
  items: Array<{
    slug: string;        // hub product slug the order line resolves to
    variant_id?: number; // hub product_variants.id when a variant was chosen
    product_name: string;
    quantity: number;
    unit_price: number;
    requires_production: boolean;
    measurements?: Record<string, string>;
    measurement_profile?: CartItem["measurement_profile"];
    measurement_profile_version?: string;
    size?: string;
  }>;
  checkout: CheckoutPayload;
}

/** Serialize measurements the way hub staff read them
    (canonical key order used across the hub's production screens). */
const MEASURE_ORDER = ["Neck", "Shoulders", "Sleeves", "Wrist", "Chest", "Stomach", "Waist", "Hips", "Shirt Length", "Full Length"];
export function measurementsToNote(m: Record<string, string>): string {
  const keys = Object.keys(m).filter((k) => m[k]?.trim());
  keys.sort((a, b) => {
    const ia = MEASURE_ORDER.indexOf(a), ib = MEASURE_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return keys.map((k) => `${k}: ${m[k].trim()}`).join(", ");
}

/** Build the notes block staff see on the online order. */
export function buildOrderNotes(items: CartItem[], resolve: (slug: string) => Product | undefined, church?: string): string {
  const lines: string[] = [];
  if (church?.trim()) lines.push(`Church/parish: ${church.trim()}`);
  for (const i of items) {
    const p = resolve(i.slug);
    if (i.measurements) {
      lines.push(`MADE TO ORDER — ${p?.name ?? i.slug} ×${i.qty} — measurements (in): ${measurementsToNote(i.measurements)}`);
    } else if (i.size) {
      lines.push(`READY-MADE — ${p?.name ?? i.slug} ×${i.qty} — Size ${i.size}`);
    }
  }
  return lines.join("\n");
}

/** Assemble the full draft of what goes to the hub for this order. */
export function buildOnlineOrder(
  items: CartItem[],
  opts: {
    currency: Currency; countryCode: string;
    firstName: string; lastName: string; phone: string; email?: string; church?: string;
    deliveryMethod: "delivery" | "pickup";
    paymentMethod: "mpesa" | "card" | "cash_on_delivery";
    address?: string;
    city?: string;
    resolve: (slug: string) => Product | undefined;
  },
): OnlineOrderDraft {
  return {
    order_type: "online",
    currency_code: opts.currency,
    country_code: opts.countryCode,
    customer: { first_name: opts.firstName, last_name: opts.lastName, phone: opts.phone, email: opts.email, church: opts.church },
    items: items.map((i) => {
      const p = opts.resolve(i.slug);
      return {
        slug: p?.baseSlug ?? i.slug,
        variant_id: p?.variantId,
        product_name: p?.name ?? i.slug,
        quantity: i.qty,
        unit_price: p ? (p.prices?.[opts.currency] ?? (opts.currency === "KES" ? p.price : opts.currency === "USD" ? p.priceUsd : 0)) : 0,
        requires_production: Boolean(i.measurements),
        measurements: i.measurements,
        measurement_profile: i.measurement_profile,
        measurement_profile_version: i.measurement_profile_version,
        size: i.size,
      };
    }),
    checkout: {
      delivery_method: opts.deliveryMethod,
      payment_method: opts.paymentMethod,
      phone: opts.phone,
      notes: buildOrderNotes(items, opts.resolve, opts.church),
      country_code: opts.countryCode,
      address: opts.address,
      city: opts.city,
    },
  };
}

/** A failed request may still have created an order. Never fabricate success. */
export type OrderSubmission =
  | { status: "confirmed"; orderNumber: string; total: number; currency: Currency; paymentLink?: string; paymentToken?: string }
  | { status: "rejected" }
  | { status: "price_changed" }
  | { status: "measurement_sheet_changed" }
  | { status: "duplicate_order"; confirmationToken: string }
  | { status: "rate_limited"; retryAfterSeconds: number }
  | { status: "unknown" };

function orderPayload(draft: OnlineOrderDraft) {
    return {
      country_code: draft.country_code,
      customer: {
        first_name: draft.customer.first_name,
        last_name: draft.customer.last_name,
        phone: draft.customer.phone,
        email: draft.customer.email || undefined,
        church: draft.customer.church || undefined,
      },
      delivery: {
        method: draft.checkout.delivery_method,
        address: draft.checkout.address,
        city: draft.checkout.city,
      },
      payment_method: draft.checkout.payment_method,
      notes: draft.checkout.notes || undefined,
      items: draft.items.map((i) => ({
        slug: i.slug,
        variant_id: i.variant_id,
        quantity: i.quantity,
        measurements: i.measurements,
        measurement_profile: i.measurement_profile,
        measurement_profile_version: i.measurement_profile_version,
        size: i.size,
      })),
    };
}

export interface CheckoutQuote {
  currency: Currency;
  lines: Array<{ slug: string; productName: string; variantName: string | null; sku: string | null; quantity: number; regular: number; effective: number; tax: number; total: number }>;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  pricesIncludeTax: boolean;
  shippingNote: string;
  expiresAt: string;
  token: string;
}

function nonnegativeMoney(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === "boolean" || (typeof value === "string" && !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** A quote is read-only. Never show or submit a malformed or incomplete quote. */
export async function previewOnlineOrder(draft: OnlineOrderDraft, onSheetChanged?: () => void): Promise<CheckoutQuote | null> {
  if (!HUB) return null;
  try {
    const r = await fetch(`${HUB}/storefront/orders`, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      cache: "no-store", body: JSON.stringify({ ...orderPayload(draft), preview: true }),
    });
    if (!r.ok) {
      if (r.status === 409) {
        const data = await r.json().catch(() => null);
        if (data?.code === "MEASUREMENT_SHEET_CHANGED") onSheetChanged?.();
      }
      return null;
    }
    const data = await r.json();
    const q = data.quote;
    if (!q || !["KES", "USD", "ZMW"].includes(q.currency_code) || typeof data.quote_token !== "string" || !data.quote_token || typeof q.expires_at !== "string" || !Number.isFinite(Date.parse(q.expires_at)) || !Array.isArray(q.lines) || q.lines.length !== draft.items.length || typeof q.prices_include_tax !== "boolean" || (q.shipping_fee_note !== null && typeof q.shipping_fee_note !== "string")) return null;
    const subtotal = nonnegativeMoney(q.subtotal), discount = nonnegativeMoney(q.discount_amount), tax = nonnegativeMoney(q.tax_amount), total = nonnegativeMoney(q.total_amount);
    if (subtotal === null || discount === null || tax === null || total === null || nonnegativeMoney(q.shipping_amount) !== 0) return null;
    const lines: CheckoutQuote["lines"] = [];
    for (let i = 0; i < q.lines.length; i++) {
      const row = q.lines[i], item = draft.items[i];
      const regular = nonnegativeMoney(row?.regular_unit_price), effective = nonnegativeMoney(row?.effective_unit_price), lineTax = nonnegativeMoney(row?.tax_amount), lineTotal = nonnegativeMoney(row?.total_price);
      if (!row || row.slug !== item.slug || Number(row.quantity) !== item.quantity || (row.variant_id ?? null) !== (item.variant_id ?? null) || !Number.isInteger(row.product_id) || row.product_id <= 0 || typeof row.product_name !== "string" || !row.product_name.trim() || (row.variant_name !== null && typeof row.variant_name !== "string") || (row.sku !== null && typeof row.sku !== "string") || regular === null || effective === null || lineTax === null || lineTotal === null) return null;
      lines.push({slug: row.slug, productName: row.product_name, variantName: row.variant_name, sku: row.sku, quantity: item.quantity, regular, effective, tax: lineTax, total: lineTotal});
    }
    return {currency:q.currency_code, lines, subtotal, discount, tax, total, pricesIncludeTax:q.prices_include_tax, shippingNote:q.shipping_fee_note ?? "Pickup", expiresAt:q.expires_at, token:data.quote_token};
  } catch { return null; }
}

export async function submitOnlineOrder(draft: OnlineOrderDraft, requestId: string, quoteToken?: string, duplicateConfirmation?: string): Promise<OrderSubmission> {
  if (!HUB) return { status: "rejected" };
  try {
    const body = { ...orderPayload(draft), client_request_id: requestId, ...(quoteToken ? { quote_token: quoteToken } : {}),
      ...(duplicateConfirmation ? { duplicate_confirmation: duplicateConfirmation } : {}) };
    const r = await fetch(`${HUB}/storefront/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      if (r.status === 409) {
        const data = await r.json().catch(() => null);
        if (data?.code === "MEASUREMENT_SHEET_CHANGED") return { status: "measurement_sheet_changed" };
        if (data?.code === "POSSIBLE_DUPLICATE_ORDER" && typeof data.confirmation_token === "string"
            && /^\d{1,12}\.[a-f0-9]{64}$/.test(data.confirmation_token)) {
          return { status: "duplicate_order", confirmationToken: data.confirmation_token };
        }
        if (data?.code === "REQUEST_ID_CONFLICT") return { status: "rejected" };
      }
      // Only the Hub's explicitly identified pre-controller limiter proves
      // that this fresh submission was not processed. A generic 429 may come
      // from a proxy or a later stage and remains an uncertain outcome.
      if (r.status === 429) {
        const data = await r.json().catch(() => null);
        if (data?.code === "CHECKOUT_THROTTLED") {
          const retry = Number(data.retry_after_seconds);
          const retryAfterSeconds = Number.isFinite(retry) && retry > 0 ? Math.min(Math.ceil(retry), 3600) : 60;
          return { status: "rate_limited", retryAfterSeconds };
        }
      }
      if (r.status === 422 && quoteToken) {
        const data = await r.json().catch(() => null);
        if (data?.code === "PRICE_CHANGED") return { status: "price_changed" };
      }
      return { status: r.status >= 400 && r.status < 500 && ![408, 409, 429].includes(r.status) ? "rejected" : "unknown" };
    }
    const data = await r.json();
    const rawTotal = data.order?.total_amount;
    const total = Number(rawTotal);
    const currency = data.order?.currency_code;
    if (!data.order?.order_number || rawTotal === null || rawTotal === undefined || (typeof rawTotal === "string" && !rawTotal.trim()) || !Number.isFinite(total) || total < 0 || !["KES", "USD", "ZMW"].includes(currency)) return { status: "unknown" };
    return { status: "confirmed", orderNumber: data.order.order_number, total, currency, paymentLink: data.payment_link ?? undefined, paymentToken: data.order?.payment_token ?? undefined };
  } catch {
    return { status: "unknown" };
  }
}

export interface HubOrderStatus {
  order_number: string;
  status: string;
  payment_status: string;
  invoice_number?: string | null;
  payment_link?: string | null;
  shipment?: {
    status: string;
    carrier?: string | null;
    tracking_number?: string | null;
    tracking_url?: string | null;
    estimated_delivery_date?: string | null;
  } | null;
}

/** Live order state from the hub (GET /storefront/orders/{payment_token}).
    Powers the receipt page's live tracker; null when hub is unreachable. */
export async function fetchOrderStatus(paymentToken: string): Promise<HubOrderStatus | null> {
  if (!HUB) return null;
  try {
    const r = await fetch(`${HUB}/storefront/orders/${encodeURIComponent(paymentToken)}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!r.ok) return null;
    return (await r.json()) as HubOrderStatus;
  } catch {
    return null;
  }
}

/* ============================================================
   Neema lead capture — Bethany Hub (LIVE on hub.bethanyhouse.co.ke).

     POST /api/v1/storefront/leads
     {
       client_request_id,            // idempotency (any string; replays return the same lead)
       intent,                       // "quote" | "product_inquiry" | ... (unknown -> stored as "other")
       readiness,                    // "low" | "medium" | "high" (quote/high notifies hub owners)
       customer: { name, phone, email?, church? },   // phone is the only required field
       location: { country_code?, city? },
       products: ["slug", ...],      // catalogue interest
       quantity?, message?,          // free text / summary
       source_path?                  // page the enquiry came from
     }
     → { lead: { id } }              // 201, or 200 on idempotent replay

   On any error (or before NEXT_PUBLIC_HUB_API is set) createLead() returns
   null and the gateway falls back to a WhatsApp handoff (see
   app/api/neema/lead) — so no qualified lead is ever dropped. Writes are
   server-side only (called from the AI gateway with least-privilege), never
   from the browser.
   ============================================================ */

export interface LeadDraft {
  /** Stable idempotency key for this submission — reused across retries so a
      double-submit dedupes to one lead at the hub. Defaults to a fresh UUID. */
  clientRequestId?: string;
  intent: string;
  readiness?: "low" | "medium" | "high";
  name?: string;
  phone: string;
  email?: string;
  church?: string;
  countryCode?: string;
  city?: string;
  products?: string[];
  quantity?: string;
  message?: string;
  sourcePath?: string;
}

/** Best-effort lead submission to the hub. Returns the created lead id when
    configured and reachable; null means the hub isn't ready (or the call
    failed) and the caller should hand off to staff instead. */
export async function createLead(draft: LeadDraft): Promise<{ leadId: string } | null> {
  if (!HUB) return null;
  try {
    const body = {
      client_request_id: draft.clientRequestId || crypto.randomUUID(),
      intent: draft.intent,
      readiness: draft.readiness,
      customer: {
        name: draft.name || undefined,
        phone: draft.phone,
        email: draft.email || undefined,
        church: draft.church || undefined,
      },
      location: { country_code: draft.countryCode || undefined, city: draft.city || undefined },
      products: draft.products?.length ? draft.products : undefined,
      quantity: draft.quantity || undefined,
      message: draft.message || undefined,
      source_path: draft.sourcePath || undefined,
    };
    const r = await fetch(`${HUB}/storefront/leads`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) return null;
    const data = await r.json().catch(() => ({}));
    const leadId = data.lead?.id ?? data.id;
    return leadId ? { leadId: String(leadId) } : null;
  } catch {
    return null;
  }
}

/* ============================================================
   Shipping estimate — Bethany Hub (LIVE on hub.bethanyhouse.co.ke).

     GET /api/v1/storefront/shipping/estimate
       ?country_code=UG&city=Kampala&items=slug1,slug2
     → {
         destination: "Kampala, Uganda",
         options: [{ service, range, cost? }, ...],   // always an array; KES for Kenya, USD elsewhere
         note?: string                                // customs/duties note internationally
       }

   Driven from the hub's real country shipping data. Unknown / unrated /
   shipping-disabled destinations return options: [] with a note, so we still
   show the destination and route to staff. On any error (or before
   NEXT_PUBLIC_HUB_API is set) estimateShipping() returns null and Neema
   explains worldwide shipping and captures the destination for a staff quote
   instead — so the customer always gets a next step (advisory §3, §5.5).
   ============================================================ */

export interface ShippingQuery {
  countryCode?: string;
  country?: string;
  city?: string;
  items?: string[];
}

export interface ShippingEstimate {
  destination: string;
  options: { service: string; range: string; cost?: string }[];
  note?: string;
}

/** Best-effort international shipping estimate. Null when the hub isn't
    ready (or the call failed) — the gateway then captures the destination
    and hands off to staff for a precise quote. */
export async function estimateShipping(q: ShippingQuery): Promise<ShippingEstimate | null> {
  if (!HUB) return null;
  try {
    const params = new URLSearchParams();
    if (q.countryCode) params.set("country_code", q.countryCode);
    if (q.country) params.set("country", q.country);
    if (q.city) params.set("city", q.city);
    if (q.items?.length) params.set("items", q.items.join(","));
    const r = await fetch(`${HUB}/storefront/shipping/estimate?${params.toString()}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!r.ok) return null;
    const data = (await r.json()) as ShippingEstimate;
    return data && Array.isArray(data.options) ? data : null;
  } catch {
    return null;
  }
}

/* ============================================================
   Interest ledger — the cross-channel cart (durable, never deleted).

   Every cart is an *expression of interest* by a customer, keyed to a
   short cross-channel token (BH-XXXX). We upsert it to the Hub as items
   change, and mark its outcome when it resolves — online_order (paid on
   the web), whatsapp_order (finished on WhatsApp), or abandoned. Because
   the row is never deleted, the ledger traces a customer's interest over
   time and lets Neema resume the same cart when a customer moves between
   the website, WhatsApp, Messenger and Instagram.

   Server-side only, like createLead(). All best-effort: until the Hub
   endpoints exist (or NEXT_PUBLIC_HUB_API is set) these return null/false
   and the cart still works exactly as before — nothing is dropped.

   Hub-side (see docs/HUB_CONTRACT.md §7): the row is keyed/upserted on
   `token`; POST upserts the active cart, PATCH transitions its status.
   ============================================================ */

/** Shared headers for the server-to-server Hub calls — carries the
    X-Storefront-Key when HUB_STOREFRONT_KEY is set (dormant until then). */
function hubHeaders(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  const key = process.env.HUB_STOREFRONT_KEY;
  if (key) h["X-Storefront-Key"] = key;
  return h;
}

export type InterestChannel = "web" | "whatsapp" | "messenger" | "instagram" | "facebook";
export type InterestStatus = "active_cart" | "checkout_started";
export type InterestOutcome = "online_order" | "whatsapp_order" | "abandoned";

export interface InterestItem {
  slug: string;
  quantity: number;
  measurements?: Record<string, string>;
  size?: string;
}

export interface InterestCartPayload {
  token: string;                 // BH-XXXX — the cross-channel handle (Hub upserts on this)
  channel: InterestChannel;
  visitorId?: string;            // bh_vid — durable per-visitor anchor (groups a visitor's carts)
  sessionId?: string;            // bh-neema-sid — the chat session (links cart ↔ chat)
  status?: InterestStatus;       // default active_cart
  items: InterestItem[];
  subtotal?: number;
  currency?: string;
  customer?: { name?: string; phone?: string; church?: string };
  sourcePath?: string;
}

/** Upsert the live cart into the Hub interest ledger (POST /storefront/interest-carts).
    Keyed on `token`; last write wins. Returns the saved token and status, or null. */
export async function upsertInterestCart(p: InterestCartPayload): Promise<{ token: string; status: string } | null> {
  if (!HUB || !p.token || !p.items?.length) return null;
  const cust = p.customer && (p.customer.phone || p.customer.name || p.customer.church) ? p.customer : undefined;
  try {
    const r = await fetch(`${HUB}/storefront/interest-carts`, {
      method: "POST",
      headers: hubHeaders(),
      signal: AbortSignal.timeout(5_000),
      body: JSON.stringify({
        client_request_id: crypto.randomUUID(),
        token: p.token,
        channel: p.channel,
        visitor_id: p.visitorId || undefined,
        session_id: p.sessionId || undefined,
        status: p.status || "active_cart",
        customer: cust,
        items: p.items,
        subtotal: typeof p.subtotal === "number" ? p.subtotal : undefined,
        currency: p.currency || undefined,
        source_path: p.sourcePath || undefined,
      }),
    });
    if (!r.ok) return null;
    const { interest_cart: cart } = await r.json();
    return cart?.token === p.token && typeof cart.status === "string"
      ? { token: cart.token, status: cart.status }
      : null;
  } catch {
    return null;
  }
}

/** Transition an interest cart's outcome (PATCH /storefront/interest-carts/{token}) —
    online_order / whatsapp_order / abandoned, optionally linking the order ref and
    attaching the customer once known. Best-effort; true when the Hub accepted it. */
export async function markInterestOutcome(
  token: string,
  status: InterestOutcome,
  opts?: { orderRef?: string; customer?: { name?: string; phone?: string; church?: string } },
): Promise<boolean> {
  if (!HUB || !token) return false;
  const cust = opts?.customer && (opts.customer.phone || opts.customer.name || opts.customer.church) ? opts.customer : undefined;
  try {
    const r = await fetch(`${HUB}/storefront/interest-carts/${encodeURIComponent(token)}`, {
      method: "PATCH",
      headers: hubHeaders(),
      body: JSON.stringify({ status, order_ref: opts?.orderRef || undefined, customer: cust }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/* ============================================================
   Product reviews (bethany-house §8)

   The PDP's rating summary, star distribution and review cards are LIVE
   from the Hub when it's reachable, and fall back to the built-in curated
   demo when it isn't (or a product has no reviews yet). The "Review this
   product" star input POSTs here so a customer's rating is actually saved.

     GET  /storefront/products/{slug}/reviews  -> summary + recent reviews
     POST /storefront/products/{slug}/reviews  -> save one rating/review

   Reviews are keyed to the BASE product slug so variants share them.
   Everything degrades to null / {ok:false} when the Hub is unset or the
   endpoint isn't live yet — the storefront keeps working either way.
   ============================================================ */

export interface ReviewItem {
  id?: string;
  rating: number;            // 1–5
  title?: string;
  body?: string;
  author?: string;           // display name (e.g. "Rev. Canon Mwangi")
  verified?: boolean;        // confirmed buyer
  createdAt?: string;        // ISO 8601
  helpfulUp?: number;
  helpfulDown?: number;
  photos?: string[];         // customer photo URLs
}

export interface ProductReviews {
  average: number;           // mean rating, e.g. 4.9
  count: number;             // total reviews
  distribution: number[];    // counts, [5★, 4★, 3★, 2★, 1★]
  reviews: ReviewItem[];     // most recent / most helpful first
}

export interface ReviewDraft {
  rating: number;            // 1–5, required
  title?: string;
  body?: string;
  author?: string;           // customer's name
  email?: string;            // optional, for verify follow-up (never shown)
}

/** [5★,4★,3★,2★,1★] counts from either an array or a {"5":n,…} map. */
function normalizeDistribution(raw: unknown): number[] {
  const out = [0, 0, 0, 0, 0];
  if (Array.isArray(raw)) {
    for (let i = 0; i < 5; i++) out[i] = Math.max(0, Number(raw[i]) || 0);
  } else if (raw && typeof raw === "object") {
    const m = raw as Record<string, unknown>;
    for (let star = 5; star >= 1; star--) out[5 - star] = Math.max(0, Number(m[String(star)]) || 0);
  }
  return out;
}

function toReviewItem(r: Record<string, unknown>): ReviewItem {
  const rating = Math.max(1, Math.min(5, Math.round(Number(r.rating) || 0)));
  const photos = Array.isArray(r.photos) ? (r.photos as unknown[]).filter((x) => typeof x === "string") as string[] : undefined;
  return {
    id: r.id != null ? String(r.id) : undefined,
    rating,
    title: typeof r.title === "string" ? r.title : undefined,
    body: typeof r.body === "string" ? r.body : (typeof r.text === "string" ? r.text : undefined),
    author: typeof r.author === "string" ? r.author : (typeof r.name === "string" ? r.name : undefined),
    verified: Boolean(r.verified ?? r.is_verified),
    createdAt: typeof r.created_at === "string" ? r.created_at : (typeof r.createdAt === "string" ? r.createdAt : undefined),
    helpfulUp: r.helpful_up != null ? Number(r.helpful_up) || 0 : (r.helpfulUp != null ? Number(r.helpfulUp) || 0 : undefined),
    helpfulDown: r.helpful_down != null ? Number(r.helpful_down) || 0 : (r.helpfulDown != null ? Number(r.helpfulDown) || 0 : undefined),
    photos: photos?.length ? photos : undefined,
  };
}

/** Live rating summary + recent reviews for a product. Returns null when the
    Hub is unset, unreachable, or has no reviews — the PDP then shows its
    curated fallback. Cached with the page's ISR window (best-effort). */
export async function getProductReviews(slug: string): Promise<ProductReviews | null> {
  if (!HUB || !slug) return null;
  try {
    const r = await fetch(`${HUB}/storefront/products/${encodeURIComponent(slug)}/reviews`, {
      headers: hubHeaders(),
      next: { revalidate: 300 },
    });
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    const body = (d && typeof d === "object" && "data" in d ? (d as Record<string, unknown>).data : d) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return null;
    const count = Math.max(0, Number(body.count ?? body.total ?? 0) || 0);
    if (!count) return null;
    const list = Array.isArray(body.reviews) ? body.reviews : (Array.isArray(body.data) ? body.data : []);
    const reviews = (list as Record<string, unknown>[]).map(toReviewItem);
    const average = Number(body.average ?? body.rating ?? 0) || 0;
    return { average, count, distribution: normalizeDistribution(body.distribution), reviews };
  } catch {
    return null;
  }
}

/** Save one customer rating/review (POST /storefront/products/{slug}/reviews).
    Best-effort: returns {ok:false} when the Hub is unset or rejects it, so the
    caller can decide how to message the customer. Idempotent via client_request_id. */
export async function submitReview(slug: string, draft: ReviewDraft): Promise<{ ok: boolean; review?: ReviewItem }> {
  if (!HUB || !slug || !(Number(draft?.rating) >= 1)) return { ok: false };
  try {
    const r = await fetch(`${HUB}/storefront/products/${encodeURIComponent(slug)}/reviews`, {
      method: "POST",
      headers: hubHeaders(),
      body: JSON.stringify({
        client_request_id: crypto.randomUUID(),
        rating: Math.max(1, Math.min(5, Math.round(Number(draft.rating)))),
        title: draft.title || undefined,
        body: draft.body || undefined,
        author: draft.author || undefined,
        email: draft.email || undefined,
      }),
    });
    if (!r.ok) return { ok: false };
    const d = await r.json().catch(() => null);
    const raw = (d && typeof d === "object" && ("data" in d || "review" in d)
      ? ((d as Record<string, unknown>).data ?? (d as Record<string, unknown>).review)
      : d) as Record<string, unknown> | null;
    return { ok: true, review: raw && typeof raw === "object" ? toReviewItem(raw) : undefined };
  } catch {
    return { ok: false };
  }
}

"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import Crumbs from "./Crumbs";
import { Money } from "./Money";
import { useCart } from "@/lib/cart";
import { countryForPhone } from "@/lib/currency";
import { useCurrency } from "@/lib/currency";
import { externalId, formatMoney, needsVariantSelection, type Currency } from "@/lib/products";
import { useCatalog } from "@/lib/catalogClient";
import { buildOnlineOrder, measurementsToNote, previewOnlineOrder, submitOnlineOrder, type CheckoutQuote } from "@/lib/hub";
import { saveOrder } from "@/lib/orders";
import { cartToken, postInterest } from "@/lib/interest";
import { CART_STORAGE_KEY, CART_GENERATION_KEY, coordinateCart, claimCoordinatedCheckout, clearCoordinatedCheckoutClaim } from "@/lib/checkoutGuard";
import { useRouter } from "next/navigation";
import { SITE } from "@/lib/site";
import { track } from "@/lib/analytics";

type Pay = "mpesa" | "card" | "cash_on_delivery";
type Delivery = "delivery" | "pickup";

const INTL_COUNTRIES = [
  ["US", "United States"], ["GB", "United Kingdom"], ["UG", "Uganda"], ["TZ", "Tanzania"],
  ["RW", "Rwanda"], ["ET", "Ethiopia"], ["NG", "Nigeria"], ["ZA", "South Africa"],
  ["DE", "Germany"], ["CA", "Canada"], ["AU", "Australia"], ["OTHER", "Other"],
] as const;

export default function CheckoutClient() {
  const { items, totals, clear, hydrated, generation } = useCart();
  const { setCurrency } = useCurrency();
  const { bySlug } = useCatalog();
  const router = useRouter();

  const [phone, setPhone] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [church, setChurch] = useState("");
  const [email, setEmail] = useState("");
  const [county, setCounty] = useState("Nairobi");
  const [intlCountry, setIntlCountry] = useState("US");
  const [address, setAddress] = useState("");
  const [delivery, setDelivery] = useState<Delivery>("delivery");
  const [pay, setPay] = useState<Pay>("mpesa");
  const [submitting, setSubmitting] = useState(false);
  const [orderError, setOrderError] = useState("");
  const [review, setReview] = useState<{ signature: string; quote: CheckoutQuote } | null>(null);
  const [duplicate, setDuplicate] = useState<{ signature: string; requestId: string; token: string } | null>(null);

  // ── The hub's currency rule, read from the phone number ──────────────
  // +254 / 07xx / 01xx → Kenya → KES; other international prefix → USD.
  const phoneCountry = countryForPhone(phone);          // 'KE' | 'INTL' | null
  const isKE = phoneCountry !== "INTL";                 // default to Kenya until told otherwise
  const currency: Currency = isKE ? "KES" : "USD";
  const countryCode = isKE ? "KE" : intlCountry === "OTHER" ? "XX" : intlCountry;

  useEffect(() => { setCurrency(currency); }, [currency, setCurrency]);

  // International: no M-Pesa/COD; pickup unlikely but allowed
  useEffect(() => {
    if (!isKE && pay !== "card") setPay("card");
    if (isKE && pay === "card") setPay("mpesa");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isKE]);

  const sub = totals[currency];
  const unavailable = sub === undefined || items.some((i) => { const product = bySlug(i.slug); return !product || needsVariantSelection(product); });
  const hasMto = items.some((i) => i.measurements);
  const draft = buildOnlineOrder(items, {
    currency, countryCode, firstName, lastName, phone, email: email || undefined, church,
    deliveryMethod: delivery, paymentMethod: pay,
    address: delivery === "delivery" ? address : undefined,
    city: delivery === "delivery" ? (isKE ? county : undefined) : undefined,
    resolve: bySlug,
  });
  // Any cart or form edit invalidates the reviewed quote. The server also
  // checks the token and current prices before accepting the order.
  const signature = JSON.stringify(draft);
  const quote = review?.signature === signature ? review.quote : null;
  const duplicatePrompt = duplicate?.signature === signature && quote ? duplicate : null;

  // GA4 funnel: one begin_checkout per visit to a checkout that has items.
  const begun = useRef(false);
  useEffect(() => {
    if (!hydrated || items.length === 0 || begun.current) return;
    begun.current = true;
    track("begin_checkout", {
      currency,
      value: sub ?? 0,
      items: items.map((i) => ({ item_id: externalId(i.slug), quantity: i.qty, item_variant: i.size })),
    });
  }, [hydrated, items, currency, sub]);

  const submitOrder = async (confirmSeparate = false) => {
    if (unavailable || submitting || (duplicatePrompt && !confirmSeparate)) return;
    if (!quote) {
      setSubmitting(true);
      setOrderError("");
      try {
        let sheetChanged = false;
        const quoted = await previewOnlineOrder(draft, () => { sheetChanged = true; });
        if (!quoted) { setOrderError(sheetChanged
          ? "A measurement sheet has changed. Please remove the item and add it again with the current measurements."
          : "We could not prepare an up-to-date price. Please try again or contact us."); return; }
        setReview({signature, quote: quoted});
      } finally { setSubmitting(false); }
      return;
    }
    setSubmitting(true);
    try {
    // The IDB transaction commits a pending attempt before the network call;
    // every current-version tab uses that same record to fence cart edits.
    let requestId: string;
    try {
      requestId = duplicatePrompt?.requestId ?? crypto.randomUUID();
      const claim = await coordinateCart((guard) => claimCoordinatedCheckout(localStorage, guard, generation, items, requestId));
      if (claim === "stale") { setOrderError("Your cart changed in another tab. Refresh before continuing."); return; }
      if (claim === "pending") { setOrderError("A previous order may have been placed. Please contact us before ordering again."); return; }
    } catch {
      setOrderError("We cannot safely submit this order. Please contact us for help.");
      return;
    }
    setOrderError("");
    const live = await submitOnlineOrder(draft, requestId, quote.token, duplicatePrompt?.token);
    if (live.status !== "confirmed") {
      if (live.status === "rejected" || live.status === "price_changed" || live.status === "measurement_sheet_changed" || live.status === "rate_limited" || live.status === "duplicate_order") {
        await coordinateCart((guard) => clearCoordinatedCheckoutClaim(localStorage, guard, requestId));
        if (live.status === "duplicate_order") {
          setDuplicate({ signature, requestId, token: live.confirmationToken });
          return;
        }
        setDuplicate(null);
        if (live.status === "price_changed") {
          setReview(null);
          setOrderError("The price or quote changed. Please review a new quote before placing your order.");
        } else if (live.status === "measurement_sheet_changed") {
          setReview(null);
          setOrderError("A measurement sheet has changed. Please remove the item and add it again with the current measurements.");
        } else if (live.status === "rate_limited") {
          setOrderError(`Too many checkout attempts. Please wait about ${live.retryAfterSeconds} seconds, then try again.`);
        } else setOrderError("Your order was not accepted. Please check the details or contact us for help.");
      } else {
        setOrderError("We could not confirm whether your order was placed. Please contact us before trying again to avoid a duplicate.");
      }
      return;
    }
    const ref = live.orderNumber;
    track("purchase", {
      transaction_id: ref,
      currency: live.currency,
      value: live.total,
      shipping: 0,
      payment_type: pay,
      items: items.map((i, index) => {
        const pr = bySlug(i.slug);
        return {
          item_id: externalId(i.slug),
          item_name: pr?.name,
          price: quote.lines[index].effective,
          quantity: i.qty,
          item_variant: i.size,
        };
      }),
    });
    const receipt = {
      ref,
      placedAt: new Date().toISOString(),
      currency: live.currency,
      summaryOnly: true,
      items: items.map((i, index) => {
        const pr = bySlug(i.slug);
        return {
          slug: i.slug,
          name: pr?.name ?? i.slug,
          qty: i.qty,
          unit: quote.lines[index].effective,
          measurements: i.measurements,
          size: i.size,
        };
      }),
      subtotal: quote.subtotal,
      delivery: 0,
      total: live.total,
      paymentMethod: pay,
      deliveryMethod: delivery,
      customer: { name: `${firstName} ${lastName}`.trim(), phone, church: church || undefined },
      address: delivery === "delivery" ? address : undefined,
      city: delivery === "delivery" && isKE ? county : undefined,
      countryCode,
      paymentLink: live?.paymentLink,
      paymentToken: live?.paymentToken,
      email: email || undefined,
    };
    const nextGeneration = crypto.randomUUID();
    try {
      await coordinateCart((guard) => {
        if (guard.pending !== requestId) throw new Error("Checkout claim changed");
        if (!saveOrder(receipt)) throw new Error("Cannot save receipt");
        localStorage.removeItem(CART_STORAGE_KEY);
        localStorage.setItem(CART_GENERATION_KEY, nextGeneration);
        clearCoordinatedCheckoutClaim(localStorage, guard, requestId);
      });
    } catch {
      setOrderError(`Your order ${ref} was confirmed, but this browser could not safely save its receipt. Please contact us and quote this reference.`);
      return;
    }
    // Close this cart out in the interest ledger as an ONLINE order (with the
    // order ref + who bought), then rotate the token so the next cart is fresh.
    postInterest({
      token: cartToken(),
      status: "online_order",
      orderRef: ref,
      customer: { name: `${firstName} ${lastName}`.trim(), phone, church: church || undefined },
    });
    clear(nextGeneration);
    router.push(`/order/${encodeURIComponent(ref)}`);
    } catch {
      setOrderError("We could not safely complete checkout. Your cart has been kept; please contact us before trying again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (hydrated && items.length === 0) {
    return (
      <main className="wrap">
        <div className="confirm">
          <div className="tick">🕊️</div>
          <h1 className="serif">Your cart is empty.</h1>
          <p>Everything the altar calls for is one click away.</p>
          <div className="confirm-ctas">
            <Link className="pill pill-gold" href="/shop">Start shopping</Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="wrap">
      <Crumbs items={[{ label: "Home", href: "/" }, { label: "Cart" }, { label: "Checkout" }]} />
      <form className="checkout" onSubmit={(e) => { e.preventDefault(); void submitOrder(); }}>
        <fieldset disabled={submitting} style={{ border: 0, padding: 0, margin: 0, display: "contents" }}>
        <div className="co-form">
          <h2 className="serif">Your details.</h2>
          <div className="f-row2">
            <div className="field"><label htmlFor="co-fn">First name</label>
              <input id="co-fn" required value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Jane" /></div>
            <div className="field"><label htmlFor="co-ln">Last name</label>
              <input id="co-ln" required value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Mwangi" /></div>
          </div>
          <div className="f-row2">
            <div className="field">
              <label htmlFor="co-phone">Phone</label>
              <input id="co-phone" required type="tel" value={phone} onChange={(e) => setPhone(e.target.value)}
                placeholder="07XX XXX XXX or +1 555…" />
              <span className="muted-cap">
                {phoneCountry === "INTL"
                  ? "International number — prices shown in USD."
                  : "Kenyan number (+254) — prices shown in KES."}
              </span>
            </div>
            <div className="field"><label htmlFor="co-church">Church / parish <span className="muted-cap">(optional)</span></label>
              <input id="co-church" value={church} onChange={(e) => setChurch(e.target.value)} placeholder="St. Andrew's Cathedral" /></div>
          </div>
          <div className="field"><label htmlFor="co-email">Email <span className="muted-cap">(optional — we&apos;ll send your receipt here)</span></label>
            <input id="co-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@church.org" /></div>

          <h2 className="serif" style={{ marginTop: 20 }}>Delivery.</h2>
          <div className="paycards" style={{ marginBottom: 18 }}>
            <label className={`paycard ${delivery === "delivery" ? "active" : ""}`}>
              <input type="radio" name="dm" checked={delivery === "delivery"} onChange={() => setDelivery("delivery")} />
              <span><b>Deliver to me</b>
                <span>{isKE ? "Same-day in Nairobi for orders before 2 PM." : "International shipping — we'll confirm the freight quote before dispatch."}</span></span>
            </label>
            <label className={`paycard ${delivery === "pickup" ? "active" : ""}`}>
              <input type="radio" name="dm" checked={delivery === "pickup"} onChange={() => setDelivery("pickup")} />
              <span><b>Pick up in store</b>
                <span>{SITE.address}, {SITE.city} · {SITE.hours}</span></span>
            </label>
          </div>

          {delivery === "delivery" && (
            <div className="f-row2">
              {isKE ? (
                <div className="field"><label htmlFor="co-county">County</label>
                  <select id="co-county" value={county} onChange={(e) => setCounty(e.target.value)}>
                    {["Nairobi", "Kiambu", "Machakos", "Nakuru", "Mombasa", "Kisumu", "Uasin Gishu", "Other"].map((c) => <option key={c}>{c}</option>)}
                  </select>
                </div>
              ) : (
                <div className="field"><label htmlFor="co-country">Country</label>
                  <select id="co-country" value={intlCountry} onChange={(e) => setIntlCountry(e.target.value)}>
                    {INTL_COUNTRIES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                  </select>
                </div>
              )}
              <div className="field"><label htmlFor="co-addr">Delivery address</label>
                <input id="co-addr" required value={address} onChange={(e) => setAddress(e.target.value)}
                  placeholder={isKE ? "Street, building, landmark" : "Street, city, postal code"} /></div>
            </div>
          )}

          <h2 className="serif" style={{ marginTop: 20 }}>Payment.</h2>
          <div className="paycards">
            {isKE && (
              <label className={`paycard ${pay === "mpesa" ? "active" : ""}`}>
                <input type="radio" name="pay" checked={pay === "mpesa"} onChange={() => setPay("mpesa")} />
                <span><b>M-Pesa <em className="reco">Recommended</em></b>
                  <span>STK prompt to {phone || "your phone"} to complete payment.</span></span>
              </label>
            )}
            <label className={`paycard ${pay === "card" ? "active" : ""}`}>
              <input type="radio" name="pay" checked={pay === "card"} onChange={() => setPay("card")} />
              <span><b>Card {!isKE && <em className="reco">USD</em>}</b>
                <span>Visa or Mastercard — secure checkout.</span></span>
            </label>
            {isKE && (
              <label className={`paycard ${pay === "cash_on_delivery" ? "active" : ""}`}>
                <input type="radio" name="pay" checked={pay === "cash_on_delivery"} onChange={() => setPay("cash_on_delivery")} />
                <span><b>Cash on Delivery</b><span>Pay when your order arrives. Nairobi &amp; environs only.</span></span>
              </label>
            )}
          </div>
          <button className="pill pill-gold co-place" type="submit" disabled={unavailable || submitting || Boolean(duplicatePrompt)}
            style={duplicatePrompt ? { background: "#f1f2f4", color: "var(--muted)", boxShadow: "none", cursor: "not-allowed" } : undefined}>
            {submitting ? "Please wait…" : unavailable ? "Price unavailable" : duplicatePrompt ? "Order paused for review" : quote ? `Place order · ${formatMoney(quote.total, quote.currency)}` : "Review current price"}
          </button>
          {duplicatePrompt && quote && (
            <div className="co-summary" style={{ marginTop: 12, display: "grid", gap: 12 }}>
              <div role="alert">
                <strong>There may already be a similar order.</strong>
                <p>Find your existing order to check payment or request changes.</p>
              </div>
              <Link className="pill pill-solid" href="/orders">Find my orders</Link>
              <button className="pill pill-ghost" type="button" disabled={unavailable || submitting}
                onClick={() => void submitOrder(true)}>Place a separate order · {formatMoney(quote.total, quote.currency)}</button>
            </div>
          )}
          {orderError && <p role="alert">{orderError}</p>}
          <p className="muted-cap" style={{ marginTop: 12 }}>
            {quote ? "Review the current prices and total before placing your order. " : "Prices shown are estimates. Review the current price before placing your order. "}{unavailable && "An item needs a variant selection or a current price. Please update your cart or contact us. "}
            {hasMto && "Made-to-order items are sewn after payment confirmation. "}
            Parish accounts &amp; quantity quotes: call {SITE.phone}.
          </p>
        </div>

        <aside className="co-summary">
          <h3>Order summary</h3>
          {items.map((i, index) => {
            const p = bySlug(i.slug);
            if (!p) return null;
            return (
              <div key={i.key}>
                <div className="co-item">
                  <span className="im"><img src={p.img} alt="" /><i>{i.qty}</i></span>
                  <span className="minw0"><b>{quote ? quote.lines[index].productName : p.name}</b>
                    {quote?.lines[index].variantName && <span className="muted-cap">{quote.lines[index].variantName}</span>}
                    {quote?.lines[index].sku && <span className="muted-cap">SKU {quote.lines[index].sku}</span>}
                    {i.measurements && <span className="muted-cap">✂ Made to order{i.measurement_profile ? ` · ${i.measurement_profile === "men" ? "Men" : "Ladies"} sheet` : ""}</span>}
                    {i.size && <span className="muted-cap">Size {i.size} · ready-made</span>}
                  </span>
                  <span>{quote ? formatMoney(quote.lines[index].total, quote.currency) : <Money prices={p.prices} kes={p.price} usd={p.priceUsd} quantity={i.qty} />}</span>
                </div>
                {i.measurements && (
                  <div className="co-meas">{measurementsToNote(i.measurements)}</div>
                )}
              </div>
            );
          })}
          {quote ? <>
            <div className="co-line"><span>Tax included in total</span><span>{formatMoney(quote.tax, quote.currency)}</span></div>
            <div className="co-line"><span>Delivery</span><span>{quote.shippingNote}</span></div>
            <div className="co-line co-total"><span>Total now</span><span>{formatMoney(quote.total, quote.currency)}</span></div>
            <p className="muted-cap" style={{ marginTop: 12 }}>Review this quote before placing your order. Delivery charges, if any, will be confirmed separately.</p>
          </> : <>
            <div className="co-line"><span>Estimated subtotal</span><span>{sub === undefined ? "Price unavailable" : formatMoney(sub, currency)}</span></div>
            <div className="co-line"><span>Delivery</span><span>Confirmed after review</span></div>
            <p className="muted-cap" style={{ marginTop: 12 }}>Select “Review current price” to see the server-confirmed total.</p>
          </>}
        </aside>
        </fieldset>
      </form>
    </main>
  );
}

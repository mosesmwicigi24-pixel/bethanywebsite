import { priceFor, type CurrencyPrices, type Product } from "./products";

/** A subtotal is available only when every cart line has a priced product. */
export function cartPrices(items: { slug: string; qty: number }[], resolve: (slug: string) => Product | undefined): CurrencyPrices {
  const totals: CurrencyPrices = {};
  for (const currency of ["KES", "USD", "ZMW"] as const) {
    let minorUnits = 0;
    let available = true;
    for (const item of items) {
      const product = resolve(item.slug);
      const value = product && priceFor(product, currency);
      if (value === undefined) { available = false; break; }
      minorUnits += Math.round(value * 100) * item.qty;
    }
    if (available) totals[currency] = minorUnits / 100;
  }
  return totals;
}

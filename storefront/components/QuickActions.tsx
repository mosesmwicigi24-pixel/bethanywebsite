"use client";

import { useWishlist } from "@/lib/wishlist";

/** The heart on a product card's photo: saves the product to this browser's
    saved items (lib/wishlist.ts), shown at /saved. (Adding to the cart is the
    card's own full-width button — see CardCta.) */
export default function QuickActions({ slug, name }: { slug: string; name: string }) {
  const { has, toggle } = useWishlist();
  const saved = has(slug);

  const onClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    toggle(slug);
  };

  return (
    <span className="quick">
      <button type="button" aria-pressed={saved} onClick={onClick}
        aria-label={saved ? `Remove ${name} from saved items` : `Save ${name}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z" /></svg>
      </button>
    </span>
  );
}

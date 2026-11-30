"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** The shop's "Sort by" control. Choosing an order changes ?sort= and keeps
    every filter that is already applied; the page itself does the sorting. */
export default function ShopSort({ options, value }: { options: { key: string; label: string }[]; value: string }) {
  const router = useRouter();
  const pathname = usePathname() ?? "/shop";
  const params = useSearchParams();

  const onChange = (key: string) => {
    const next = new URLSearchParams(params?.toString() ?? "");
    if (key) next.set("sort", key); else next.delete("sort");
    const q = next.toString();
    router.push(q ? `${pathname}?${q}` : pathname, { scroll: false });
  };

  return (
    <label className="sort">
      <span>Sort by</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
    </label>
  );
}

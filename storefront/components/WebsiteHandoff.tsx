"use client";

import { useId, useState } from "react";
import { useCart } from "@/lib/cart";
import { NEEMA_HANDOFF_WHATSAPP } from "@/lib/neemaHandoffMessage";

export default function WebsiteHandoff({ label, sessionId, enquiry }: {
  label: string;
  sessionId: string;
  enquiry: string;
}) {
  const { items, saveForHandoff } = useCart();
  const phoneId = useId();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<{
    reference: string; href: string; status: "pending" | "linked"; expiresAt?: string; cartSaved?: boolean;
  }>();

  if (!open) return <button className="neema-action" type="button" onClick={() => setOpen(true)}>{label}</button>;

  async function prepare(renew: boolean) {
    setBusy(true);
    setError("");
    try {
      const cartCode = items.length ? await saveForHandoff() : null;
      const reply = await fetch("/api/neema/handoff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, phone, enquiry: enquiry.slice(0, 2000), cartCode, renew }),
        signal: AbortSignal.timeout(9000),
      });
      const result = await reply.json();
      if (!reply.ok) {
        setError(result.error || "We couldn’t save your enquiry. Try again.");
        return;
      }
      setSaved(result);
    } catch {
      setError("We couldn’t prepare the link. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="neema-capture" onSubmit={e => { e.preventDefault(); if (!busy) void prepare(Boolean(saved)); }}>
    <label className="neema-capture-title" htmlFor={phoneId}>Your WhatsApp number</label>
    <input id={phoneId} type="tel" autoComplete="tel" placeholder="+254 7XX XXX XXX" required
      value={phone} maxLength={40} onChange={e => { setPhone(e.currentTarget.value); setSaved(undefined); setError(""); }}
      disabled={busy}/>
    <span className="neema-sub">Send the prepared message from this number to carry over your enquiry.</span>
    {error && <span role="alert" className="neema-sub">{error}</span>}
    {saved && <span role="status" className="neema-sub">
      {saved.status === "linked" ? "Enquiry linked" : "Enquiry saved"} · {saved.reference}
      {saved.status === "pending" && items.length > 0 && !saved.cartSaved && " · Cart awaiting Hub"}
    </span>}
    <div className="neema-actions">
      {saved && <a className="neema-action" target="_blank" rel="noopener noreferrer" href={saved.href}
        onClick={e => {
          if (saved.expiresAt && Date.parse(saved.expiresAt) <= Date.now()) {
            e.preventDefault();
            setError("This WhatsApp link expired. Refresh it to use the same enquiry.");
          }
        }}>Open WhatsApp</a>}
      {saved?.status !== "linked" && <button className="neema-action" type="submit" disabled={busy}>
        {busy ? "Saving enquiry…" : saved ? "Refresh WhatsApp link" : "Save and continue"}
      </button>}
      {error && <a href={NEEMA_HANDOFF_WHATSAPP} className="neema-action" target="_blank" rel="noopener noreferrer">Open WhatsApp without linking</a>}
    </div>
  </form>;
}

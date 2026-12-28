"use client";
// Page Marques : envoyer les marques de 3 produits ou plus vers l'onglet WHOLESALE de la Sheet MondaixSource.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Sheet } from "lucide-react";
import { pushWholesaleAction } from "@/app/(app)/brands/actions";
import { cn } from "./ui";

export function WholesaleButton({ last }: { last: { at: string; ok: boolean; message?: string } | null }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const lastText = last
    ? `${last.ok ? "Dernier envoi" : "Dernier essai (échec)"} : ${new Date(last.at).toLocaleString("fr-CA", { dateStyle: "short", timeStyle: "short", timeZone: "America/Toronto" })}`
    : "Jamais envoyé";
  return (
    <div className="flex flex-col items-end gap-1.5">
      <button
        type="button"
        className="btn-ghost"
        disabled={pending}
        title="Marques de 3 produits ou plus : A marque, B ventes / mois, C ventes / mois en $. Les colonnes D à G (vos fournisseurs) ne sont jamais touchées."
        onClick={() =>
          start(async () => {
            const r = await pushWholesaleAction();
            setMsg(r.ok ? { ok: true, text: r.message ?? "Fait" } : { ok: false, text: r.error });
            router.refresh();
          })
        }
      >
        <Sheet size={15} /> {pending ? "Envoi…" : "Envoyer vers WHOLESALE"}
      </button>
      <p className={cn("text-xs", msg ? (msg.ok ? "text-good" : "text-critical") : last && !last.ok ? "text-critical" : "text-ink-3")}>
        {msg ? msg.text : last && !last.ok && last.message ? `${lastText} · ${last.message}` : `${lastText} · mise à jour toutes les heures`}
      </p>
    </div>
  );
}

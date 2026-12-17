"use client";
// Keepa Product Finder : boutons (lancer, arrêter, automatisation), badge de statut, comparatif par source.
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pause, Play, Power, RefreshCw, Square } from "lucide-react";
import { refreshFinderSheetAction, runFinderNow, setFinderEnabled, stopFinder } from "@/app/(app)/keepa-finder/actions";
import { Badge, cn } from "./ui";
import { cad, pct } from "@/lib/format";
import { REVIEW_LABELS, type ReviewStatus } from "@/lib/labels";
import type { SourceStats } from "@/lib/finder";

type Msg = { ok: boolean; text: string } | null;

function useAction() {
  const router = useRouter();
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: r.message ?? "Fait" } : { ok: false, text: r.error });
      router.refresh();
    });
  return { msg, pending, run };
}

/** Buy Keepa Decision : relire maintenant les liens fournisseurs de KEEPA SOURCING (sinon toutes les 15 minutes). */
export function FinderSheetRefresh() {
  const { msg, pending, run } = useAction();
  return (
    <div className="flex flex-col items-end gap-1.5">
      <button type="button" className="btn-ghost" disabled={pending} onClick={() => run(refreshFinderSheetAction)} title="Relit les colonnes J et Z de l'onglet KEEPA SOURCING : un lien retiré de la Sheet disparaît du site">
        <RefreshCw size={15} className={cn(pending && "animate-spin")} /> {pending ? "Lecture de la Sheet…" : "Rafraîchir depuis la Sheet"}
      </button>
      {msg && <p className={cn("text-xs", msg.ok ? "text-good" : "text-critical")}>{msg.text}</p>}
    </div>
  );
}

export function FinderControls({ running, enabled, configured }: { running: boolean; enabled: boolean; configured: boolean }) {
  const { msg, pending, run } = useAction();
  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" disabled={pending} onClick={() => run(() => setFinderEnabled(!enabled))} title="Recherche automatique selon le calendrier des paramètres">
          {enabled ? <Pause size={15} /> : <Power size={15} />} {enabled ? "Désactiver l'automatisation" : "Activer l'automatisation"}
        </button>
        {running ? (
          <button type="button" className="btn-ghost" disabled={pending} onClick={() => run(stopFinder)}>
            <Square size={15} /> Arrêter la recherche
          </button>
        ) : (
          <button type="button" className="btn-primary" disabled={pending || !configured} onClick={() => run(runFinderNow)} title={configured ? "Lance une recherche maintenant" : "KEEPA_API_KEY manquante"}>
            <Play size={15} /> {pending ? "Lancement…" : "Lancer une recherche"}
          </button>
        )}
      </div>
      {msg && <span className={cn("text-xs", msg.ok ? "text-good" : "text-critical")}>{msg.text}</span>}
    </div>
  );
}

const STATUS_TONE = { NEW_LEAD: "accent", TO_SOURCE: "warning", TO_VERIFY: "serious", QUALIFIED: "good", REJECTED: "critical", DUPLICATE: "neutral" } as const;
const STATUS_TEXT: Record<string, string> = { NEW_LEAD: "NEW LEAD", TO_SOURCE: "TO SOURCE", TO_VERIFY: "TO VERIFY", QUALIFIED: "QUALIFIED", REJECTED: "REJECTED", DUPLICATE: "DUPLICATE" };

export function FinderStatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status as keyof typeof STATUS_TONE] ?? "neutral"}>{STATUS_TEXT[status] ?? status}</Badge>;
}

export function SourceBadge({ source }: { source: "MANUAL" | "KEEPA" }) {
  return <Badge tone={source === "KEEPA" ? "accent" : "neutral"}>{source === "KEEPA" ? "Keepa" : "Manuel"}</Badge>;
}

type SourceRow = { asin: string; name: string; source: "MANUAL" | "KEEPA"; status: string; qualified: boolean; roi: number | null; profit: number | null; date: string };
type Filter = "ALL" | "MANUAL" | "KEEPA";

export function SourceCompare({ stats, rows }: { stats: Record<Filter, SourceStats>; rows: SourceRow[] }) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const shown = useMemo(() => (filter === "ALL" ? rows : rows.filter((r) => r.source === filter)), [rows, filter]);
  const cols: { key: Filter; label: string }[] = [
    { key: "MANUAL", label: "Manuel" },
    { key: "KEEPA", label: "Keepa" },
  ];
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-sm border border-line-strong p-0.5" role="tablist" aria-label="Source du lead">
        {(["ALL", "MANUAL", "KEEPA"] as Filter[]).map((f) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn("rounded-sm px-3 py-1 text-xs font-medium", filter === f ? "bg-accent text-white" : "text-ink-2 hover:text-ink")}>
            {f === "ALL" ? "Tous" : f === "MANUAL" ? "Manuel" : "Keepa"}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr>
              <th>Source</th>
              <th className="text-right">Leads</th>
              <th className="text-right">Qualifiés</th>
              <th className="text-right">Taux</th>
              <th className="text-right">ROI moyen</th>
              <th className="text-right">Profit moyen</th>
            </tr>
          </thead>
          <tbody>
            {(filter === "ALL" ? cols : cols.filter((c) => c.key === filter)).map((c) => {
              const s = stats[c.key];
              return (
                <tr key={c.key}>
                  <td className="font-medium">{c.label}</td>
                  <td className="text-right tabular-nums">{s.count}</td>
                  <td className="text-right tabular-nums">{s.qualified}</td>
                  <td className="text-right tabular-nums">{pct(s.rate)}</td>
                  <td className="text-right tabular-nums">{pct(s.avgRoi)}</td>
                  <td className="text-right tabular-nums">{cad(s.avgProfit)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-ink-3">
          Qualifié : « Revu et validé » pour un lead manuel, QUALIFIED pour un lead Keepa. ROI et profit moyens : seulement les leads dont le prix fournisseur est connu.
        </p>
      </div>
      <div className="max-h-[420px] overflow-auto rounded-sm border border-line">
        <table className="table-base">
          <thead>
            <tr>
              <th>Lead</th>
              <th>Source</th>
              <th>Statut</th>
              <th className="text-right">ROI</th>
              <th className="text-right">Profit</th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 150).map((r) => (
              <tr key={`${r.source}-${r.asin}`}>
                <td className="max-w-[340px] truncate">
                  <Link className="link" href={r.source === "KEEPA" ? `/keepa-finder/decision?asin=${r.asin}` : `/leads/${r.asin}`}>
                    {r.name}
                  </Link>
                  <span className="ml-2 font-mono text-[11px] text-ink-3">{r.asin}</span>
                </td>
                <td>
                  <SourceBadge source={r.source} />
                </td>
                <td>{r.source === "KEEPA" ? <FinderStatusBadge status={r.status} /> : <span className="text-xs text-ink-2">{REVIEW_LABELS[r.status as ReviewStatus] ?? r.status}</span>}</td>
                <td className="text-right tabular-nums">{pct(r.roi)}</td>
                <td className="text-right tabular-nums">{cad(r.profit)}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={5} className="text-center text-ink-3">
                  Aucun lead
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

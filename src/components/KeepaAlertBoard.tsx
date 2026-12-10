"use client";
// Keepa Alert : seulement « New good », les leads devenus profitables à la dernière analyse Keepa
// (date et prix extrait), avant → maintenant, selon vos critères.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { ArrowRight, Check, Gavel, RotateCcw, Search, Sparkles } from "lucide-react";
import { setReviewStatus } from "@/app/(app)/actions";
import { VERDICT_LABELS, type Thresholds, type Verdict } from "@/lib/decision";
import { formatDate, formatDateTime } from "@/lib/dates";
import { cad, num, pct } from "@/lib/format";
import { type AlertSide, type KeepaAlert } from "@/lib/keepaAlerts";
import { pushSaved, readSaved, writeSaved } from "./DecisionFilters";
import { ProductImage } from "./ProductImage";
import { useUser } from "./UserContext";
import { Badge, EmptyState, KeepaBadges, ReviewBadge, Supplier, cn } from "./ui";

const TONE: Record<Verdict, "good" | "warning" | "critical" | "neutral"> = { BUY: "good", CONSIDER: "warning", AVOID: "critical", INCOMPLETE: "neutral" };

const ROWS: { label: string; get: (s: AlertSide) => string; better?: (b: AlertSide, n: AlertSide) => boolean }[] = [
  { label: "Prix Amazon", get: (s) => cad(s.price) },
  { label: "ROI", get: (s) => pct(s.roi, 0), better: (b, n) => (n.roi ?? -Infinity) > (b.roi ?? -Infinity) },
  { label: "Profit / unité", get: (s) => cad(s.profit), better: (b, n) => (n.profit ?? -Infinity) > (b.profit ?? -Infinity) },
  { label: "Ventes / mois", get: (s) => num(s.sales) },
  { label: "Profit mensuel", get: (s) => cad(s.monthlyProfit), better: (b, n) => (n.monthlyProfit ?? -Infinity) > (b.monthlyProfit ?? -Infinity) },
];

export function KeepaAlertBoard({ alerts, thresholds, configured }: { alerts: KeepaAlert[]; thresholds: Thresholds; configured: boolean }) {
  const router = useRouter();
  const [seenNow, setSeenNow] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // Seulement « New good » : les leads devenus profitables à leur dernière analyse Keepa
  const all = useMemo(() => alerts.filter((a) => a.group === "NEW_GOOD").map((a) => (seenNow.has(a.productId) ? { ...a, seen: true } : a)), [alerts, seenNow]);
  const unseen = all.filter((a) => !a.seen).length;
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((a) => !q || `${a.asin} ${a.name}`.toLowerCase().includes(q));
  }, [all, query]);
  const LIMIT = 100;
  const shown = showAll ? visible : visible.slice(0, LIMIT);

  const markSeen = (a: KeepaAlert) => {
    const prev = (readSaved().keepaAlertsDismissed ?? {}) as Record<string, string>;
    writeSaved({ keepaAlertsDismissed: { ...prev, [a.productId]: a.keepaAt } });
    setSeenNow((s) => new Set([...s, a.productId]));
    // Le compteur du menu se met à jour une fois le réglage enregistré
    pushSaved().finally(() => router.refresh());
  };
  const reopen = (a: KeepaAlert) =>
    start(async () => {
      setError(null);
      const res = await setReviewStatus(a.productId, "TO_REVIEW");
      if (!res.ok) return setError(res.error);
      router.refresh();
    });
  const actions = { pending, reopen, markSeen };

  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-md border border-line bg-surface px-4 py-2.5 text-sm text-ink-2">
        Leads devenus profitables à leur dernière analyse Keepa (sauf les achetés), selon <b className="text-ink">vos critères</b> : ROI ≥ {thresholds.minRoi} %, profit ≥ {cad(thresholds.minProfit)}, marge ≥{" "}
        {thresholds.minMargin} %, ventes ≥ {thresholds.minSales} / mois — <Link href="/decisions" className="link">modifier dans Buy Decisions (Classement et critères)</Link>.
        {!configured && <span className="block text-warning">KEEPA_API_KEY n&apos;est pas configurée : pas de nouvelle analyse Keepa pour l&apos;instant.</span>}
      </p>

      <div className="flex flex-col gap-3 rounded-md border border-line bg-surface p-3 sm:flex-row sm:items-center">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-accent">
          <Sparkles size={15} /> New good
          <span className={cn("rounded-sm px-1.5 text-xs tabular-nums", unseen ? "bg-accent text-white" : "bg-surface-3 text-ink-2")} title="Pas encore vus">
            {unseen}
          </span>
        </span>
        <div className="relative flex-1">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input className="field pl-9" placeholder="Rechercher un lead (nom ou ASIN)" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher" />
        </div>
        <span className="text-xs text-ink-3 tabular-nums">
          {visible.length} lead{visible.length > 1 ? "s" : ""}
        </span>
      </div>
      {error && <p className="text-sm text-critical">{error}</p>}

      {visible.length === 0 ? (
        <div className="rounded-md border border-line bg-surface">
          <EmptyState title="Aucun lead ici" icon={<Sparkles size={15} />}>
            Aucun lead n&apos;est devenu profitable à sa dernière analyse Keepa. Les leads actifs sont analysés chaque jour, les rejetés chaque semaine.
          </EmptyState>
        </div>
      ) : (
        <ul className="grid gap-3 xl:grid-cols-2">
          {shown.map((a) => (
            <NewGoodCard key={a.productId} a={a} {...actions} />
          ))}
        </ul>
      )}
      {!showAll && visible.length > LIMIT && (
        <button type="button" className="btn-ghost self-center" onClick={() => setShowAll(true)}>
          Afficher les {visible.length} leads
        </button>
      )}
    </div>
  );
}

type Actions = { pending: boolean; reopen: (a: KeepaAlert) => void; markSeen: (a: KeepaAlert) => void };

function NewGoodCard({ a, pending, reopen, markSeen }: { a: KeepaAlert } & Actions) {
  const { profiles } = useUser();
  return (
    <li className={cn("flex flex-col gap-3 rounded-md border bg-surface p-4", a.seen ? "border-line opacity-75" : "border-good/50")}>
      <div className="flex gap-3">
        <ProductImage asin={a.asin} size={64} />
        <div className="min-w-0 flex-1">
          <Link href={`/leads/${a.asin}`} className="line-clamp-2 text-sm font-semibold text-ink hover:text-accent hover:underline">
            {a.name}
          </Link>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-3">
            <span className="font-mono">{a.asin}</span>
            {a.supplierName && <Supplier name={a.supplierName} url={a.supplierUrl} product={a.name} />}
            {a.costPrice != null && <span>coût {cad(a.costPrice)}</span>}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge tone="good" icon={<Sparkles size={10} />}>
              Profitable depuis le {formatDateTime(a.keepaAt)} · prix extrait {cad(a.now.price)}
            </Badge>
            {a.reviewStatus === "REJECTED" ? (
              <Badge tone="critical">
                Rejeté{a.rejectedAt ? ` le ${formatDate(a.rejectedAt)}` : ""}
                {a.rejectedBy ? ` par ${profiles[a.rejectedBy].name}` : ""}
              </Badge>
            ) : (
              <ReviewBadge status={a.reviewStatus} />
            )}
            <KeepaBadges keepa={a.keepa} compact />
            {a.seen && (
              <Badge tone="neutral" icon={<Check size={10} />}>
                Vu
              </Badge>
            )}
          </div>
        </div>
      </div>

      {/* Avant → maintenant */}
      <table className="table-base text-xs">
        <thead>
          <tr>
            <th />
            <th className="text-right">Avant{a.beforeFrom ? ` (Keepa ${formatDate(a.beforeFrom)})` : " (Sheet)"}</th>
            <th className="w-4" />
            <th className="text-right">Maintenant (Keepa {formatDate(a.keepaAt)})</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map((r) => (
            <tr key={r.label}>
              <td className="text-ink-2">{r.label}</td>
              <td className="text-right tabular-nums text-ink-3">{r.get(a.before)}</td>
              <td className="text-ink-3">
                <ArrowRight size={12} />
              </td>
              <td className={cn("text-right font-semibold tabular-nums", r.better?.(a.before, a.now) ? "text-good" : "text-ink")}>{r.get(a.now)}</td>
            </tr>
          ))}
          <tr>
            <td className="text-ink-2">Avis</td>
            <td className="text-right">
              <Badge tone={TONE[a.before.verdict]}>{VERDICT_LABELS[a.before.verdict]}</Badge>
            </td>
            <td className="text-ink-3">
              <ArrowRight size={12} />
            </td>
            <td className="text-right">
              <Badge tone="good">{VERDICT_LABELS[a.now.verdict]}</Badge>
            </td>
          </tr>
        </tbody>
      </table>

      <div className="flex flex-wrap gap-2">
        {a.reviewStatus === "REJECTED" && (
          <button type="button" className="btn-primary" disabled={pending} onClick={() => reopen(a)} title="Remet le lead « À revoir » (enregistré à votre nom)">
            <RotateCcw size={15} /> Remettre en revue
          </button>
        )}
        <Link href={`/decisions?asin=${a.asin}`} className={a.reviewStatus === "REJECTED" ? "btn-ghost" : "btn-primary"}>
          <Gavel size={15} /> Ouvrir la décision
        </Link>
        {!a.seen && (
          <button type="button" className="btn-ghost ml-auto" onClick={() => markSeen(a)} title="Ne compte plus dans le menu ; le lead reste ici jusqu'à sa prochaine analyse Keepa">
            <Check size={15} /> Marquer comme vu
          </button>
        )}
      </div>
    </li>
  );
}

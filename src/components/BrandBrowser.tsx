"use client";
// Section Marques : liste des marques à gauche (nombre de listings, répartition), fiche de la marque à droite
// (indicateurs et tous ses listings : leads MondaixSource et leads Keepa).
import Link from "next/link";
import { useMemo, useState } from "react";
import { HelpCircle, Radar, Search, Tag } from "lucide-react";
import { cad, num, pct } from "@/lib/format";
import { brandStats, type BrandBucket, type BrandGroup, type BrandListing } from "@/lib/brands";
import { ProductImage } from "./ProductImage";
import { Badge, EmptyState, cn } from "./ui";

const UNKNOWN = "__inconnue";
const BUCKET: Record<BrandBucket, { label: string; color: string; tone: "neutral" | "accent" | "good" | "warning" | "serious" | "critical" }> = {
  ready: { label: "Prêts à acheter", color: "#1baf7a", tone: "good" },
  todo: { label: "À traiter", color: "#aab3c0", tone: "warning" },
  keepa: { label: "Keepa à sourcer", color: "#7a61c2", tone: "accent" },
  watch: { label: "En veille", color: "#dde2e9", tone: "neutral" },
  bought: { label: "Achetés", color: "#1c5cab", tone: "accent" },
  rejected: { label: "Rejetés", color: "transparent", tone: "critical" },
};
const BAR: BrandBucket[] = ["ready", "todo", "keepa", "watch", "bought"];

function Bar({ listings, max, height = 6 }: { listings: BrandListing[]; max: number; height?: number }) {
  const active = listings.filter((l) => l.bucket !== "rejected").length;
  return (
    <div className="flex w-full overflow-hidden rounded-[2px] bg-surface-3/60" style={{ height }} aria-hidden>
      <div className="flex gap-[2px]" style={{ width: `${max ? (active / max) * 100 : 0}%` }}>
        {BAR.map((b) => {
          const n = listings.filter((l) => l.bucket === b).length;
          return n ? <span key={b} className="h-full" style={{ flexGrow: n, flexBasis: 0, background: BUCKET[b].color }} /> : null;
        })}
      </div>
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="px-5 py-3.5">
      <dt className="text-[11px] font-semibold tracking-[0.06em] text-ink-3 uppercase">{label}</dt>
      <dd className={cn("mt-1 text-xl font-semibold tabular-nums text-ink", tone)}>{value}</dd>
    </div>
  );
}

export function BrandBrowser({ groups, unknown, initial }: { groups: BrandGroup[]; unknown: BrandListing[]; initial: string | null }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"count" | "name">("count");
  const [selected, setSelected] = useState<string | null>(initial && (groups.some((g) => g.key === initial) || initial === UNKNOWN) ? initial : (groups[0]?.key ?? (unknown.length ? UNKNOWN : null)));
  const [source, setSource] = useState<"all" | "LEAD" | "KEEPA">("all");
  const [showRejected, setShowRejected] = useState(false);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? groups.filter((g) => g.name.toLowerCase().includes(q) || g.listings.some((l) => l.asin.toLowerCase() === q)) : groups;
    return sort === "name" ? [...list].sort((a, b) => a.name.localeCompare(b.name, "fr")) : list;
  }, [groups, query, sort]);
  const maxActive = Math.max(1, ...groups.map((g) => g.stats.total - g.stats.rejected));
  const group: BrandGroup | null =
    selected === UNKNOWN ? { key: UNKNOWN, name: "Marque inconnue", listings: unknown, stats: brandStats(unknown) } : (groups.find((g) => g.key === selected) ?? null);
  const listings = group ? group.listings.filter((l) => (source === "all" || l.kind === source) && (showRejected || l.bucket !== "rejected")) : [];

  const select = (key: string) => {
    setSelected(key);
    setSource("all");
    const url = new URL(window.location.href);
    url.searchParams.set("m", key);
    window.history.replaceState(null, "", url);
  };

  if (!groups.length && !unknown.length) {
    return (
      <div className="rounded-md border border-line bg-surface">
        <EmptyState title="Aucun listing" icon={<Tag size={22} />}>Synchronisez vos Sheets ou lancez le Keepa Product Finder pour voir vos marques.</EmptyState>
      </div>
    );
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <aside className="flex flex-col overflow-hidden rounded-md border border-line bg-surface lg:sticky lg:top-4">
        <div className="border-b border-line p-3">
          <div className="relative">
            <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
            <input className="field pl-9" placeholder="Rechercher une marque ou un ASIN" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher une marque" />
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="inline-flex rounded-md border border-line p-0.5 text-xs" role="radiogroup" aria-label="Trier les marques">
              {(
                [
                  ["count", "Plus de listings"],
                  ["name", "A → Z"],
                ] as const
              ).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={sort === v} onClick={() => setSort(v)} className={cn("rounded-sm px-2 py-1 font-medium transition", sort === v ? "bg-accent text-white" : "text-ink-2 hover:text-ink")}>
                  {label}
                </button>
              ))}
            </div>
            <span className="text-xs text-ink-3 tabular-nums">{groups.length} marques</span>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1">
            {BAR.map((b) => (
              <span key={b} className="flex items-center gap-1 text-[10px] text-ink-3">
                <span className="size-2 rounded-[2px]" style={{ background: BUCKET[b].color }} /> {BUCKET[b].label}
              </span>
            ))}
          </div>
        </div>
        <ul className="max-h-[72vh] overflow-y-auto" role="listbox" aria-label="Marques">
          {visible.map((g) => {
            const on = selected === g.key;
            const active = g.stats.total - g.stats.rejected;
            return (
              <li key={g.key} className="border-b border-line last:border-b-0">
                <button type="button" role="option" aria-selected={on} onClick={() => select(g.key)} className={cn("flex w-full flex-col gap-1.5 border-l-[3px] px-3 py-3 text-left transition", on ? "border-accent bg-accent-soft" : "border-transparent hover:bg-surface-2")}>
                  <span className="flex items-baseline justify-between gap-2">
                    <span className={cn("truncate text-sm font-semibold", on ? "text-accent" : "text-ink")}>{g.name}</span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">{active}</span>
                  </span>
                  <Bar listings={g.listings} max={maxActive} />
                  <span className="flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] whitespace-nowrap text-ink-3">
                    {g.stats.ready > 0 && <span className="font-medium text-good">{g.stats.ready} prêt{g.stats.ready > 1 ? "s" : ""}</span>}
                    {g.stats.leads > 0 && <span>{g.stats.leads} MondaixSource</span>}
                    {g.stats.keepa > 0 && <span className="text-accent">{g.stats.keepa} Keepa</span>}
                    {g.stats.avgRoi != null && <span className="ml-auto tabular-nums">ROI moy. {pct(g.stats.avgRoi, 0)}</span>}
                  </span>
                </button>
              </li>
            );
          })}
          {visible.length === 0 && <li className="px-3 py-4 text-center text-xs text-ink-3">Aucune marque ne correspond.</li>}
          {unknown.length > 0 && !query && (
            <li className="border-t border-line">
              <button type="button" role="option" aria-selected={selected === UNKNOWN} onClick={() => select(UNKNOWN)} className={cn("flex w-full items-center justify-between gap-2 border-l-[3px] px-3 py-3 text-left text-sm transition", selected === UNKNOWN ? "border-accent bg-accent-soft text-accent" : "border-transparent text-ink-2 hover:bg-surface-2")}>
                <span className="flex items-center gap-1.5">
                  <HelpCircle size={14} /> Marque inconnue
                </span>
                <span className="font-semibold tabular-nums">{unknown.length}</span>
              </button>
            </li>
          )}
        </ul>
      </aside>

      {group ? (
        <section className="flex min-w-0 flex-col gap-4">
          <div className="overflow-hidden rounded-md border border-line bg-surface">
            <div className="flex flex-wrap items-center gap-4 border-b border-line px-5 py-4">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-accent-soft font-serif text-xl font-semibold text-accent" aria-hidden>
                {selected === UNKNOWN ? "?" : group.name.slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-serif text-[26px] leading-tight font-semibold text-ink">{group.name}</h2>
                <p className="mt-0.5 text-sm text-ink-2">
                  {group.stats.total} listing{group.stats.total > 1 ? "s" : ""}
                  {group.stats.rejected > 0 && <span className="text-ink-3"> · dont {group.stats.rejected} rejeté{group.stats.rejected > 1 ? "s" : ""}</span>}
                </p>
              </div>
            </div>
            {selected === UNKNOWN ? (
              <p className="px-5 py-3.5 text-sm text-ink-2">
                Keepa n&apos;a pas encore donné la marque de ces listings. Elle s&apos;ajoute toute seule à leur prochaine analyse Keepa (chaque jour pour les leads actifs, chaque semaine pour les rejetés et achetés).
              </p>
            ) : (
              <dl className="grid grid-cols-2 divide-line sm:grid-cols-5 sm:divide-x">
                <Kpi label="MondaixSource" value={group.stats.leads} />
                <Kpi label="Keepa" value={group.stats.keepa} tone={group.stats.keepa ? "text-accent" : undefined} />
                <Kpi label="Prêts à acheter" value={group.stats.ready} tone={group.stats.ready ? "text-good" : undefined} />
                <Kpi label="Achetés" value={group.stats.bought} />
                <Kpi label="ROI moyen" value={pct(group.stats.avgRoi, 0)} />
              </dl>
            )}
            <div className="border-t border-line px-5 py-4">
              <Bar listings={group.listings} max={group.stats.total - group.stats.rejected} height={12} />
            </div>
          </div>

          <div className="overflow-hidden rounded-md border border-line bg-surface">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
              <div className="inline-flex rounded-md border border-line p-0.5 text-xs" role="radiogroup" aria-label="Source des listings">
                {(
                  [
                    ["all", `Tous (${group.stats.total})`],
                    ["LEAD", `MondaixSource (${group.stats.leads})`],
                    ["KEEPA", `Keepa (${group.stats.keepa})`],
                  ] as const
                ).map(([v, label]) => (
                  <button key={v} type="button" role="radio" aria-checked={source === v} onClick={() => setSource(v)} className={cn("rounded-sm px-2 py-1 font-medium transition", source === v ? "bg-accent text-white" : "text-ink-2 hover:text-ink")}>
                    {label}
                  </button>
                ))}
              </div>
              {group.stats.rejected > 0 && (
                <label className="ml-auto flex items-center gap-1.5 text-xs text-ink-2">
                  <input type="checkbox" checked={showRejected} onChange={(e) => setShowRejected(e.target.checked)} /> Afficher les rejetés ({group.stats.rejected})
                </label>
              )}
            </div>
            {listings.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm [&_td]:whitespace-nowrap [&_td:first-child]:whitespace-normal">
                  <thead>
                    <tr className="border-b border-line text-left text-[11px] font-semibold tracking-[0.06em] text-ink-3 uppercase">
                      <th className="px-4 py-2.5">Produit</th>
                      <th className="px-2 py-2.5">Source</th>
                      <th className="px-2 py-2.5">Statut</th>
                      <th className="px-2 py-2.5 text-right">Prix Amazon</th>
                      <th className="px-2 py-2.5 text-right">ROI</th>
                      <th className="px-2 py-2.5 text-right">Ventes/mois</th>
                      <th className="px-4 py-2.5">Fournisseur</th>
                    </tr>
                  </thead>
                  <tbody>
                    {listings.map((l) => (
                      <tr key={`${l.kind}-${l.asin}`} className={cn("border-b border-line last:border-b-0 hover:bg-surface-2", l.bucket === "rejected" && "opacity-60")}>
                        <td className="px-4 py-2.5">
                          <div className="flex min-w-[200px] items-center gap-3">
                            <ProductImage asin={l.asin} size={36} />
                            <div className="min-w-0">
                              <Link href={l.href} className="line-clamp-2 max-w-[240px] font-medium text-ink hover:text-accent hover:underline" title={l.name}>
                                {l.name}
                              </Link>
                              <span className="font-mono text-[11px] text-ink-3">{l.asin}</span>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-2.5">{l.kind === "KEEPA" ? <Badge tone="accent" icon={<Radar size={11} />}>Keepa</Badge> : <Badge>MondaixSource</Badge>}</td>
                        <td className="px-2 py-2.5">
                          <Badge tone={BUCKET[l.bucket].tone}>{l.status}</Badge>
                        </td>
                        <td className="px-2 py-2.5 text-right tabular-nums">{l.price != null ? cad(l.price) : "—"}</td>
                        <td className={cn("px-2 py-2.5 text-right font-medium tabular-nums", l.roi != null && l.roi >= 30 ? "text-good" : l.roi != null && l.roi < 0 ? "text-critical" : "text-ink")}>{pct(l.roi, 0)}</td>
                        <td className="px-2 py-2.5 text-right tabular-nums">{l.sales != null ? num(l.sales) : "—"}</td>
                        <td className="max-w-[130px] truncate px-4 py-2.5 text-ink-2" title={l.supplier ?? undefined}>
                          {l.supplier ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title="Aucun listing" icon={<Tag size={20} />}>Aucun listing de cette marque ne correspond aux filtres.</EmptyState>
            )}
          </div>
        </section>
      ) : (
        <div className="rounded-md border border-line bg-surface">
          <EmptyState title="Choisissez une marque" icon={<Tag size={22} />}>Sélectionnez une marque dans la liste.</EmptyState>
        </div>
      )}
    </div>
  );
}

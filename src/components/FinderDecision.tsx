"use client";
// Buy Keepa Decision : leads trouvés par Keepa Product Finder. Fournisseur semi-automatique : liens de
// recherche préparés (UPC → modèle → titre) ; le prix et le lien sont saisis à la main, la correspondance
// exacte est vérifiée point par point. Calcul en direct avec les critères du Finder.
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Link2, RotateCcw, Save, Search, XCircle } from "lucide-react";
import { updateFinderCandidate } from "@/app/(app)/keepa-finder/actions";
import { evaluateCandidate, sheetLink, type CandidateData } from "@/lib/finder";
import type { FinderSettings } from "@/lib/finderSettings";
import type { TaxConfig } from "@/lib/profit";
import type { CandidateView } from "@/lib/finderQueries";
import { cad, num, pct } from "@/lib/format";
import { Badge, EmptyState, cn } from "./ui";
import { FinderStatusBadge } from "./FinderWidgets";

const STATUSES = ["TODO", "NEW_LEAD", "TO_SOURCE", "TO_VERIFY", "QUALIFIED", "REJECTED", "ALL"] as const;
type StatusFilter = (typeof STATUSES)[number];
const FILTER_LABEL: Record<StatusFilter, string> = { TODO: "À traiter", NEW_LEAD: "New lead", TO_SOURCE: "To source", TO_VERIFY: "To verify", QUALIFIED: "Qualified", REJECTED: "Rejected", ALL: "Tous" };
const CHECKS = [
  { key: "upc", label: "UPC / EAN identique" },
  { key: "model", label: "Modèle identique" },
  { key: "size", label: "Format / taille identique" },
  { key: "qty", label: "Quantité identique" },
  { key: "variant", label: "Variante identique (couleur, version)" },
] as const;

export function FinderDecision({ candidates, settings, tax, initialStatus, initialAsin }: { candidates: CandidateView[]; settings: FinderSettings; tax: TaxConfig; initialStatus?: string; initialAsin?: string }) {
  const [filter, setFilter] = useState<StatusFilter>((STATUSES as readonly string[]).includes(initialStatus ?? "") ? (initialStatus as StatusFilter) : initialAsin ? "ALL" : "TODO");
  const [query, setQuery] = useState(initialAsin ?? "");
  const [category, setCategory] = useState("");
  // Lien fournisseur : saisi dans l'application, colonne J ou colonne Z de la Sheet
  const [linkFilter, setLinkFilter] = useState<"" | "WITH" | "WITHOUT">("");
  const categories = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of candidates) if (c.categoryId) m.set(c.categoryId, c.category ?? c.categoryId);
    return [...m].sort((a, b) => a[1].localeCompare(b[1], "fr"));
  }, [candidates]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates.filter((c) => {
      if (category && c.categoryId !== category) return false;
      if (linkFilter && (linkFilter === "WITH") !== !!supplierHref(c)) return false;
      const okStatus = filter === "ALL" ? true : filter === "TODO" ? ["TO_SOURCE", "TO_VERIFY", "QUALIFIED"].includes(c.status) : c.status === filter;
      return okStatus && (!q || c.asin.toLowerCase().includes(q) || (c.data.title ?? "").toLowerCase().includes(q) || (c.data.brand ?? "").toLowerCase().includes(q));
    });
  }, [candidates, filter, query, category, linkFilter]);
  const withLinks = useMemo(() => candidates.filter((c) => supplierHref(c)).length, [candidates]);
  const [selected, setSelected] = useState<string | null>(initialAsin ? (candidates.find((c) => c.asin === initialAsin.toUpperCase())?.id ?? null) : null);
  const current = candidates.find((c) => c.id === selected) ?? shown[0] ?? null;
  // Le lead affiché reste sélectionné après un enregistrement (même si la liste change d'ordre)
  useEffect(() => {
    if (!selected && current) setSelected(current.id);
  }, [selected, current]);
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of candidates) m[c.status] = (m[c.status] ?? 0) + 1;
    m.TODO = (m.TO_SOURCE ?? 0) + (m.TO_VERIFY ?? 0) + (m.QUALIFIED ?? 0);
    m.ALL = candidates.length;
    return m;
  }, [candidates]);

  if (!candidates.length)
    return (
      <EmptyState title="Aucun lead Keepa pour l'instant" icon={<Search size={20} />}>
        Lancez une recherche depuis le tableau de bord, ou activez l'automatisation.
      </EmptyState>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {STATUSES.map((s) => (
          <button key={s} type="button" onClick={() => setFilter(s)} className={cn("rounded-sm border px-2.5 py-1 text-xs font-medium", filter === s ? "border-accent bg-accent text-white" : "border-line-strong text-ink-2 hover:text-ink")}>
            {FILTER_LABEL[s]} <span className="tabular-nums opacity-80">{counts[s] ?? 0}</span>
          </button>
        ))}
        <select className="field ml-auto w-auto py-1.5" value={linkFilter} onChange={(e) => setLinkFilter(e.target.value as "" | "WITH" | "WITHOUT")} aria-label="Lien fournisseur">
          <option value="">Avec ou sans lien</option>
          <option value="WITH">Avec lien fournisseur ({withLinks})</option>
          <option value="WITHOUT">Sans lien fournisseur ({candidates.length - withLinks})</option>
        </select>
        <select className="field w-auto py-1.5" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Catégorie">
          <option value="">Toutes les catégories</option>
          {categories.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <input className="field max-w-xs py-1.5" placeholder="ASIN, titre, marque…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher" />
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="max-h-[75vh] overflow-auto rounded-md border border-line bg-surface">
          <table className="table-base">
            <thead>
              <tr>
                <th>Lead</th>
                <th>Statut</th>
                <th className="text-right">BB</th>
                <th className="text-right">Ventes</th>
                <th className="text-right">Vend.</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} onClick={() => setSelected(c.id)} className={cn("cursor-pointer", current?.id === c.id && "bg-accent-soft")}>
                  <td className="max-w-[280px]">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{c.data.title ?? c.asin}</span>
                      {supplierHref(c) && (
                        <a
                          href={supplierHref(c)!}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="shrink-0 text-accent hover:text-accent/80"
                          title={`Lien fournisseur : ${supplierHref(c)}`}
                          aria-label="Ouvrir le lien fournisseur"
                        >
                          <Link2 size={13} />
                        </a>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-ink-3">
                      {c.asin} · {c.category ?? "—"}
                    </div>
                  </td>
                  <td>
                    <FinderStatusBadge status={c.status} />
                  </td>
                  <td className="text-right tabular-nums">{cad(c.evaluation.salePrice)}</td>
                  <td className="text-right tabular-nums">{c.evaluation.sales ?? <span className="text-ink-3">n. p.</span>}</td>
                  <td className="text-right tabular-nums">{c.data.newOffers ?? "—"}</td>
                </tr>
              ))}
              {!shown.length && (
                <tr>
                  <td colSpan={5} className="text-center text-ink-3">
                    Aucun lead dans ce filtre
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {current && <Detail key={current.id} c={current} settings={settings} tax={tax} />}
      </div>
    </div>
  );
}

/** Lien fournisseur à ouvrir : celui saisi dans l'application, sinon celui de la colonne J de la Sheet */
const supplierHref = (c: CandidateView) => sheetLink(c.data.supplierUrl) ?? c.sheetSupplierUrl ?? c.sheetAltUrls[0] ?? null;
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

const numOrNull = (v: string) => {
  const n = Number(v.replace(",", ".").replace(/[^\d.]/g, ""));
  return v.trim() === "" || !Number.isFinite(n) ? null : n;
};
const str = (v: number | null | undefined) => (v == null ? "" : String(v));

function Detail({ c, settings, tax }: { c: CandidateView; settings: FinderSettings; tax: TaxConfig }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [form, setForm] = useState({
    supplierName: c.data.supplierName ?? "",
    supplierUrl: c.data.supplierUrl ?? "",
    supplierPrice: str(c.data.supplierPrice),
    verifiedFees: str(c.data.verifiedFees),
    verifiedSales: str(c.data.verifiedSales),
    notes: c.data.notes ?? "",
    checks: { ...c.data.matchChecks } as Record<string, boolean>,
    matchVerified: !!c.data.matchVerified,
  });
  useEffect(() => setMsg(null), [c.id]);
  const allChecked = CHECKS.every((k) => form.checks[k.key]);
  const live = useMemo(() => {
    const data: CandidateData = {
      ...c.data,
      supplierPrice: numOrNull(form.supplierPrice),
      verifiedFees: numOrNull(form.verifiedFees),
      verifiedSales: numOrNull(form.verifiedSales),
      matchVerified: form.matchVerified && allChecked,
    };
    return evaluateCandidate(data, settings, tax);
  }, [c.data, form, allChecked, settings, tax]);
  const d = c.data;
  const ev = live;

  const save = (extra: { manualReject?: boolean } = {}) =>
    start(async () => {
      const r = await updateFinderCandidate(c.id, {
        supplierName: form.supplierName.trim() || null,
        supplierUrl: form.supplierUrl.trim() || null,
        supplierPrice: numOrNull(form.supplierPrice),
        verifiedFees: numOrNull(form.verifiedFees),
        verifiedSales: numOrNull(form.verifiedSales) == null ? null : Math.round(numOrNull(form.verifiedSales)!),
        matchChecks: form.checks,
        matchVerified: form.matchVerified && allChecked,
        notes: form.notes.trim() || null,
        ...extra,
      });
      setMsg(r.ok ? { ok: true, text: `Enregistré · ${r.status ?? ""}` } : { ok: false, text: r.error });
      router.refresh();
    });

  return (
    <div className="space-y-3 rounded-md border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-serif text-lg leading-snug font-semibold">{d.title ?? c.asin}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-2">
            <a className="link inline-flex items-center gap-1 font-mono" href={`https://www.amazon.ca/dp/${c.asin}`} target="_blank" rel="noreferrer">
              {c.asin} <ExternalLink size={11} />
            </a>
            <a className="link inline-flex items-center gap-1" href={`https://keepa.com/#!product/6-${c.asin}`} target="_blank" rel="noreferrer">
              Keepa <ExternalLink size={11} />
            </a>
            <span>{d.brand ?? "Marque inconnue"}</span>
            <span>· {c.category ?? d.categoryName ?? "—"}</span>
            <Badge tone="accent">Source : Keepa</Badge>
          </div>
        </div>
        <FinderStatusBadge status={ev.status} />
      </div>
      {(ev.reasons.length > 0 || ev.warnings.length > 0) && (
        <ul className="space-y-0.5 text-xs">
          {ev.reasons.map((r) => (
            <li key={r} className={ev.status === "REJECTED" ? "text-critical" : "text-warning"}>
              • {r}
            </li>
          ))}
          {ev.warnings.map((w) => (
            <li key={w} className="text-serious">
              ⚠ {w}
            </li>
          ))}
        </ul>
      )}

      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-ink-2 uppercase">Données Keepa</h3>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
          <Fact label="BB actuelle">{cad(d.buyBox)}</Fact>
          <Fact label="BB moy. 90 j">{cad(d.buyBoxAvg90)}</Fact>
          <Fact label="BB min – max">{d.buyBoxMin != null && d.buyBoxMax != null ? `${cad(d.buyBoxMin)} – ${cad(d.buyBoxMax)}` : "—"}</Fact>
          <Fact label="Ventes / mois">{d.monthlySold != null ? num(d.monthlySold) : <span className="text-warning">non publiées</span>}</Fact>
          <Fact label="Sales Rank">{num(d.salesRank)}</Fact>
          <Fact label="Rank moy. 90 j">{num(d.salesRankAvg90)}</Fact>
          <Fact label="Vendeurs">{d.newOffers ?? "—"}</Fact>
          <Fact label="FBA / FBM">{`${d.fbaOffers ?? "—"} / ${d.fbmOffers ?? "—"}`}</Fact>
          <Fact label="Amazon">{d.amazonSelling ? <span className="text-critical">vend</span> : "absent"}</Fact>
          <Fact label="Note / avis">{`${d.rating ?? "—"} / ${d.reviews ?? "—"}`}</Fact>
          <Fact label="Frais Amazon">{ev.fees != null ? `${cad(ev.fees)}${ev.feesSource === "manual" ? " (vérifiés)" : ""}` : <span className="text-warning">indisponibles</span>}</Fact>
          <Fact label="Variation BB">{pct(ev.variation)}</Fact>
        </dl>
      </section>

      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-ink-2 uppercase">Identification (pour la correspondance)</h3>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
          <Fact label="UPC">{d.upc ?? "—"}</Fact>
          <Fact label="EAN">{d.ean ?? "—"}</Fact>
          <Fact label="Modèle">{d.model ?? "—"}</Fact>
          <Fact label="Format / taille">{d.size ?? "—"}</Fact>
          <Fact label="Quantité">{d.packageQty ?? "—"}</Fact>
          <Fact label="Couleur">{d.color ?? "—"}</Fact>
        </dl>
      </section>

      {(c.sheetSupplierUrl || c.sheetAltUrls.length > 0 || sheetLink(c.data.supplierUrl)) && (
        <section className="rounded-md border border-accent/30 bg-accent-soft px-3 py-2">
          <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-ink-2 uppercase">Lien fournisseur</h3>
          <ul className="space-y-1 text-sm">
            {c.sheetSupplierUrl && (
              <li className="flex flex-wrap items-center gap-x-2">
                <a className="link inline-flex items-center gap-1 font-medium break-all" href={c.sheetSupplierUrl} target="_blank" rel="noreferrer" title={c.sheetSupplierUrl}>
                  {hostOf(c.sheetSupplierUrl)} <ExternalLink size={12} />
                </a>
                <span className="text-[11px] text-ink-3">Sheet KEEPA SOURCING, colonne J</span>
                {!form.supplierUrl.trim() && (
                  <button type="button" className="link text-[11px]" onClick={() => setForm({ ...form, supplierUrl: c.sheetSupplierUrl! })}>
                    utiliser ce lien ci-dessous
                  </button>
                )}
              </li>
            )}
            {c.sheetAltUrls.length > 0 && (
              <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-[11px] text-ink-3">Liens alternatifs (colonne Z) :</span>
                {c.sheetAltUrls.map((u) => (
                  <a key={u} className="link inline-flex items-center gap-1 text-sm break-all" href={u} target="_blank" rel="noreferrer" title={u}>
                    {hostOf(u)} <ExternalLink size={11} />
                  </a>
                ))}
              </li>
            )}
            {sheetLink(c.data.supplierUrl) && sheetLink(c.data.supplierUrl) !== c.sheetSupplierUrl && (
              <li className="flex flex-wrap items-center gap-x-2">
                <a className="link inline-flex items-center gap-1 font-medium break-all" href={sheetLink(c.data.supplierUrl)!} target="_blank" rel="noreferrer" title={c.data.supplierUrl ?? ""}>
                  {hostOf(sheetLink(c.data.supplierUrl)!)} <ExternalLink size={12} />
                </a>
                <span className="text-[11px] text-ink-3">saisi dans l&apos;application</span>
              </li>
            )}
          </ul>
        </section>
      )}

      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-ink-2 uppercase">Chercher chez les fournisseurs</h3>
        {c.links.length ? (
          <ul className="space-y-1 text-sm">
            {(showAll ? c.links : c.links.slice(0, 8)).map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="w-36 shrink-0 font-medium">{s.name}</span>
                {s.links.map((l) => (
                  <a key={l.label} className="link inline-flex items-center gap-0.5 text-xs" href={l.url} target="_blank" rel="noreferrer">
                    {l.label} <ExternalLink size={10} />
                  </a>
                ))}
                {!s.links.length && <span className="text-xs text-ink-3">ni UPC, ni modèle, ni titre</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-ink-3">Aucun fournisseur actif pour cette catégorie (voir les paramètres).</p>
        )}
        {c.links.length > 8 && (
          <button type="button" className="link mt-1 text-xs" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Afficher moins" : `Voir les ${c.links.length} fournisseurs`}
          </button>
        )}
        <p className="mt-1 text-[11px] text-ink-3">Recherche ouverte dans votre navigateur : l'application ne lit pas les sites des fournisseurs.</p>
      </section>

      <section className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-ink-2">
          Fournisseur
          <input className="field mt-0.5" list="finder-suppliers" value={form.supplierName} onChange={(e) => setForm({ ...form, supplierName: e.target.value })} />
          <datalist id="finder-suppliers">
            {settings.suppliers.map((s) => (
              <option key={s.id} value={s.name} />
            ))}
          </datalist>
        </label>
        <label className="text-xs text-ink-2">
          Prix fournisseur ($ CA)
          <input className="field mt-0.5" inputMode="decimal" value={form.supplierPrice} onChange={(e) => setForm({ ...form, supplierPrice: e.target.value })} placeholder={ev.maxSupplierPrice != null ? `max ${ev.maxSupplierPrice}` : ""} />
        </label>
        <label className="text-xs text-ink-2 sm:col-span-2">
          Lien fournisseur
          <span className="mt-0.5 flex items-center gap-2">
            <input className="field" value={form.supplierUrl} onChange={(e) => setForm({ ...form, supplierUrl: e.target.value })} placeholder="https://…" />
            {sheetLink(form.supplierUrl) && (
              <a className="btn-ghost shrink-0 px-2 py-1 text-xs" href={sheetLink(form.supplierUrl)!} target="_blank" rel="noreferrer" title="Ouvrir le lien">
                Ouvrir <ExternalLink size={11} />
              </a>
            )}
          </span>
        </label>
        <label className="text-xs text-ink-2">
          Frais Amazon vérifiés ($, si différents)
          <input className="field mt-0.5" inputMode="decimal" value={form.verifiedFees} onChange={(e) => setForm({ ...form, verifiedFees: e.target.value })} placeholder={ev.feesSource === "keepa" ? `Keepa : ${ev.fees}` : ""} />
        </label>
        <label className="text-xs text-ink-2">
          Ventes / mois vérifiées
          <input className="field mt-0.5" inputMode="numeric" value={form.verifiedSales} onChange={(e) => setForm({ ...form, verifiedSales: e.target.value })} placeholder={d.monthlySold != null ? `Amazon : ${d.monthlySold}` : "non publiées"} />
        </label>
      </section>

      <section className="rounded-sm border border-line p-3">
        <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-ink-2 uppercase">Correspondance exacte</h3>
        <div className="grid gap-1 sm:grid-cols-2">
          {CHECKS.map((k) => (
            <label key={k.key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!!form.checks[k.key]} onChange={(e) => setForm({ ...form, checks: { ...form.checks, [k.key]: e.target.checked }, matchVerified: e.target.checked ? form.matchVerified : false })} />
              {k.label}
            </label>
          ))}
        </div>
        <label className={cn("mt-2 flex items-center gap-2 text-sm font-medium", !allChecked && "text-ink-3")}>
          <input type="checkbox" disabled={!allChecked} checked={form.matchVerified && allChecked} onChange={(e) => setForm({ ...form, matchVerified: e.target.checked })} />
          Correspondance vérifiée
        </label>
      </section>

      <div className="grid grid-cols-2 gap-2 rounded-sm bg-surface-2 p-3 text-sm sm:grid-cols-3">
        <Fact label="Coût total">{cad(ev.totalCost)}</Fact>
        <Fact label="Profit net">{cad(ev.profit)}</Fact>
        <Fact label="ROI net">{pct(ev.roi)}</Fact>
        <Fact label="Écart">{pct(ev.gap)}</Fact>
        <Fact label="Prix fournisseur max">{cad(ev.maxSupplierPrice)}</Fact>
        <Fact label="Ventes retenues">{ev.sales != null ? `${ev.sales}${ev.salesSource === "manual" ? " (vérifiées)" : ""}` : "—"}</Fact>
      </div>
      <p className="text-[11px] text-ink-3">
        Critères : profit ≥ {settings.profitMin} $, ROI ≥ {settings.roiMin} %, écart ≥ {settings.gapMin} % (écart = (prix Amazon − prix fournisseur) / prix Amazon). QUALIFIED seulement avec prix fournisseur, correspondance et frais vérifiés.
      </p>

      <label className="block text-xs text-ink-2">
        Notes
        <textarea className="field mt-0.5 min-h-16" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={pending} onClick={() => save()}>
          <Save size={15} /> {pending ? "Enregistrement…" : "Enregistrer"}
        </button>
        {d.manualReject ? (
          <button type="button" className="btn-ghost" disabled={pending} onClick={() => save({ manualReject: false })}>
            <RotateCcw size={15} /> Remettre en traitement
          </button>
        ) : (
          <button type="button" className="btn-ghost text-critical" disabled={pending} onClick={() => save({ manualReject: true })}>
            <XCircle size={15} /> Écarter
          </button>
        )}
        {msg && <span className={cn("text-xs", msg.ok ? "text-good" : "text-critical")}>{msg.text}</span>}
        {c.updatedBy && <span className="ml-auto text-[11px] text-ink-3">Dernière saisie : {c.updatedBy === "partner" ? "partenaire" : "propriétaire"}</span>}
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-ink-3">{label}</dt>
      <dd className="truncate tabular-nums">{children}</dd>
    </div>
  );
}

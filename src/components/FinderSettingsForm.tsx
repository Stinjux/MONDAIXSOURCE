"use client";
// Paramètres de Keepa Product Finder : enregistrés en base, modifiables sans redéploiement.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Save, Trash2 } from "lucide-react";
import { saveFinderSettingsAction } from "@/app/(app)/keepa-finder/actions";
import { WEEKDAYS, type FinderCategory, type FinderSettings, type FinderSupplier } from "@/lib/finderSettings";
import { Card, cn } from "./ui";

type NumKey = { [K in keyof FinderSettings]: FinderSettings[K] extends number | null ? K : never }[keyof FinderSettings];

function Num({ value, onChange, step = "any", placeholder }: { value: number | null; onChange: (v: number | null) => void; step?: string; placeholder?: string }) {
  return (
    <input
      type="number"
      step={step}
      className="field py-1.5"
      value={value ?? ""}
      placeholder={placeholder ?? "aucune limite"}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
    />
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block text-xs text-ink-2">
      <span className="font-medium text-ink">{label}</span>
      <div className="mt-0.5">{children}</div>
      {hint && <span className="mt-0.5 block text-[11px] text-ink-3">{hint}</span>}
    </label>
  );
}

const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;

export function FinderSettingsForm({ initial }: { initial: FinderSettings }) {
  const router = useRouter();
  const [s, setS] = useState<FinderSettings>(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof FinderSettings>(k: K, v: FinderSettings[K]) => setS((p) => ({ ...p, [k]: v }));
  const num = (k: NumKey, label: string, hint?: string, placeholder?: string) => (
    <Field label={label} hint={hint}>
      <Num value={s[k] as number | null} onChange={(v) => set(k, v as never)} placeholder={placeholder} />
    </Field>
  );
  const setCat = (i: number, patch: Partial<FinderCategory>) => set("categories", s.categories.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const setSup = (i: number, patch: Partial<FinderSupplier>) => set("suppliers", s.suppliers.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const save = () =>
    start(async () => {
      const r = await saveFinderSettingsAction(s);
      setMsg(r.ok ? { ok: true, text: r.message ?? "Enregistré" } : { ok: false, text: r.error });
      router.refresh();
    });

  return (
    <div className="space-y-4">
      <Card title="Objectif et calendrier">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Automatisation">
            <label className="flex items-center gap-2 py-1.5 text-sm">
              <input type="checkbox" checked={s.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Recherche automatique activée
            </label>
          </Field>
          <Field label="Fréquence">
            <select className="field py-1.5" value={s.schedule.frequency} onChange={(e) => set("schedule", { ...s.schedule, frequency: e.target.value as "WEEKLY" | "DAILY" })}>
              <option value="WEEKLY">Chaque semaine</option>
              <option value="DAILY">Chaque jour</option>
            </select>
          </Field>
          <Field label="Jour">
            <select className="field py-1.5" disabled={s.schedule.frequency === "DAILY"} value={s.schedule.weekday} onChange={(e) => set("schedule", { ...s.schedule, weekday: Number(e.target.value) })}>
              {WEEKDAYS.slice(1).map((d, i) => (
                <option key={d} value={i + 1}>
                  {d}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Heure (Montréal)">
            <select className="field py-1.5" value={s.schedule.hour} onChange={(e) => set("schedule", { ...s.schedule, hour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {h} h
                </option>
              ))}
            </select>
          </Field>
          {num("weeklyTarget", "Objectif de leads / semaine")}
          {num("weeklyMax", "Plafond / semaine", "Seuls les produits au nombre de vendeurs prioritaire dépassent l'objectif")}
          {num("prioritySellersMin", "Vendeurs prioritaires : de")}
          {num("prioritySellersMax", "… à")}
          {num("tokenBudget", "Budget de jetons par recherche")}
          {num("maxPages", "Pages lues par catégorie et par passe", "100 produits par page")}
        </div>
      </Card>

      <Card title="Filtres Keepa natifs (appliqués par Keepa, avant tout coût d'analyse)">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {num("priceMin", "Prix Amazon (Buy Box) min. $")}
          {num("priceMax", "Prix Amazon max. $")}
          {num("sellersMin", "Vendeurs (neufs) min.")}
          {num("sellersMax", "Vendeurs max.")}
          {num("fbaMin", "Vendeurs FBA min.")}
          {num("fbaMax", "Vendeurs FBA max.")}
          {num("fbmMin", "Vendeurs FBM min.")}
          {num("fbmMax", "Vendeurs FBM max.")}
          {num("monthlySalesMin", "Ventes / mois min.", "« X achetés le mois dernier » publié par Amazon")}
          {num("salesRankMax", "Sales Rank actuel max.", "Sert aussi quand Amazon ne publie pas les ventes")}
          {num("salesRankAvgMax", "Sales Rank moyen max.", "Sur la période d'historique")}
          <Field label="Période d'historique">
            <select className="field py-1.5" value={s.historyDays} onChange={(e) => set("historyDays", Number(e.target.value))}>
              {[30, 90, 180].map((d) => (
                <option key={d} value={d}>
                  {d} jours
                </option>
              ))}
            </select>
          </Field>
          {num("ratingMin", "Note min. (sur 5)")}
          {num("reviewsMin", "Nombre d'avis min.")}
          <Field label="Amazon vendeur">
            <label className="flex items-center gap-2 py-1.5 text-sm">
              <input type="checkbox" checked={s.excludeAmazon} onChange={(e) => set("excludeAmazon", e.target.checked)} /> Exclure les produits vendus par Amazon
            </label>
          </Field>
          <Field label="Catégories exclues (identifiants Keepa)" hint="Séparés par des virgules">
            <input
              key={s.excludedCategoryIds.join(",")}
              className="field py-1.5"
              defaultValue={s.excludedCategoryIds.join(", ")}
              onBlur={(e) => set("excludedCategoryIds", e.target.value.split(/[,\s]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0))}
            />
          </Field>
        </div>
      </Card>

      <Card title="Critères calculés (après analyse, par l'application)">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {num("roiMin", "ROI net min. %")}
          {num("profitMin", "Profit net min. $")}
          {num("gapMin", "Écart fournisseur / Amazon min. %", "(prix Amazon − prix fournisseur) / prix Amazon")}
          {num("buyBoxVariationMax", "Variation Buy Box max. %", "Buy Box actuelle vs sa moyenne")}
          {num("priceStabilityMax", "Stabilité du prix max. %", "(BB la plus haute − la plus basse) / moyenne, sur la période")}
          <Field label="Marques exclues" hint="Séparées par des virgules (Keepa ne sait pas exclure une marque)">
            <input
              key={s.excludedBrands.join(",")}
              className="field py-1.5"
              defaultValue={s.excludedBrands.join(", ")}
              onBlur={(e) => set("excludedBrands", e.target.value.split(",").map((b) => b.trim()).filter(Boolean))}
            />
          </Field>
        </div>
      </Card>

      <Card
        title="Catégories"
        padded={false}
        action={
          <button
            type="button"
            className="btn-ghost px-2.5 py-1 text-xs"
            onClick={() => set("categories", [...s.categories, { id: newId("cat"), name: "Nouvelle catégorie", match: "", keepaId: null, root: true, enabled: false, salesRankMax: null, priceMin: null, priceMax: null, sellersMin: null, sellersMax: null, monthlySalesMin: null }])}
          >
            <Plus size={13} /> Ajouter
          </button>
        }
      >
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Active</th>
                <th>Nom</th>
                <th>Nom Amazon.ca (Keepa)</th>
                <th>ID Keepa</th>
                <th>Niveau</th>
                <th>Rank max</th>
                <th>Prix min</th>
                <th>Prix max</th>
                <th>Vend. min</th>
                <th>Vend. max</th>
                <th>Ventes min</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {s.categories.map((c, i) => (
                <tr key={c.id}>
                  <td>
                    <input type="checkbox" checked={c.enabled} onChange={(e) => setCat(i, { enabled: e.target.checked })} aria-label={`Activer ${c.name}`} />
                  </td>
                  <td>
                    <input className="field w-40 py-1" value={c.name} onChange={(e) => setCat(i, { name: e.target.value })} />
                  </td>
                  <td>
                    <input className="field w-52 py-1" value={c.match} onChange={(e) => setCat(i, { match: e.target.value })} placeholder="ex. Tools & Home Improvement" />
                  </td>
                  <td>
                    <input className={cn("field w-32 py-1", c.keepaId == null && "border-warning")} type="number" value={c.keepaId ?? ""} placeholder="lu chez Keepa" onChange={(e) => setCat(i, { keepaId: e.target.value === "" ? null : Number(e.target.value) })} />
                  </td>
                  <td>
                    <select className="field w-28 py-1" value={c.root ? "root" : "sub"} onChange={(e) => setCat(i, { root: e.target.value === "root" })}>
                      <option value="root">Racine</option>
                      <option value="sub">Sous-catégorie</option>
                    </select>
                  </td>
                  {(["salesRankMax", "priceMin", "priceMax", "sellersMin", "sellersMax", "monthlySalesMin"] as const).map((k) => (
                    <td key={k}>
                      <input className="field w-24 py-1" type="number" step="any" value={c[k] ?? ""} placeholder="général" onChange={(e) => setCat(i, { [k]: e.target.value === "" ? null : Number(e.target.value) })} />
                    </td>
                  ))}
                  <td>
                    <button type="button" className="btn-ghost px-2 py-1" title="Retirer cette catégorie" onClick={() => set("categories", s.categories.filter((_, j) => j !== i))}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-4 py-2 text-[11px] text-ink-3">
          ID Keepa vide : il est lu chez Keepa (catégories racines d'Amazon.ca) au début de la prochaine recherche, d'après le nom Amazon.ca. Une sous-catégorie demande son identifiant (keepa.com → Categories). « général » = réglage général ci-dessus.
        </p>
      </Card>

      <Card
        title="Fournisseurs"
        padded={false}
        action={
          <button type="button" className="btn-ghost px-2.5 py-1 text-xs" onClick={() => set("suppliers", [...s.suppliers, { id: newId("sup"), name: "", searchUrl: "https://", categories: [], enabled: true }])}>
            <Plus size={13} /> Ajouter
          </button>
        }
      >
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Actif</th>
                <th>Nom</th>
                <th>Adresse de recherche ({"{q}"} = UPC, modèle ou titre)</th>
                <th>Catégories (vide = toutes)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {s.suppliers.map((sup, i) => (
                <tr key={sup.id}>
                  <td>
                    <input type="checkbox" checked={sup.enabled} onChange={(e) => setSup(i, { enabled: e.target.checked })} aria-label={`Activer ${sup.name}`} />
                  </td>
                  <td>
                    <input className="field w-40 py-1" value={sup.name} onChange={(e) => setSup(i, { name: e.target.value })} />
                  </td>
                  <td>
                    <input className="field w-[420px] py-1 font-mono text-xs" value={sup.searchUrl} onChange={(e) => setSup(i, { searchUrl: e.target.value })} />
                  </td>
                  <td>
                    <select
                      multiple
                      className="field h-20 w-48 py-1 text-xs"
                      value={sup.categories}
                      onChange={(e) => setSup(i, { categories: Array.from(e.target.selectedOptions).map((o) => o.value) })}
                    >
                      {s.categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button type="button" className="btn-ghost px-2 py-1" title="Retirer ce fournisseur" onClick={() => set("suppliers", s.suppliers.filter((_, j) => j !== i))}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-4 py-2 text-[11px] text-ink-3">Recherche semi-automatique : l'application prépare les liens, vous ouvrez la page du fournisseur et saisissez le prix. Aucun site n'est lu automatiquement.</p>
      </Card>

      <div className="sticky bottom-0 flex items-center gap-3 border-t border-line bg-surface/95 py-3 backdrop-blur">
        <button type="button" className="btn-primary" disabled={pending} onClick={save}>
          <Save size={15} /> {pending ? "Enregistrement…" : "Enregistrer les paramètres"}
        </button>
        <button type="button" className="btn-ghost" disabled={pending} onClick={() => setS(initial)}>
          Annuler les changements
        </button>
        {msg && <span className={cn("text-xs", msg.ok ? "text-good" : "text-critical")}>{msg.text}</span>}
      </div>
    </div>
  );
}

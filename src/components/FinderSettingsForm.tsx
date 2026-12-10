"use client";
// Paramètres de Keepa Product Finder : enregistrés en base, modifiables sans redéploiement.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, RefreshCw, Save, Search, Trash2 } from "lucide-react";
import { findAmazonCategories, reloadAmazonCategories, saveFinderSettingsAction } from "@/app/(app)/keepa-finder/actions";
import { MAX_SUPPLIERS, WEEKDAYS, supplierDomain, type FinderCategory, type FinderSettings, type FinderSupplier } from "@/lib/finderSettings";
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

// Explication affichée par le « ? » de chaque champ
const HELP: Record<string, string> = {
  Automatisation: "Coché : l'app lance la recherche toute seule selon le calendrier. Décoché : seulement avec le bouton « Lancer une recherche » du tableau de bord.",
  Fréquence: "Une recherche par semaine ou chaque jour. L'objectif de leads reste compté par semaine.",
  Jour: "Jour de la recherche automatique (quand la fréquence est « chaque semaine »).",
  "Heure (Montréal)": "Heure de Montréal à laquelle la recherche automatique démarre.",
  "Objectif de leads / semaine": "Objectif minimum : si la recherche se termine sous ce nombre, l'historique le signale. Les critères ne sont jamais assouplis pour l'atteindre : s'il n'y a pas assez de bons produits, il y aura moins de leads.",
  "Leads / semaine, puis vérification": "Nombre de leads cherchés chaque semaine, pour tous les produits qui respectent vos paramètres, répartis entre les catégories actives (chacune a sa part ; la catégorie cherchée en premier change chaque semaine ; les places non prises vont aux autres catégories, à tour de rôle). Une fois atteint (ou la recherche épuisée), la recherche s'arrête et les jetons Keepa passent à la vérification de tous les leads. Un lead jamais analysé (nouveau lead des Sheets ou du Finder) passe toujours avant tout, même pendant la recherche. Ensuite : d'abord ceux que vous avez validés (MondaixSource et Finder), puis les autres leads actifs, puis les rejetés et achetés.",
  "Revérifier les leads Finder (jours)": "Pendant la vérification, chaque lead du Finder (sauf écarté à la main ou déjà dans vos leads MondaixSource) est relu chez Keepa au plus une fois par période, les validés en premier ; un lead jamais analysé est repris : prix, vendeurs, ventes, Amazon. Son statut et la colonne « Dernière vérification » de KEEPA SOURCING sont mis à jour, et les changements vont dans l'historique.",
  "Vendeurs prioritaires : de": "Les produits qui ont entre ce nombre et le suivant de vendeurs sont cherchés en premier (moins de concurrence pour la Buy Box).",
  "… à": "Nombre maximum de vendeurs des produits prioritaires.",
  "Budget de jetons par recherche": "Jetons Keepa qu'une recherche peut utiliser au maximum ; elle s'arrête une fois le budget atteint. Avec environ 1 jeton par minute, 1 500 jetons ≈ une journée.",
  "Pages lues par catégorie et par passe": "Une page = 100 produits trouvés par Keepa dans une catégorie (environ 11 jetons). Plus de pages = plus de produits, mais plus de jetons.",
  "Prix Amazon (Buy Box) min. $": "Prix actuel de la Buy Box sur Amazon.ca. Les produits moins chers sont ignorés par Keepa.",
  "Prix Amazon max. $": "Prix actuel de la Buy Box sur Amazon.ca. Les produits plus chers sont ignorés par Keepa.",
  "Vendeurs (neufs) min.": "Nombre minimum de vendeurs qui offrent le produit neuf (concurrence totale).",
  "Vendeurs max.": "Nombre maximum de vendeurs qui offrent le produit neuf. Au-delà, trop de concurrence.",
  "Vendeurs FBA min.": "Nombre minimum de vendeurs expédiés par Amazon (FBA). Vide = aucune limite.",
  "Vendeurs FBA max.": "Nombre maximum de vendeurs expédiés par Amazon (FBA). Vide = aucune limite.",
  "Vendeurs FBM min.": "Nombre minimum de vendeurs qui expédient eux-mêmes (FBM). Vide = aucune limite.",
  "Vendeurs FBM max.": "Nombre maximum de vendeurs qui expédient eux-mêmes (FBM). Vide = aucune limite.",
  "Ventes / mois min.": "Ventes du mois dernier publiées par Amazon (« 100+ achetés le mois dernier »). Un produit sans chiffre publié est quand même cherché grâce au Sales Rank, puis marqué « à vérifier ».",
  "Sales Rank actuel max.": "Classement des ventes dans la catégorie : plus le chiffre est bas, plus le produit se vend. Ex. 30 000 = parmi les 30 000 produits qui se vendent le mieux.",
  "Sales Rank moyen max.": "Même chose, en moyenne sur la période d'historique : écarte les produits qui ne se vendent bien que depuis quelques jours. Vide = aucune limite.",
  "Période d'historique": "Nombre de jours utilisés pour les moyennes : Sales Rank moyen, stabilité du prix, part de Buy Box d'Amazon.",
  "Note min. (sur 5)": "Note moyenne minimum des clients, sur 5 étoiles.",
  "Nombre d'avis min.": "Nombre minimum d'évaluations des clients.",
  "Amazon vendeur": "Écarte les produits vendus par Amazon lui-même : il gagne presque toujours la Buy Box.",
  "Catégories exclues (identifiants Keepa)": "Numéros Keepa de catégories à ne jamais chercher (ex. une sous-catégorie à éviter), séparés par des virgules.",
  "ROI net min. %": "Retour sur investissement : profit net ÷ prix fournisseur. Ex. 20 % = 2 $ de profit pour 10 $ d'achat.",
  "Profit net min. $": "Profit par unité après les frais Amazon et les taxes (selon votre réglage de taxes).",
  "Écart fournisseur / Amazon min. %": "Différence entre le prix Amazon et le prix fournisseur, en % du prix Amazon. Ex. Amazon 40 $, fournisseur 20 $ → 50 %.",
  "Variation Buy Box max. %": "Écart entre la Buy Box actuelle et sa moyenne. Une grosse variation = prix qui bouge beaucoup en ce moment.",
  "Stabilité du prix max. %": "Écart entre la Buy Box la plus haute et la plus basse sur la période, en % de la moyenne. Plus c'est bas, plus le prix est stable. Vide = aucune limite.",
  "Marques exclues": "Marques à ignorer (ex. marques restreintes), séparées par des virgules. Vérifié après l'analyse Keepa, car Keepa ne sait pas exclure une marque.",
  "Catégorie Keepa (Amazon.ca)": "Catégorie d'Amazon.ca où chercher, choisie dans la liste de Keepa.",
  "ID Keepa": "Numéro de la catégorie chez Keepa, rempli automatiquement selon le choix.",
  "Rank max": "Sales Rank maximum pour cette catégorie seulement. « général » = le réglage général.",
  "Prix min": "Prix Amazon minimum pour cette catégorie seulement. « général » = le réglage général.",
  "Prix max": "Prix Amazon maximum pour cette catégorie seulement. « général » = le réglage général.",
  "Vend. min": "Nombre minimum de vendeurs pour cette catégorie seulement. « général » = le réglage général.",
  "Vend. max": "Nombre maximum de vendeurs pour cette catégorie seulement. « général » = le réglage général.",
  "Ventes min": "Ventes / mois minimum pour cette catégorie seulement. « général » = le réglage général.",
  "Ajout automatique": "Chaque commerce présent dans un lien fournisseur de vos Sheets (LEADS, OUT OF STOCK) rejoint cette liste, au plus tard 15 minutes après la synchronisation. Recherche par la page du commerce si elle est connue, sinon par Google limité à son site. Jamais Amazon ; un commerce retiré à la main n'est pas rajouté. Maximum 300 fournisseurs.",
  "Adresse de recherche": "Page de recherche du fournisseur. {q} est remplacé par l'UPC, le modèle ou le titre du produit.",
  "Catégories (vide = toutes)": "Catégories où ce fournisseur est proposé. Ctrl (ou Cmd) + clic pour en choisir plusieurs ; aucune = toutes.",
};

/** Petit « ? » : explication au survol, au focus clavier ou au clic (téléphone). */
export function Help({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="group relative ml-1 inline-flex align-middle" onMouseLeave={() => setOpen(false)}>
      <span
        role="button"
        tabIndex={0}
        aria-label={`Aide : ${text}`}
        className="grid size-4 cursor-help place-items-center rounded-full border border-line-strong text-[10px] leading-none font-semibold text-ink-3 normal-case hover:border-accent hover:text-accent focus:border-accent focus:text-accent focus:outline-none"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        onBlur={() => setOpen(false)}
      >
        ?
      </span>
      <span
        role="tooltip"
        className={cn(
          "pointer-events-none absolute top-5 left-1/2 z-30 w-64 -translate-x-1/2 rounded-sm border border-line-strong bg-surface p-2 text-left text-[11px] leading-snug font-normal tracking-normal whitespace-normal text-ink normal-case shadow-lg",
          open ? "block" : "hidden group-hover:block group-focus-within:block",
        )}
      >
        {text}
      </span>
    </span>
  );
}

/** En-tête de colonne avec son « ? » */
function Th({ children, help }: { children: string; help?: string }) {
  const text = help ?? HELP[children];
  return (
    <th>
      {children}
      {text && <Help text={text} />}
    </th>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  const help = HELP[label];
  return (
    <label className="block text-xs text-ink-2">
      <span className="font-medium text-ink">{label}</span>
      {help && <Help text={help} />}
      <div className="mt-0.5">{children}</div>
      {hint && <span className="mt-0.5 block text-[11px] text-ink-3">{hint}</span>}
    </label>
  );
}

const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;

type AmazonCategory = { catId: number; name: string; parent: number; root: boolean };

export function FinderSettingsForm({ initial, amazonCategories, categoriesAt, keepaConfigured }: { initial: FinderSettings; amazonCategories: AmazonCategory[]; categoriesAt: string | null; keepaConfigured: boolean }) {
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
          {num("weeklyMax", "Leads / semaine, puis vérification")}
          {num("recheckDays", "Revérifier les leads Finder (jours)")}
          {num("prioritySellersMin", "Vendeurs prioritaires : de")}
          {num("prioritySellersMax", "… à")}
          {num("tokenBudget", "Budget de jetons par recherche")}
          {num("maxPages", "Pages lues par catégorie et par passe")}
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
          {num("monthlySalesMin", "Ventes / mois min.")}
          {num("salesRankMax", "Sales Rank actuel max.")}
          {num("salesRankAvgMax", "Sales Rank moyen max.")}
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
          <Field label="Catégories exclues (identifiants Keepa)">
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
          {num("gapMin", "Écart fournisseur / Amazon min. %")}
          {num("buyBoxVariationMax", "Variation Buy Box max. %")}
          {num("priceStabilityMax", "Stabilité du prix max. %")}
          <Field label="Marques exclues">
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
        action={<CategoryPicker roots={amazonCategories} at={categoriesAt} configured={keepaConfigured} taken={s.categories} onAdd={(c) => set("categories", [...s.categories, c])} />}
      >
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Active</th>
                <Th>Catégorie Keepa (Amazon.ca)</Th>
                <Th>ID Keepa</Th>
                <Th>Rank max</Th>
                <Th>Prix min</Th>
                <Th>Prix max</Th>
                <Th>Vend. min</Th>
                <Th>Vend. max</Th>
                <Th>Ventes min</Th>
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
                    <AmazonCategorySelect roots={amazonCategories} c={c} onChange={(patch) => setCat(i, patch)} />
                  </td>
                  <td className="text-xs tabular-nums">
                    {amazonCategories.length ? (
                      <span className={cn(c.keepaId == null && "text-warning")}>
                        {c.keepaId ?? "à choisir"}
                        {!c.root && <span className="ml-1 text-ink-3">(sous-catégorie)</span>}
                      </span>
                    ) : (
                      <input className={cn("field w-32 py-1", c.keepaId == null && "border-warning")} type="number" value={c.keepaId ?? ""} placeholder="lu chez Keepa" onChange={(e) => setCat(i, { keepaId: e.target.value === "" ? null : Number(e.target.value) })} />
                    )}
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
          Le nom de chaque catégorie se choisit dans le menu déroulant (catégories Keepa d'Amazon.ca) : l'identifiant suit. Une sous-catégorie s'ajoute avec « Chercher ». « général » = réglage général ci-dessus.
        </p>
      </Card>

      <Card
        title={`Fournisseurs (${s.suppliers.length} / ${MAX_SUPPLIERS})`}
        padded={false}
        action={
          <button
            type="button"
            className="btn-ghost px-2.5 py-1 text-xs"
            disabled={s.suppliers.length >= MAX_SUPPLIERS}
            onClick={() => set("suppliers", [...s.suppliers, { id: newId("sup"), name: "", searchUrl: "https://", categories: [], enabled: true }])}
          >
            <Plus size={13} /> Ajouter
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-xs text-ink-2">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={s.autoSuppliers} onChange={(e) => set("autoSuppliers", e.target.checked)} />
            Ajouter automatiquement chaque commerce des liens fournisseurs de MondaixSource
            <Help text={HELP["Ajout automatique"]} />
          </label>
          {s.ignoredSupplierDomains.length > 0 && (
            <span>
              {s.ignoredSupplierDomains.length} commerce(s) retiré(s) à la main, jamais rajouté(s){" "}
              <button type="button" className="link" onClick={() => set("ignoredSupplierDomains", [])} title={s.ignoredSupplierDomains.join(", ")}>
                les autoriser de nouveau
              </button>
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Actif</th>
                <th>Nom</th>
                <Th help={HELP["Adresse de recherche"]}>Adresse de recherche</Th>
                <Th>Catégories (vide = toutes)</Th>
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
                    {sup.auto && <span className="ml-1.5 rounded-sm border border-accent/30 px-1 text-[10px] text-accent" title="Ajouté depuis un lien fournisseur de MondaixSource">auto</span>}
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
                    <button type="button" className="btn-ghost px-2 py-1" title="Retirer ce fournisseur" onClick={() => {
                        // Un commerce retiré n'est jamais rajouté automatiquement
                        const domain = supplierDomain(sup);
                        setS((p) => ({
                          ...p,
                          suppliers: p.suppliers.filter((_, j) => j !== i),
                          ignoredSupplierDomains: domain && !p.ignoredSupplierDomains.includes(domain) ? [...p.ignoredSupplierDomains, domain] : p.ignoredSupplierDomains,
                        }));
                      }}>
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

/** Catégorie d'une ligne : menu déroulant des noms de catégories Keepa (Amazon.ca). Le nom affiché et
 *  l'identifiant suivent le choix. Sans liste Keepa : saisie libre du nom. */
function AmazonCategorySelect({ roots, c, onChange }: { roots: AmazonCategory[]; c: FinderCategory; onChange: (patch: Partial<FinderCategory>) => void }) {
  if (!roots.length)
    return <input className="field w-60 py-1" value={c.match} onChange={(e) => onChange({ match: e.target.value, name: e.target.value })} placeholder="ex. Tools & Home Improvement" aria-label="Nom de la catégorie Amazon.ca" />;
  const known = roots.some((r) => r.catId === c.keepaId);
  // Sous-catégorie ajoutée par la recherche : gardée comme choix en tête de liste
  const extra = c.keepaId != null && !known;
  return (
    <select
      className={cn("field w-64 py-1", c.keepaId == null && "border-warning")}
      value={c.keepaId != null ? String(c.keepaId) : ""}
      onChange={(e) => {
        const r = roots.find((x) => String(x.catId) === e.target.value);
        if (r) onChange({ keepaId: r.catId, match: r.name, name: r.name, root: true });
      }}
      aria-label={`Catégorie Keepa de la ligne ${c.name}`}
    >
      {c.keepaId == null && (
        <option value="" disabled>
          {c.match ? `${c.match} (à confirmer)` : "— Choisir —"}
        </option>
      )}
      {extra && <option value={String(c.keepaId)}>{c.match || c.name}</option>}
      {roots.map((r) => (
        <option key={r.catId} value={r.catId}>
          {r.name}
        </option>
      ))}
    </select>
  );
}

/** Ajout d'une catégorie : menu déroulant des catégories d'Amazon.ca, ou recherche d'une sous-catégorie chez Keepa. */
function CategoryPicker({ roots: initialRoots, at, configured, taken, onAdd }: { roots: AmazonCategory[]; at: string | null; configured: boolean; taken: FinderCategory[]; onAdd: (c: FinderCategory) => void }) {
  const [roots, setRoots] = useState(initialRoots);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<AmazonCategory[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const used = new Set(taken.map((c) => c.keepaId).filter((x): x is number => x != null));
  const add = (r: AmazonCategory) => {
    onAdd({ id: newId("cat"), name: r.name, match: r.name, keepaId: r.catId, root: r.root, enabled: true, salesRankMax: null, priceMin: null, priceMax: null, sellersMin: null, sellersMax: null, monthlySalesMin: null });
    setResults(null);
    setTerm("");
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <select
          className="field w-64 py-1 text-xs"
          value=""
          disabled={!roots.length}
          onChange={(e) => {
            const r = roots.find((x) => String(x.catId) === e.target.value);
            if (r) add(r);
          }}
          aria-label="Ajouter une catégorie Amazon.ca"
        >
          <option value="">{roots.length ? "+ Ajouter une catégorie Amazon.ca…" : "Liste des catégories non chargée"}</option>
          {roots.map((r) => (
            <option key={r.catId} value={r.catId} disabled={used.has(r.catId)}>
              {r.name}
              {used.has(r.catId) ? " (déjà ajoutée)" : ""}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn-ghost px-2 py-1 text-xs"
          disabled={pending || !configured}
          title={at ? `Liste lue chez Keepa le ${new Date(at).toLocaleDateString("fr-CA")} · relire (1 jeton)` : "Lire la liste chez Keepa (1 jeton)"}
          onClick={() =>
            start(async () => {
              const r = await reloadAmazonCategories();
              if (r.ok) setRoots(r.roots);
              setErr(r.ok ? null : r.error);
            })
          }
        >
          <RefreshCw size={12} className={cn(pending && "animate-spin")} />
        </button>
        <input className="field w-44 py-1 text-xs" placeholder="Sous-catégorie (ex. Wrenches)" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Chercher une sous-catégorie" />
        <button
          type="button"
          className="btn-ghost px-2.5 py-1 text-xs"
          disabled={pending || !configured || term.trim().length < 3}
          title="Recherche chez Keepa (1 jeton)"
          onClick={() =>
            start(async () => {
              const r = await findAmazonCategories(term);
              setResults(r.ok ? r.results : null);
              setErr(r.ok ? (r.results.length ? null : "Aucune catégorie trouvée") : r.error);
            })
          }
        >
          <Search size={12} /> Chercher
        </button>
      </div>
      {err && <span className="text-[11px] text-critical">{err}</span>}
      {results && results.length > 0 && (
        <select
          className="field w-80 py-1 text-xs"
          value=""
          onChange={(e) => {
            const r = results.find((x) => String(x.catId) === e.target.value);
            if (r) add(r);
          }}
          aria-label="Résultats de la recherche de catégories"
        >
          <option value="">{results.length} résultat(s) : choisir pour ajouter…</option>
          {results.map((r) => (
            <option key={r.catId} value={r.catId} disabled={used.has(r.catId)}>
              {r.name} · {r.root ? "racine" : "sous-catégorie"} · {r.catId}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

// Keepa Product Finder : réglages (modifiables dans l'interface, enregistrés en base, AppSetting
// « finder.settings »). Fonctions pures : valeurs par défaut et lecture sûre d'un réglage enregistré.
//
// Les catégories sont identifiées par leur nom Amazon.ca : leur identifiant Keepa réel est lu chez Keepa
// (liste des catégories racines d'Amazon.ca) au premier passage, puis enregistré ici. Aucun identifiant
// n'est inventé.

export const FINDER_SETTINGS_KEY = "finder.settings";

export type FinderCategory = {
  /** Identifiant interne (stable) */
  id: string;
  /** Nom affiché */
  name: string;
  /** Nom de la catégorie Amazon.ca cherché chez Keepa (ex. « Tools & Home Improvement ») */
  match: string;
  /** Identifiant Keepa réel (null tant qu'il n'a pas été lu chez Keepa) */
  keepaId: number | null;
  /** Catégorie racine (true) ou sous-catégorie (false) */
  root: boolean;
  enabled: boolean;
  /** Réglages propres à la catégorie ; null = réglage général */
  salesRankMax: number | null;
  priceMin: number | null;
  priceMax: number | null;
  sellersMin: number | null;
  sellersMax: number | null;
  monthlySalesMin: number | null;
};

export type FinderSupplier = {
  id: string;
  name: string;
  /** Adresse de recherche ; {q} est remplacé par le code UPC, le modèle ou le titre */
  searchUrl: string;
  /** Catégories (id interne) où ce fournisseur est proposé ; vide = toutes */
  categories: string[];
  enabled: boolean;
  /** Ajouté automatiquement depuis un lien fournisseur de MondaixSource */
  auto?: boolean;
};

/** Nombre maximum de fournisseurs dans la liste (au-delà, l'ajout automatique s'arrête) */
export const MAX_SUPPLIERS = 300;

export type FinderSchedule = { frequency: "WEEKLY" | "DAILY"; /** 1 = lundi … 7 = dimanche */ weekday: number; hour: number };

export type FinderSettings = {
  /** Recherche automatique activée */
  enabled: boolean;
  /** Objectif minimum de leads par semaine (signalé s'il n'est pas atteint), puis plafond : une fois le plafond
   *  atteint, la recherche s'arrête et les jetons Keepa passent à la vérification */
  weeklyTarget: number;
  weeklyMax: number;
  /** Vérification : chaque lead du Finder encore actif est revérifié chez Keepa tous les N jours */
  recheckDays: number;
  /** Nombre de vendeurs prioritaire (cherché en premier, seul autorisé au-delà de l'objectif) */
  prioritySellersMin: number;
  prioritySellersMax: number;
  // --- Critères (les filtres Keepa natifs et les critères calculés sont séparés dans finder.ts) ---
  monthlySalesMin: number;
  roiMin: number;
  profitMin: number;
  /** Écart minimum (%) entre le prix Amazon et le prix fournisseur */
  gapMin: number;
  priceMin: number;
  priceMax: number;
  sellersMin: number;
  sellersMax: number;
  fbaMin: number | null;
  fbaMax: number | null;
  fbmMin: number | null;
  fbmMax: number | null;
  /** Sales Rank actuel maximum (utilisé aussi quand Amazon ne publie pas les ventes) */
  salesRankMax: number | null;
  /** Sales Rank moyen maximum sur la période d'historique */
  salesRankAvgMax: number | null;
  /** Variation maximum (%) entre la Buy Box actuelle et sa moyenne sur la période */
  buyBoxVariationMax: number | null;
  /** Stabilité : écart maximum (%) entre la Buy Box la plus haute et la plus basse de la période */
  priceStabilityMax: number | null;
  /** Période d'historique (jours) : 30, 90 ou 180 */
  historyDays: number;
  ratingMin: number | null;
  reviewsMin: number | null;
  excludeAmazon: boolean;
  /** Jetons Keepa maximum par recherche */
  tokenBudget: number;
  /** Pages de résultats lues au plus par catégorie et par passe (100 ASIN par page) */
  maxPages: number;
  schedule: FinderSchedule;
  excludedBrands: string[];
  /** Identifiants de catégories Keepa exclues */
  excludedCategoryIds: number[];
  categories: FinderCategory[];
  suppliers: FinderSupplier[];
  /** Ajouter à la liste chaque nouveau commerce des liens fournisseurs de MondaixSource */
  autoSuppliers: boolean;
  /** Commerces retirés à la main : jamais rajoutés automatiquement */
  ignoredSupplierDomains: string[];
};

const category = (id: string, name: string, match: string): FinderCategory => ({
  id, name, match, keepaId: null, root: true, enabled: true,
  salesRankMax: null, priceMin: null, priceMax: null, sellersMin: null, sellersMax: null, monthlySalesMin: null,
});

// Recherche par site (Google) pour les fournisseurs sans page de recherche publique connue
const siteSearch = (domain: string) => `https://www.google.com/search?q=site%3A${domain}+{q}`;

export const DEFAULT_FINDER_SETTINGS: FinderSettings = {
  enabled: false,
  weeklyTarget: 100,
  weeklyMax: 150,
  recheckDays: 7,
  prioritySellersMin: 2,
  prioritySellersMax: 10,
  monthlySalesMin: 50,
  roiMin: 20,
  profitMin: 2,
  gapMin: 45,
  priceMin: 15,
  priceMax: 150,
  sellersMin: 2,
  sellersMax: 15,
  fbaMin: null,
  fbaMax: null,
  fbmMin: null,
  fbmMax: null,
  salesRankMax: 30000,
  salesRankAvgMax: null,
  buyBoxVariationMax: 30,
  priceStabilityMax: null,
  historyDays: 90,
  ratingMin: 3.8,
  reviewsMin: 20,
  excludeAmazon: true,
  tokenBudget: 1500,
  maxPages: 3,
  schedule: { frequency: "WEEKLY", weekday: 1, hour: 9 },
  excludedBrands: [],
  excludedCategoryIds: [],
  categories: [
    category("tools", "Outils et rénovation", "Tools & Home Improvement"),
    category("beauty", "Beauté", "Beauty & Personal Care"),
    category("automotive", "Automobile", "Automotive"),
    category("sports", "Sports et plein air", "Sports & Outdoors"),
    { ...category("pets", "Animaux", "Pet Supplies"), enabled: false },
  ],
  suppliers: [
    { id: "canadiantire", name: "Canadian Tire", searchUrl: "https://www.canadiantire.ca/en/search-results.html?q={q}", categories: [], enabled: true },
    { id: "walmart", name: "Walmart Canada", searchUrl: "https://www.walmart.ca/en/search?q={q}", categories: [], enabled: true },
    { id: "homedepot", name: "Home Depot Canada", searchUrl: "https://www.homedepot.ca/search?q={q}", categories: [], enabled: true },
    { id: "carzilla", name: "Carzilla", searchUrl: siteSearch("carzilla.ca"), categories: ["automotive"], enabled: true },
    { id: "petmeds", name: "PetMedsDirect", searchUrl: siteSearch("petmedsdirect.ca"), categories: ["pets"], enabled: true },
  ],
  autoSuppliers: true,
  ignoredSupplierDomains: [],
};

// --- Lecture sûre ---

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const numIn = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : typeof v === "string" && v.trim() !== "" ? numIn(Number(v.replace(",", ".")), min, max) : undefined;
const num = (v: unknown, fallback: number, min: number, max: number) => numIn(v, min, max) ?? fallback;
/** Nombre facultatif : null / vide = pas de limite */
const opt = (v: unknown, fallback: number | null, min: number, max: number): number | null =>
  v === null || v === "" ? null : v === undefined ? fallback : (numIn(v, min, max) ?? fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const text = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

function parseCategory(v: unknown, used: Set<string>): FinderCategory | null {
  const o = obj(v);
  const name = text(o.name, 80);
  const match = text(o.match, 120) || name;
  const keepaId = numIn(o.keepaId, 1, Number.MAX_SAFE_INTEGER);
  if (!name || (!match && keepaId == null)) return null;
  let id = text(o.id, 40) || slug(name) || "categorie";
  while (used.has(id)) id = `${id}-2`;
  used.add(id);
  return {
    id, name, match, keepaId: keepaId != null ? Math.round(keepaId) : null, root: bool(o.root, true), enabled: bool(o.enabled, true),
    salesRankMax: opt(o.salesRankMax, null, 1, 10_000_000),
    priceMin: opt(o.priceMin, null, 0, 100_000),
    priceMax: opt(o.priceMax, null, 0, 100_000),
    sellersMin: opt(o.sellersMin, null, 0, 1000),
    sellersMax: opt(o.sellersMax, null, 0, 1000),
    monthlySalesMin: opt(o.monthlySalesMin, null, 0, 1_000_000),
  };
}

function parseSupplier(v: unknown, used: Set<string>): FinderSupplier | null {
  const o = obj(v);
  const name = text(o.name, 60);
  const searchUrl = text(o.searchUrl, 300);
  if (!name || !/^https:\/\/[^\s]+$/i.test(searchUrl)) return null;
  let id = text(o.id, 40) || slug(name) || "fournisseur";
  while (used.has(id)) id = `${id}-2`;
  used.add(id);
  const categories = Array.isArray(o.categories) ? o.categories.map((c) => text(c, 40)).filter(Boolean) : [];
  return { id, name, searchUrl, categories, enabled: bool(o.enabled, true), ...(o.auto === true ? { auto: true } : {}) };
}

/** Réglages enregistrés (ou envoyés par le formulaire) → réglages complets et valides. */
export function parseFinderSettings(value: unknown): FinderSettings {
  const v = obj(value);
  const d = DEFAULT_FINDER_SETTINGS;
  const s = obj(v.schedule);
  const weeklyTarget = Math.round(num(v.weeklyTarget, d.weeklyTarget, 1, 1000));
  const prioritySellersMin = Math.round(num(v.prioritySellersMin, d.prioritySellersMin, 0, 1000));
  const sellersMin = Math.round(num(v.sellersMin, d.sellersMin, 0, 1000));
  const priceMin = num(v.priceMin, d.priceMin, 0, 100_000);
  const usedCat = new Set<string>();
  const usedSup = new Set<string>();
  const categories = Array.isArray(v.categories) ? v.categories.map((c) => parseCategory(c, usedCat)).filter((c): c is FinderCategory => !!c) : d.categories;
  const suppliers = (Array.isArray(v.suppliers) ? v.suppliers.map((c) => parseSupplier(c, usedSup)).filter((c): c is FinderSupplier => !!c) : d.suppliers).slice(0, MAX_SUPPLIERS);
  const history = Math.round(num(v.historyDays, d.historyDays, 30, 180));
  return {
    enabled: bool(v.enabled, d.enabled),
    weeklyTarget,
    weeklyMax: Math.max(weeklyTarget, Math.round(num(v.weeklyMax, d.weeklyMax, 1, 1000))),
    recheckDays: Math.round(num(v.recheckDays, d.recheckDays, 1, 90)),
    prioritySellersMin,
    prioritySellersMax: Math.max(prioritySellersMin, Math.round(num(v.prioritySellersMax, d.prioritySellersMax, 0, 1000))),
    monthlySalesMin: Math.round(num(v.monthlySalesMin, d.monthlySalesMin, 0, 1_000_000)),
    roiMin: num(v.roiMin, d.roiMin, 0, 1000),
    profitMin: num(v.profitMin, d.profitMin, 0, 100_000),
    gapMin: num(v.gapMin, d.gapMin, 0, 100),
    priceMin,
    priceMax: Math.max(priceMin, num(v.priceMax, d.priceMax, 0, 100_000)),
    sellersMin,
    sellersMax: Math.max(sellersMin, Math.round(num(v.sellersMax, d.sellersMax, 0, 1000))),
    fbaMin: opt(v.fbaMin, d.fbaMin, 0, 1000),
    fbaMax: opt(v.fbaMax, d.fbaMax, 0, 1000),
    fbmMin: opt(v.fbmMin, d.fbmMin, 0, 1000),
    fbmMax: opt(v.fbmMax, d.fbmMax, 0, 1000),
    salesRankMax: opt(v.salesRankMax, d.salesRankMax, 1, 10_000_000),
    salesRankAvgMax: opt(v.salesRankAvgMax, d.salesRankAvgMax, 1, 10_000_000),
    buyBoxVariationMax: opt(v.buyBoxVariationMax, d.buyBoxVariationMax, 0, 1000),
    priceStabilityMax: opt(v.priceStabilityMax, d.priceStabilityMax, 0, 1000),
    historyDays: history <= 30 ? 30 : history <= 90 ? 90 : 180,
    ratingMin: opt(v.ratingMin, d.ratingMin, 0, 5),
    reviewsMin: opt(v.reviewsMin, d.reviewsMin, 0, 10_000_000),
    excludeAmazon: bool(v.excludeAmazon, d.excludeAmazon),
    tokenBudget: Math.round(num(v.tokenBudget, d.tokenBudget, 20, 1_000_000)),
    maxPages: Math.round(num(v.maxPages, d.maxPages, 1, 50)),
    schedule: {
      frequency: s.frequency === "DAILY" ? "DAILY" : "WEEKLY",
      weekday: Math.round(num(s.weekday, d.schedule.weekday, 1, 7)),
      hour: Math.round(num(s.hour, d.schedule.hour, 0, 23)),
    },
    excludedBrands: Array.isArray(v.excludedBrands) ? [...new Set(v.excludedBrands.map((b) => text(b, 80)).filter(Boolean))] : d.excludedBrands,
    excludedCategoryIds: Array.isArray(v.excludedCategoryIds)
      ? [...new Set(v.excludedCategoryIds.map((c) => numIn(c, 1, Number.MAX_SAFE_INTEGER)).filter((c): c is number => c != null).map(Math.round))]
      : d.excludedCategoryIds,
    categories,
    suppliers,
    autoSuppliers: bool(v.autoSuppliers, d.autoSuppliers),
    ignoredSupplierDomains: Array.isArray(v.ignoredSupplierDomains)
      ? [...new Set(v.ignoredSupplierDomains.map((x) => text(x, 120).toLowerCase()).filter(Boolean))].slice(0, 2000)
      : d.ignoredSupplierDomains,
  };
}

// --- Fournisseurs ajoutés depuis les liens de MondaixSource ---

// Pages de recherche connues ; les autres commerces passent par une recherche Google limitée à leur site
const KNOWN_SEARCH: Record<string, string> = {
  "walmart.ca": "https://www.walmart.ca/en/search?q={q}",
  "canadiantire.ca": "https://www.canadiantire.ca/en/search-results.html?q={q}",
  "homedepot.ca": "https://www.homedepot.ca/search?q={q}",
  "bestbuy.ca": "https://www.bestbuy.ca/en-ca/search?search={q}",
  "costco.ca": "https://www.costco.ca/CatalogSearch?keyword={q}",
};

/** Domaine d'un fournisseur de la liste (celui de sa recherche, ou du site visé par la recherche Google). */
export function supplierDomain(sup: Pick<FinderSupplier, "searchUrl">): string | null {
  try {
    const u = new URL(sup.searchUrl.replace("{q}", "x"));
    const site = /site:([a-z0-9.-]+)/i.exec(decodeURIComponent(u.search));
    const host = (site ? site[1] : u.hostname).toLowerCase().replace(/^www\./, "");
    return host.includes(".") ? host : null;
  } catch {
    return null;
  }
}

const isAmazon = (domain: string) => /(^|\.)amazon\.[a-z.]+$/.test(domain) || domain === "amzn.to";

/** Ajoute les commerces des liens fournisseurs (du plus utilisé au moins utilisé) qui ne sont pas encore dans la liste.
 *  Jamais Amazon, jamais un commerce retiré à la main ; s'arrête à MAX_SUPPLIERS. */
export function mergeLeadSuppliers(s: FinderSettings, stores: { domain: string; name: string; count: number }[]): { settings: FinderSettings; added: FinderSupplier[]; full: boolean } {
  if (!s.autoSuppliers) return { settings: s, added: [], full: false };
  const have = new Set(s.suppliers.map(supplierDomain).filter((d): d is string => !!d));
  const ignored = new Set(s.ignoredSupplierDomains);
  const used = new Set(s.suppliers.map((x) => x.id));
  const added: FinderSupplier[] = [];
  let full = false;
  for (const st of [...stores].sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))) {
    const domain = st.domain.toLowerCase().replace(/^www\./, "");
    if (!domain.includes(".") || have.has(domain) || ignored.has(domain) || isAmazon(domain)) continue;
    if (s.suppliers.length + added.length >= MAX_SUPPLIERS) {
      full = true;
      break;
    }
    let id = slug(domain) || "fournisseur";
    while (used.has(id)) id = `${id}-2`;
    used.add(id);
    have.add(domain);
    added.push({ id, name: (st.name || domain).slice(0, 60), searchUrl: KNOWN_SEARCH[domain] ?? siteSearch(domain), categories: [], enabled: true, auto: true });
  }
  return { settings: added.length ? { ...s, suppliers: [...s.suppliers, ...added] } : s, added, full };
}

/** Critères effectifs d'une catégorie (réglages propres, sinon généraux). */
export function categoryCriteria(s: FinderSettings, c: FinderCategory) {
  return {
    salesRankMax: c.salesRankMax ?? s.salesRankMax,
    priceMin: c.priceMin ?? s.priceMin,
    priceMax: c.priceMax ?? s.priceMax,
    sellersMin: c.sellersMin ?? s.sellersMin,
    sellersMax: c.sellersMax ?? s.sellersMax,
    monthlySalesMin: c.monthlySalesMin ?? s.monthlySalesMin,
  };
}

export const WEEKDAYS = ["", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

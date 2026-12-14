// Keepa Product Finder : logique pure (testée). Aucun appel réseau ni accès à la base ici.
//
// Deux familles de critères, séparées :
//  * Filtres Keepa natifs (envoyés à /query, appliqués par Keepa avant tout coût d'enrichissement) :
//    prix Buy Box, Sales Rank actuel et moyen, nombre de vendeurs (neufs, FBA, FBM), ventes du mois
//    publiées par Amazon, note, nombre d'avis, Amazon absent, catégories incluses / exclues.
//  * Critères calculés (après enrichissement, par l'application) : frais Amazon, profit, ROI, écart
//    fournisseur / Amazon, variation et stabilité de la Buy Box, marques exclues (Keepa ne permet pas
//    d'exclure une marque), part de Buy Box d'Amazon.
//
// Règles de données : aucun prix fournisseur, aucune vente mensuelle ni aucun frais n'est inventé.
// Une donnée absente laisse le produit « à sourcer » ou « à vérifier », jamais « qualifié ».

import { amazonBuyBoxShare, KEEPA_DOMAIN_CA } from "./keepa";
import { maxCost, preliminaryProfit, type TaxConfig } from "./profit";
import { addDaysToKey, localDateKey, zonedParts, zonedTimeToUtc } from "./dates";
import { categoryCriteria, type FinderCategory, type FinderSchedule, type FinderSettings } from "./finderSettings";

export const FINDER_PER_PAGE = 100;
/** Coût d'une requête /query chez Keepa (environ 10 jetons + 1 par 100 ASIN) */
export const FINDER_QUERY_COST = 11;
/** Coût estimé d'un produit enrichi (/product avec Buy Box), affiné avec les réponses */
export const FINDER_PRODUCT_COST = 3;
/** Un produit analysé il y a moins de 7 jours n'est pas redemandé à Keepa */
export const FINDER_CACHE_DAYS = 7;

export type FinderStatus = "NEW_LEAD" | "TO_SOURCE" | "TO_VERIFY" | "QUALIFIED" | "REJECTED" | "DUPLICATE";
export const STATUS_LABELS: Record<FinderStatus, string> = {
  NEW_LEAD: "NEW LEAD",
  TO_SOURCE: "TO SOURCE",
  TO_VERIFY: "TO VERIFY",
  QUALIFIED: "QUALIFIED",
  REJECTED: "REJECTED",
  DUPLICATE: "DUPLICATE",
};

// --- Lecture d'un produit Keepa (données utiles au Finder) ---

// Index des types Keepa (stats.current / avgN)
const I = { AMAZON: 0, SALES: 3, COUNT_NEW: 11, RATING: 16, COUNT_REVIEWS: 17, BUY_BOX: 18, COUNT_FBA: 34, COUNT_FBM: 35 };

export type FinderProduct = {
  asin: string;
  title: string | null;
  brand: string | null;
  categoryName: string | null;
  rootCategory: string | null;
  upc: string | null;
  ean: string | null;
  model: string | null;
  size: string | null;
  color: string | null;
  packageQty: number | null;
  buyBox: number | null;
  buyBoxAvg90: number | null;
  buyBoxMin: number | null;
  buyBoxMax: number | null;
  amazonSelling: boolean;
  amazonBuyBoxPct: number | null;
  newOffers: number | null;
  fbaOffers: number | null;
  fbmOffers: number | null;
  salesRank: number | null;
  salesRankAvg90: number | null;
  monthlySold: number | null;
  rating: number | null;
  reviews: number | null;
  fbaFee: number | null;
  referralPct: number | null;
};

type Num = number | null | undefined;
const at = (arr: unknown, i: number): Num => (Array.isArray(arr) && typeof arr[i] === "number" ? (arr[i] as number) : null);
const cents = (v: Num) => (typeof v === "number" && v >= 0 ? Math.round(v) / 100 : null);
const count = (v: Num) => (typeof v === "number" && v >= 0 ? v : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : null);
const firstCode = (v: unknown) => (Array.isArray(v) ? v.map(str).find((x): x is string => !!x) ?? null : null);
/** minInInterval / maxInInterval : [heure Keepa, valeur] par type de prix */
const pairValue = (arr: unknown, i: number): Num => {
  const p = Array.isArray(arr) ? arr[i] : null;
  return Array.isArray(p) && typeof p[1] === "number" ? p[1] : null;
};

export function parseFinderProduct(p: Record<string, unknown>): FinderProduct | null {
  const asin = typeof p.asin === "string" ? p.asin.trim().toUpperCase() : null;
  if (!asin) return null;
  const stats = (p.stats && typeof p.stats === "object" ? p.stats : {}) as Record<string, unknown>;
  const fees = (p.fbaFees && typeof p.fbaFees === "object" ? p.fbaFees : {}) as Record<string, unknown>;
  const tree = Array.isArray(p.categoryTree) ? (p.categoryTree as Record<string, unknown>[]) : [];
  const leaf = tree.length ? tree[tree.length - 1] : null;
  const amazonPrice = cents(at(stats.current, I.AMAZON));
  const referral = typeof p.referralFeePercentage === "number" ? p.referralFeePercentage : typeof p.referralFeePercent === "number" ? p.referralFeePercent : null;
  const pickPack = typeof fees.pickAndPackFee === "number" && fees.pickAndPackFee > 0 ? fees.pickAndPackFee / 100 : null;
  const rating = count(at(stats.current, I.RATING));
  const qty = typeof p.packageQuantity === "number" && p.packageQuantity > 0 ? p.packageQuantity : typeof p.numberOfItems === "number" && p.numberOfItems > 0 ? p.numberOfItems : null;
  return {
    asin,
    title: str(p.title),
    brand: str(p.brand) ?? str(p.manufacturer),
    categoryName: leaf ? str(leaf.name) : null,
    rootCategory: typeof p.rootCategory === "number" && p.rootCategory > 0 ? String(p.rootCategory) : null,
    upc: firstCode(p.upcList),
    ean: firstCode(p.eanList),
    model: str(p.model) ?? str(p.partNumber),
    size: str(p.size),
    color: str(p.color),
    packageQty: qty,
    buyBox: cents(at(stats.current, I.BUY_BOX)),
    buyBoxAvg90: cents(at(stats.avg90, I.BUY_BOX)),
    buyBoxMin: cents(pairValue(stats.minInInterval, I.BUY_BOX)),
    buyBoxMax: cents(pairValue(stats.maxInInterval, I.BUY_BOX)),
    amazonSelling: p.availabilityAmazon === 0 || amazonPrice != null,
    amazonBuyBoxPct: amazonBuyBoxShare(stats),
    newOffers: count(at(stats.current, I.COUNT_NEW)),
    fbaOffers: count(at(stats.current, I.COUNT_FBA)),
    fbmOffers: count(at(stats.current, I.COUNT_FBM)),
    salesRank: count(at(stats.current, I.SALES)),
    salesRankAvg90: count(at(stats.avg90, I.SALES)),
    monthlySold: typeof p.monthlySold === "number" && p.monthlySold > 0 ? p.monthlySold : null,
    rating: rating != null ? rating / 10 : null,
    reviews: count(at(stats.current, I.COUNT_REVIEWS)),
    fbaFee: pickPack,
    referralPct: referral != null && referral > 0 && referral < 50 ? referral : null,
  };
}

// --- Requête Keepa (filtres natifs) ---

/** Passes de recherche, dans l'ordre : ventes publiées d'abord, nombre de vendeurs prioritaire d'abord. */
export const FINDER_PASSES = [
  { soldKnown: true, priority: true, label: "Ventes publiées · vendeurs prioritaires" },
  { soldKnown: true, priority: false, label: "Ventes publiées · autres vendeurs" },
  { soldKnown: false, priority: true, label: "Sales Rank · vendeurs prioritaires" },
  { soldKnown: false, priority: false, label: "Sales Rank · autres vendeurs" },
] as const;

/** Tranches du nombre de vendeurs pour une passe (priorité : 2–10 ; autres : le reste de 2–15). */
export function sellerRanges(s: FinderSettings, cat: FinderCategory, priority: boolean): [number, number][] {
  const c = categoryCriteria(s, cat);
  const lo = Math.max(c.sellersMin, s.prioritySellersMin);
  const hi = Math.min(c.sellersMax, s.prioritySellersMax);
  if (priority) return lo <= hi ? [[lo, hi]] : [];
  if (lo > hi) return [[c.sellersMin, c.sellersMax]];
  const out: [number, number][] = [];
  if (c.sellersMin < lo) out.push([c.sellersMin, lo - 1]);
  if (c.sellersMax > hi) out.push([hi + 1, c.sellersMax]);
  return out;
}

export type FinderStep = { pass: number; page: number; categoryId: string; sellers: [number, number] };

/** Plan complet d'une recherche (stable pendant toute la recherche, même après une interruption). */
export function finderPlan(s: FinderSettings, rotation = 0): FinderStep[] {
  const active = s.categories.filter((c) => c.enabled && c.keepaId != null);
  // Rotation : la catégorie cherchée en premier change chaque semaine
  const r = active.length ? ((rotation % active.length) + active.length) % active.length : 0;
  const cats = [...active.slice(r), ...active.slice(0, r)];
  const steps: FinderStep[] = [];
  FINDER_PASSES.forEach((pass, i) => {
    for (let page = 0; page < s.maxPages; page++)
      for (const cat of cats) for (const sellers of sellerRanges(s, cat, pass.priority)) steps.push({ pass: i, page, categoryId: cat.id, sellers });
  });
  return steps;
}

/** Part de chaque catégorie active dans les leads de la semaine (répartition entre catégories, 1re ronde). */
export function categoryShare(s: FinderSettings): number {
  const n = s.categories.filter((c) => c.enabled && c.keepaId != null).length;
  return n ? Math.ceil(s.weeklyMax / n) : s.weeklyMax;
}

/** Entrelace par catégorie : le 1er de chaque catégorie, puis le 2e, etc. (2e ronde, places restantes). */
export function interleaveByCategory<T extends { category: string | null }>(items: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const k = it.category ?? "";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(it);
  }
  const out: T[] = [];
  for (let i = 0; out.length < items.length; i++) for (const g of groups.values()) if (g[i]) out.push(g[i]);
  return out;
}

/** Numéro de semaine (pour faire tourner l'ordre des catégories) à partir de la clé « AAAA-MM-JJ » du lundi */
export const weekNumber = (week: string) => Math.floor(Date.parse(`${week}T12:00:00Z`) / (7 * 86_400_000)) || 0;

/** Clé d'une suite de pages (une fois la dernière page atteinte, les suivantes sont sautées) */
export const stepSeries = (st: FinderStep) => `${st.pass}|${st.categoryId}|${st.sellers.join("-")}`;

/** Filtres natifs Keepa (/query, domaine Amazon.ca). Prix en centimes, note ×10. */
export function finderSelection(s: FinderSettings, step: FinderStep): Record<string, unknown> {
  const cat = s.categories.find((c) => c.id === step.categoryId);
  if (!cat || cat.keepaId == null) throw new Error(`Catégorie sans identifiant Keepa : ${step.categoryId}`);
  const c = categoryCriteria(s, cat);
  const pass = FINDER_PASSES[step.pass];
  const q: Record<string, unknown> = {
    current_BUY_BOX_SHIPPING_gte: Math.round(c.priceMin * 100),
    current_BUY_BOX_SHIPPING_lte: Math.round(c.priceMax * 100),
    current_COUNT_NEW_gte: step.sellers[0],
    current_COUNT_NEW_lte: step.sellers[1],
    current_SALES_gte: 1,
    sort: [["current_SALES", "asc"]],
    perPage: FINDER_PER_PAGE,
    page: step.page,
  };
  if (cat.root) q.rootCategory = [String(cat.keepaId)];
  else q.categories_include = [cat.keepaId];
  if (s.excludedCategoryIds.length) q.categories_exclude = s.excludedCategoryIds;
  if (c.salesRankMax != null) q.current_SALES_lte = c.salesRankMax;
  if (s.salesRankAvgMax != null) q[`avg${s.historyDays}_SALES_lte`] = s.salesRankAvgMax;
  if (pass.soldKnown) q.monthlySold_gte = c.monthlySalesMin;
  if (s.fbaMin != null) q.offerCountFBA_gte = s.fbaMin;
  if (s.fbaMax != null) q.offerCountFBA_lte = s.fbaMax;
  if (s.fbmMin != null) q.offerCountFBM_gte = s.fbmMin;
  if (s.fbmMax != null) q.offerCountFBM_lte = s.fbmMax;
  if (s.ratingMin != null) q.current_RATING_gte = Math.round(s.ratingMin * 10);
  if (s.reviewsMin != null) q.current_COUNT_REVIEWS_gte = s.reviewsMin;
  if (s.excludeAmazon) {
    // -1 = Amazon n'a aucune offre ; et Amazon ne détient pas la Buy Box
    q.availabilityAmazon = [-1];
    q.buyBoxIsAmazon = false;
  }
  return q;
}

export const finderQueryPath = (selection: Record<string, unknown>) =>
  `/query?domain=${KEEPA_DOMAIN_CA}&selection=${encodeURIComponent(JSON.stringify(selection))}`;

/** Leads encore permis cette semaine : jusqu'au plafond (150 par défaut) pour tous les produits ; une fois atteint,
 *  les jetons Keepa passent à la vérification. Les critères ne sont jamais assouplis pour atteindre l'objectif. */
export function weeklyRoom(s: FinderSettings, leadsThisWeek: number): number {
  return Math.max(0, s.weeklyMax - leadsThisWeek);
}

// --- Catégories : identifiants réels lus chez Keepa ---

export const looseName = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]/gi, "").toLowerCase();

export type KeepaCategory = { catId: number; name: string; parent: number; root: boolean };

/** Catégories d'une réponse Keepa (/category ou /search?type=category), triées par nom. */
export function parseKeepaCategories(json: unknown): KeepaCategory[] {
  const j = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const raw = j.categories && typeof j.categories === "object" ? Object.values(j.categories as Record<string, Record<string, unknown>>) : [];
  return raw
    .filter((c) => c && typeof c.catId === "number" && c.catId > 0 && typeof c.name === "string" && c.name.trim())
    .map((c) => {
      const parent = typeof c.parent === "number" ? c.parent : 0;
      return { catId: c.catId as number, name: (c.name as string).trim(), parent, root: parent === 0 };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

/** Associe les catégories sans identifiant aux catégories racines d'Amazon.ca renvoyées par Keepa.
 *  Une correspondance ambiguë ou absente laisse l'identifiant vide (à saisir dans les paramètres). */
export function resolveCategoryIds(
  categories: FinderCategory[],
  roots: { catId: number; name: string }[],
): { categories: FinderCategory[]; resolved: { id: string; keepaId: number; name: string }[]; missing: string[] } {
  const resolved: { id: string; keepaId: number; name: string }[] = [];
  const missing: string[] = [];
  const out = categories.map((c) => {
    if (c.keepaId != null || !c.match) return c;
    const want = looseName(c.match);
    let hits = roots.filter((r) => looseName(r.name) === want);
    if (!hits.length) hits = roots.filter((r) => looseName(r.name).startsWith(want) || want.startsWith(looseName(r.name)));
    if (hits.length !== 1) {
      if (c.enabled) missing.push(c.name);
      return c;
    }
    resolved.push({ id: c.id, keepaId: hits[0].catId, name: hits[0].name });
    return { ...c, keepaId: hits[0].catId, root: true };
  });
  return { categories: out, resolved, missing };
}

// --- Doublons ---

export type DuplicatePlace = "LEADS" | "FINDER" | "SHEET";
export const DUPLICATE_LABELS: Record<DuplicatePlace, string> = {
  LEADS: "déjà dans les leads de l'application",
  FINDER: "déjà trouvé par Keepa Product Finder",
  SHEET: "déjà dans un onglet de la Sheet MondaixSource",
};

/** Sépare les ASIN nouveaux des doublons (avant tout enrichissement, donc sans coût de jetons). */
export function splitDuplicates(asins: string[], known: Record<DuplicatePlace, Set<string>>) {
  const fresh: string[] = [];
  const duplicates: { asin: string; where: DuplicatePlace }[] = [];
  const seen = new Set<string>();
  for (const raw of asins) {
    const asin = raw.trim().toUpperCase();
    if (!asin || seen.has(asin)) continue;
    seen.add(asin);
    const where = (["LEADS", "FINDER", "SHEET"] as DuplicatePlace[]).find((k) => known[k].has(asin));
    if (where) duplicates.push({ asin, where });
    else fresh.push(asin);
  }
  return { fresh, duplicates };
}

// --- Évaluation d'un lead (critères calculés et statut) ---

export type CandidateData = Partial<Omit<FinderProduct, "asin">> & {
  asin: string;
  searchCategory?: string | null;
  enrichedAt?: Date | null;
  manualReject?: boolean;
  supplierName?: string | null;
  supplierUrl?: string | null;
  supplierPrice?: number | null;
  verifiedFees?: number | null;
  verifiedSales?: number | null;
  matchVerified?: boolean;
};

export type Evaluation = {
  status: Exclude<FinderStatus, "DUPLICATE">;
  /** Raisons du statut (rejet, ou ce qu'il reste à faire) */
  reasons: string[];
  warnings: string[];
  salePrice: number | null;
  fees: number | null;
  feesSource: "keepa" | "manual" | null;
  sales: number | null;
  salesSource: "amazon" | "manual" | null;
  profit: number | null;
  roi: number | null;
  gap: number | null;
  totalCost: number | null;
  /** Prix fournisseur maximum respectant profit, ROI et écart minimums */
  maxSupplierPrice: number | null;
  variation: number | null;
  stability: number | null;
};

const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2).replace(".", ","));
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const brandKey = (s: string) => looseName(s);

export function evaluateCandidate(c: CandidateData, s: FinderSettings, tax: TaxConfig): Evaluation {
  const cat = s.categories.find((x) => x.id === c.searchCategory);
  const crit = cat ? categoryCriteria(s, cat) : categoryCriteria(s, { salesRankMax: null, priceMin: null, priceMax: null, sellersMin: null, sellersMax: null, monthlySalesMin: null } as FinderCategory);
  const salePrice = c.buyBoxAvg90 ?? c.buyBox ?? null;
  const keepaFees = isNum(c.fbaFee) && isNum(c.referralPct) && salePrice != null ? round(salePrice * (c.referralPct / 100) + c.fbaFee) : null;
  const fees = isNum(c.verifiedFees) ? c.verifiedFees : keepaFees;
  const feesSource = isNum(c.verifiedFees) ? "manual" : keepaFees != null ? "keepa" : null;
  const sales = isNum(c.verifiedSales) ? c.verifiedSales : isNum(c.monthlySold) ? c.monthlySold : null;
  const salesSource = isNum(c.verifiedSales) ? "manual" : isNum(c.monthlySold) ? "amazon" : null;
  const cost = isNum(c.supplierPrice) && c.supplierPrice > 0 ? c.supplierPrice : null;
  const p = cost != null ? preliminaryProfit({ salePrice, costPrice: cost, fbaFee: fees, estimatedSales: sales }, tax) : null;
  const profit = p?.profit != null ? round(p.profit) : null;
  const roi = p?.roi != null ? round(p.roi, 1) : null;
  const gap = cost != null && salePrice ? round(((salePrice - cost) / salePrice) * 100, 1) : null;
  const byGap = salePrice != null ? Math.floor(salePrice * (1 - s.gapMin / 100) * 100) / 100 : null;
  const byProfit = maxCost({ salePrice, fbaFee: fees }, { minProfit: s.profitMin, minRoi: s.roiMin }, tax);
  const maxSupplierPrice = byProfit != null && byGap != null ? Math.min(byProfit, byGap) : null;
  const variation = isNum(c.buyBox) && isNum(c.buyBoxAvg90) && c.buyBoxAvg90 > 0 ? round((Math.abs(c.buyBox - c.buyBoxAvg90) / c.buyBoxAvg90) * 100, 1) : null;
  const stability = isNum(c.buyBoxMin) && isNum(c.buyBoxMax) && isNum(c.buyBoxAvg90) && c.buyBoxAvg90 > 0 ? round(((c.buyBoxMax - c.buyBoxMin) / c.buyBoxAvg90) * 100, 1) : null;

  const base = { warnings: [] as string[], salePrice, fees, feesSource, sales, salesSource, profit, roi, gap, totalCost: cost != null && fees != null ? round(cost + fees) : null, maxSupplierPrice, variation, stability } as const;
  const warnings: string[] = [];
  if (isNum(c.amazonBuyBoxPct) && c.amazonBuyBoxPct > 0) warnings.push(`Amazon a eu la Buy Box ${Math.round(c.amazonBuyBoxPct)} % du temps`);

  // 1. Critères non respectés (seulement avec une donnée connue)
  const reject: string[] = [];
  if (c.manualReject) reject.push("Écarté à la main");
  if (s.excludeAmazon && c.amazonSelling) reject.push("Amazon vend ce produit");
  if (c.brand && s.excludedBrands.some((b) => brandKey(b) === brandKey(c.brand!))) reject.push(`Marque exclue : ${c.brand}`);
  if (c.rootCategory && s.excludedCategoryIds.includes(Number(c.rootCategory))) reject.push("Catégorie exclue");
  if (isNum(c.buyBox) && (c.buyBox < crit.priceMin || c.buyBox > crit.priceMax)) reject.push(`Prix Amazon ${fmt(c.buyBox)} $ hors de ${fmt(crit.priceMin)}–${fmt(crit.priceMax)} $`);
  if (isNum(c.newOffers) && (c.newOffers < crit.sellersMin || c.newOffers > crit.sellersMax)) reject.push(`${c.newOffers} vendeurs (hors de ${crit.sellersMin}–${crit.sellersMax})`);
  if (isNum(c.fbaOffers) && ((s.fbaMin != null && c.fbaOffers < s.fbaMin) || (s.fbaMax != null && c.fbaOffers > s.fbaMax))) reject.push(`${c.fbaOffers} vendeurs FBA hors limites`);
  if (isNum(c.fbmOffers) && ((s.fbmMin != null && c.fbmOffers < s.fbmMin) || (s.fbmMax != null && c.fbmOffers > s.fbmMax))) reject.push(`${c.fbmOffers} vendeurs FBM hors limites`);
  if (s.ratingMin != null && isNum(c.rating) && c.rating < s.ratingMin) reject.push(`Note ${fmt(c.rating)} < ${fmt(s.ratingMin)}`);
  if (s.reviewsMin != null && isNum(c.reviews) && c.reviews < s.reviewsMin) reject.push(`${c.reviews} avis < ${s.reviewsMin}`);
  if (crit.salesRankMax != null && isNum(c.salesRank) && c.salesRank > crit.salesRankMax) reject.push(`Sales Rank ${c.salesRank} > ${crit.salesRankMax}`);
  if (s.salesRankAvgMax != null && isNum(c.salesRankAvg90) && c.salesRankAvg90 > s.salesRankAvgMax) reject.push(`Sales Rank moyen ${c.salesRankAvg90} > ${s.salesRankAvgMax}`);
  if (sales != null && sales < crit.monthlySalesMin) reject.push(`${sales} ventes / mois < ${crit.monthlySalesMin}`);
  if (s.buyBoxVariationMax != null && variation != null && variation > s.buyBoxVariationMax) reject.push(`Buy Box : variation de ${fmt(variation)} % (max ${fmt(s.buyBoxVariationMax)} %)`);
  if (s.priceStabilityMax != null && stability != null && stability > s.priceStabilityMax) reject.push(`Prix instable : ${fmt(stability)} % d'écart sur la période (max ${fmt(s.priceStabilityMax)} %)`);
  if (profit != null && profit < s.profitMin) reject.push(`Profit ${fmt(profit)} $ < ${fmt(s.profitMin)} $`);
  if (roi != null && roi < s.roiMin) reject.push(`ROI ${fmt(roi)} % < ${fmt(s.roiMin)} %`);
  if (gap != null && gap < s.gapMin) reject.push(`Écart ${fmt(gap)} % < ${fmt(s.gapMin)} %`);
  if (reject.length) return { ...base, warnings, status: "REJECTED", reasons: reject };

  // 2. Pas encore analysé chez Keepa
  if (!c.enrichedAt) return { ...base, warnings, status: "NEW_LEAD", reasons: ["En attente d'analyse Keepa"] };

  // 3. Ce qu'il manque pour qualifier (aucune donnée n'est supposée)
  const todo: string[] = [];
  if (fees == null) todo.push("Frais Amazon indisponibles : à vérifier");
  if (sales == null) todo.push("Ventes non publiées par Amazon : à vérifier");
  if (salePrice == null) todo.push("Prix Amazon indisponible");
  if (cost == null) {
    const max = maxSupplierPrice != null ? ` (prix fournisseur max ${fmt(maxSupplierPrice)} $)` : "";
    return { ...base, warnings, status: "TO_SOURCE", reasons: [`Prix fournisseur à trouver${max}`, ...todo] };
  }
  if (!c.matchVerified) todo.push("Correspondance exacte à vérifier (UPC, modèle, format, quantité, variante)");
  if (todo.length || profit == null) return { ...base, warnings, status: "TO_VERIFY", reasons: todo.length ? todo : ["Calcul du profit impossible"] };
  return { ...base, warnings, status: "QUALIFIED", reasons: [] };
}

// --- Fournisseurs : liens de recherche (semi-automatique, aucune lecture des sites) ---

export function searchTerms(c: Pick<CandidateData, "upc" | "ean" | "model" | "brand" | "title">) {
  const terms: { label: string; q: string }[] = [];
  const code = c.upc ?? c.ean;
  if (code) terms.push({ label: c.upc ? "UPC" : "EAN", q: code });
  if (c.model) terms.push({ label: "Modèle", q: [c.brand, c.model].filter(Boolean).join(" ") });
  if (c.title) terms.push({ label: "Titre", q: c.title.split(/\s+/).slice(0, 10).join(" ") });
  return terms;
}

export function supplierLinks(c: CandidateData, s: FinderSettings) {
  const terms = searchTerms(c);
  return s.suppliers
    .filter((sup) => sup.enabled && (!sup.categories.length || (c.searchCategory != null && sup.categories.includes(c.searchCategory))))
    .map((sup) => ({ id: sup.id, name: sup.name, links: terms.map((t) => ({ label: t.label, url: sup.searchUrl.replace("{q}", encodeURIComponent(t.q)) })) }));
}

// --- Onglet KEEPA SOURCING (fichier MondaixSource) ---

export const FINDER_SHEET_TAB = "KEEPA SOURCING";
/** A–J dans le même ordre que l'onglet LEADS, puis les colonnes propres à Keepa */
export const FINDER_SHEET_HEADER = [
  "Nom", "ASIN", "Lien Amazon", "BB moy 90 j", "BB actuel", "Ventes mensuelles", "Date de détection", "Frais Amazon", "Prix fournisseur", "Lien fournisseur",
  "Marque", "Catégorie", "UPC/EAN", "Fournisseur", "Coût total", "Profit net", "ROI net", "Écart", "Vendeurs FBA", "Vendeurs FBM",
  "Présence Amazon", "Sales Rank", "Source du lead", "Statut", "Dernière vérification",
] as const;
/** Colonnes mises à jour sur les lignes créées par l'application : Statut (X) et Dernière vérification (Y) */
export const FINDER_SHEET_STATUS_COLS = "X:Y";

export type SheetCell = string | number;

export function finderSheetRow(c: CandidateData & { foundAt: Date; lastCheckedAt?: Date | null; enrichedAt?: Date | null }, ev: Evaluation, categoryName: string | null): SheetCell[] {
  const n = (v: number | null | undefined): SheetCell => (isNum(v) ? v : "");
  const checked = c.lastCheckedAt ?? c.enrichedAt ?? c.foundAt;
  return [
    c.title ?? "",
    c.asin,
    `https://www.amazon.ca/dp/${c.asin}`,
    n(c.buyBoxAvg90),
    n(c.buyBox),
    ev.sales != null ? ev.sales : "non publiées",
    localDateKey(c.foundAt),
    n(ev.fees),
    n(c.supplierPrice),
    c.supplierUrl ?? "",
    c.brand ?? "",
    categoryName ?? c.categoryName ?? "",
    c.upc ?? c.ean ?? "",
    c.supplierName ?? "",
    n(ev.totalCost),
    n(ev.profit),
    // En pourcentage (25,3 = 25,3 %)
    n(ev.roi),
    n(ev.gap),
    n(c.fbaOffers),
    n(c.fbmOffers),
    c.amazonSelling ? "Oui" : "Non",
    n(c.salesRank),
    "KEEPA",
    STATUS_LABELS[ev.status],
    localDateKey(checked),
  ];
}

/** Colonne J de KEEPA SOURCING (« Lien fournisseur », un seul lien) et colonne Z (liens alternatifs, plusieurs) */
export const FINDER_SHEET_LINK_COL = "J";
export const FINDER_SHEET_ALT_COL = "Z";

/**
 * Lien fournisseur lu dans une cellule de la Sheet : le lien de la cellule (lien inséré, HYPERLINK) s'il y en a un,
 * sinon le texte s'il ressemble à une adresse web (« walmart.ca/… » devient « https://walmart.ca/… »).
 * Seulement http(s) ; null sinon.
 */
export function sheetLink(text: string | null | undefined, hyperlink?: string | null): string | null {
  for (const raw of [hyperlink, text]) {
    const v = (raw ?? "").trim();
    if (!v || v.length > 2000 || /\s/.test(v)) continue;
    const withScheme = /^https?:\/\//i.test(v) ? v : /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(v) ? `https://${v}` : null;
    if (!withScheme) continue;
    try {
      const u = new URL(withScheme);
      if ((u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".")) return u.toString();
    } catch {
      // pas une adresse
    }
  }
  return null;
}

/**
 * Tous les liens d'une cellule (colonne Z) : lien de la cellule, liens insérés dans le texte, et adresses tapées
 * séparées par un retour à la ligne, une espace, une virgule ou un point-virgule. Sans doublon, 20 au plus.
 */
export function sheetLinks(text: string | null | undefined, hyperlink?: string | null, inlineLinks: (string | null | undefined)[] = []): string[] {
  const out: string[] = [];
  const add = (v: string | null) => {
    if (v && !out.includes(v) && out.length < 20) out.push(v);
  };
  add(sheetLink(null, hyperlink));
  for (const l of inlineLinks) add(sheetLink(null, l));
  for (const part of (text ?? "").split(/[\s,;]+/)) add(sheetLink(part));
  return out;
}

/** Numéro de ligne d'une plage renvoyée par Sheets (« 'KEEPA SOURCING'!A12:Y12 » → 12). */
export function rowFromRange(range: string | null | undefined): number | null {
  const m = range?.match(/![A-Z]+(\d+)/);
  return m ? Number(m[1]) : null;
}

// --- Calendrier (heure du Québec / Montréal, America/Toronto) ---

/** Dernière heure prévue de recherche (≤ maintenant). */
export function lastSlot(now: Date, sch: FinderSchedule): Date {
  const p = zonedParts(now);
  let key = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  if (sch.frequency === "WEEKLY") {
    const today = ((p.weekday + 6) % 7) + 1; // 1 = lundi … 7 = dimanche
    key = addDaysToKey(key, -((today - sch.weekday + 7) % 7));
  }
  const at = (k: string) => {
    const [y, m, d] = k.split("-").map(Number);
    return zonedTimeToUtc(y, m, d, sch.hour);
  };
  const slot = at(key);
  if (slot.getTime() <= now.getTime()) return slot;
  return at(addDaysToKey(key, sch.frequency === "WEEKLY" ? -7 : -1));
}

/** Prochaine heure prévue de recherche (> maintenant). */
export function nextSlot(now: Date, sch: FinderSchedule): Date {
  const last = lastSlot(now, sch);
  const key = localDateKey(last);
  const [y, m, d] = addDaysToKey(key, sch.frequency === "WEEKLY" ? 7 : 1).split("-").map(Number);
  return zonedTimeToUtc(y, m, d, sch.hour);
}

// --- Comparatif Manuel / Keepa ---

export type SourceStats = { count: number; qualified: number; rate: number | null; avgRoi: number | null; avgProfit: number | null };

export function sourceStats(rows: { qualified: boolean; roi: number | null; profit: number | null }[]): SourceStats {
  const avg = (vals: number[]) => (vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length, 1) : null);
  const qualified = rows.filter((r) => r.qualified).length;
  return {
    count: rows.length,
    qualified,
    rate: rows.length ? round((qualified / rows.length) * 100, 1) : null,
    avgRoi: avg(rows.map((r) => r.roi).filter(isNum)),
    avgProfit: avg(rows.map((r) => r.profit).filter(isNum)),
  };
}

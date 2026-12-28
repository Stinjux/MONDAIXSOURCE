// Section Marques : tous les listings (leads MondaixSource et leads Keepa) regroupés par marque.
// La marque vient de Keepa (dernière analyse qui la donne) ; rien n'est deviné à partir du titre.

/** Clé de regroupement : « DeWalt », « DEWALT » et « De Walt » vont ensemble. */
export const brandKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

export type BrandBucket = "todo" | "ready" | "bought" | "watch" | "rejected" | "keepa";

export type BrandListing = {
  kind: "LEAD" | "KEEPA";
  asin: string;
  name: string;
  /** Fiche du lead, ou Buy Keepa Decision pour un lead Keepa pas encore dans MondaixSource */
  href: string;
  /** Étape (lead) ou statut Keepa, déjà en français */
  status: string;
  bucket: BrandBucket;
  price: number | null;
  roi: number | null;
  sales: number | null;
  supplier: string | null;
};

export type BrandGroup = {
  key: string;
  name: string;
  listings: BrandListing[];
  stats: { total: number; leads: number; keepa: number; ready: number; bought: number; rejected: number; avgRoi: number | null };
};

const ORDER: Record<BrandBucket, number> = { ready: 0, todo: 1, keepa: 2, watch: 3, bought: 4, rejected: 5 };

export function sortListings(list: BrandListing[]) {
  return [...list].sort((a, b) => ORDER[a.bucket] - ORDER[b.bucket] || (b.roi ?? -Infinity) - (a.roi ?? -Infinity) || a.name.localeCompare(b.name, "fr"));
}

export function brandStats(listings: BrandListing[]): BrandGroup["stats"] {
  const rois = listings.filter((l) => l.bucket !== "rejected" && l.roi != null).map((l) => l.roi as number);
  return {
    total: listings.length,
    leads: listings.filter((l) => l.kind === "LEAD").length,
    keepa: listings.filter((l) => l.kind === "KEEPA").length,
    ready: listings.filter((l) => l.bucket === "ready").length,
    bought: listings.filter((l) => l.bucket === "bought").length,
    rejected: listings.filter((l) => l.bucket === "rejected").length,
    avgRoi: rois.length ? rois.reduce((a, b) => a + b, 0) / rois.length : null,
  };
}

/**
 * Regroupe les listings par marque. Nom affiché : l'écriture la plus fréquente de la marque.
 * Marques triées par nombre de listings actifs (hors rejetés), puis par nom. Sans marque connue : à part.
 */
export function groupByBrand(items: (BrandListing & { brand: string | null })[]): { groups: BrandGroup[]; unknown: BrandListing[] } {
  const byKey = new Map<string, { names: Map<string, number>; listings: BrandListing[] }>();
  const unknown: BrandListing[] = [];
  for (const { brand, ...listing } of items) {
    const key = brand ? brandKey(brand) : "";
    if (!key) {
      unknown.push(listing);
      continue;
    }
    const g = byKey.get(key) ?? { names: new Map<string, number>(), listings: [] };
    const name = brand!.trim();
    g.names.set(name, (g.names.get(name) ?? 0) + 1);
    g.listings.push(listing);
    byKey.set(key, g);
  }
  const groups = [...byKey].map(([key, g]) => {
    const name = [...g.names].sort((a, b) => b[1] - a[1])[0][0];
    return { key, name, listings: sortListings(g.listings), stats: brandStats(g.listings) };
  });
  groups.sort((a, b) => b.stats.total - b.stats.rejected - (a.stats.total - a.stats.rejected) || a.name.localeCompare(b.name, "fr"));
  return { groups, unknown: sortListings(unknown) };
}

// --- Onglet WHOLESALE du fichier MondaixSource (LEADS) ---
// A : marque, B : ventes / mois (unités), C : ventes / mois ($) — écrites par l'app.
// D à G : fournisseurs wholesale saisis à la main, jamais écrits par l'app. Aucune ligne n'est supprimée.

export const WHOLESALE_TAB = "WHOLESALE";
/** Marques avec plus de 2 produits (3 ou plus) ajoutées à l'onglet */
export const WHOLESALE_MIN_PRODUCTS = 3;
export const WHOLESALE_HEADER = ["Marque", "Ventes / mois (unités)", "Ventes / mois ($)"];
export const WHOLESALE_SUPPLIER_HEADER = ["Fournisseur wholesale 1", "Fournisseur wholesale 2", "Fournisseur wholesale 3", "Fournisseur wholesale 4"];
export const isWholesaleTab = (tab: string) => brandKey(tab) === brandKey(WHOLESALE_TAB);

export type BrandMarket = { key: string; name: string; products: number; units: number; revenue: number };

/**
 * Volume de chaque marque : produits (tous les listings connus, rejetés compris), ventes / mois additionnées,
 * et ventes en $ = somme de (ventes / mois × Buy Box) de chaque listing. Un listing sans ventes ou sans prix
 * compte dans les produits mais n'ajoute rien aux totaux. Trié par ventes en $.
 */
export function brandMarket(items: { brand: string | null; sales: number | null; price: number | null }[]): BrandMarket[] {
  const byKey = new Map<string, { names: Map<string, number>; products: number; units: number; revenue: number }>();
  for (const it of items) {
    const key = it.brand ? brandKey(it.brand) : "";
    if (!key) continue;
    const g = byKey.get(key) ?? { names: new Map<string, number>(), products: 0, units: 0, revenue: 0 };
    const name = it.brand!.trim();
    g.names.set(name, (g.names.get(name) ?? 0) + 1);
    g.products++;
    const sales = it.sales != null && Number.isFinite(it.sales) && it.sales > 0 ? it.sales : 0;
    g.units += sales;
    if (sales && it.price != null && Number.isFinite(it.price) && it.price > 0) g.revenue += sales * it.price;
    byKey.set(key, g);
  }
  return [...byKey]
    .map(([key, g]) => ({ key, name: [...g.names].sort((a, b) => b[1] - a[1])[0][0], products: g.products, units: Math.round(g.units), revenue: Math.round(g.revenue * 100) / 100 }))
    .sort((a, b) => b.revenue - a.revenue || b.units - a.units || a.name.localeCompare(b.name, "fr"));
}

export type WholesalePlan = {
  header: { range: string; values: string[] }[];
  updates: { row: number; units: number; revenue: number }[];
  appends: (string | number)[][];
};

const numOf = (v: unknown) => {
  if (typeof v === "number") return v;
  const n = Number(String(v ?? "").replace(/[^\d,.-]/g, "").replace(",", "."));
  return String(v ?? "").trim() && Number.isFinite(n) ? n : null;
};

/**
 * Ce qu'il faut écrire dans l'onglet WHOLESALE (`rows` = A1:G lu, ligne 1 = en-tête).
 * Ligne d'une marque déjà présente (même marque écrite autrement comprise) : B et C mis à jour si changés.
 * Marque de 3 produits ou plus absente : ajoutée en bas. Une ligne n'est jamais supprimée ni vidée,
 * même si la marque passe sous 3 produits ; D à G ne sont jamais touchées.
 */
export function planWholesale(rows: unknown[][], market: BrandMarket[], minProducts = WHOLESALE_MIN_PRODUCTS): WholesalePlan {
  const header: WholesalePlan["header"] = [];
  const first = rows[0] ?? [];
  const blank = (v: unknown) => !String(v ?? "").trim();
  if (WHOLESALE_HEADER.every((_, i) => blank(first[i]))) header.push({ range: "A1:C1", values: WHOLESALE_HEADER });
  if (WHOLESALE_SUPPLIER_HEADER.every((_, i) => blank(first[3 + i]))) header.push({ range: "D1:G1", values: WHOLESALE_SUPPLIER_HEADER });
  const byKey = new Map(market.map((m) => [m.key, m]));
  const seen = new Set<string>();
  const updates: WholesalePlan["updates"] = [];
  rows.forEach((r, i) => {
    if (i === 0) return;
    const key = brandKey(String(r?.[0] ?? ""));
    if (!key) return;
    seen.add(key);
    const m = byKey.get(key);
    if (!m) return;
    if (numOf(r[1]) !== m.units || numOf(r[2]) !== m.revenue) updates.push({ row: i + 1, units: m.units, revenue: m.revenue });
  });
  const appends = market.filter((m) => m.products >= minProducts && !seen.has(m.key)).map((m) => [m.name, m.units, m.revenue]);
  return { header, updates, appends };
}

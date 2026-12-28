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

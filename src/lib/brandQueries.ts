// Section Marques : lectures pour l'écran (serveur). Lecture seule.
import "server-only";
import { prisma } from "./prisma";
import { loadProducts, purchasedProducts } from "./queries";
import { toDecisionRows } from "./decisionRows";
import { stageOf, type Stage } from "./pipeline";
import { loadCandidates } from "./finderQueries";
import { STATUS_LABELS } from "./finder";
import { groupByBrand, type BrandBucket, type BrandListing } from "./brands";

const STAGE_LABEL: Record<Stage, string> = {
  NEW: "Nouveau",
  ANALYSIS: "En analyse",
  RECONFIRM: "À reconfirmer",
  READY: "Prêt à acheter",
  BOUGHT: "Acheté",
  WATCH: "En veille",
  REJECTED: "Rejeté",
};
const STAGE_BUCKET: Record<Stage, BrandBucket> = { NEW: "todo", ANALYSIS: "todo", RECONFIRM: "todo", READY: "ready", BOUGHT: "bought", WATCH: "watch", REJECTED: "rejected" };

const host = (url: string | null | undefined) => {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

export async function loadBrands(now = new Date()) {
  const [{ products, tax }, purchased, candidates, snapshots] = await Promise.all([
    loadProducts(now),
    purchasedProducts(),
    loadCandidates(),
    // Dernière analyse Keepa qui donne la marque, pour chaque lead
    prisma.keepaSnapshot.findMany({ where: { brand: { not: null } }, orderBy: { capturedAt: "desc" }, distinct: ["productId"], select: { productId: true, brand: true } }),
  ]);
  const snapBrand = new Map(snapshots.map((s) => [s.productId, s.brand]));
  const candBrand = new Map(candidates.map((c) => [c.asin, c.data.brand ?? null]));
  const leadAsins = new Set(products.map((p) => p.asin));

  const items: (BrandListing & { brand: string | null })[] = [];
  for (const r of toDecisionRows(products, tax, now)) {
    const stage = stageOf({ reviewStatus: r.reviewStatus, purchased: purchased.has(r.productId), unavailable: r.unavailable, fresh: r.fresh.state });
    items.push({
      kind: "LEAD",
      asin: r.asin,
      name: r.name || r.asin,
      href: `/leads/${r.asin}`,
      status: STAGE_LABEL[stage],
      bucket: STAGE_BUCKET[stage],
      price: r.amazonPrice,
      roi: r.roi,
      sales: r.estimatedSales,
      supplier: r.supplierName,
      brand: snapBrand.get(r.productId) ?? candBrand.get(r.asin) ?? null,
    });
  }
  // Leads Keepa pas (encore) dans MondaixSource
  for (const c of candidates) {
    if (leadAsins.has(c.asin) || c.status === "DUPLICATE") continue;
    items.push({
      kind: "KEEPA",
      asin: c.asin,
      name: c.data.title || c.asin,
      href: `/keepa-finder/decision?asin=${c.asin}`,
      status: STATUS_LABELS[c.status],
      bucket: c.status === "REJECTED" ? "rejected" : c.status === "QUALIFIED" ? "ready" : "keepa",
      price: c.evaluation.salePrice,
      roi: c.evaluation.roi,
      sales: c.evaluation.sales,
      supplier: c.data.supplierName || host(c.data.supplierUrl) || host(c.sheetSupplierUrl),
      brand: c.data.brand ?? null,
    });
  }
  return groupByBrand(items);
}

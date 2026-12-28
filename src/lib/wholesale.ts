// Onglet WHOLESALE : marques de 3 produits ou plus, avec leur volume de ventes mensuel (unités et $).
// Mis à jour toutes les heures par le site (et par le bouton de la page Marques). Lecture seule en base.
import type { PrismaClient } from "@prisma/client";
import { prisma as defaultDb } from "./prisma";
import { WHOLESALE_MIN_PRODUCTS, brandMarket, planWholesale, type BrandMarket } from "./brands";
import type { WholesaleSheetClient } from "./wholesaleSheet";

type Db = PrismaClient;
export const WHOLESALE_STATUS_KEY = "wholesale.sheet";
export const WHOLESALE_EVERY_MINUTES = 60;

export type WholesaleStatus = { at: string; ok: boolean; message?: string; brands?: number; added?: number; updated?: number };

/** Marque de chaque lead : dernière analyse Keepa qui la donne. */
export async function latestBrands(db: Db = defaultDb): Promise<Map<string, string>> {
  const rows = await db.$queryRaw<{ productId: string; brand: string }[]>`
    SELECT DISTINCT ON ("productId") "productId", "brand" FROM "KeepaSnapshot"
    WHERE "brand" IS NOT NULL ORDER BY "productId", "capturedAt" DESC`;
  return new Map(rows.map((r) => [r.productId, r.brand]));
}

/**
 * Tous les listings connus (leads MondaixSource et leads Keepa pas encore dans MondaixSource, rejetés compris)
 * avec leur marque, leurs ventes / mois et leur Buy Box. Ventes : vérifiées, sinon Keepa (« achetés le mois
 * dernier »), sinon la Sheet. Buy Box : prix vérifié, sinon moyenne 90 jours Keepa, sinon Buy Box actuelle, sinon la Sheet.
 */
export async function loadBrandMarket(db: Db = defaultDb): Promise<BrandMarket[]> {
  const [products, latest, brands, cands] = await Promise.all([
    db.product.findMany({ select: { id: true, asin: true, verifiedSalePrice: true, offers: { select: { salePrice: true, buyBox90: true, estimatedSales: true }, orderBy: { firstSeenAt: "asc" } } } }),
    db.$queryRaw<{ productId: string; monthlySold: number | null; buyBox: number | null; buyBoxAvg90: number | null }[]>`
      SELECT DISTINCT ON ("productId") "productId", "monthlySold", "buyBox", "buyBoxAvg90" FROM "KeepaSnapshot"
      ORDER BY "productId", "capturedAt" DESC`,
    latestBrands(db),
    db.finderCandidate.findMany({ select: { asin: true, brand: true, status: true, monthlySold: true, verifiedSales: true, buyBox: true, buyBoxAvg90: true } }),
  ]);
  const keepa = new Map(latest.map((k) => [k.productId, k]));
  const candByAsin = new Map(cands.map((c) => [c.asin, c]));
  const leadAsins = new Set(products.map((p) => p.asin));
  const items: { brand: string | null; sales: number | null; price: number | null }[] = [];
  for (const p of products) {
    const k = keepa.get(p.id);
    const offer = p.offers.find((o) => o.estimatedSales != null || o.buyBox90 != null || o.salePrice != null) ?? p.offers[0];
    items.push({
      brand: brands.get(p.id) ?? candByAsin.get(p.asin)?.brand ?? null,
      sales: k?.monthlySold ?? offer?.estimatedSales ?? null,
      price: p.verifiedSalePrice ?? k?.buyBoxAvg90 ?? k?.buyBox ?? offer?.buyBox90 ?? offer?.salePrice ?? null,
    });
  }
  for (const c of cands) {
    if (leadAsins.has(c.asin) || c.status === "DUPLICATE") continue;
    items.push({ brand: c.brand, sales: c.verifiedSales ?? c.monthlySold, price: c.buyBoxAvg90 ?? c.buyBox });
  }
  return brandMarket(items);
}

async function saveStatus(db: Db, value: WholesaleStatus) {
  await db.appSetting.upsert({ where: { key: WHOLESALE_STATUS_KEY }, create: { key: WHOLESALE_STATUS_KEY, value }, update: { value } });
}

export async function wholesaleStatus(db: Db = defaultDb): Promise<WholesaleStatus | null> {
  const s = await db.appSetting.findUnique({ where: { key: WHOLESALE_STATUS_KEY } });
  return (s?.value as WholesaleStatus | undefined) ?? null;
}

/**
 * Met l'onglet WHOLESALE à jour : nouvelles marques (3 produits ou plus) ajoutées en bas, colonnes B et C
 * des marques déjà présentes mises à jour. Sans `force`, au plus une fois par heure. Jamais de ligne supprimée,
 * jamais les colonnes D à G.
 */
export async function syncWholesale(opts: { db?: Db; sheet?: WholesaleSheetClient | null; force?: boolean; now?: Date } = {}) {
  const db = opts.db ?? defaultDb;
  const now = opts.now ?? new Date();
  const sheet = opts.sheet === undefined ? (await import("./wholesaleSheet")).googleWholesaleSheet() : opts.sheet;
  if (!sheet) return { ok: false as const, skipped: true, message: "Sheet non configurée (LEADS_SHEET_ID ou compte de service Google manquant sur Railway)" };
  const prev = await wholesaleStatus(db);
  if (!opts.force && prev && now.getTime() - new Date(prev.at).getTime() < WHOLESALE_EVERY_MINUTES * 60_000) return { ok: true as const, skipped: true };
  // Noté tout de suite : un second passage simultané attend l'heure suivante
  await saveStatus(db, { ...(prev ?? { ok: true }), at: now.toISOString() });
  try {
    const market = await loadBrandMarket(db);
    const { tab, rows } = await sheet.read();
    const plan = planWholesale(rows, market);
    const next = Math.max(rows.length, 1) + 1;
    const data = [
      ...plan.header.map((h) => ({ range: h.range, values: [h.values] })),
      ...plan.updates.map((u) => ({ range: `B${u.row}:C${u.row}`, values: [[u.units, u.revenue]] })),
      ...(plan.appends.length ? [{ range: `A${next}:C${next + plan.appends.length - 1}`, values: plan.appends }] : []),
    ];
    await sheet.write(tab, data);
    const status: WholesaleStatus = { at: now.toISOString(), ok: true, brands: market.filter((m) => m.products >= WHOLESALE_MIN_PRODUCTS).length, added: plan.appends.length, updated: plan.updates.length };
    await saveStatus(db, status);
    return { ...status, ok: true as const, skipped: false, tab };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Erreur Google Sheets";
    await saveStatus(db, { at: now.toISOString(), ok: false, message });
    return { ok: false as const, skipped: false, message };
  }
}

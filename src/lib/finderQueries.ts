// Keepa Product Finder : lectures pour les écrans (serveur).
import "server-only";
import { prisma } from "./prisma";
import { weekKey } from "./dates";
import { getTaxConfig } from "./settings";
import { evaluateCandidate, nextSlot, sourceStats, supplierLinks, type CandidateData, type Evaluation, type FinderStatus } from "./finder";
import { getFinderSettings, FINDER_SHEET_STATUS_KEY } from "./finderSync";
import { keepaKey, keepaTokenStatus } from "./keepa";
import { loadProducts } from "./queries";
import type { FinderSettings } from "./finderSettings";

export type CandidateView = {
  id: string;
  asin: string;
  status: FinderStatus;
  storedStatus: string;
  foundAt: string;
  foundWeek: string;
  category: string | null;
  categoryId: string | null;
  pass: number;
  data: CandidateData & { notes: string | null; matchChecks: Record<string, boolean> };
  evaluation: Evaluation;
  links: ReturnType<typeof supplierLinks>;
  enrichedAt: string | null;
  lastCheckedAt: string | null;
  updatedBy: string | null;
  sheetRow: number | null;
  /** Lien fournisseur de la colonne J de KEEPA SOURCING (dernier lu) */
  sheetSupplierUrl: string | null;
  /** Liens alternatifs de la colonne Z */
  sheetAltUrls: string[];
  sheetSupplierAt: string | null;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function loadCandidates(settings?: FinderSettings): Promise<CandidateView[]> {
  const s = settings ?? (await getFinderSettings());
  const tax = await getTaxConfig();
  const rows = await prisma.finderCandidate.findMany({ orderBy: { foundAt: "desc" } });
  const cats = new Map(s.categories.map((c) => [c.id, c.name]));
  return rows.map((r) => {
    const data = { ...(r as unknown as CandidateData), notes: r.notes, matchChecks: (r.matchChecks ?? {}) as Record<string, boolean> };
    const evaluation = evaluateCandidate(data, s, tax);
    return {
      id: r.id,
      asin: r.asin,
      status: r.enrichedAt ? evaluation.status : (r.status as FinderStatus),
      storedStatus: r.status,
      foundAt: r.foundAt.toISOString(),
      foundWeek: r.foundWeek,
      category: cats.get(r.searchCategory ?? "") ?? r.categoryName,
      categoryId: r.searchCategory,
      pass: r.pass,
      data,
      evaluation,
      links: supplierLinks(data, s),
      enrichedAt: iso(r.enrichedAt),
      lastCheckedAt: iso(r.lastCheckedAt),
      updatedBy: r.updatedBy,
      sheetRow: r.sheetRow,
      sheetSupplierUrl: r.sheetSupplierUrl,
      sheetAltUrls: Array.isArray(r.sheetAltUrls) ? (r.sheetAltUrls as unknown[]).filter((u): u is string => typeof u === "string") : [],
      sheetSupplierAt: iso(r.sheetSupplierAt),
    };
  });
}

export type SourceRow = { asin: string; name: string; source: "MANUAL" | "KEEPA"; status: string; qualified: boolean; roi: number | null; profit: number | null; date: string };

export async function finderDashboard(now = new Date()) {
  const settings = await getFinderSettings();
  const week = weekKey(now);
  const [candidates, runs, active, sheetRow, weekDuplicates, products, origins] = await Promise.all([
    loadCandidates(settings),
    prisma.finderRun.findMany({ orderBy: { startedAt: "desc" }, take: 8 }),
    prisma.finderRun.findFirst({ where: { status: "RUNNING" }, orderBy: { startedAt: "desc" } }),
    prisma.appSetting.findUnique({ where: { key: FINDER_SHEET_STATUS_KEY } }),
    prisma.finderRun.aggregate({ where: { week }, _sum: { duplicates: true, tokensUsed: true, found: true } }),
    loadProducts(now),
    prisma.product.findMany({ select: { asin: true, leadOrigin: true } }),
  ]);
  let tokens: { tokensLeft: number; refillRate: number } | null = null;
  let tokenError: string | null = null;
  if (keepaKey()) {
    try {
      tokens = await keepaTokenStatus();
    } catch (e) {
      tokenError = e instanceof Error ? e.message : "Keepa ne répond pas";
    }
  }
  const thisWeek = candidates.filter((c) => c.foundWeek === week);
  const byStatus = (list: CandidateView[]) => {
    const m: Record<string, number> = {};
    for (const c of list) m[c.status] = (m[c.status] ?? 0) + 1;
    return m;
  };
  const originBy = new Map(origins.map((o) => [o.asin, o.leadOrigin]));
  const sourceRows: SourceRow[] = [
    ...products
      .products.filter((p) => originBy.get(p.asin) !== "KEEPA")
      .map((p) => ({
        asin: p.asin, name: p.name, source: "MANUAL" as const, status: p.reviewStatus, qualified: p.reviewStatus === "VALIDATED",
        roi: p.best?.profit.roi ?? null, profit: p.best?.profit.profit ?? null, date: p.firstSeenAt,
      })),
    ...candidates.map((c) => ({
      asin: c.asin, name: c.data.title ?? c.asin, source: "KEEPA" as const, status: c.status, qualified: c.status === "QUALIFIED",
      roi: c.evaluation.roi, profit: c.evaluation.profit, date: c.foundAt,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const sheet = (sheetRow?.value ?? null) as { at: string; ok: boolean; message?: string } | null;
  return {
    settings,
    week,
    next: settings.enabled ? nextSlot(now, settings.schedule).toISOString() : null,
    active,
    runs,
    tokens,
    tokenError,
    configured: !!keepaKey(),
    sheet,
    weekCounts: byStatus(thisWeek),
    weekLeads: thisWeek.filter((c) => c.status !== "REJECTED").length,
    weekDuplicates: weekDuplicates._sum.duplicates ?? 0,
    weekTokens: weekDuplicates._sum.tokensUsed ?? 0,
    weekFound: weekDuplicates._sum.found ?? 0,
    stats: {
      MANUAL: sourceStats(sourceRows.filter((r) => r.source === "MANUAL")),
      KEEPA: sourceStats(sourceRows.filter((r) => r.source === "KEEPA")),
      ALL: sourceStats(sourceRows),
    },
    sourceRows: sourceRows.slice(0, 300),
  };
}

export async function finderHistory() {
  const [runs, events] = await Promise.all([
    prisma.finderRun.findMany({ orderBy: { startedAt: "desc" }, take: 100 }),
    prisma.finderEvent.findMany({ orderBy: { at: "desc" }, take: 500 }),
  ]);
  return { runs, events };
}

/** Leads Keepa à traiter (menu) : à sourcer ou à vérifier. */
export async function finderTodoCount() {
  return prisma.finderCandidate.count({ where: { status: { in: ["TO_SOURCE", "TO_VERIFY"] } } });
}

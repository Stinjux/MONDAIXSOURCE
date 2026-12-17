// Keepa Product Finder : moteur de recherche (serveur).
//
// Étapes : requête Product Finder (filtres natifs) → ASIN → doublons écartés (leads de l'application,
// leads Keepa déjà trouvés, onglets de la Sheet MondaixSource) → enrichissement Keepa des seuls nouveaux
// → critères calculés et statut → ajout dans l'onglet KEEPA SOURCING.
//
// Garanties :
//  * Une recherche avance par petits pas (toutes les 15 minutes, selon les jetons disponibles) et reprend
//    là où elle s'était arrêtée après une interruption ou un redémarrage (avancement en base).
//  * Un seul pas à la fois (verrou en base, qui expire seul) ; l'ASIN est unique dans FinderCandidate :
//    jamais de doublon, même avec deux serveurs.
//  * Budget de jetons par recherche respecté ; « plus de jetons » = pause jusqu'au pas suivant.
//  * Rien n'est supprimé : un lead écarté passe à REJECTED ; chaque doublon, changement de statut et
//    écriture dans la Sheet est journalisé (FinderEvent, jamais modifié).
//  * Les leads manuels ne sont jamais touchés (ni la base, ni l'onglet LEADS).

import type { PrismaClient } from "@prisma/client";
import { prisma as defaultDb } from "./prisma";
import { localDateKey, weekKey } from "./dates";
import { KEEPA_DOMAIN_CA, KEEPA_MAX_ASINS, KeepaError, keepaCall, keepaKey, keepaTokenStatus, parseTokens } from "./keepa";
import type { KeepaTier } from "./keepaSync";
import {
  evaluateCandidate, FINDER_PASSES, FINDER_PER_PAGE, FINDER_PRODUCT_COST, FINDER_QUERY_COST, finderPlan, finderQueryPath, finderSelection,
  finderSheetRow, lastSlot, parseFinderProduct, categoryShare, interleaveByCategory, weekNumber, parseKeepaCategories, resolveCategoryIds, splitDuplicates, STATUS_LABELS, stepSeries, weeklyRoom,
  type CandidateData, type DuplicatePlace, type FinderProduct, type FinderStatus, type KeepaCategory,
} from "./finder";
import { FINDER_SETTINGS_KEY, MAX_SUPPLIERS, mergeLeadSuppliers, parseFinderSettings, type FinderSettings } from "./finderSettings";
import { storeDomain, storeName } from "./stores";
import { DEFAULT_TAX, type TaxConfig, type TaxMode } from "./profit";
import type { FinderSheetClient } from "./finderSheet";

const LOCK_KEY = "finder.lock";
const COST_KEY = "finder.cost";
/** Dernier état de l'écriture dans la Sheet (affiché sur le tableau de bord) */
export const FINDER_SHEET_STATUS_KEY = "finder.sheet";

type Db = PrismaClient;

// --- Réglages ---

export async function getFinderSettings(db: Db = defaultDb): Promise<FinderSettings> {
  const row = await db.appSetting.findUnique({ where: { key: FINDER_SETTINGS_KEY } });
  return parseFinderSettings(row?.value);
}

export async function saveFinderSettings(value: unknown, actor: string, db: Db = defaultDb): Promise<FinderSettings> {
  const before = await getFinderSettings(db);
  const after = parseFinderSettings(value);
  const json = JSON.parse(JSON.stringify(after));
  await db.$transaction([
    db.appSetting.upsert({ where: { key: FINDER_SETTINGS_KEY }, create: { key: FINDER_SETTINGS_KEY, value: json }, update: { value: json } }),
    db.changeLog.create({ data: { actor, entity: "FinderSettings", entityId: FINDER_SETTINGS_KEY, action: "UPDATE", before: JSON.parse(JSON.stringify(before)), after: json } }),
    db.finderEvent.create({ data: { kind: "SETTINGS", actor, detail: { enabled: after.enabled } } }),
  ]);
  return after;
}

/** Réglage de taxes de l'application (même lecture que Settings). */
async function loadTax(db: Db): Promise<TaxConfig> {
  const row = await db.appSetting.findUnique({ where: { key: "profit.tax" } });
  if (!row) return DEFAULT_TAX;
  const v = (row.value ?? {}) as { mode?: unknown; rate?: unknown };
  const mode: TaxMode = v.mode === "REGISTERED" || v.mode === "NOT_REGISTERED" ? v.mode : "NONE";
  const rate = typeof v.rate === "number" && Number.isFinite(v.rate) && v.rate >= 0 && v.rate <= 50 ? v.rate : 0;
  return { mode, rate };
}

// --- Verrou (même principe que la mise à jour Keepa des leads) ---

async function acquireLock(db: Db): Promise<boolean> {
  const rows = await db.$queryRaw<{ key: string }[]>`
    INSERT INTO "AppSetting" ("key", "value", "updatedAt") VALUES (${LOCK_KEY}, '{}'::jsonb, NOW())
    ON CONFLICT ("key") DO UPDATE SET "updatedAt" = NOW()
    WHERE "AppSetting"."updatedAt" < NOW() - INTERVAL '15 minutes'
    RETURNING "key"`;
  return rows.length > 0;
}
async function releaseLock(db: Db) {
  await db.$executeRaw`UPDATE "AppSetting" SET "updatedAt" = to_timestamp(0) WHERE "key" = ${LOCK_KEY}`;
}

// --- Fournisseurs : chaque commerce des liens fournisseurs de MondaixSource rejoint la liste ---

/** Ajoute à la liste des fournisseurs du Finder les commerces des liens fournisseurs (Sheets) qui n'y sont pas encore.
 *  Ne modifie que les paramètres du Finder (rien dans les leads). */
export async function syncSuppliersFromLeads(db: Db = defaultDb): Promise<{ added: string[]; full: boolean }> {
  const settings = await getFinderSettings(db);
  if (!settings.autoSuppliers) return { added: [], full: false };
  const offers = await db.supplierOffer.findMany({ select: { supplierUrl: true, supplierKey: true, supplierName: true } });
  const stores = new Map<string, { domain: string; name: string; count: number }>();
  for (const o of offers) {
    const domain = storeDomain(o);
    if (!domain) continue;
    const cur = stores.get(domain);
    if (cur) cur.count++;
    else stores.set(domain, { domain, name: storeName(o), count: 1 });
  }
  const r = mergeLeadSuppliers(settings, [...stores.values()]);
  if (!r.added.length) return { added: [], full: r.full };
  const value = JSON.parse(JSON.stringify(r.settings));
  await db.appSetting.upsert({ where: { key: FINDER_SETTINGS_KEY }, create: { key: FINDER_SETTINGS_KEY, value }, update: { value } });
  await db.finderEvent.create({ data: { kind: "SETTINGS", detail: { suppliersAdded: r.added.map((x) => x.name), full: r.full, max: MAX_SUPPLIERS } } });
  return { added: r.added.map((x) => x.name), full: r.full };
}

// --- Liste des catégories Amazon.ca (pour le menu déroulant des paramètres) ---

/** Catégories racines d'Amazon.ca lues chez Keepa, gardées en base (1 jeton par lecture). */
export const CATEGORY_LIST_KEY = "finder.amazonCategories";

async function saveCategoryList(db: Db, roots: KeepaCategory[], now: Date) {
  const value = JSON.parse(JSON.stringify({ at: now.toISOString(), roots }));
  await db.appSetting.upsert({ where: { key: CATEGORY_LIST_KEY }, create: { key: CATEGORY_LIST_KEY, value }, update: { value } });
}

export async function getCategoryList(db: Db = defaultDb): Promise<{ at: string; roots: KeepaCategory[] } | null> {
  const row = await db.appSetting.findUnique({ where: { key: CATEGORY_LIST_KEY } });
  const v = row?.value as { at?: string; roots?: unknown } | undefined;
  return v?.at && Array.isArray(v.roots) ? { at: v.at, roots: parseKeepaCategories({ categories: Object.fromEntries((v.roots as KeepaCategory[]).map((c) => [c.catId, c])) }) } : null;
}

/** Relit chez Keepa la liste des catégories racines d'Amazon.ca (1 jeton). */
export async function refreshCategoryList(db: Db = defaultDb, fetchImpl: typeof fetch = fetch, now = new Date()) {
  const roots = parseKeepaCategories(await keepaCall(`/category?domain=${KEEPA_DOMAIN_CA}&category=0`, fetchImpl)).filter((c) => c.root);
  if (!roots.length) throw new Error("Keepa n'a renvoyé aucune catégorie");
  await saveCategoryList(db, roots, now);
  return { at: now.toISOString(), roots };
}

/** Cherche des catégories (y compris des sous-catégories) d'Amazon.ca chez Keepa par mot-clé (1 jeton). */
export async function searchKeepaCategories(term: string, fetchImpl: typeof fetch = fetch) {
  const t = term.trim();
  if (t.length < 3) throw new Error("Au moins 3 lettres");
  return parseKeepaCategories(await keepaCall(`/search?domain=${KEEPA_DOMAIN_CA}&type=category&term=${encodeURIComponent(t.slice(0, 80))}`, fetchImpl)).slice(0, 50);
}

// --- Recherches ---

type Overflow = { asin: string; pass: number; category: string | null };
type Cursor = {
  step: number; queue: string[]; queuePass: number; queueCategory: string | null; exhausted: string[]; errors: number;
  /** Décalage de l'ordre des catégories (change chaque semaine) */
  rotation: number;
  /** Nouveaux ASIN d'une catégorie qui avait déjà sa part : gardés pour les places restantes en fin de recherche */
  overflow: Overflow[];
};
const emptyCursor = (rotation = 0): Cursor => ({ step: 0, queue: [], queuePass: 0, queueCategory: null, exhausted: [], errors: 0, rotation, overflow: [] });
function parseCursor(v: unknown): Cursor {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Cursor>;
  const strs = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []);
  return {
    step: typeof o.step === "number" ? o.step : 0,
    queue: strs(o.queue),
    queuePass: typeof o.queuePass === "number" ? o.queuePass : 0,
    queueCategory: typeof o.queueCategory === "string" ? o.queueCategory : null,
    exhausted: strs(o.exhausted),
    errors: typeof o.errors === "number" ? o.errors : 0,
    // Recherche créée avant la rotation : ordre d'origine
    rotation: typeof o.rotation === "number" ? o.rotation : 0,
    overflow: Array.isArray(o.overflow)
      ? o.overflow.filter((x): x is Overflow => !!x && typeof x === "object" && typeof (x as Overflow).asin === "string").map((x) => ({ asin: x.asin, pass: Number(x.pass) || 0, category: typeof x.category === "string" ? x.category : null }))
      : [],
  };
}

/** Recherche automatique due : activée, et aucune recherche lancée depuis la dernière heure prévue. */
export async function finderDue(db: Db, s: FinderSettings, now: Date): Promise<boolean> {
  if (!s.enabled) return false;
  const since = lastSlot(now, s.schedule);
  return !(await db.finderRun.findFirst({ where: { startedAt: { gte: since } }, select: { id: true } }));
}

export async function activeFinderRun(db: Db = defaultDb) {
  return db.finderRun.findFirst({ where: { status: "RUNNING" }, orderBy: { startedAt: "desc" } });
}

async function createRun(db: Db, trigger: "AUTO" | "MANUAL", actor: string | null, s: FinderSettings, now: Date) {
  const run = await db.finderRun.create({
    data: { trigger, actor, week: weekKey(now), startedAt: now, cursor: emptyCursor(weekNumber(weekKey(now))), settings: JSON.parse(JSON.stringify(s)) },
  });
  return run;
}

/** Lance une recherche à la main (refusé si une recherche est déjà en cours). */
export async function startFinderRun(actor: string, db: Db = defaultDb, now = new Date()) {
  if (await activeFinderRun(db)) throw new Error("Une recherche est déjà en cours");
  return createRun(db, "MANUAL", actor, await getFinderSettings(db), now);
}

export async function stopFinderRun(actor: string, db: Db = defaultDb) {
  const run = await activeFinderRun(db);
  if (!run) return null;
  return db.finderRun.update({ where: { id: run.id }, data: { status: "STOPPED", finishedAt: new Date(), message: `Arrêtée à la main (${actor})` } });
}

const leadsThisWeek = (db: Db, week: string) => db.finderCandidate.count({ where: { foundWeek: week, status: { not: "REJECTED" } } });

export type FinderOptions = {
  db?: Db;
  fetch?: typeof fetch;
  now?: Date;
  /** Client Google Sheets (null = pas d'écriture) ; par défaut le fichier MondaixSource */
  sheet?: FinderSheetClient | null;
  /** Durée maximum d'un pas (ms) */
  maxMs?: number;
};

export type FinderStepResult = { status: "IDLE" | "RUNNING" | "DONE" | "SKIPPED" | "FAILED"; message?: string; runId?: string };

/** Fait avancer la recherche en cours (ou démarre celle qui est due), puis met à jour statuts et Sheet. */
export async function stepFinder(opts: FinderOptions = {}): Promise<FinderStepResult> {
  const db = opts.db ?? defaultDb;
  const now = opts.now ?? new Date();
  const sheet = opts.sheet === undefined ? (await import("./finderSheet")).googleFinderSheet() : opts.sheet;
  if (!keepaKey()) return { status: "SKIPPED", message: "KEEPA_API_KEY n'est pas configurée" };
  if (!(await acquireLock(db))) return { status: "SKIPPED", message: "Un passage Keepa Product Finder est déjà en cours" };
  try {
    await syncSuppliersFromLeads(db).catch((e) => console.error("[finder] fournisseurs :", e instanceof Error ? e.message : e));
    const settings = await getFinderSettings(db);
    const tax = await loadTax(db);
    let result: FinderStepResult = { status: "IDLE" };
    let run = await activeFinderRun(db);
    if (run && run.week !== weekKey(now)) {
      await finishRun(db, run.id, "SUCCESS", "Semaine terminée");
      run = null;
    }
    if (!run && (await finderDue(db, settings, now))) run = await createRun(db, "AUTO", null, settings, now);
    if (run) result = await advance(db, run.id, settings, tax, sheet, now, opts);
    await reconcile(db, settings, tax, sheet, now);
    return result;
  } finally {
    await releaseLock(db);
  }
}

async function finishRun(db: Db, runId: string, status: "SUCCESS" | "FAILED" | "STOPPED", message: string) {
  const [qualified, rejected] = await Promise.all([
    db.finderCandidate.count({ where: { runId, status: "QUALIFIED" } }),
    db.finderCandidate.count({ where: { runId, status: "REJECTED" } }),
  ]);
  await db.finderRun.update({ where: { id: runId }, data: { status, finishedAt: new Date(), message, qualified, rejected } });
}

async function advance(db: Db, runId: string, settings: FinderSettings, tax: TaxConfig, sheet: FinderSheetClient | null, now: Date, opts: FinderOptions): Promise<FinderStepResult> {
  const fetchImpl = opts.fetch ?? fetch;
  const deadline = Date.now() + (opts.maxMs ?? 4 * 60_000);
  const run = (await db.finderRun.findUnique({ where: { id: runId } }))!;
  let snapshot = parseFinderSettings(run.settings ?? settings);
  const cursor = parseCursor(run.cursor);
  const costRow = await db.appSetting.findUnique({ where: { key: COST_KEY } });
  let productCost = typeof costRow?.value === "number" && costRow.value > 0 ? costRow.value : FINDER_PRODUCT_COST;
  let used = run.tokensUsed;
  const inc = { queries: 0, found: 0, duplicates: 0, newLeads: 0, enriched: 0 };
  let message: string | null = null;
  let finished: { status: "SUCCESS" | "FAILED" | "STOPPED"; message: string } | null = null;
  const save = async () => {
    await db.finderRun.update({
      where: { id: runId },
      data: {
        cursor: JSON.parse(JSON.stringify(cursor)), tokensUsed: used, message,
        settings: JSON.parse(JSON.stringify(snapshot)),
        queries: { increment: inc.queries }, found: { increment: inc.found }, duplicates: { increment: inc.duplicates }, newLeads: { increment: inc.newLeads }, enriched: { increment: inc.enriched },
      },
    });
    for (const k of Object.keys(inc) as (keyof typeof inc)[]) inc[k] = 0;
  };

  let sheetAsins: Set<string> | null = null;
  const known = async (): Promise<Record<DuplicatePlace, Set<string>>> => {
    if (!sheetAsins) {
      sheetAsins = new Set();
      if (sheet) {
        try {
          const own = await sheet.readOwnTab();
          const others = await sheet.readOtherAsins();
          sheetAsins = new Set([...own.keys(), ...others]);
        } catch (e) {
          message = `Sheet non lue pour les doublons (${e instanceof Error ? e.message : "erreur"}) : vérification faite avec les leads de l'application`;
        }
      }
    }
    const [products, candidates] = await Promise.all([db.product.findMany({ select: { asin: true } }), db.finderCandidate.findMany({ select: { asin: true } })]);
    return { LEADS: new Set(products.map((p) => p.asin.toUpperCase())), FINDER: new Set(candidates.map((c) => c.asin)), SHEET: sheetAsins };
  };

  try {
    let tokens = (await keepaTokenStatus(fetchImpl)).tokensLeft;
    const budgetLeft = () => snapshot.tokenBudget - used;

    // Identifiants réels des catégories (liste des catégories racines d'Amazon.ca chez Keepa, 1 jeton)
    if (snapshot.categories.some((c) => c.enabled && c.keepaId == null) && cursor.step === 0 && !cursor.queue.length) {
      if (tokens < 1) return { status: "RUNNING", message: "En attente de jetons Keepa", runId };
      const json = await keepaCall(`/category?domain=${KEEPA_DOMAIN_CA}&category=0`, fetchImpl);
      const t = parseTokens(json);
      if (t) tokens = t.tokensLeft;
      used += t?.tokensConsumed ?? 1;
      const roots = parseKeepaCategories(json).filter((c) => c.root);
      if (roots.length) await saveCategoryList(db, roots, now);
      const r = resolveCategoryIds(snapshot.categories, roots);
      snapshot = { ...snapshot, categories: r.categories };
      if (r.resolved.length) {
        // Identifiants enregistrés dans les paramètres (seulement ceux qui étaient vides)
        const current = await getFinderSettings(db);
        const ids = new Map(r.resolved.map((x) => [x.id, x.keepaId]));
        const next = { ...current, categories: current.categories.map((c) => (c.keepaId == null && ids.has(c.id) ? { ...c, keepaId: ids.get(c.id)!, root: true } : c)) };
        await db.appSetting.upsert({ where: { key: FINDER_SETTINGS_KEY }, create: { key: FINDER_SETTINGS_KEY, value: JSON.parse(JSON.stringify(next)) }, update: { value: JSON.parse(JSON.stringify(next)) } });
        await db.finderEvent.create({ data: { runId, kind: "SETTINGS", detail: { categoriesResolved: r.resolved } } });
      }
      if (r.missing.length) message = `Catégorie introuvable chez Keepa : ${r.missing.join(", ")} (saisissez son identifiant dans les paramètres)`;
      await save();
    }
    const plan = finderPlan(snapshot, cursor.rotation);
    const share = categoryShare(snapshot);
    if (!plan.length) {
      finished = { status: "FAILED", message: message ?? "Aucune catégorie active avec un identifiant Keepa" };
      return { status: "FAILED", message: finished.message, runId };
    }

    for (let i = 0; i < 200 && Date.now() < deadline; i++) {
      // a) Analyser les nouveaux ASIN avant de chercher plus (seulement eux : les doublons ont été écartés avant),
      //    y compris ceux restés sans analyse d'une recherche précédente (arrêtée avant de les analyser)
      const pending = await db.finderCandidate.findMany({ where: { enrichedAt: null, manualReject: false }, select: { id: true, asin: true }, orderBy: { foundAt: "asc" }, take: KEEPA_MAX_ASINS });
      if (pending.length) {
        if (budgetLeft() < productCost) {
          finished = { status: "STOPPED", message: `Budget de ${snapshot.tokenBudget} jetons atteint` };
          break;
        }
        const n = Math.min(pending.length, Math.floor(tokens / productCost), Math.floor(budgetLeft() / productCost));
        if (n <= 0) {
          message = "En attente de jetons Keepa";
          break;
        }
        const batch = pending.slice(0, n);
        const json = await keepaCall(`/product?domain=${KEEPA_DOMAIN_CA}&asin=${batch.map((b) => b.asin).join(",")}&stats=${snapshot.historyDays}&buybox=1&history=0`, fetchImpl);
        const t = parseTokens(json);
        if (t) tokens = t.tokensLeft;
        const consumed = t?.tokensConsumed ?? n * productCost;
        used += consumed;
        productCost = Math.max(1, Math.round((consumed / n) * 10) / 10);
        const products = new Map(
          (Array.isArray(json.products) ? json.products : [])
            .map((p) => (p && typeof p === "object" ? parseFinderProduct(p as Record<string, unknown>) : null))
            .filter((p): p is FinderProduct => !!p)
            .map((p) => [p.asin, p]),
        );
        for (const b of batch) await saveEnrichment(db, b.id, products.get(b.asin) ?? null, settings, tax, now, runId);
        inc.enriched += batch.length;
        await save();
        continue;
      }

      // Plafond de la semaine (une fois les leads déjà ajoutés analysés : un lead écarté ne compte pas)
      const week = await leadsThisWeek(db, run.week);
      if (week >= settings.weeklyMax) {
        finished = { status: "SUCCESS", message: `Plafond de ${settings.weeklyMax} leads atteint cette semaine` };
        break;
      }

      // b) Ajouter les nouveaux ASIN de la dernière page, dans la limite de la semaine
      if (cursor.queue.length) {
        const room = weeklyRoom(settings, week);
        if (room <= 0) {
          cursor.queue = [];
          await save();
          continue;
        }
        // Répartition : chaque catégorie a sa part des leads de la semaine ; le surplus attend les places restantes
        const inCategory = await db.finderCandidate.count({ where: { foundWeek: run.week, searchCategory: cursor.queueCategory, status: { not: "REJECTED" } } });
        const categoryRoom = Math.max(0, share - inCategory);
        const take = cursor.queue.splice(0, Math.min(room, categoryRoom));
        if (categoryRoom < room) {
          cursor.overflow = [...cursor.overflow, ...cursor.queue.map((asin) => ({ asin, pass: cursor.queuePass, category: cursor.queueCategory }))].slice(0, 2000);
          cursor.queue = [];
        }
        if (!take.length) {
          await save();
          continue;
        }
        const created = await db.finderCandidate.createMany({
          data: take.map((asin) => ({ asin, foundWeek: run.week, foundAt: now, runId, searchCategory: cursor.queueCategory, pass: cursor.queuePass })),
          skipDuplicates: true,
        });
        const mine = await db.finderCandidate.findMany({ where: { asin: { in: take }, runId }, select: { asin: true } });
        if (mine.length) await db.finderEvent.createMany({ data: mine.map((m) => ({ runId, asin: m.asin, kind: "FOUND", detail: { category: cursor.queueCategory, pass: cursor.queuePass } })) });
        inc.newLeads += created.count;
        await save();
        continue;
      }

      // c) Page suivante de la recherche Keepa
      const step = plan[cursor.step];
      // Toutes les recherches faites et des places restent : surplus des catégories, entrelacé (une de chaque à tour de rôle)
      if (!step && cursor.overflow.length) {
        const known2 = await known();
        const items = interleaveByCategory(cursor.overflow.filter((o) => !known2.LEADS.has(o.asin) && !known2.FINDER.has(o.asin) && !known2.SHEET.has(o.asin))).slice(0, weeklyRoom(settings, week));
        cursor.overflow = [];
        if (items.length) {
          const created = await db.finderCandidate.createMany({
            data: items.map((o) => ({ asin: o.asin, foundWeek: run.week, foundAt: now, runId, searchCategory: o.category, pass: o.pass })),
            skipDuplicates: true,
          });
          const mine = await db.finderCandidate.findMany({ where: { asin: { in: items.map((o) => o.asin) }, runId }, select: { asin: true, searchCategory: true, pass: true } });
          if (mine.length) await db.finderEvent.createMany({ data: mine.map((m) => ({ runId, asin: m.asin, kind: "FOUND", detail: { category: m.searchCategory, pass: m.pass } })) });
          inc.newLeads += created.count;
        }
        await save();
        continue;
      }
      if (!step) {
        finished = { status: "SUCCESS", message: week < settings.weeklyTarget ? `Recherche terminée : ${week} leads cette semaine (objectif ${settings.weeklyTarget}, critères inchangés)` : "Recherche terminée" };
        break;
      }
      const pass = FINDER_PASSES[step.pass];
      if (cursor.exhausted.includes(stepSeries(step)) || weeklyRoom(settings, week) <= 0) {
        cursor.step++;
        continue;
      }
      if (budgetLeft() < FINDER_QUERY_COST) {
        finished = { status: "STOPPED", message: `Budget de ${snapshot.tokenBudget} jetons atteint` };
        break;
      }
      if (tokens < FINDER_QUERY_COST) {
        message = "En attente de jetons Keepa";
        break;
      }
      const json = await keepaCall(finderQueryPath(finderSelection(snapshot, step)), fetchImpl);
      const t = parseTokens(json);
      if (t) tokens = t.tokensLeft;
      used += t?.tokensConsumed ?? FINDER_QUERY_COST;
      const asins = (Array.isArray(json.asinList) ? json.asinList : []).filter((a): a is string => typeof a === "string");
      inc.queries++;
      inc.found += asins.length;
      if (asins.length < FINDER_PER_PAGE) cursor.exhausted.push(stepSeries(step));
      const { fresh, duplicates } = splitDuplicates(asins, await known());
      if (duplicates.length) {
        await db.finderEvent.createMany({ data: duplicates.map((d) => ({ runId, asin: d.asin, kind: "DUPLICATE", detail: { where: d.where, category: step.categoryId } })) });
        inc.duplicates += duplicates.length;
      }
      cursor.queue = fresh;
      cursor.queuePass = step.pass;
      cursor.queueCategory = step.categoryId;
      cursor.step++;
      cursor.errors = 0;
      await save();
    }
    await db.appSetting.upsert({ where: { key: COST_KEY }, create: { key: COST_KEY, value: productCost }, update: { value: productCost } });
  } catch (e) {
    if (e instanceof KeepaError && (e.status === 429 || e.status === 503)) {
      message = "Plus de jetons Keepa pour l'instant : la suite au prochain passage";
    } else {
      const text = e instanceof Error ? e.message : "Erreur inconnue";
      cursor.errors++;
      message = text;
      await db.finderEvent.create({ data: { runId, kind: "ERROR", detail: { message: text } } });
      // Après trois erreurs de suite, la recherche s'arrête (relance possible à la main)
      if (cursor.errors >= 3 || (e instanceof KeepaError && [401, 402].includes(e.status))) finished = { status: "FAILED", message: text };
    }
  } finally {
    await save();
    if (finished) await finishRun(db, runId, finished.status, finished.message);
  }
  if (finished) return { status: finished.status === "FAILED" ? "FAILED" : "DONE", message: finished.message, runId };
  return { status: "RUNNING", message: message ?? undefined, runId };
}

const CANDIDATE_KEEPA_FIELDS = [
  "title", "brand", "categoryName", "rootCategory", "upc", "ean", "model", "size", "color", "packageQty", "buyBox", "buyBoxAvg90", "buyBoxMin", "buyBoxMax",
  "amazonSelling", "amazonBuyBoxPct", "newOffers", "fbaOffers", "fbmOffers", "salesRank", "salesRankAvg90", "monthlySold", "rating", "reviews", "fbaFee", "referralPct",
] as const;

/**
 * Niveau de priorité d'un lead du Finder pendant la vérification (mêmes niveaux que les leads MondaixSource) :
 * 0 = jamais analysé, 1 = validé (correspondance vérifiée ou QUALIFIED), 2 = autre lead actif, 3 = écarté par les critères.
 * Les leads écartés à la main ne sont pas revérifiés.
 */
function candidateTier(c: { status: string; matchVerified: boolean; enrichedAt: Date | null }): KeepaTier {
  if (!c.enrichedAt) return 0;
  if (c.status === "REJECTED") return 3;
  return c.matchVerified || c.status === "QUALIFIED" ? 1 : 2;
}
/** Données suivies d'une vérification à l'autre (évolution enregistrée dans l'historique) */
const VERIFY_TRACKED = ["buyBox", "newOffers", "fbaOffers", "monthlySold", "salesRank", "amazonSelling"] as const;

/**
 * Vérification : une fois la recherche de la semaine terminée, les jetons Keepa revérifient les leads du Finder
 * (sauf ceux devenus des leads MondaixSource, suivis par la mise à jour Keepa quotidienne, et ceux écartés à la main),
 * au plus une fois tous les `recheckDays` jours, niveau par niveau avec les leads MondaixSource (keepaScheduler).
 */
export async function verifyCandidates(db: Db, settings: FinderSettings, tax: TaxConfig, now: Date, opts: FinderOptions & { tier?: KeepaTier; excludeRunId?: string } = {}): Promise<{ checked: number; message?: string }> {
  const fetchImpl = opts.fetch ?? fetch;
  const deadline = Date.now() + (opts.maxMs ?? 4 * 60_000);
  const due = new Date(now.getTime() - settings.recheckDays * 86_400_000);
  const [candidates, products] = await Promise.all([
    db.finderCandidate.findMany({
      where: {
        manualReject: false,
        OR: [
          // Jamais analysés (recherche arrêtée avant leur analyse : budget, fin de semaine, arrêt à la main)
          { enrichedAt: null, status: "NEW_LEAD", ...(opts.excludeRunId ? { runId: { not: opts.excludeRunId } } : {}) },
          { enrichedAt: { not: null }, status: { in: ["TO_SOURCE", "TO_VERIFY", "QUALIFIED", "REJECTED"] }, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: due } }] },
        ],
      },
      orderBy: { lastCheckedAt: "asc" },
      take: 5000,
    }),
    db.product.findMany({ select: { asin: true } }),
  ]);
  const inLeads = new Set(products.map((p) => p.asin.toUpperCase()));
  // Jamais analysés d'abord, puis validés, autres actifs, écartés (les plus anciennement vérifiés d'abord dans chaque niveau)
  const queue = candidates
    .filter((c) => !inLeads.has(c.asin) && (opts.tier === undefined || candidateTier(c) === opts.tier))
    .sort((a, b) => candidateTier(a) - candidateTier(b))
    .slice(0, 1000);
  if (!queue.length) return { checked: 0 };
  const costRow = await db.appSetting.findUnique({ where: { key: COST_KEY } });
  const productCost = typeof costRow?.value === "number" && costRow.value > 0 ? costRow.value : FINDER_PRODUCT_COST;
  let tokens = (await keepaTokenStatus(fetchImpl)).tokensLeft;
  let checked = 0;
  try {
    while (queue.length && Date.now() < deadline) {
      const n = Math.min(queue.length, KEEPA_MAX_ASINS, Math.floor(tokens / productCost));
      if (n <= 0) return { checked, message: checked ? `${checked} lead(s) Finder revérifié(s), suite au prochain passage (jetons)` : undefined };
      const batch = queue.splice(0, n);
      const json = await keepaCall(`/product?domain=${KEEPA_DOMAIN_CA}&asin=${batch.map((b) => b.asin).join(",")}&stats=${settings.historyDays}&buybox=1&history=0`, fetchImpl);
      const t = parseTokens(json);
      tokens = t ? t.tokensLeft : tokens - n * productCost;
      const found = new Map(
        (Array.isArray(json.products) ? json.products : [])
          .map((p) => (p && typeof p === "object" ? parseFinderProduct(p as Record<string, unknown>) : null))
          .filter((p): p is FinderProduct => !!p)
          .map((p) => [p.asin, p]),
      );
      for (const c of batch) {
        const p = found.get(c.asin) ?? null;
        await saveEnrichment(db, c.id, p, settings, tax, now, null);
        const changes: Record<string, [unknown, unknown]> = {};
        const norm = (k: (typeof VERIFY_TRACKED)[number], v: unknown) => (v == null ? null : typeof v === "number" && k !== "buyBox" ? Math.round(v) : v);
        if (p && c.enrichedAt)
          for (const k of VERIFY_TRACKED) {
            const [was, is] = [norm(k, c[k]), norm(k, p[k])];
            if (is != null && was !== is) changes[k] = [was, is];
          }
        if (Object.keys(changes).length) await db.finderEvent.create({ data: { asin: c.asin, kind: "CHECK", detail: JSON.parse(JSON.stringify({ changes })) } });
        checked++;
      }
    }
  } catch (e) {
    if (e instanceof KeepaError && (e.status === 429 || e.status === 503)) return { checked, message: "Plus de jetons Keepa pour l'instant : vérification reprise au prochain passage" };
    throw e;
  }
  return { checked };
}

/** Vérification d'un niveau de priorité (passage automatique), hors recherche en cours. */
export async function verifyFinderLeads(tier: KeepaTier, opts: FinderOptions = {}): Promise<{ checked: number; message?: string }> {
  const db = opts.db ?? defaultDb;
  if (!keepaKey()) return { checked: 0 };
  const settings = await getFinderSettings(db);
  // Les leads jamais analysés (niveau 0) le sont même si l'automatisation est coupée ; pendant une recherche,
  // c'est elle qui les analyse avant de chercher plus
  if ((tier !== 0 && !settings.enabled) || (await activeFinderRun(db))) return { checked: 0 };
  if (!(await acquireLock(db))) return { checked: 0 };
  try {
    return await verifyCandidates(db, settings, await loadTax(db), opts.now ?? new Date(), { ...opts, tier });
  } finally {
    await releaseLock(db);
  }
}

/** Enregistre la dernière analyse Keepa d'un lead et son statut. */
export async function saveEnrichment(db: Db, id: string, p: FinderProduct | null, settings: FinderSettings, tax: TaxConfig, now: Date, runId: string | null) {
  const data: Record<string, unknown> = { enrichedAt: now, lastCheckedAt: now };
  if (p) for (const k of CANDIDATE_KEEPA_FIELDS) data[k] = k === "salesRank" || k === "salesRankAvg90" || k === "newOffers" || k === "fbaOffers" || k === "fbmOffers" || k === "reviews" || k === "monthlySold" || k === "packageQty" ? (p[k] == null ? null : Math.round(p[k] as number)) : p[k];
  const before = await db.finderCandidate.findUniqueOrThrow({ where: { id } });
  const merged = { ...before, ...data } as CandidateData & { status: string };
  const ev = evaluateCandidate(merged, settings, tax);
  const reasons = p ? ev.reasons : ["Keepa n'a renvoyé aucune donnée pour cet ASIN", ...ev.reasons];
  await db.finderCandidate.update({ where: { id }, data: { ...data, status: ev.status, statusReasons: reasons, statusAt: ev.status !== before.status ? now : undefined } });
  if (ev.status !== before.status) await db.finderEvent.create({ data: { runId, asin: before.asin, kind: "STATUS", detail: { from: before.status, to: ev.status, reasons } } });
}

/**
 * Liens fournisseurs saisis dans KEEPA SOURCING (J : lien principal, Z : liens alternatifs), affichés sur le site
 * tels qu'ils sont dans la Sheet : un lien retiré de la Sheet (cellule vidée ou ligne supprimée) disparaît du site.
 * Les anciens liens restent dans l'historique (événement SHEET « LINK » avec `previous`). Onglet lu vide : rien n'est touché.
 */
type CandidateRow = Awaited<ReturnType<Db["finderCandidate"]["findMany"]>>[number];
async function syncSheetLinks(db: Db, all: CandidateRow[], sheet: FinderSheetClient, now: Date): Promise<{ changed: number; error?: string }> {
  if (!sheet.readSupplierLinks) return { changed: 0 };
  try {
    const links = await sheet.readSupplierLinks();
    if (!links.size) return { changed: 0 };
    let changed = 0;
    for (const c of all) {
      const l = links.get(c.asin);
      const url = l?.url ?? null;
      const alts = l?.alts ?? [];
      const prevAlts = Array.isArray(c.sheetAltUrls) ? (c.sheetAltUrls as string[]) : [];
      const data: { sheetSupplierUrl?: string | null; sheetAltUrls?: string[] } = {};
      if (url !== (c.sheetSupplierUrl ?? null)) data.sheetSupplierUrl = url;
      if (JSON.stringify(alts) !== JSON.stringify(prevAlts)) data.sheetAltUrls = alts;
      if (!Object.keys(data).length) continue;
      await db.finderCandidate.update({ where: { id: c.id }, data: { ...data, sheetSupplierAt: now } });
      await db.finderEvent.create({
        data: { asin: c.asin, kind: "SHEET", detail: { action: "LINK", ...data, previous: { sheetSupplierUrl: c.sheetSupplierUrl ?? null, sheetAltUrls: prevAlts }, ...(l ? {} : { rowMissing: true }) } },
      });
      changed++;
    }
    return { changed };
  } catch (e) {
    const error = e instanceof Error ? e.message : "Erreur Google Sheets";
    console.error("[finder] liens fournisseurs de la Sheet :", error);
    return { changed: 0, error };
  }
}

/** Statuts à jour (critères actuels, saisies manuelles) puis écriture dans l'onglet KEEPA SOURCING. */
export async function reconcile(db: Db, settings: FinderSettings, tax: TaxConfig, sheet: FinderSheetClient | null, now: Date) {
  const all = await db.finderCandidate.findMany();
  const evaluations = new Map<string, ReturnType<typeof evaluateCandidate>>();
  for (const c of all) {
    const ev = evaluateCandidate(c as unknown as CandidateData, settings, tax);
    evaluations.set(c.id, ev);
    if (!c.enrichedAt) continue;
    if (ev.status !== c.status) {
      await db.finderCandidate.update({ where: { id: c.id }, data: { status: ev.status, statusReasons: ev.reasons, statusAt: now } });
      await db.finderEvent.create({ data: { asin: c.asin, kind: "STATUS", detail: { from: c.status, to: ev.status, reasons: ev.reasons } } });
      c.status = ev.status;
    } else if (JSON.stringify(ev.reasons) !== JSON.stringify(c.statusReasons ?? [])) {
      await db.finderCandidate.update({ where: { id: c.id }, data: { statusReasons: ev.reasons } });
    }
  }
  if (!sheet) return;

  await syncSheetLinks(db, all, sheet, now);

  const stamp = (c: (typeof all)[number]) => `${STATUS_LABELS[c.status as FinderStatus] ?? c.status}|${localDateKey(c.lastCheckedAt ?? c.enrichedAt ?? c.foundAt)}`;
  const toAppend = all.filter((c) => c.sheetRow == null && c.enrichedAt && c.status !== "REJECTED");
  const toUpdate = all.filter((c) => c.sheetRow != null && c.sheetStatus !== stamp(c));
  if (!toAppend.length && !toUpdate.length) return;
  const cats = new Map(settings.categories.map((c) => [c.id, c.name]));
  try {
    const own = await sheet.readOwnTab();
    // Déjà dans l'onglet (ex. ajout réussi juste avant un redémarrage) : on ne l'ajoute pas une seconde fois
    const fresh = toAppend.filter((c) => !own.has(c.asin));
    for (const c of toAppend.filter((c) => own.has(c.asin))) {
      await db.finderCandidate.update({ where: { id: c.id }, data: { sheetRow: own.get(c.asin)!, sheetSyncedAt: now, sheetStatus: null } });
      toUpdate.push({ ...c, sheetRow: own.get(c.asin)!, sheetStatus: null });
    }
    if (fresh.length) {
      const rows = fresh.map((c) => finderSheetRow({ ...(c as unknown as CandidateData), foundAt: c.foundAt, lastCheckedAt: c.lastCheckedAt, enrichedAt: c.enrichedAt }, evaluations.get(c.id)!, cats.get(c.searchCategory ?? "") ?? null));
      const first = await sheet.append(rows);
      for (const [i, c] of fresh.entries()) {
        const row = first != null ? first + i : null;
        await db.finderCandidate.update({ where: { id: c.id }, data: { sheetRow: row ?? 0, sheetSyncedAt: now, sheetStatus: stamp(c) } });
      }
      await db.finderEvent.create({ data: { kind: "SHEET", detail: { action: "APPEND", count: fresh.length, firstRow: first, asins: fresh.map((c) => c.asin) } } });
    }
    const updates: { row: number; status: string; checked: string }[] = [];
    const gone: string[] = [];
    for (const c of toUpdate) {
      const row = own.get(c.asin);
      if (!row) {
        gone.push(c.asin);
        continue;
      }
      const [status, checked] = stamp(c).split("|");
      updates.push({ row, status, checked });
    }
    if (updates.length) await sheet.updateStatus(updates);
    for (const c of toUpdate) await db.finderCandidate.update({ where: { id: c.id }, data: { sheetStatus: stamp(c), sheetSyncedAt: now, ...(own.get(c.asin) ? { sheetRow: own.get(c.asin)! } : {}) } });
    if (updates.length) await db.finderEvent.create({ data: { kind: "SHEET", detail: { action: "STATUS", count: updates.length } } });
    if (gone.length) await db.finderEvent.create({ data: { kind: "SHEET", detail: { action: "MISSING", asins: gone, note: "Ligne retirée de l'onglet : elle n'est pas recréée" } } });
    await db.appSetting.upsert({ where: { key: FINDER_SHEET_STATUS_KEY }, create: { key: FINDER_SHEET_STATUS_KEY, value: { at: now.toISOString(), ok: true } }, update: { value: { at: now.toISOString(), ok: true } } });
  } catch (e) {
    const text = e instanceof Error ? e.message : "Erreur Google Sheets";
    const prev = await db.appSetting.findUnique({ where: { key: FINDER_SHEET_STATUS_KEY } });
    if ((prev?.value as { message?: string } | undefined)?.message !== text) await db.finderEvent.create({ data: { kind: "ERROR", detail: { sheet: true, message: text } } });
    const value = { at: now.toISOString(), ok: false, message: text };
    await db.appSetting.upsert({ where: { key: FINDER_SHEET_STATUS_KEY }, create: { key: FINDER_SHEET_STATUS_KEY, value }, update: { value } });
  }
}

// --- Saisie manuelle (Buy Keepa Decision) ---

export type CandidatePatch = {
  supplierName?: string | null;
  supplierUrl?: string | null;
  supplierPrice?: number | null;
  verifiedFees?: number | null;
  verifiedSales?: number | null;
  matchChecks?: Record<string, boolean> | null;
  matchVerified?: boolean;
  notes?: string | null;
  manualReject?: boolean;
};

export const MATCH_CHECKS = [
  { key: "upc", label: "UPC / EAN identique" },
  { key: "model", label: "Modèle identique" },
  { key: "size", label: "Format / taille identique" },
  { key: "qty", label: "Quantité identique" },
  { key: "variant", label: "Variante identique (couleur, version)" },
] as const;

/** Enregistre une saisie manuelle (journalisée), puis recalcule le statut. */
export async function updateCandidate(id: string, patch: CandidatePatch, actor: string, db: Db = defaultDb, now = new Date()) {
  const before = await db.finderCandidate.findUniqueOrThrow({ where: { id } });
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) data[k] = v;
  // Correspondance vérifiée : seulement si tous les points sont cochés
  if (patch.matchVerified) {
    const checks = (patch.matchChecks ?? before.matchChecks ?? {}) as Record<string, boolean>;
    if (!MATCH_CHECKS.every((c) => checks[c.key])) throw new Error("Cochez chaque point de la correspondance avant de la confirmer");
  }
  if (patch.matchChecks && !MATCH_CHECKS.every((c) => patch.matchChecks![c.key])) data.matchVerified = false;
  data.updatedBy = actor;
  data.lastCheckedAt = now;
  const settings = await getFinderSettings(db);
  const tax = await loadTax(db);
  const merged = { ...before, ...data } as unknown as CandidateData;
  const ev = evaluateCandidate(merged, settings, tax);
  const status = before.enrichedAt ? ev.status : before.status;
  const changedKeys = Object.keys(data).filter((k) => !["updatedBy", "lastCheckedAt"].includes(k));
  const pickJson = (o: Record<string, unknown>) => JSON.parse(JSON.stringify(Object.fromEntries(changedKeys.map((k) => [k, o[k] ?? null]))));
  await db.$transaction([
    db.finderCandidate.update({ where: { id }, data: { ...data, status, statusReasons: ev.reasons, ...(status !== before.status ? { statusAt: now } : {}) } }),
    db.changeLog.create({ data: { actor, entity: "FinderCandidate", entityId: id, action: "UPDATE", before: pickJson(before as unknown as Record<string, unknown>), after: pickJson(data) } }),
    ...(status !== before.status ? [db.finderEvent.create({ data: { asin: before.asin, kind: "STATUS", actor, detail: { from: before.status, to: status, reasons: ev.reasons } } })] : []),
  ]);
  return { status, evaluation: ev };
}

/** Écrit tout de suite dans la Sheet (sinon fait au prochain passage) ; ne fait rien si un passage est en cours. */
/**
 * Bouton « Rafraîchir depuis la Sheet » (Buy Keepa Decision) : relit tout de suite les liens J et Z de KEEPA SOURCING,
 * puis met les statuts de l'onglet à jour. `busy` : une recherche Keepa tient le verrou, réessayer dans une minute.
 */
export async function refreshFinderSheet(db: Db = defaultDb, sheet?: FinderSheetClient | null): Promise<{ ok: false; reason: "NO_SHEET" | "BUSY" } | { ok: true; changed: number; error?: string }> {
  const client = sheet === undefined ? (await import("./finderSheet")).googleFinderSheet() : sheet;
  if (!client) return { ok: false, reason: "NO_SHEET" };
  if (!(await acquireLock(db))) return { ok: false, reason: "BUSY" };
  try {
    const all = await db.finderCandidate.findMany();
    const now = new Date();
    const links = await syncSheetLinks(db, all, client, now);
    await reconcile(db, await getFinderSettings(db), await loadTax(db), client, now);
    return { ok: true, ...links };
  } finally {
    await releaseLock(db);
  }
}

export async function syncFinderSheetNow(db: Db = defaultDb, sheet?: FinderSheetClient | null) {
  const client = sheet === undefined ? (await import("./finderSheet")).googleFinderSheet() : sheet;
  if (!client || !(await acquireLock(db))) return false;
  try {
    await reconcile(db, await getFinderSettings(db), await loadTax(db), client, new Date());
    return true;
  } finally {
    await releaseLock(db);
  }
}

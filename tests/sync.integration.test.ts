// Tests d'intégration du moteur de synchronisation sur une vraie base PostgreSQL.
// Lancement : TEST_DATABASE_URL=postgresql://…/mondaix_test npm test
// Le nom de la base doit contenir "test" : toutes ses tables sont vidées.
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { NO_TAX } from "../src/lib/profit";

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? "TEST_DATABASE_URL non défini" : !/test/i.test(new URL(url).pathname) ? "le nom de la base doit contenir « test »" : false;

type Engine = typeof import("../src/lib/sync/engine");
type Backup = typeof import("../src/lib/backup");
type Db = import("@prisma/client").PrismaClient;
let engine: Engine;
let backup: Backup;
let db: Db;

const NOW = new Date("2026-10-14T16:00:00Z"); // mercredi, semaine du 2026-10-12
const HEADER_LEADS = ["Product Name", "ASIN", "Amazon URL", "Buy Box 90", "Sale Price", "Estimated Sales", "Export Date", "FBA Fee", "Cost Price", "Supplier URL"];
const HEADER_OOS = ["Name", "ASIN", "AMZ", "BB(90)", "Sale Price", "ROI", "PROFIT (%)", "PROFIT", "EST SALES", "STORE", "NOTES", "Prix fournisseur", "Devise", "Disponibilité", "Dernière vérification", "Détail du contrôle"];

const lead = (name: string, asin: string, supplier: string, cost = "20", exportDate = "2026-10-13", sale = "45") =>
  [name, asin, `https://www.amazon.ca/dp/${asin}`, "40", sale, "90", exportDate, "7", cost, supplier];
const oos = (name: string, asin: string, store: string, availability: string, checked = "", cost = "22") =>
  [name, asin, "", "30", "40", "50", "30", "12", "100", store, "", cost, "CAD", availability, checked, ""];

const WALMART_A = "https://www.walmart.ca/ip/a?utm_source=x";
const BASE_LEADS = [
  HEADER_LEADS,
  lead("Produit A", "B0AAAAAAAA", WALMART_A),
  lead("Produit A (doublon exact)", "B0AAAAAAAA", "https://walmart.ca/ip/a"),
  lead("Produit A chez Best Buy", "B0AAAAAAAA", "https://www.bestbuy.ca/p/a"),
  lead("Produit B", "B0BBBBBBBB", "https://www.costco.ca/b.html", "15", "2026-10-06"),
  ["Ligne invalide", "12345", "", "", "", "", "", "", "", ""],
  [],
  lead("Produit D", "B0DDDDDDDD", "https://shop.ca/d", "10", ""),
];
const BASE_OOS = [
  HEADER_OOS,
  oos("Produit A", "B0AAAAAAAA", "Walmart", "Rupture", "2026-10-12"),
  oos("Produit E", "B0EEEEEEEE", "Canadian Tire", "Rupture", "2026-10-12"),
  oos("Produit F", "B0FFFFFFFF", "Staples", "Out of stock", "2026-10-10"),
];

function reader(sheets: { LEADS: string[][]; OUT_OF_STOCK: string[][] }) {
  return async (source: "LEADS" | "OUT_OF_STOCK") => sheets[source];
}

async function reset() {
  await db.$executeRawUnsafe(
    `TRUNCATE "PurchaseItem", "Purchase", "ImportIssue", "ImportEvent", "PriceSnapshot", "StockCheck", "Occurrence", "SupplierOffer", "Product", "ChangeLog", "AppSetting", "Lead", "DataBackup", "SupplierOrder", "KeepaSnapshot", "BuyVote", "FinderCandidate", "FinderRun", "FinderEvent" CASCADE`,
  );
}

const run = (sheets: { LEADS: string[][]; OUT_OF_STOCK: string[][] }, now = NOW) => engine.syncAll({ read: reader(sheets), now, trigger: "TEST", db, dateOrder: "MDY" });
const bySource = (results: Awaited<ReturnType<Engine["syncAll"]>>, s: string) => results.find((r) => r.source === s && r.status !== "SKIPPED")!;

before(async () => {
  if (skip) return;
  process.env.DATABASE_URL = url;
  execSync("npx prisma db push --skip-generate", { env: { ...process.env, DATABASE_URL: url }, stdio: "ignore" });
  engine = await import("../src/lib/sync/engine");
  backup = await import("../src/lib/backup");
  db = (await import("../src/lib/prisma")).prisma;
});
after(async () => {
  if (!skip) await db.$disconnect();
});
beforeEach(async () => {
  if (!skip) await reset();
});

test("import initial : nouveaux produits, doublons, lignes invalides, objectif", { skip }, async () => {
  const results = await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const leads = bySource(results, "LEADS");
  assert.equal(leads.status, "SUCCESS");
  assert.equal(leads.rowsRead, 6); // en-tête et ligne vide ignorés
  assert.equal(leads.imported, 3); // A, B, D
  assert.equal(leads.duplicates, 2); // A doublon exact + A chez un 2e fournisseur
  assert.equal(leads.errors, 1);

  const oosRun = bySource(results, "OUT_OF_STOCK");
  assert.equal(oosRun.imported, 2); // E, F
  assert.equal(oosRun.duplicates, 1); // A présent aussi dans OUT OF STOCK

  // Objectif : uniquement les nouveaux ASIN de LEADS, par semaine de découverte (Export Date)
  const thisWeek = await db.product.findMany({ where: { countsTowardGoal: true, goalWeek: "2026-10-12" }, orderBy: { asin: "asc" } });
  assert.deepEqual(thisWeek.map((p) => p.asin), ["B0AAAAAAAA", "B0DDDDDDDD"]);
  const lastWeek = await db.product.findMany({ where: { countsTowardGoal: true, goalWeek: "2026-10-05" } });
  assert.deepEqual(lastWeek.map((p) => p.asin), ["B0BBBBBBBB"]);
  assert.equal(await db.product.count({ where: { countsTowardGoal: false } }), 2); // E et F (OOS)

  // Produit A : 2 offres (Walmart, Best Buy) ; l'offre Walmart regroupe LEADS ×2 et OOS ×1
  const a = await db.product.findUniqueOrThrow({ where: { asin: "B0AAAAAAAA" }, include: { offers: { include: { occurrences: true } } } });
  assert.equal(a.offers.length, 2);
  const walmart = a.offers.find((o) => o.supplierKey === "walmart.ca/ip/a")!;
  assert.equal(walmart.occurrences.length, 3);
  assert.deepEqual(walmart.occurrences.map((o) => o.source).sort(), ["LEADS", "LEADS", "OUT_OF_STOCK"]);
  assert.equal(walmart.costPrice, 20); // valeurs LEADS prioritaires
  assert.equal(walmart.stockStatus, "OUT_OF_STOCK");
  assert.ok(a.lastDuplicateAt);

  const issues = await db.importIssue.findMany({ where: { severity: "ERROR" } });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].sheetRow, 6);
  assert.match(issues[0].message, /ASIN invalide/);
});

test("resynchronisation identique : aucun changement, aucune double comptabilisation", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const counts = { p: await db.product.count(), o: await db.occurrence.count(), s: await db.priceSnapshot.count(), c: await db.stockCheck.count() };
  const results = await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS }, new Date("2026-10-14T18:00:00Z"));
  for (const r of results) {
    assert.equal(r.imported, 0);
    assert.equal(r.duplicates, 0);
    assert.equal(r.updated, 0);
    assert.equal(r.missing, 0);
  }
  assert.equal(bySource(results, "LEADS").unchanged, 5);
  assert.deepEqual(counts, { p: await db.product.count(), o: await db.occurrence.count(), s: await db.priceSnapshot.count(), c: await db.stockCheck.count() });
});

test("trier la Sheet ou insérer une ligne ne réinitialise pas les revues", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  await db.product.update({ where: { asin: "B0BBBBBBBB" }, data: { reviewStatus: "VALIDATED", reviewNotes: "OK" } });
  const shuffled = [HEADER_LEADS, lead("Nouveau G", "B0GGGGGGGG", "https://shop.ca/g"), ...BASE_LEADS.slice(1).reverse()];
  const r = bySource(await run({ LEADS: shuffled, OUT_OF_STOCK: BASE_OOS }, new Date("2026-10-15T16:00:00Z")), "LEADS");
  assert.equal(r.imported, 1);
  assert.equal(r.updated, 0);
  assert.equal(r.duplicates, 0);
  const b = await db.product.findUniqueOrThrow({ where: { asin: "B0BBBBBBBB" } });
  assert.equal(b.reviewStatus, "VALIDATED");
  assert.equal(b.reviewNotes, "OK");
  assert.equal(b.goalWeek, "2026-10-05");
});

test("changement de prix : historisé, sans nouvelle occurrence", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const changed = BASE_LEADS.map((row) => (row[1] === "B0BBBBBBBB" ? lead("Produit B", "B0BBBBBBBB", "https://www.costco.ca/b.html", "17.50", "2026-10-06") : row));
  const r = bySource(await run({ LEADS: changed, OUT_OF_STOCK: BASE_OOS }, new Date("2026-10-15T16:00:00Z")), "LEADS");
  assert.equal(r.updated, 1);
  assert.equal(r.imported, 0);
  const offer = await db.supplierOffer.findFirstOrThrow({ where: { product: { asin: "B0BBBBBBBB" } }, include: { priceSnapshots: { orderBy: { capturedAt: "asc" } } } });
  assert.equal(offer.costPrice, 17.5);
  assert.deepEqual(offer.priceSnapshots.map((s) => s.costPrice), [15, 17.5]);
});

test("ligne retirée de la Sheet : conservée et marquée absente ; Sheet vide : rien n'est marqué", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const withoutD = BASE_LEADS.filter((row) => row[1] !== "B0DDDDDDDD");
  const r = bySource(await run({ LEADS: withoutD, OUT_OF_STOCK: BASE_OOS }), "LEADS");
  assert.equal(r.missing, 1);
  const d = await db.product.findUniqueOrThrow({ where: { asin: "B0DDDDDDDD" }, include: { occurrences: true } });
  assert.equal(d.occurrences[0].present, false);
  assert.ok(d.occurrences[0].missingSince);
  assert.equal(d.countsTowardGoal, true); // reste compté dans sa semaine

  const empty = bySource(await run({ LEADS: [HEADER_LEADS], OUT_OF_STOCK: BASE_OOS }), "LEADS");
  assert.equal(empty.missing, 0);
  assert.equal(empty.warnings, 1);
  assert.equal(await db.occurrence.count({ where: { source: "LEADS", present: true } }), 4);
});

test("OUT OF STOCK : retour en stock vérifié, historique des contrôles", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  // Sans date de vérification : jamais déclaré disponible
  const unverified = BASE_OOS.map((row) => (row[1] === "B0FFFFFFFF" ? oos("Produit F", "B0FFFFFFFF", "Staples", "En stock", "") : row));
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: unverified }, new Date("2026-10-14T17:00:00Z"));
  const f = await db.supplierOffer.findFirstOrThrow({ where: { product: { asin: "B0FFFFFFFF" } } });
  assert.equal(f.stockStatus, "UNVERIFIED");
  assert.equal(f.backInStockAt, null);

  const back = BASE_OOS.map((row) => (row[1] === "B0FFFFFFFF" ? oos("Produit F", "B0FFFFFFFF", "Staples", "En stock", "2026-10-14") : row));
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: back }, new Date("2026-10-14T18:00:00Z"));
  const g = await db.supplierOffer.findFirstOrThrow({ where: { product: { asin: "B0FFFFFFFF" } }, include: { stockChecks: { orderBy: { recordedAt: "asc" } } } });
  assert.equal(g.stockStatus, "IN_STOCK");
  assert.ok(g.backInStockAt);
  assert.deepEqual(g.stockChecks.map((c) => c.status), ["OUT_OF_STOCK", "UNVERIFIED", "IN_STOCK"]);
});

test("verrou : deux synchronisations simultanées", { skip }, async () => {
  const [a, b] = await Promise.all([run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS }), run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS })]);
  const skipped = [...a, ...b].filter((r) => r.status === "SKIPPED");
  assert.equal(skipped.length, 1);
  assert.equal(await db.product.count(), 5);
});

test("échec de lecture : run FAILED, aucune donnée perdue", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const results = await engine.syncAll({ db, now: NOW, trigger: "TEST", read: async () => { throw new Error("403 accès refusé"); } });
  assert.ok(results.every((r) => r.status === "FAILED"));
  assert.equal(await db.occurrence.count({ where: { present: false } }), 0);
  const failed = await db.importRun.findFirstOrThrow({ where: { status: "FAILED" } });
  assert.match(failed.details!, /403/);
});

test("migration de l'ancienne table Lead : statuts de revue et dates conservés", { skip }, async () => {
  await db.legacyLead.createMany({
    data: [
      { id: "l1", source: "LEADS", sourceRow: 2, key: "x", asin: "B0BBBBBBBB", supplierKey: "x", name: "Produit B", supplierUrl: "https://www.costco.ca/b.html", salePrice: 45, costPrice: 15, fbaFee: 7, exportDate: "", firstSeenAt: new Date("2026-09-03T14:00:00Z"), reviewStatus: "REVIEWED", reviewedAt: new Date("2026-09-06T14:00:00Z") },
      { id: "l2", source: "LEADS", sourceRow: 3, key: "y", asin: "B0ZZZZZZZZ", supplierKey: "y", name: "Ancien Z", supplierUrl: "https://z.ca/z", firstSeenAt: new Date("2026-09-10T14:00:00Z"), reviewStatus: "REJECTED" },
    ],
  });
  const results = await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  assert.ok(results.some((r) => r.status === "SUCCESS" && r.source === "LEADS"));
  const b = await db.product.findUniqueOrThrow({ where: { asin: "B0BBBBBBBB" } });
  assert.equal(b.reviewStatus, "VALIDATED");
  assert.equal(b.goalWeek, "2026-08-31"); // semaine de la découverte d'origine, pas celle de la migration
  const z = await db.product.findUniqueOrThrow({ where: { asin: "B0ZZZZZZZZ" }, include: { occurrences: true } });
  assert.equal(z.reviewStatus, "REJECTED");
  assert.equal(z.occurrences[0].present, false); // absent de la Sheet actuelle, mais conservé
  assert.equal(await db.legacyLead.count(), 2); // table d'origine intacte
  // La migration ne s'exécute qu'une fois
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  assert.equal(await db.importRun.count({ where: { trigger: "LEGACY_MIGRATION" } }), 1);
});

test("sauvegarde : restauration identique dans une base vide, refusée sur une base remplie", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const product = await db.product.findFirstOrThrow({ where: { asin: "B0AAAAAAAA" } });
  await db.product.update({ where: { id: product.id }, data: { reviewStatus: "VALIDATED", reviewNotes: "Lot de 3 « vérifié »", reviewChecklist: { gated: true } } });
  await db.purchase.create({ data: { totalCost: 40, totalProfit: 12.5, totalUnits: 2, items: { create: [{ asin: product.asin, name: product.name, quantity: 2, unitCost: 20, unitProfit: 6.25 }] } } });

  const saved = await backup.createBackup(db, "MANUAL", NOW);
  const stored = await db.dataBackup.findUniqueOrThrow({ where: { id: saved.id } });
  const dump = backup.decodeDump(stored.data);
  assert.equal(dump.tables.Product.length, 5);
  assert.equal(dump.tables.PurchaseItem.length, 1);
  assert.equal((saved.tables as Record<string, number>).Occurrence, dump.tables.Occurrence.length);
  assert.equal(dump.tables.DataBackup, undefined);
  // Écrite table par table : même contenu qu'une copie complète en mémoire
  assert.deepEqual(dump.tables, (await backup.dumpDatabase(db, NOW)).tables);

  await assert.rejects(backup.restoreDatabase(db, dump), /contient déjà des données/);

  await reset();
  await backup.restoreDatabase(db, dump);
  const after = await backup.dumpDatabase(db, NOW);
  assert.deepEqual(after.tables, dump.tables);
  const restored = await db.product.findUniqueOrThrow({ where: { asin: "B0AAAAAAAA" } });
  assert.equal(restored.reviewNotes, "Lot de 3 « vérifié »");
  assert.deepEqual(restored.reviewChecklist, { gated: true });
  assert.equal(restored.firstSeenAt.toISOString(), product.firstSeenAt.toISOString());
});

test("sauvegarde quotidienne : une seule par jour", { skip }, async () => {
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  assert.ok(await backup.ensureDailyBackup(db, NOW));
  assert.equal(await backup.ensureDailyBackup(db, new Date(NOW.getTime() + 2 * 3600_000)), null);
  assert.ok(await backup.ensureDailyBackup(db, new Date(NOW.getTime() + 25 * 3600_000)));
  assert.equal(await db.dataBackup.count({ where: { reason: "DAILY" } }), 2);
});

const ORDERS = [
  ["Fournisseur", "Prix total ($ CA)", "Quantité", "Date de commande", "Lien vers le courriel"],
  ["Walmart", "114,98 $", "10", "2026-10-05", "https://mail.google.com/mail/u/0/#inbox/a1"],
  ["Costco", "57.49", "3", "2026-10-12", "https://mail.google.com/mail/u/0/#inbox/a2"],
  ["Costco", "57.49", "3", "2026-10-12", "https://mail.google.com/mail/u/0/#inbox/a2"], // 2e commande identique
  ["Best Buy", "", "2", "2026-10-12", ""], // invalide : prix manquant
  [],
];
const runOrders = (rows: string[][], now = NOW) =>
  engine.syncAll({ read: reader({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS }), readOrders: async () => rows, now, trigger: "TEST", db, dateOrder: "MDY" });

test("commandes : import, ré-import identique, tri, ligne retirée ou corrigée, Sheet vide", { skip }, async () => {
  const first = bySource(await runOrders(ORDERS), "ORDERS");
  assert.equal(first.status, "SUCCESS");
  assert.deepEqual([first.rowsRead, first.imported, first.errors], [4, 3, 1]);
  const walmart = await db.supplierOrder.findFirstOrThrow({ where: { supplierKey: "walmart" } });
  assert.deepEqual([walmart.supplierName, walmart.totalPaid, walmart.quantity, walmart.taxRate, walmart.orderedAt?.toISOString().slice(0, 10)], ["Walmart", 114.98, 10, 14.975, "2026-10-05"]);
  assert.equal(await db.supplierOrder.count({ where: { supplierKey: "costco" } }), 2);
  const issues = await db.importIssue.findMany({ where: { runId: first.runId } });
  assert.deepEqual(issues.map((i) => i.message), ["Prix total manquant (colonne B)"]);

  // Même Sheet, puis triée autrement : rien de nouveau
  const again = bySource(await runOrders(ORDERS), "ORDERS");
  assert.deepEqual([again.imported, again.unchanged, again.missing], [0, 3, 0]);
  const sorted = bySource(await runOrders([ORDERS[0], ORDERS[3], ORDERS[1], ORDERS[2]]), "ORDERS");
  assert.deepEqual([sorted.imported, sorted.missing], [0, 0]);
  assert.equal(await db.supplierOrder.count(), 3);

  // Prix de Walmart corrigé dans la Sheet : nouvelle commande, l'ancienne est conservée mais ne compte plus
  const fixed = bySource(await runOrders([ORDERS[0], ["Walmart", "120,00 $", "10", "2026-10-05", "https://mail.google.com/mail/u/0/#inbox/a1"], ORDERS[2], ORDERS[3]]), "ORDERS");
  assert.deepEqual([fixed.imported, fixed.missing], [1, 1]);
  const all = await db.supplierOrder.findMany({ where: { supplierKey: "walmart" }, orderBy: { firstImportedAt: "asc" } });
  assert.deepEqual(all.map((o) => [o.totalPaid, o.present]), [[114.98, false], [120, true]]);
  assert.equal((await db.supplierOrder.findUniqueOrThrow({ where: { id: walmart.id } })).totalPaid, 114.98);

  // Sheet vide (lecture partielle) : rien n'est marqué absent
  const empty = bySource(await runOrders([ORDERS[0]]), "ORDERS");
  assert.deepEqual([empty.status, empty.missing], ["SUCCESS", 0]);
  assert.equal(await db.supplierOrder.count({ where: { present: true } }), 3);

  // Échec de lecture : run FAILED, aucune commande touchée
  const failed = (await engine.syncAll({ read: reader({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS }), readOrders: async () => { throw new Error("403"); }, now: NOW, trigger: "TEST", db })).find((r) => r.source === "ORDERS")!;
  assert.equal(failed.status, "FAILED");
  assert.equal(await db.supplierOrder.count(), 4);
});

test("commandes : date ambiguë lue selon le réglage, mais signalée", { skip }, async () => {
  const amb = bySource(await runOrders([ORDERS[0], ["Staples", "23", "2", "03/11/2026", ""]]), "ORDERS");
  const warn = await db.importIssue.findMany({ where: { runId: amb.runId } });
  assert.equal(warn.length, 1);
  assert.match(warn[0].message, /Date de commande ambiguë « 03\/11\/2026 », lue comme le 2026-03-11/);
});

test("commandes : un onglet LEADS lu par erreur n'importe rien", { skip }, async () => {
  const res = bySource(await runOrders(BASE_LEADS), "ORDERS");
  assert.equal(res.status, "FAILED");
  assert.match(res.message ?? "", /ressemble à LEADS/);
  assert.equal(await db.supplierOrder.count(), 0);
});

test("migration : la décision la plus récente l'emporte, LEADS et OUT OF STOCK confondus", { skip }, async () => {
  const lead = (id: string, source: string, asin: string, reviewStatus: string, reviewedAt: string) => ({
    id, source, sourceRow: Number(id.slice(1)) + 1, key: id, asin, supplierKey: id, name: `Ancien ${asin}`, supplierUrl: `https://www.walmart.ca/ip/${id}`,
    firstSeenAt: new Date("2026-09-01T14:00:00Z"), reviewStatus, reviewedAt: new Date(reviewedAt),
  });
  await db.legacyLead.createMany({
    data: [
      // Validé puis rejeté plus tard (même Sheet)
      lead("l1", "LEADS", "B0MMMMMMM1", "REVIEWED", "2026-09-05T14:00:00Z"),
      lead("l2", "LEADS", "B0MMMMMMM1", "REJECTED", "2026-09-20T14:00:00Z"),
      // Rejeté dans LEADS, puis validé plus tard dans OUT OF STOCK
      lead("l3", "LEADS", "B0MMMMMMM2", "REJECTED", "2026-09-05T14:00:00Z"),
      lead("l4", "OUT_OF_STOCK", "B0MMMMMMM2", "REVIEWED", "2026-09-25T14:00:00Z"),
    ],
  });
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const status = async (asin: string) => (await db.product.findUniqueOrThrow({ where: { asin } })).reviewStatus;
  assert.equal(await status("B0MMMMMMM1"), "REJECTED");
  assert.equal(await status("B0MMMMMMM2"), "VALIDATED");
});

// --- Keepa : faux serveur (jetons limités, 3 jetons par ASIN) ---
function fakeKeepa(start: number, opts: { throttleAfter?: number } = {}) {
  let tokens = start;
  let productCalls = 0;
  const asked: string[][] = [];
  const impl = (async (input: string) => {
    const u = new URL(String(input));
    if (u.pathname === "/token") return new Response(JSON.stringify({ tokensLeft: tokens, refillIn: 30000, refillRate: 1 }));
    productCalls++;
    const asins = (u.searchParams.get("asin") ?? "").split(",");
    if (opts.throttleAfter != null && productCalls > opts.throttleAfter) return new Response(JSON.stringify({ tokensLeft: -1, refillIn: 60000, refillRate: 1 }), { status: 429 });
    asked.push(asins);
    tokens -= asins.length * 3;
    const arr = (v: Record<number, number>) => Array.from({ length: 36 }, (_, i) => v[i] ?? -1);
    const products = asins
      .filter((a) => a !== "B0DDDDDDDD") // sans données chez Keepa
      .map((asin) => ({ asin, brand: "Acme", monthlySold: 120, referralFeePercentage: 15, fbaFees: { pickAndPackFee: 550 }, stats: { current: arr({ 18: 3800, 34: 4 }), avg90: arr({ 18: 4200 }) } }));
    return new Response(JSON.stringify({ products, tokensLeft: tokens, refillIn: 30000, refillRate: 1, tokensConsumed: asins.length * 3 }));
  }) as unknown as typeof fetch;
  return { impl, asked };
}

test("Keepa : leads actifs mis à jour selon les jetons, jamais deux fois le même jour, rien d'effacé", { skip }, async () => {
  const keepaSync = await import("../src/lib/keepaSync");
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const saved = process.env.KEEPA_API_KEY;
  process.env.KEEPA_API_KEY = "cle-de-test";
  try {
    // Un lead validé passe en premier ; un lead rejeté ou acheté passe après les actifs (une fois par semaine)
    await db.product.update({ where: { asin: "B0EEEEEEEE" }, data: { reviewStatus: "REJECTED" } });
    // Jamais analysé (B) avant tout, puis validé (D), puis les autres (A)
    const twoDaysAgo = new Date(NOW.getTime() - 2 * 86_400_000);
    await db.product.update({ where: { asin: "B0DDDDDDDD" }, data: { reviewStatus: "VALIDATED", keepaCheckedAt: twoDaysAgo } });
    await db.product.update({ where: { asin: "B0AAAAAAAA" }, data: { keepaCheckedAt: twoDaysAgo } });
    await db.purchase.create({ data: { totalCost: 20, totalUnits: 1, items: { create: [{ asin: "B0FFFFFFFF", name: "F", quantity: 1, unitCost: 20 }] } } });
    // 7 jetons : 2 leads seulement (3 jetons chacun)
    const k1 = fakeKeepa(7);
    const r1 = await keepaSync.runKeepa({ db, fetch: k1.impl, now: NOW, trigger: "TEST" });
    assert.equal(r1.status, "SUCCESS");
    assert.deepEqual([r1.requested, r1.updated + r1.noData], [2, 2]);
    assert.match(r1.message ?? "", /au prochain passage/);
    assert.deepEqual(k1.asked.flat(), ["B0BBBBBBBB", "B0DDDDDDDD"], "jamais analysé, puis validé");
    // Seulement le niveau des rejetés et achetés
    assert.equal((await keepaSync.runKeepa({ db, fetch: fakeKeepa(0).impl, now: NOW, trigger: "TEST", tier: 1 })).status, "SKIPPED", "plus aucun validé à faire aujourd'hui");
    // Assez de jetons : le reste, rejeté et acheté compris ; D n'a pas de données chez Keepa
    const k2 = fakeKeepa(100);
    const r2 = await keepaSync.runKeepa({ db, fetch: k2.impl, now: new Date(NOW.getTime() + 15 * 60_000), trigger: "TEST" });
    const all = [...k1.asked.flat(), ...k2.asked.flat()].sort();
    assert.deepEqual(all, ["B0AAAAAAAA", "B0BBBBBBBB", "B0DDDDDDDD", "B0EEEEEEEE", "B0FFFFFFFF"]);
    assert.ok(!k1.asked.flat().some((a) => a === "B0EEEEEEEE" || a === "B0FFFFFFFF")); // rejeté et acheté après les actifs
    assert.deepEqual(k2.asked.flat().slice(-2).sort(), ["B0EEEEEEEE", "B0FFFFFFFF"]);
    assert.equal(new Set(all).size, all.length); // aucun lead demandé deux fois
    assert.equal(r1.requested + r2.requested, 5);
    assert.equal(r1.noData + r2.noData, 1); // D : aucune donnée chez Keepa
    // Plus tard le même jour : rien à faire (jamais deux fois le même jour)
    const r3 = await keepaSync.runKeepa({ db, fetch: fakeKeepa(100).impl, now: new Date(NOW.getTime() + 3600_000), trigger: "TEST" });
    assert.equal(r3.status, "SKIPPED");
    // Données enregistrées à part ; la Sheet reste intacte
    const snap = await db.keepaSnapshot.findFirstOrThrow({ where: { asin: "B0AAAAAAAA" } });
    assert.deepEqual([snap.buyBox, snap.buyBoxAvg90, snap.fbaOffers, snap.monthlySold, snap.fbaFee, snap.referralPct], [38, 42, 4, 120, 5.5, 15]);
    assert.equal(snap.brand, "Acme", "marque Keepa enregistrée (section Marques)");
    const offer = await db.supplierOffer.findFirstOrThrow({ where: { product: { asin: "B0AAAAAAAA" } } });
    assert.equal(offer.salePrice, 45);
    // Le lendemain : nouvelle ligne, l'ancienne est conservée
    await keepaSync.runKeepa({ db, fetch: fakeKeepa(100).impl, now: new Date(NOW.getTime() + 25 * 3600_000), trigger: "TEST" });
    assert.equal(await db.keepaSnapshot.count({ where: { asin: "B0AAAAAAAA" } }), 2);
    assert.equal(await db.keepaSnapshot.count({ where: { asin: "B0EEEEEEEE" } }), 1); // rejeté : pas avant une semaine
    assert.equal(await db.keepaSnapshot.count({ where: { asin: "B0FFFFFFFF" } }), 1); // acheté : pas avant une semaine
    // Quota atteint en cours de route : arrêt propre, run enregistré
    await db.product.updateMany({ data: { keepaCheckedAt: null } });
    const r5 = await keepaSync.runKeepa({ db, fetch: fakeKeepa(6, { throttleAfter: 0 }).impl, now: new Date(NOW.getTime() + 50 * 3600_000), trigger: "TEST" });
    assert.equal(r5.status, "SUCCESS");
    assert.match(r5.message ?? "", /Quota Keepa atteint/);
    assert.equal(await db.importRun.count({ where: { source: "KEEPA" } }), 4);
    // Sans clé : rien n'est fait
    delete process.env.KEEPA_API_KEY;
    assert.equal((await keepaSync.runKeepa({ db, fetch: fakeKeepa(100).impl, trigger: "TEST" })).status, "SKIPPED");
  } finally {
    if (saved === undefined) delete process.env.KEEPA_API_KEY;
    else process.env.KEEPA_API_KEY = saved;
  }
});

// --- Keepa Product Finder : faux Keepa (catégories, recherche, produits) et fausse Sheet ---
function fakeFinderKeepa(start: number) {
  let tokens = start;
  const queries: Record<string, unknown>[] = [];
  const productAsked: string[][] = [];
  const arr = (v: Record<number, number>) => Array.from({ length: 36 }, (_, i) => v[i] ?? -1);
  const ok = (body: Record<string, unknown>, consumed: number) => {
    tokens -= consumed;
    return new Response(JSON.stringify({ ...body, tokensLeft: tokens, refillIn: 60000, refillRate: 1, tokensConsumed: consumed }));
  };
  const impl = (async (input: string) => {
    const u = new URL(String(input));
    if (u.pathname === "/token") return new Response(JSON.stringify({ tokensLeft: tokens, refillIn: 60000, refillRate: 1 }));
    if (u.pathname === "/category")
      return ok({ categories: { "3006902011": { catId: 3006902011, name: "Tools & Home Improvement", parent: 0 }, "6948389011": { catId: 6948389011, name: "Automotive", parent: 0 } } }, 1);
    if (u.pathname === "/query") {
      const sel = JSON.parse(u.searchParams.get("selection")!);
      queries.push(sel);
      const priority = sel.current_COUNT_NEW_lte === 10 && sel.monthlySold_gte === 50;
      const asinList = priority ? ["B0AAAAAAAA", "B0SHEET001", "B0K0000001", "B0K0000002", "B0K0000003", "B0K0000004", "B0K0000005"] : ["B0K0000006"];
      return ok({ asinList, totalResults: asinList.length }, 11);
    }
    const asins = (u.searchParams.get("asin") ?? "").split(",");
    productAsked.push(asins);
    const products = asins.map((asin) => ({
      asin, title: `Produit ${asin}`, brand: "Acme", upcList: ["012345678905"], rootCategory: 3006902011,
      availabilityAmazon: asin === "B0K0000002" ? 0 : -1, // K2 : Amazon vend → écarté
      monthlySold: asin === "B0K0000003" ? null : 100, // K3 : ventes non publiées
      referralFeePercentage: 15, fbaFees: { pickAndPackFee: 600 },
      stats: { current: arr({ 3: 5000, 11: 6, 16: 45, 17: 200, 18: 4000, 34: 4, 35: 2, ...(asin === "B0K0000002" ? { 0: 3900 } : ({} as Record<number, number>)) }), avg90: arr({ 3: 5200, 18: 4000 }) },
    }));
    return ok({ products }, asins.length * 3);
  }) as unknown as typeof fetch;
  return { impl, queries, productAsked, tokens: () => tokens };
}

function fakeSheet(otherAsins: string[]) {
  const rows: (string | number)[][] = [];
  const client = {
    readOwnTab: async () => new Map(rows.map((r, i) => [String(r[1]), i + 2] as [string, number])),
    readOtherAsins: async () => new Set(otherAsins),
    append: async (rs: (string | number)[][]) => {
      const first = rows.length + 2;
      rows.push(...rs.map((r) => [...r]));
      return first;
    },
    updateStatus: async (u: { row: number; status: string; checked: string }[]) => {
      for (const x of u) {
        rows[x.row - 2][23] = x.status;
        rows[x.row - 2][24] = x.checked;
      }
    },
    // Colonne J (« Lien fournisseur »), saisie à la main dans la Sheet
    readSupplierLinks: async () => {
      const { sheetLink, sheetLinks } = await import("../src/lib/finder");
      const m = new Map<string, { url: string | null; alts: string[] }>();
      for (const r of rows) {
        const url = sheetLink(String(r[9] ?? ""));
        const alts = sheetLinks(String(r[25] ?? "")).filter((u) => u !== url);
        m.set(String(r[1]), { url, alts });
      }
      return m;
    },
  };
  return { rows, client };
}

test("Keepa Product Finder : recherche reprenable, doublons écartés, statuts, Sheet en ajout seulement", { skip }, async () => {
  const finder = await import("../src/lib/finderSync");
  const { DEFAULT_FINDER_SETTINGS } = await import("../src/lib/finderSettings");
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const saved = process.env.KEEPA_API_KEY;
  process.env.KEEPA_API_KEY = "cle-de-test";
  try {
    await finder.saveFinderSettings(
      { ...DEFAULT_FINDER_SETTINGS, enabled: true, weeklyTarget: 3, weeklyMax: 4, maxPages: 1, categories: DEFAULT_FINDER_SETTINGS.categories.map((c) => ({ ...c, enabled: c.id === "tools" })) },
      "owner", db,
    );
    const sheet = fakeSheet(["B0SHEET001"]);
    // 1er passage : 15 jetons = catégories (1) + une recherche (11) + un seul produit (3) → pause
    const k1 = fakeFinderKeepa(15);
    const s1 = await finder.stepFinder({ db, fetch: k1.impl, now: NOW, sheet: sheet.client });
    assert.equal(s1.status, "RUNNING");
    assert.match(s1.message ?? "", /jetons/);
    const settings = await finder.getFinderSettings(db);
    assert.equal(settings.categories.find((c) => c.id === "tools")!.keepaId, 3006902011, "identifiant réel lu chez Keepa");
    assert.deepEqual(k1.queries[0].rootCategory, ["3006902011"]);
    assert.equal(k1.queries[0].current_COUNT_NEW_lte, 10, "2 à 10 vendeurs d'abord");
    // Doublons : le lead manuel et l'ASIN déjà dans un autre onglet ne sont jamais enrichis ni ajoutés
    const dups = await db.finderEvent.findMany({ where: { kind: "DUPLICATE" }, orderBy: { asin: "asc" } });
    assert.deepEqual(dups.map((d) => [d.asin, (d.detail as { where: string }).where]), [["B0AAAAAAAA", "LEADS"], ["B0SHEET001", "SHEET"]]);
    assert.ok(!k1.productAsked.flat().includes("B0AAAAAAAA"));
    assert.equal(await db.finderCandidate.count({ where: { enrichedAt: { not: null } } }), 1);

    // 2e passage (après une interruption) : reprend là où il s'était arrêté
    const k2 = fakeFinderKeepa(1000);
    const s2 = await finder.stepFinder({ db, fetch: k2.impl, now: new Date(NOW.getTime() + 15 * 60_000), sheet: sheet.client });
    assert.equal(s2.status, "DONE");
    assert.match(s2.message ?? "", /Plafond de 4 leads/);
    assert.equal(k2.queries.length, 0, "page déjà lue : pas redemandée");
    const cands = await db.finderCandidate.findMany({ orderBy: { asin: "asc" } });
    assert.deepEqual(cands.map((c) => c.asin), ["B0K0000001", "B0K0000002", "B0K0000003", "B0K0000004", "B0K0000005"]);
    assert.deepEqual(cands.map((c) => c.status), ["TO_SOURCE", "REJECTED", "TO_SOURCE", "TO_SOURCE", "TO_SOURCE"]);
    assert.ok(cands.every((c) => c.leadOrigin === "KEEPA" && c.foundWeek === "2026-10-12"));
    const allAsked = [...k1.productAsked.flat(), ...k2.productAsked.flat()];
    assert.equal(new Set(allAsked).size, allAsked.length, "aucun ASIN enrichi deux fois");
    const runRow = await db.finderRun.findFirstOrThrow();
    assert.deepEqual([runRow.trigger, runRow.status, runRow.found, runRow.duplicates, runRow.newLeads, runRow.enriched, runRow.rejected], ["AUTO", "SUCCESS", 7, 2, 5, 5, 1]);
    assert.equal(runRow.tokensUsed, 1 + 11 + 15);

    // Sheet : 4 lignes ajoutées (pas le rejeté), source KEEPA
    assert.deepEqual(sheet.rows.map((r) => r[1]), ["B0K0000001", "B0K0000003", "B0K0000004", "B0K0000005"]);
    assert.ok(sheet.rows.every((r) => r[22] === "KEEPA" && r[23] === "TO SOURCE"));
    assert.equal(sheet.rows[1][5], "non publiées");

    // Recherche déjà faite cette semaine : rien à faire, rien d'ajouté deux fois
    const s3 = await finder.stepFinder({ db, fetch: fakeFinderKeepa(1000).impl, now: new Date(NOW.getTime() + 30 * 60_000), sheet: sheet.client });
    assert.equal(s3.status, "IDLE");
    assert.equal(sheet.rows.length, 4);

    // Buy Keepa Decision : prix fournisseur + correspondance vérifiée → QUALIFIED, journalisé, Sheet mise à jour (statut seulement)
    const k1Row = cands[0];
    await assert.rejects(finder.updateCandidate(k1Row.id, { supplierPrice: 20, matchVerified: true }, "partner", db), /Cochez chaque point/);
    const checks = { upc: true, model: true, size: true, qty: true, variant: true };
    const u = await finder.updateCandidate(k1Row.id, { supplierName: "Canadian Tire", supplierPrice: 20, matchChecks: checks, matchVerified: true }, "partner", db);
    assert.equal(u.status, "QUALIFIED");
    const log = await db.changeLog.findFirstOrThrow({ where: { entity: "FinderCandidate", entityId: k1Row.id } });
    assert.equal(log.actor, "partner");
    const before = JSON.stringify(sheet.rows[0].slice(0, 23));
    assert.equal(await finder.syncFinderSheetNow(db, sheet.client), true);
    assert.equal(sheet.rows[0][23], "QUALIFIED");
    assert.equal(JSON.stringify(sheet.rows[0].slice(0, 23)), before, "seules Statut et Dernière vérification changent");

    // Lien fournisseur saisi dans la colonne J de la Sheet : lu et affiché sur le site, la Sheet n'est pas réécrite
    const rowAsin = String(sheet.rows[0][1]);
    sheet.rows[0][9] = "walmart.ca/ip/123";
    const withLink = JSON.stringify(sheet.rows[0].slice(0, 23));
    await finder.syncFinderSheetNow(db, sheet.client);
    assert.equal((await db.finderCandidate.findUniqueOrThrow({ where: { asin: rowAsin } })).sheetSupplierUrl, "https://walmart.ca/ip/123");
    assert.equal(JSON.stringify(sheet.rows[0].slice(0, 23)), withLink);
    assert.equal(await db.finderEvent.count({ where: { asin: rowAsin, kind: "SHEET" } }), 1);
    await finder.syncFinderSheetNow(db, sheet.client);
    assert.equal(await db.finderEvent.count({ where: { asin: rowAsin, kind: "SHEET" } }), 1, "pas de doublon tant que le lien ne change pas");
    // Lien effacé de la Sheet : il disparaît du site (bouton Rafraîchir), l'ancien lien reste dans l'historique
    sheet.rows[0][9] = "";
    assert.deepEqual(await finder.refreshFinderSheet(db, sheet.client), { ok: true, changed: 1 });
    assert.equal((await db.finderCandidate.findUniqueOrThrow({ where: { asin: rowAsin } })).sheetSupplierUrl, null, "lien retiré de la Sheet = retiré du site");
    const removed = await db.finderEvent.findFirstOrThrow({ where: { asin: rowAsin, kind: "SHEET" }, orderBy: { at: "desc" } });
    assert.deepEqual((removed.detail as { previous: unknown }).previous, { sheetSupplierUrl: "https://walmart.ca/ip/123", sheetAltUrls: [] });
    assert.deepEqual(await finder.refreshFinderSheet(db, sheet.client), { ok: true, changed: 0 });
    assert.deepEqual(await finder.refreshFinderSheet(db, null), { ok: false, reason: "NO_SHEET" });
    sheet.rows[0][9] = "walmart.ca/ip/123";
    await finder.syncFinderSheetNow(db, sheet.client);
    // Colonne Z : liens alternatifs (plusieurs)
    sheet.rows[0][25] = "https://www.homedepot.ca/p/1\ncanadiantire.ca/x, https://www.homedepot.ca/p/1";
    await finder.syncFinderSheetNow(db, sheet.client);
    assert.deepEqual((await db.finderCandidate.findUniqueOrThrow({ where: { asin: rowAsin } })).sheetAltUrls, ["https://www.homedepot.ca/p/1", "https://canadiantire.ca/x"]);
    assert.equal((await db.finderCandidate.findUniqueOrThrow({ where: { asin: rowAsin } })).sheetSupplierUrl, "https://walmart.ca/ip/123");
    // Onglet lu vide (lecture incomplète) : aucun lien n'est retiré
    assert.deepEqual(await finder.refreshFinderSheet(db, { ...sheet.client, readSupplierLinks: async () => new Map() }), { ok: true, changed: 0 });
    assert.equal((await db.finderCandidate.findUniqueOrThrow({ where: { asin: rowAsin } })).sheetSupplierUrl, "https://walmart.ca/ip/123");

    // Une nouvelle ligne LEADS dont l'ASIN vient de Keepa garde la source KEEPA ; les anciens leads ne changent pas
    await run({ LEADS: [...BASE_LEADS, lead("Produit K1", "B0K0000001", "https://www.canadiantire.ca/k1")], OUT_OF_STOCK: BASE_OOS }, new Date(NOW.getTime() + 3600_000));
    assert.equal((await db.product.findUniqueOrThrow({ where: { asin: "B0K0000001" } })).leadOrigin, "KEEPA");
    assert.equal((await db.product.findUniqueOrThrow({ where: { asin: "B0AAAAAAAA" } })).leadOrigin, null);

    // Un lien fournisseur d'un nouveau commerce ajoute ce commerce à la liste des fournisseurs du Finder, une seule fois
    await run({ LEADS: [...BASE_LEADS, lead("Produit K1", "B0K0000001", "https://www.canadiantire.ca/k1"), lead("Produit N", "B0N0000001", "https://www.boutique-nouvelle.ca/p/1")], OUT_OF_STOCK: BASE_OOS }, new Date(NOW.getTime() + 3600_000));
    const auto1 = await finder.syncSuppliersFromLeads(db);
    assert.equal(auto1.added.length, 1);
    const withNew = await finder.getFinderSettings(db);
    const added = withNew.suppliers.find((x) => x.auto && x.searchUrl.includes("boutique-nouvelle.ca"));
    assert.ok(added, "commerce ajouté avec une recherche limitée à son site");
    assert.equal(withNew.suppliers.filter((x) => x.id === "canadiantire").length, 1, "un commerce déjà présent n'est pas doublé");
    assert.deepEqual((await finder.syncSuppliersFromLeads(db)).added, []);
    // Retiré à la main : jamais rajouté
    await finder.saveFinderSettings({ ...withNew, suppliers: withNew.suppliers.filter((x) => x !== added), ignoredSupplierDomains: ["boutique-nouvelle.ca"] }, "owner", db);
    assert.deepEqual((await finder.syncSuppliersFromLeads(db)).added, []);
    assert.ok(!(await finder.getFinderSettings(db)).suppliers.some((x) => x.searchUrl.includes("boutique-nouvelle.ca")));

    // Deux passages simultanés : un seul travaille
    await finder.startFinderRun("owner", db, new Date(NOW.getTime() + 2 * 3600_000));
    await assert.rejects(finder.startFinderRun("owner", db), /déjà en cours/);
    const both = await Promise.all([0, 1].map(() => finder.stepFinder({ db, fetch: fakeFinderKeepa(1000).impl, now: new Date(NOW.getTime() + 2 * 3600_000), sheet: sheet.client })));
    assert.ok(both.some((r) => r.status === "SKIPPED"));
    // Rien n'est jamais supprimé
    assert.equal(await db.finderCandidate.count({ where: { asin: { in: cands.map((c) => c.asin) } } }), 5);
    assert.equal((await db.finderCandidate.findUniqueOrThrow({ where: { asin: "B0K0000002" } })).status, "REJECTED");

    // Vérification : les leads Finder encore actifs (pas rejetés, pas devenus des leads MondaixSource) sont revérifiés
    // tous les recheckDays jours, et l'évolution va dans l'historique
    const later = new Date(NOW.getTime() + 8 * 86_400_000);
    const vSettings = await finder.getFinderSettings(db);
    const due = await db.finderCandidate.findMany({ where: { status: { in: ["TO_SOURCE", "TO_VERIFY", "QUALIFIED", "REJECTED"] }, manualReject: false, asin: { not: "B0K0000001" } } });
    // Un lead resté sans analyse (recherche arrêtée avant) est repris
    await db.finderCandidate.create({ data: { asin: "B0K0000009", foundWeek: "2026-W40", foundAt: NOW, status: "NEW_LEAD" } });
    assert.ok(due.length > 0);
    await db.finderCandidate.update({ where: { id: due[0].id }, data: { buyBox: 35 } });
    const k3 = fakeFinderKeepa(1000);
    const v1 = await finder.verifyCandidates(db, vSettings, NO_TAX, later, { fetch: k3.impl });
    assert.equal(v1.checked, due.length + 1);
    assert.ok(!k3.productAsked.flat().includes("B0K0000001"), "un lead devenu lead MondaixSource est suivi par la mise à jour quotidienne");
    const asked = k3.productAsked.flat();
    assert.equal(asked.at(-1), "B0K0000002", "un lead écarté par les critères est revérifié en dernier");
    assert.ok(asked.indexOf("B0K0000009") < asked.indexOf("B0K0000002"));
    assert.ok((await db.finderCandidate.findUniqueOrThrow({ where: { asin: "B0K0000009" } })).enrichedAt, "analysé");
    for (const c of await db.finderCandidate.findMany({ where: { id: { in: due.map((d) => d.id) } } })) assert.equal(c.lastCheckedAt?.getTime(), later.getTime());
    assert.equal(await db.finderEvent.count({ where: { kind: "CHECK", asin: "B0K0000009" } }), 0, "première analyse : pas d'évolution à noter");
    const check = await db.finderEvent.findFirstOrThrow({ where: { kind: "CHECK", asin: due[0].asin } });
    assert.deepEqual((check.detail as { changes: Record<string, unknown> }).changes.buyBox, [35, 40]);
    assert.equal((await finder.verifyCandidates(db, vSettings, NO_TAX, new Date(later.getTime() + 86_400_000), { fetch: k3.impl })).checked, 0, "pas avant recheckDays jours");
    assert.equal((await finder.verifyCandidates(db, vSettings, NO_TAX, new Date(later.getTime() + 8 * 86_400_000), { fetch: fakeFinderKeepa(2).impl })).checked, 0, "sans jetons : rien, suite plus tard");
  } finally {
    if (saved === undefined) delete process.env.KEEPA_API_KEY;
    else process.env.KEEPA_API_KEY = saved;
  }
});

test("Keepa Product Finder : les leads de la semaine sont répartis entre les catégories", { skip }, async () => {
  const finder = await import("../src/lib/finderSync");
  const { DEFAULT_FINDER_SETTINGS } = await import("../src/lib/finderSettings");
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const saved = process.env.KEEPA_API_KEY;
  process.env.KEEPA_API_KEY = "cle-de-test";
  try {
    await finder.saveFinderSettings(
      { ...DEFAULT_FINDER_SETTINGS, enabled: true, weeklyTarget: 1, weeklyMax: 4, maxPages: 1, categories: DEFAULT_FINDER_SETTINGS.categories.map((c) => ({ ...c, enabled: c.id === "tools" || c.id === "automotive" })) },
      "owner", db,
    );
    const sheet = fakeSheet(["B0SHEET001"]);
    // Les deux catégories renvoient les mêmes produits : sans répartition, la première prendrait tout
    for (let i = 0; i < 10; i++) {
      const r = await finder.stepFinder({ db, fetch: fakeFinderKeepa(1000).impl, now: new Date(NOW.getTime() + i * 60_000), sheet: sheet.client });
      if (r.status === "DONE") break;
    }
    const cands = await db.finderCandidate.findMany({ where: { status: { not: "REJECTED" } } });
    const byCat = new Map<string, number>();
    for (const c of cands) byCat.set(c.searchCategory ?? "", (byCat.get(c.searchCategory ?? "") ?? 0) + 1);
    assert.ok((byCat.get("tools") ?? 0) >= 1 && (byCat.get("automotive") ?? 0) >= 1, `réparties : ${JSON.stringify([...byCat])}`);
    assert.ok(cands.length <= 4);
  } finally {
    if (saved === undefined) delete process.env.KEEPA_API_KEY;
    else process.env.KEEPA_API_KEY = saved;
  }
});

test("WHOLESALE : marques de 3 produits ou plus envoyées dans l'onglet, sans rien effacer", { skip }, async () => {
  const wholesale = await import("../src/lib/wholesale");
  await run({ LEADS: BASE_LEADS, OUT_OF_STOCK: BASE_OOS });
  const id = async (asin: string) => (await db.product.findUniqueOrThrow({ where: { asin } })).id;
  // Marque Keepa : A et B (« ACME » écrit autrement), D sans ventes Keepa (ventes et Buy Box 90 de la Sheet)
  await db.keepaSnapshot.create({ data: { productId: await id("B0AAAAAAAA"), asin: "B0AAAAAAAA", capturedAt: NOW, monthlySold: 100, buyBoxAvg90: 40, brand: "Acme" } });
  await db.keepaSnapshot.create({ data: { productId: await id("B0BBBBBBBB"), asin: "B0BBBBBBBB", capturedAt: NOW, monthlySold: 50, buyBox: 30, brand: "ACME" } });
  await db.keepaSnapshot.create({ data: { productId: await id("B0DDDDDDDD"), asin: "B0DDDDDDDD", capturedAt: NOW, brand: "Acme" } });
  await db.keepaSnapshot.create({ data: { productId: await id("B0EEEEEEEE"), asin: "B0EEEEEEEE", capturedAt: NOW, monthlySold: 5, buyBox: 10, brand: "Zeta" } });
  // Lead Keepa pas dans MondaixSource : compte dans la marque
  await db.finderCandidate.create({ data: { asin: "B0K0000101", foundWeek: "2026-10-12", foundAt: NOW, status: "TO_SOURCE", brand: "acme", monthlySold: 10, buyBoxAvg90: 20 } });
  await db.finderCandidate.create({ data: { asin: "B0K0000102", foundWeek: "2026-10-12", foundAt: NOW, status: "REJECTED", brand: "Zeta", monthlySold: 1, buyBox: 10 } });

  const market = await wholesale.loadBrandMarket(db);
  assert.deepEqual(market.find((m) => m.key === "acme"), { key: "acme", name: "Acme", products: 4, units: 250, revenue: 9300 });
  assert.equal(market.find((m) => m.key === "zeta")?.products, 2);

  let rows: unknown[][] = [];
  const writes: { range: string; values: unknown[][] }[][] = [];
  const sheet = {
    read: async () => ({ tab: "WHOLESALE", rows: rows.map((r) => [...r]) }),
    write: async (_tab: string, data: { range: string; values: (string | number)[][] }[]) => {
      writes.push(data);
      for (const d of data) {
        const m = d.range.match(/^([A-G])(\d+):([A-G])(\d+)$/)!;
        const col = m[1].charCodeAt(0) - 65;
        d.values.forEach((vals, i) => {
          const r = Number(m[2]) - 1 + i;
          while (rows.length <= r) rows.push([]);
          vals.forEach((v, j) => (rows[r][col + j] = v));
        });
      }
    },
  };
  const r1 = await wholesale.syncWholesale({ db, sheet, now: NOW });
  assert.equal(r1.ok, true);
  assert.deepEqual(rows[1], ["Acme", 250, 9300]);
  assert.equal(rows.length, 2, "Zeta (2 produits) n'est pas ajoutée");
  // Fournisseurs saisis à la main en D–G : jamais touchés ; moins d'une heure après, rien n'est relu
  rows[1].push("Grossiste X", "Grossiste Y");
  assert.equal((await wholesale.syncWholesale({ db, sheet, now: new Date(NOW.getTime() + 10 * 60_000) })).skipped, true);
  await db.keepaSnapshot.create({ data: { productId: await id("B0AAAAAAAA"), asin: "B0AAAAAAAA", capturedAt: new Date(NOW.getTime() + 3600_000), monthlySold: 120, buyBoxAvg90: 40, brand: "Acme" } });
  const r2 = await wholesale.syncWholesale({ db, sheet, now: new Date(NOW.getTime() + 2 * 3600_000) });
  assert.equal(r2.ok, true);
  assert.deepEqual(rows[1], ["Acme", 270, 10100, "Grossiste X", "Grossiste Y"]);
  assert.ok(writes.flat().every((d) => /^[A-C]\d+:[A-C]\d+$/.test(d.range) || d.range === "D1:G1"), "seules A à C sont écrites (et l'en-tête D1:G1 d'un onglet vide)");
  assert.equal(await db.keepaSnapshot.count(), 5, "aucune donnée modifiée ni supprimée");
  // Sheet absente : rien n'est fait
  assert.equal((await wholesale.syncWholesale({ db, sheet: null, force: true })).ok, false);
});

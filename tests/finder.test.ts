import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateCandidate, finderPlan, finderSelection, finderSheetRow, FINDER_SHEET_HEADER, lastSlot, nextSlot, parseFinderProduct,
  categoryShare, interleaveByCategory, sheetLink, sheetLinks, resolveCategoryIds, rowFromRange, weekNumber, sellerRanges, sourceStats, splitDuplicates, supplierLinks, weeklyRoom, type CandidateData,
} from "../src/lib/finder";
import { DEFAULT_FINDER_SETTINGS, MAX_SUPPLIERS, mergeLeadSuppliers, parseFinderSettings, supplierDomain, type FinderSettings } from "../src/lib/finderSettings";
import { NO_TAX } from "../src/lib/profit";

const arr = (vals: Record<number, number>) => Array.from({ length: 36 }, (_, i) => vals[i] ?? -1);
const withIds = (s: FinderSettings): FinderSettings => ({ ...s, categories: s.categories.map((c, i) => ({ ...c, keepaId: 1000 + i })) });
const S = withIds(DEFAULT_FINDER_SETTINGS);

test("Réglages : valeurs initiales demandées et lecture sûre", () => {
  const d = DEFAULT_FINDER_SETTINGS;
  assert.equal(d.weeklyTarget, 100);
  assert.equal(d.weeklyMax, 150);
  assert.deepEqual([d.monthlySalesMin, d.roiMin, d.profitMin, d.gapMin, d.priceMin, d.priceMax, d.sellersMin, d.sellersMax], [50, 20, 2, 45, 15, 150, 2, 15]);
  assert.deepEqual([d.historyDays, d.ratingMin, d.reviewsMin, d.excludeAmazon], [90, 3.8, 20, true]);
  assert.deepEqual(d.schedule, { frequency: "WEEKLY", weekday: 1, hour: 9 });
  assert.equal(d.categories.every((c) => c.keepaId === null), true, "aucun identifiant inventé");
  assert.deepEqual(parseFinderSettings(null), d);
  const p = parseFinderSettings({ weeklyTarget: "120", weeklyMax: 90, roiMin: -5, priceMin: 30, priceMax: 10, salesRankMax: "", schedule: { frequency: "DAILY", hour: 25 }, suppliers: [{ name: "X", searchUrl: "javascript:alert(1)" }, { name: "Costco", searchUrl: "https://www.costco.ca/s?q={q}" }] });
  assert.equal(p.weeklyTarget, 120);
  assert.equal(p.weeklyMax, 120, "le plafond n'est jamais sous l'objectif");
  assert.equal(p.roiMin, 20);
  assert.equal(p.priceMax, 30);
  assert.equal(p.salesRankMax, null);
  assert.deepEqual(p.schedule, { frequency: "DAILY", weekday: 1, hour: 9 });
  assert.deepEqual(p.suppliers.map((x) => x.id), ["costco"]);
});

test("Lecture d'un produit Keepa pour le Finder", () => {
  const p = parseFinderProduct({
    asin: "b0finder01", title: "Clé à molette 10 po", brand: "Acme", model: "AW-10", size: "10 in", packageQuantity: 1,
    upcList: ["012345678905"], eanList: ["0012345678905"], rootCategory: 3006902011, categoryTree: [{ catId: 3006902011, name: "Tools & Home Improvement" }, { catId: 1, name: "Wrenches" }],
    availabilityAmazon: -1, monthlySold: 100, referralFeePercentage: 15, fbaFees: { pickAndPackFee: 550 },
    stats: {
      current: arr({ 3: 4200, 11: 6, 16: 44, 17: 312, 18: 3999, 34: 4, 35: 2 }), avg90: arr({ 3: 5100, 18: 3899 }),
      minInInterval: Object.assign(Array(36).fill(null), { 18: [1, 3500] }), maxInInterval: Object.assign(Array(36).fill(null), { 18: [2, 4300] }),
    },
  })!;
  assert.equal(p.asin, "B0FINDER01");
  assert.deepEqual([p.buyBox, p.buyBoxAvg90, p.buyBoxMin, p.buyBoxMax], [39.99, 38.99, 35, 43]);
  assert.deepEqual([p.newOffers, p.fbaOffers, p.fbmOffers, p.salesRank, p.rating, p.reviews], [6, 4, 2, 4200, 4.4, 312]);
  assert.deepEqual([p.upc, p.ean, p.model, p.categoryName, p.rootCategory], ["012345678905", "0012345678905", "AW-10", "Wrenches", "3006902011"]);
  assert.equal(p.amazonSelling, false);
  assert.equal(p.fbaFee, 5.5);
});

test("Requête Keepa : filtres natifs (centimes, note ×10, Amazon exclu, catégorie réelle)", () => {
  const plan = finderPlan(S);
  const first = plan[0];
  assert.deepEqual(first.sellers, [2, 10], "les 2 à 10 vendeurs passent en premier");
  const q = finderSelection(S, first);
  assert.deepEqual(q.rootCategory, ["1000"]);
  assert.equal(q.current_BUY_BOX_SHIPPING_gte, 1500);
  assert.equal(q.current_BUY_BOX_SHIPPING_lte, 15000);
  assert.equal(q.monthlySold_gte, 50);
  assert.equal(q.current_RATING_gte, 38);
  assert.equal(q.current_COUNT_REVIEWS_gte, 20);
  assert.deepEqual(q.availabilityAmazon, [-1]);
  assert.equal(q.buyBoxIsAmazon, false);
  assert.equal(q.current_SALES_lte, 30000);
  // Passe « Sales Rank » : pas de filtre sur les ventes publiées
  const rankStep = plan.find((st) => st.pass === 2)!;
  assert.equal(finderSelection(S, rankStep).monthlySold_gte, undefined);
  // Catégories sans identifiant Keepa : jamais interrogées
  assert.equal(finderPlan(DEFAULT_FINDER_SETTINGS).length, 0);
});

test("Vendeurs : priorité 2–10, puis 11–15 ; plafond hebdomadaire", () => {
  const cat = S.categories[0];
  assert.deepEqual(sellerRanges(S, cat, true), [[2, 10]]);
  assert.deepEqual(sellerRanges(S, cat, false), [[11, 15]]);
  assert.deepEqual(sellerRanges({ ...S, sellersMin: 1 }, cat, false), [[1, 1], [11, 15]]);
  assert.equal(weeklyRoom(S, 120), 30, "tous les produits vont jusqu'à 150");
  assert.equal(weeklyRoom(S, 150), 0, "150 atteint : place à la vérification");
  assert.equal(weeklyRoom(S, 60), 90);
});

test("Catégories : identifiants lus chez Keepa, jamais devinés", () => {
  const roots = [
    { catId: 3006902011, name: "Tools & Home Improvement" },
    { catId: 6646928011, name: "Beauty & Personal Care" },
    { catId: 6948389011, name: "Automotive" },
    { catId: 2242989011, name: "Sports & Outdoors" },
  ];
  const r = resolveCategoryIds(DEFAULT_FINDER_SETTINGS.categories, roots);
  assert.deepEqual(r.categories.slice(0, 4).map((c) => c.keepaId), [3006902011, 6646928011, 6948389011, 2242989011]);
  assert.equal(r.categories[4].keepaId, null, "Animaux : introuvable, reste vide");
  assert.deepEqual(r.missing, [], "catégorie désactivée : pas signalée");
});

test("Doublons : détectés avant enrichissement, partout", () => {
  const known = { LEADS: new Set(["B0MANUAL01"]), FINDER: new Set(["B0KEEPA001"]), SHEET: new Set(["B0SHEET001"]) };
  const r = splitDuplicates(["b0manual01", "B0KEEPA001", "B0SHEET001", "B0NEW00001", "B0NEW00001"], known);
  assert.deepEqual(r.fresh, ["B0NEW00001"]);
  assert.deepEqual(r.duplicates.map((d) => d.where), ["LEADS", "FINDER", "SHEET"]);
});

const lead = (over: Partial<CandidateData> = {}): CandidateData => ({
  asin: "B0LEAD0001", searchCategory: "tools", enrichedAt: new Date("2026-12-07T15:00:00Z"), title: "Clé", brand: "Acme",
  buyBox: 40, buyBoxAvg90: 40, newOffers: 6, salesRank: 5000, monthlySold: 100, rating: 4.5, reviews: 100,
  fbaFee: 6, referralPct: 15, amazonSelling: false, ...over,
});

test("Rentabilité : profit, ROI, écart, prix fournisseur maximum", () => {
  // Prix 40 $ ; frais 15 % × 40 + 6 = 12 $ ; fournisseur 20 $ → profit 8 $, ROI 40 %, écart 50 %
  const e = evaluateCandidate(lead({ supplierPrice: 20, matchVerified: true }), S, NO_TAX);
  assert.deepEqual([e.fees, e.profit, e.roi, e.gap, e.totalCost], [12, 8, 40, 50, 32]);
  assert.equal(e.status, "QUALIFIED");
  // Prix max : écart 45 % → 22 $ ; ROI 20 % → (40 − 12) / 1,2 = 23,33 $ ; profit 2 $ → 26 $ → 22 $
  assert.equal(e.maxSupplierPrice, 22);
});

test("Statuts : jamais QUALIFIED sans prix fournisseur, correspondance et frais vérifiés", () => {
  assert.equal(evaluateCandidate(lead({ enrichedAt: null }), S, NO_TAX).status, "NEW_LEAD");
  const toSource = evaluateCandidate(lead(), S, NO_TAX);
  assert.equal(toSource.status, "TO_SOURCE");
  assert.match(toSource.reasons[0], /prix fournisseur max 22 \$/);
  assert.equal(evaluateCandidate(lead({ supplierPrice: 20 }), S, NO_TAX).status, "TO_VERIFY", "correspondance non vérifiée");
  const noFees = evaluateCandidate(lead({ supplierPrice: 20, matchVerified: true, fbaFee: null }), S, NO_TAX);
  assert.equal(noFees.status, "TO_VERIFY");
  assert.equal(noFees.fees, null, "frais jamais inventés");
  assert.equal(evaluateCandidate(lead({ supplierPrice: 20, matchVerified: true, fbaFee: null, verifiedFees: 12 }), S, NO_TAX).status, "QUALIFIED");
  // Ventes non publiées : gardé via le Sales Rank, mais à vérifier
  const noSales = evaluateCandidate(lead({ supplierPrice: 20, matchVerified: true, monthlySold: null }), S, NO_TAX);
  assert.equal(noSales.status, "TO_VERIFY");
  assert.ok(noSales.reasons.some((r) => /Ventes non publiées/.test(r)));
  assert.equal(evaluateCandidate(lead({ supplierPrice: 20, matchVerified: true, monthlySold: null, verifiedSales: 60 }), S, NO_TAX).status, "QUALIFIED");
});

test("Statuts : rejets sur critères connus, écarté à la main l'emporte", () => {
  const r = (over: Partial<CandidateData>) => evaluateCandidate(lead({ supplierPrice: 20, matchVerified: true, ...over }), S, NO_TAX);
  assert.equal(r({ amazonSelling: true }).status, "REJECTED");
  assert.equal(r({ supplierPrice: 25 }).status, "REJECTED", "écart 37,5 % < 45 %");
  assert.equal(r({ monthlySold: 30 }).status, "REJECTED");
  assert.equal(r({ newOffers: 20 }).status, "REJECTED");
  assert.equal(r({ buyBox: 60, buyBoxAvg90: 40 }).status, "REJECTED", "Buy Box hors de la variation permise");
  assert.equal(evaluateCandidate(lead({ brand: "ACME " }), { ...S, excludedBrands: ["acme"] }, NO_TAX).status, "REJECTED");
  assert.equal(r({ manualReject: true }).status, "REJECTED");
  // L'objectif ne relâche jamais les critères
  assert.equal(r({ supplierPrice: 25 }).status, evaluateCandidate(lead({ supplierPrice: 25, matchVerified: true }), { ...S, weeklyTarget: 1000, weeklyMax: 1000 }, NO_TAX).status);
});

test("Fournisseurs : liens UPC → modèle → titre, selon la catégorie", () => {
  const links = supplierLinks(lead({ upc: "012345678905", model: "AW-10" }), S);
  assert.deepEqual(links.map((l) => l.name), ["Canadian Tire", "Walmart Canada", "Home Depot Canada"], "Carzilla et PetMedsDirect seulement dans leur catégorie");
  assert.deepEqual(links[0].links.map((l) => l.label), ["UPC", "Modèle", "Titre"]);
  assert.equal(links[0].links[0].url, "https://www.canadiantire.ca/en/search-results.html?q=012345678905");
  assert.ok(supplierLinks(lead({ searchCategory: "automotive" }), S).some((l) => l.name === "Carzilla"));
});

test("Sheet KEEPA SOURCING : ligne complète, source KEEPA", () => {
  const c = { ...lead({ supplierPrice: 20, matchVerified: true, upc: "012345678905" }), foundAt: new Date("2026-12-07T15:00:00Z") };
  const row = finderSheetRow(c, evaluateCandidate(c, S, NO_TAX), "Outils et rénovation");
  assert.equal(row.length, FINDER_SHEET_HEADER.length);
  const at = (h: (typeof FINDER_SHEET_HEADER)[number]) => row[FINDER_SHEET_HEADER.indexOf(h)];
  assert.equal(at("ASIN"), "B0LEAD0001");
  assert.equal(at("Lien Amazon"), "https://www.amazon.ca/dp/B0LEAD0001");
  assert.equal(at("Source du lead"), "KEEPA");
  assert.equal(at("Statut"), "QUALIFIED");
  assert.equal(at("ROI net"), 40);
  assert.equal(at("Date de détection"), "2026-12-07");
  assert.equal(FINDER_SHEET_HEADER[1], "ASIN", "colonne B = ASIN, comme l'onglet LEADS");
  const unpublished = finderSheetRow({ ...c, monthlySold: null }, evaluateCandidate({ ...c, monthlySold: null }, S, NO_TAX), null);
  assert.equal(unpublished[FINDER_SHEET_HEADER.indexOf("Ventes mensuelles")], "non publiées");
  assert.equal(rowFromRange("'KEEPA SOURCING'!A12:Y12"), 12);
});

test("Calendrier : lundi 9 h, heure de Montréal", () => {
  const sch = DEFAULT_FINDER_SETTINGS.schedule;
  // Mercredi 9 décembre 2026, 12 h (Montréal, UTC−5)
  const now = new Date("2026-12-09T17:00:00Z");
  assert.equal(lastSlot(now, sch).toISOString(), "2026-12-07T14:00:00.000Z");
  assert.equal(nextSlot(now, sch).toISOString(), "2026-12-14T14:00:00.000Z");
  // Lundi 8 h 59 : la semaine précédente
  assert.equal(lastSlot(new Date("2026-12-07T13:59:00Z"), sch).toISOString(), "2026-11-30T14:00:00.000Z");
  // Été (UTC−4)
  assert.equal(lastSlot(new Date("2026-07-08T12:00:00Z"), sch).toISOString(), "2026-07-06T13:00:00.000Z");
  assert.equal(lastSlot(now, { frequency: "DAILY", weekday: 1, hour: 9 }).toISOString(), "2026-12-09T14:00:00.000Z");
});

test("Comparatif par source", () => {
  assert.deepEqual(sourceStats([]), { count: 0, qualified: 0, rate: null, avgRoi: null, avgProfit: null });
  assert.deepEqual(sourceStats([{ qualified: true, roi: 40, profit: 8 }, { qualified: false, roi: null, profit: null }, { qualified: false, roi: 20, profit: 2 }]), { count: 3, qualified: 1, rate: 33.3, avgRoi: 30, avgProfit: 5 });
});

test("Sheet : ASIN repérés dans les autres onglets (cellule seule ou lien Amazon)", async () => {
  const { asinsInCells } = await import("../src/lib/finderSheet");
  const found = asinsInCells([["Nom", "ASIN"], ["Produit", "b0abcdefgh"], ["", "https://www.amazon.ca/dp/B0ZZZZZZZ1?th=1"], ["12345", "texte"]]);
  assert.deepEqual([...found].sort(), ["B0ABCDEFGH", "B0ZZZZZZZ1"]);
});

test("Catégories Keepa : lecture de la liste (menu déroulant)", async () => {
  const { parseKeepaCategories } = await import("../src/lib/finder");
  const list = parseKeepaCategories({ categories: { "2": { catId: 6948389011, name: "Automotive", parent: 0 }, "1": { catId: 3006902011, name: "Tools & Home Improvement", parent: 0 }, "3": { catId: 42, name: " Wrenches ", parent: 3006902011 }, "4": { name: "sans id" } } });
  assert.deepEqual(list.map((c) => [c.name, c.root]), [["Automotive", true], ["Tools & Home Improvement", true], ["Wrenches", false]]);
  assert.deepEqual(parseKeepaCategories(null), []);
});

test("Fournisseurs : ajout automatique des commerces des liens MondaixSource", () => {
  const d = DEFAULT_FINDER_SETTINGS;
  assert.equal(supplierDomain(d.suppliers[0]), "canadiantire.ca");
  assert.equal(supplierDomain(d.suppliers.find((x) => x.id === "carzilla")!), "carzilla.ca");

  const r = mergeLeadSuppliers(d, [
    { domain: "www.canadiantire.ca", name: "Canadian Tire", count: 50 }, // déjà là
    { domain: "carzilla.ca", name: "Carzilla", count: 9 }, // déjà là (recherche Google par site)
    { domain: "amazon.ca", name: "Amazon", count: 99 }, // jamais Amazon
    { domain: "bestbuy.ca", name: "Best Buy", count: 3 },
    { domain: "boutique-x.com", name: "Boutique X", count: 7 },
    { domain: "retire.ca", name: "Retiré", count: 20 },
  ]);
  assert.deepEqual(r.added.map((x) => x.name), ["Retiré", "Boutique X", "Best Buy"]);
  const bb = r.added.find((x) => x.name === "Best Buy")!;
  assert.equal(bb.searchUrl, "https://www.bestbuy.ca/en-ca/search?search={q}");
  assert.equal(bb.auto, true);
  assert.equal(supplierDomain(r.added.find((x) => x.name === "Boutique X")!), "boutique-x.com");
  assert.equal(r.settings.suppliers.length, d.suppliers.length + 3);
  assert.equal(r.full, false);

  // Un commerce retiré à la main ne revient pas ; rien d'ajouté si l'option est coupée
  const ignored = mergeLeadSuppliers({ ...d, ignoredSupplierDomains: ["retire.ca"] }, [{ domain: "retire.ca", name: "Retiré", count: 20 }]);
  assert.equal(ignored.added.length, 0);
  assert.equal(ignored.settings.suppliers.length, d.suppliers.length);
  assert.equal(mergeLeadSuppliers({ ...d, autoSuppliers: false }, [{ domain: "bestbuy.ca", name: "Best Buy", count: 1 }]).added.length, 0);

  // Une deuxième passe n'ajoute rien de plus
  assert.equal(mergeLeadSuppliers(r.settings, [{ domain: "bestbuy.ca", name: "Best Buy", count: 3 }]).added.length, 0);

  // Maximum : la liste s'arrête à MAX_SUPPLIERS
  const many = Array.from({ length: MAX_SUPPLIERS + 10 }, (_, i) => ({ domain: `shop${i}.ca`, name: `Shop ${i}`, count: 1 }));
  const capped = mergeLeadSuppliers(d, many);
  assert.equal(capped.settings.suppliers.length, MAX_SUPPLIERS);
  assert.equal(capped.full, true);
  assert.equal(new Set(capped.settings.suppliers.map((x) => x.id)).size, MAX_SUPPLIERS);

  // Lecture sûre : réglages anciens sans les nouveaux champs
  const parsed = parseFinderSettings({ ...JSON.parse(JSON.stringify(d)), autoSuppliers: undefined, ignoredSupplierDomains: undefined });
  assert.equal(parsed.autoSuppliers, true);
  assert.deepEqual(parsed.ignoredSupplierDomains, []);
});

test("Catégories variées : part de chaque catégorie, rotation chaque semaine, surplus entrelacé", () => {
  const four = { ...S, categories: S.categories.map((c) => ({ ...c, enabled: c.id !== "pets" })) };
  const n = four.categories.filter((c) => c.enabled).length;
  assert.equal(categoryShare(four), Math.ceil(150 / n));
  const first = (r: number) => finderPlan(four, r)[0].categoryId;
  const firsts = new Set(Array.from({ length: n }, (_, r) => first(r)));
  assert.equal(firsts.size, n, "chaque semaine une autre catégorie passe en premier");
  assert.equal(first(0), finderPlan(four)[0].categoryId, "sans rotation : ordre d'origine");
  assert.equal(finderPlan(four, 1).length, finderPlan(four).length);
  assert.notEqual(weekNumber("2026-12-07"), weekNumber("2026-12-14"));
  assert.equal(weekNumber("2026-12-14") - weekNumber("2026-12-07"), 1);
  const mixed = interleaveByCategory([
    { asin: "a1", category: "tools" }, { asin: "a2", category: "tools" }, { asin: "a3", category: "tools" },
    { asin: "b1", category: "beauty" }, { asin: "c1", category: "auto" }, { asin: "c2", category: "auto" },
  ]);
  assert.deepEqual(mixed.map((x) => x.asin), ["a1", "b1", "c1", "a2", "c2", "a3"]);
});

test("Lien fournisseur de la Sheet (colonne J) : adresse web seulement, lien de la cellule en priorité", () => {
  assert.equal(sheetLink("https://www.walmart.ca/ip/123"), "https://www.walmart.ca/ip/123");
  assert.equal(sheetLink("walmart.ca/ip/123"), "https://walmart.ca/ip/123");
  assert.equal(sheetLink("Walmart", "https://www.walmart.ca/ip/9"), "https://www.walmart.ca/ip/9");
  assert.equal(sheetLink("  "), null);
  assert.equal(sheetLink("Canadian Tire"), null);
  assert.equal(sheetLink("javascript:alert(1)"), null);
  assert.equal(sheetLink("ftp://x.ca/a"), null);
  assert.equal(sheetLink("12,99"), null);
  // Colonne Z : plusieurs liens
  assert.deepEqual(sheetLinks("https://a.ca/1\nb.ca/2 ; https://a.ca/1, note", null, ["https://c.ca/3"]), ["https://c.ca/3", "https://a.ca/1", "https://b.ca/2"]);
  assert.deepEqual(sheetLinks("Walmart", "https://walmart.ca/x"), ["https://walmart.ca/x"]);
  assert.deepEqual(sheetLinks(""), []);
});

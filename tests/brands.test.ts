import test from "node:test";
import assert from "node:assert/strict";
import { brandKey, groupByBrand, type BrandListing } from "../src/lib/brands";
import { parseKeepaProduct } from "../src/lib/keepa";

const item = (asin: string, brand: string | null, over: Partial<BrandListing> = {}): BrandListing & { brand: string | null } => ({
  kind: "LEAD", asin, name: `Produit ${asin}`, href: `/leads/${asin}`, status: "Nouveau", bucket: "todo", price: 20, roi: 30, sales: 10, supplier: null, brand, ...over,
});

test("marques : écritures différentes regroupées, nom le plus fréquent, inconnues à part", () => {
  assert.equal(brandKey("De Walt"), brandKey("DEWALT"));
  assert.equal(brandKey("Énergizer"), "energizer");
  const { groups, unknown } = groupByBrand([
    item("B0A0000001", "DEWALT", { roi: 50, bucket: "ready", status: "Prêt à acheter" }),
    item("B0A0000002", "DeWalt"),
    item("B0A0000003", "DEWALT", { kind: "KEEPA", href: "/keepa-finder/decision?asin=B0A0000003", status: "TO SOURCE", bucket: "keepa", roi: null }),
    item("B0A0000004", "Lego", { bucket: "rejected", status: "Rejeté", roi: -10 }),
    item("B0A0000005", "Lego"),
    item("B0A0000006", null),
    item("B0A0000007", "  "),
  ]);
  assert.deepEqual(groups.map((g) => [g.name, g.listings.length]), [["DEWALT", 3], ["Lego", 2]]);
  const dewalt = groups[0];
  assert.deepEqual(dewalt.stats, { total: 3, leads: 2, keepa: 1, ready: 1, bought: 0, rejected: 0, avgRoi: 40 });
  assert.equal(dewalt.listings[0].asin, "B0A0000001", "prêts à acheter en premier");
  // ROI moyen sans les rejetés ; rejetés en dernier
  assert.equal(groups[1].stats.avgRoi, 30);
  assert.equal(groups[1].listings.at(-1)!.asin, "B0A0000004");
  assert.deepEqual(unknown.map((l) => l.asin), ["B0A0000006", "B0A0000007"]);
});

test("Keepa : marque lue (sinon fabricant), absente = null", () => {
  assert.equal(parseKeepaProduct({ asin: "B0A0000001", brand: " Lego " })!.brand, "Lego");
  assert.equal(parseKeepaProduct({ asin: "B0A0000001", brand: "", manufacturer: "Stanley Black & Decker" })!.brand, "Stanley Black & Decker");
  assert.equal(parseKeepaProduct({ asin: "B0A0000001" })!.brand, null);
});

test("WHOLESALE : volume par marque (unités et $), listings sans ventes ou sans prix comptés sans rien ajouter", async () => {
  const { brandMarket } = await import("../src/lib/brands");
  const m = brandMarket([
    { brand: "Acme", sales: 100, price: 40 },
    { brand: "ACME", sales: 50, price: 30.5 },
    { brand: "acme", sales: null, price: 20 },
    { brand: "Acme", sales: 10, price: null },
    { brand: "Zeta", sales: 5, price: 10 },
    { brand: null, sales: 999, price: 999 },
  ]);
  assert.deepEqual(m, [
    { key: "acme", name: "Acme", products: 4, units: 160, revenue: 5525 },
    { key: "zeta", name: "Zeta", products: 1, units: 5, revenue: 50 },
  ]);
});

test("WHOLESALE : en-tête, nouvelles marques de 3 produits ou plus en bas, B et C mis à jour, D à G et autres lignes intactes", async () => {
  const { planWholesale } = await import("../src/lib/brands");
  const market = [
    { key: "acme", name: "Acme", products: 4, units: 160, revenue: 5525 },
    { key: "lego", name: "LEGO", products: 3, units: 30, revenue: 900 },
    { key: "zeta", name: "Zeta", products: 2, units: 5, revenue: 50 },
    { key: "bosch", name: "Bosch", products: 1, units: 8, revenue: 80 },
  ];
  // Onglet vide : en-têtes (A–C et D–G) puis les marques de 3 produits ou plus
  assert.deepEqual(planWholesale([], market), {
    header: [
      { range: "A1:C1", values: ["Marque", "Ventes / mois (unités)", "Ventes / mois ($)"] },
      { range: "D1:G1", values: ["Fournisseur wholesale 1", "Fournisseur wholesale 2", "Fournisseur wholesale 3", "Fournisseur wholesale 4"] },
    ],
    updates: [],
    appends: [["Acme", 160, 5525], ["LEGO", 30, 900]],
  });
  // Onglet déjà rempli : D à G saisis à la main, marque écrite autrement, marque passée sous 3 produits, ligne à la main
  const rows = [
    ["Marque", "Ventes / mois (unités)", "Ventes / mois ($)", "Mes fournisseurs"],
    ["ACME", 150, 5000, "Grossiste X", "Grossiste Y"],
    ["Lego", 30, 900],
    ["Bosch", 10, 100, "Distrib Z"],
    ["Ma marque à moi", "", "", "Fournisseur perso"],
  ];
  assert.deepEqual(planWholesale(rows, market), {
    header: [],
    updates: [
      { row: 2, units: 160, revenue: 5525 },
      { row: 4, units: 8, revenue: 80 },
    ],
    appends: [],
  });
});

test("onglets : WHOLESALE n'est jamais pris pour l'onglet des leads", async () => {
  const { resolveRange, pickProductTab } = await import("../src/lib/google");
  assert.equal(resolveRange("LEADS!A:J", ["Feuille 1", "KEEPA SOURCING", "Wholesale"]), "'Feuille 1'!A:J");
  assert.equal(pickProductTab([{ tab: "WHOLESALE", rows: [["Marque", "ASIN"], ["Acme", "B0BPC6WQLC"]] }, { tab: "Feuille 1", rows: [["", "B0C1234567"]] }]), "Feuille 1");
});

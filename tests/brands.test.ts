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

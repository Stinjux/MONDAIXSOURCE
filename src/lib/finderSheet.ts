// Keepa Product Finder : onglet « KEEPA SOURCING » du fichier MondaixSource (le fichier LEADS_SHEET_ID).
//
// Lecture : la colonne J (« Lien fournisseur », un lien) et la colonne Z (liens alternatifs) sont lues pour afficher
// sur le site les liens saisis dans la Sheet.
//
// Garanties :
//  * Aucun nouveau fichier : l'onglet est ajouté à la fin du fichier existant s'il manque (le premier
//    onglet, lu par la synchronisation LEADS, ne change pas).
//  * Ajout seulement : les nouvelles lignes sont ajoutées sous les autres (INSERT_ROWS), rien n'est écrasé.
//  * Sur les lignes créées par l'application, seules les colonnes Statut (X) et Dernière vérification (Y)
//    sont mises à jour, retrouvées par leur ASIN (colonne B) : un tri de l'onglet ne pose pas de problème.
//  * Les autres onglets sont seulement lus (recherche de doublons).
// Accès en écriture : le compte de service doit avoir le rôle Éditeur sur le fichier.

// Module Sheets seul : le paquet googleapis complet coûtait ~100 Mo de mémoire au serveur
import { auth as googleAuth, sheets as googleSheets } from "@googleapis/sheets";
import { credentials, quoteTab, sheetConfig } from "./google";
import { FINDER_SHEET_ALT_COL, FINDER_SHEET_HEADER, FINDER_SHEET_LINK_COL, FINDER_SHEET_TAB, sheetLink, sheetLinks, type SheetCell } from "./finder";

export type SheetSupplierLinks = { url: string | null; alts: string[] };

export type FinderSheetClient = {
  /** ASIN → numéro de ligne dans l'onglet KEEPA SOURCING (crée l'onglet et l'en-tête s'il manque) */
  readOwnTab(): Promise<Map<string, number>>;
  /** ASIN présents dans les autres onglets du fichier */
  readOtherAsins(): Promise<Set<string>>;
  /** Ajoute des lignes sous les autres ; retourne le numéro de la première */
  append(rows: SheetCell[][]): Promise<number | null>;
  /** Met à jour Statut et Dernière vérification de lignes existantes */
  updateStatus(updates: { row: number; status: string; checked: string }[]): Promise<void>;
  /** ASIN de chaque ligne → lien fournisseur de la colonne J et liens alternatifs de la colonne Z (vides si aucun lien ; lecture seule ; onglet absent = vide) */
  readSupplierLinks?(): Promise<Map<string, SheetSupplierLinks>>;
};

const ASIN_RE = /\b(B0[A-Z0-9]{8})\b/g;

/** ASIN trouvés dans des cellules (ASIN seul ou dans un lien Amazon). */
export function asinsInCells(rows: unknown[][]): Set<string> {
  const out = new Set<string>();
  for (const row of rows) for (const cell of row) if (typeof cell === "string") for (const m of cell.toUpperCase().matchAll(ASIN_RE)) out.add(m[1]);
  return out;
}

function explain(e: unknown): Error {
  const status = (e as { code?: number }).code;
  if (status === 403)
    return new Error("Accès refusé au fichier MondaixSource en écriture : donnez le rôle Éditeur au compte de service (son adresse client_email, déjà utilisée pour lire LEADS)");
  if (status === 404) return new Error("Fichier MondaixSource introuvable : vérifiez LEADS_SHEET_ID");
  return new Error(`Google Sheets : ${(e as { message?: string }).message ?? "erreur inconnue"}`);
}

/** Client réel (null si LEADS_SHEET_ID ou la clé du compte de service manque). */
export function googleFinderSheet(): FinderSheetClient | null {
  const { id } = sheetConfig("LEADS");
  if (!id || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON_BASE64?.trim()) return null;
  let api: ReturnType<typeof googleSheets> | null = null;
  const sheets = () => {
    if (!api) api = googleSheets({ version: "v4", auth: new googleAuth.GoogleAuth({ credentials: credentials(), scopes: ["https://www.googleapis.com/auth/spreadsheets"] }) });
    return api;
  };
  const tab = quoteTab(FINDER_SHEET_TAB);
  const tabs = async () => {
    const meta = await sheets().spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties.title" });
    return (meta.data.sheets ?? []).map((s) => s.properties?.title ?? "").filter(Boolean);
  };
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw explain(e);
    }
  };

  return {
    readOwnTab: () =>
      wrap(async () => {
        if (!(await tabs()).includes(FINDER_SHEET_TAB)) {
          await sheets().spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ addSheet: { properties: { title: FINDER_SHEET_TAB } } }] } });
        }
        const res = await sheets().spreadsheets.values.get({ spreadsheetId: id, range: `${tab}!A1:B` });
        const rows = res.data.values ?? [];
        if (!rows.length || !rows[0]?.some((c) => String(c ?? "").trim())) {
          await sheets().spreadsheets.values.update({ spreadsheetId: id, range: `${tab}!A1`, valueInputOption: "RAW", requestBody: { values: [[...FINDER_SHEET_HEADER]] } });
        }
        const map = new Map<string, number>();
        rows.forEach((r, i) => {
          const asin = String(r?.[1] ?? "").trim().toUpperCase();
          if (i > 0 && /^[A-Z0-9]{10}$/.test(asin) && !map.has(asin)) map.set(asin, i + 1);
        });
        return map;
      }),
    readOtherAsins: () =>
      wrap(async () => {
        const others = (await tabs()).filter((t) => t !== FINDER_SHEET_TAB);
        if (!others.length) return new Set<string>();
        const res = await sheets().spreadsheets.values.batchGet({ spreadsheetId: id, ranges: others.map((t) => quoteTab(t)) });
        return asinsInCells((res.data.valueRanges ?? []).flatMap((v) => (v.values ?? []) as unknown[][]));
      }),
    append: (rows) =>
      wrap(async () => {
        if (!rows.length) return null;
        const res = await sheets().spreadsheets.values.append({
          spreadsheetId: id, range: `${tab}!A:Y`, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS", requestBody: { values: rows },
        });
        const m = res.data.updates?.updatedRange?.match(/![A-Z]+(\d+)/);
        return m ? Number(m[1]) : null;
      }),
    readSupplierLinks: () =>
      wrap(async () => {
        const map = new Map<string, SheetSupplierLinks>();
        if (!(await tabs()).includes(FINDER_SHEET_TAB)) return map;
        // Valeur affichée et liens de la cellule (un lien inséré peut avoir un autre texte que l'adresse)
        const res = await sheets().spreadsheets.get({
          spreadsheetId: id,
          ranges: [`${tab}!B2:B`, `${tab}!${FINDER_SHEET_LINK_COL}2:${FINDER_SHEET_LINK_COL}`, `${tab}!${FINDER_SHEET_ALT_COL}2:${FINDER_SHEET_ALT_COL}`],
          fields: "sheets(data(rowData(values(formattedValue,hyperlink,textFormatRuns(format(link(uri)))))))",
        });
        const [asins, main, alt] = res.data.sheets?.[0]?.data ?? [];
        (asins?.rowData ?? []).forEach((r, i) => {
          const asin = String(r.values?.[0]?.formattedValue ?? "").trim().toUpperCase();
          if (!/^[A-Z0-9]{10}$/.test(asin) || map.has(asin)) return;
          const j = main?.rowData?.[i]?.values?.[0];
          const z = alt?.rowData?.[i]?.values?.[0];
          const url = j ? sheetLink(j.formattedValue, j.hyperlink) : null;
          const alts = z ? sheetLinks(z.formattedValue, z.hyperlink, (z.textFormatRuns ?? []).map((t) => t.format?.link?.uri)).filter((u) => u !== url) : [];
          map.set(asin, { url, alts });
        });
        return map;
      }),
    updateStatus: (updates) =>
      wrap(async () => {
        if (!updates.length) return;
        await sheets().spreadsheets.values.batchUpdate({
          spreadsheetId: id,
          requestBody: { valueInputOption: "RAW", data: updates.map((u) => ({ range: `${tab}!X${u.row}:Y${u.row}`, values: [[u.status, u.checked]] })) },
        });
      }),
  };
}

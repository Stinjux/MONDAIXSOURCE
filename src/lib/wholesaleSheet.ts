// Onglet WHOLESALE du fichier MondaixSource (même fichier que LEADS) : lecture de A1:G et écriture de A à C.
// Les colonnes D à G (fournisseurs wholesale) sont saisies à la main et ne sont jamais écrites.
// Module Sheets seul : le paquet googleapis complet coûtait ~100 Mo de mémoire au serveur
import { auth as googleAuth, sheets as googleSheets } from "@googleapis/sheets";
import { credentials, quoteTab, sheetConfig } from "./google";
import { WHOLESALE_TAB, isWholesaleTab } from "./brands";

export type WholesaleSheetClient = {
  /** Lignes A1:G de l'onglet (valeurs brutes) ; l'onglet est créé s'il n'existe pas */
  read(): Promise<{ tab: string; rows: unknown[][] }>;
  /** Écrit des plages A à C (« A5:C5 ») de l'onglet */
  write(tab: string, data: { range: string; values: (string | number)[][] }[]): Promise<void>;
};

/** Client réel (null si LEADS_SHEET_ID ou la clé du compte de service manque). */
export function googleWholesaleSheet(): WholesaleSheetClient | null {
  const { id } = sheetConfig("LEADS");
  if (!id || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON_BASE64?.trim()) return null;
  const api = googleSheets({ version: "v4", auth: new googleAuth.GoogleAuth({ credentials: credentials(), scopes: ["https://www.googleapis.com/auth/spreadsheets"] }) });
  const explain = (e: unknown) => {
    const status = (e as { code?: number }).code;
    if (status === 403) return new Error("Accès refusé au fichier MondaixSource en écriture : donnez le rôle Éditeur au compte de service");
    if (status === 404) return new Error("Fichier MondaixSource introuvable : vérifiez LEADS_SHEET_ID");
    return new Error(`Google Sheets : ${(e as { message?: string }).message ?? "erreur inconnue"}`);
  };
  return {
    read: async () => {
      try {
        const meta = await api.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties.title" });
        const titles = (meta.data.sheets ?? []).map((s) => s.properties?.title ?? "").filter(Boolean);
        // Onglet déjà créé à la main (« Wholesale », « WHOLESALE »…) : on garde son nom
        let tab = titles.find(isWholesaleTab);
        if (!tab) {
          await api.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ addSheet: { properties: { title: WHOLESALE_TAB } } }] } });
          tab = WHOLESALE_TAB;
        }
        const res = await api.spreadsheets.values.get({ spreadsheetId: id, range: `${quoteTab(tab)}!A1:G`, valueRenderOption: "UNFORMATTED_VALUE" });
        return { tab, rows: (res.data.values ?? []) as unknown[][] };
      } catch (e) {
        throw explain(e);
      }
    },
    write: async (tab, data) => {
      if (!data.length) return;
      try {
        await api.spreadsheets.values.batchUpdate({
          spreadsheetId: id,
          requestBody: { valueInputOption: "RAW", data: data.map((d) => ({ range: `${quoteTab(tab)}!${d.range}`, values: d.values })) },
        });
      } catch (e) {
        throw explain(e);
      }
    },
  };
}

// Module Sheets seul : le paquet googleapis complet coûtait ~100 Mo de mémoire au serveur
import { auth as googleAuth, sheets as googleSheets } from "@googleapis/sheets";
import { FINDER_SHEET_TAB } from "./finder";
import { extractAsin, type SheetSource } from "./normalize";
import { isWholesaleTab } from "./brands";

/** Sheets lues : LEADS, OUT OF STOCK et COMMANDES (commandes passées chez les fournisseurs) */
export type SheetName = SheetSource | "ORDERS";
const DEFAULT_RANGE: Record<SheetName, string> = { LEADS: "A:J", OUT_OF_STOCK: "A:P", ORDERS: "A:E" };
const PREFIX: Record<SheetName, string> = { LEADS: "LEADS", OUT_OF_STOCK: "OOS", ORDERS: "ORDERS" };

const unquote = (v: string | undefined) => v?.trim().replace(/^(["'])(.*)\1$/, "$2").trim() || undefined;

/**
 * ID d'une Google Sheet. Accepte l'ID seul ou l'URL complète collée par erreur
 * (https://docs.google.com/spreadsheets/d/<ID>/edit#gid=0).
 */
export function parseSheetId(value: string | undefined): string | undefined {
  const v = unquote(value);
  if (!v) return undefined;
  const fromUrl = v.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
  if (fromUrl) return fromUrl[1];
  return v.replace(/[/?#].*$/, "");
}

// Autres noms acceptés pour la Sheet COMMANDES (variable saisie en français ou au singulier)
const ID_ALIASES: Partial<Record<SheetName, string[]>> = { ORDERS: ["COMMANDES_SHEET_ID", "ORDER_SHEET_ID", "COMMANDE_SHEET_ID"] };
const RANGE_ALIASES: Partial<Record<SheetName, string[]>> = { ORDERS: ["COMMANDES_SHEET_RANGE", "ORDER_SHEET_RANGE", "COMMANDE_SHEET_RANGE"] };

export function sheetConfig(source: SheetName) {
  const prefix = PREFIX[source];
  const idVar = [`${prefix}_SHEET_ID`, ...(ID_ALIASES[source] ?? [])].find((v) => unquote(process.env[v])) ?? `${prefix}_SHEET_ID`;
  const rangeVar = [`${prefix}_SHEET_RANGE`, ...(RANGE_ALIASES[source] ?? [])].find((v) => unquote(process.env[v]));
  return {
    id: parseSheetId(process.env[idVar]),
    range: (rangeVar && unquote(process.env[rangeVar])) || DEFAULT_RANGE[source],
    idVar,
    /** Plage choisie explicitement (sinon onglet déterminé automatiquement pour COMMANDES) */
    rangeSet: !!rangeVar,
  };
}

/**
 * Onglet de la Sheet COMMANDES quand aucune plage n'est configurée : un onglet nommé « Commandes »,
 * « Orders » ou « Achats », sinon le premier onglet. null = premier onglet.
 */
export function pickOrdersTab(tabs: string[]): string | null {
  return tabs.find((t) => /command|order|achat/i.test(looseName(t))) ?? null;
}

export function credentials() {
  const encoded = process.env.GOOGLE_SERVICE_ACCOUNT_JSON_BASE64?.trim();
  if (!encoded) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON_BASE64 manquant dans les variables Railway");
  let json: { client_email?: string; private_key?: string };
  try {
    const text = encoded.startsWith("{") ? encoded : Buffer.from(encoded, "base64").toString("utf8");
    json = JSON.parse(text);
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON_BASE64 illisible : encodez le fichier JSON du compte de service en base64");
  }
  if (!json.client_email || !json.private_key) throw new Error("Clé de compte de service incomplète (client_email / private_key)");
  return { ...json, private_key: json.private_key.replace(/\\n/g, "\n") };
}

export const quoteTab = (title: string) => `'${title.replace(/'/g, "''")}'`;
const looseName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/gi, "").toLowerCase();

/**
 * Corrige une plage dont l'onglet n'existe pas, à partir des onglets réels du fichier :
 * même nom à la casse / aux accents / aux espaces près, ou onglet unique.
 * Retourne null si le choix serait ambigu.
 */
export function resolveRange(range: string, tabs: string[]): string | null {
  const bang = range.lastIndexOf("!");
  const cols = bang >= 0 ? range.slice(bang + 1) : range;
  const wanted = bang >= 0 ? range.slice(0, bang).replace(/^'(.*)'$/, "$1").replace(/''/g, "'") : "";
  const match = wanted ? tabs.find((t) => looseName(t) === looseName(wanted)) : undefined;
  if (match) return `${quoteTab(match)}!${cols}`;
  // Les onglets KEEPA SOURCING et WHOLESALE sont remplis par l'app : ils ne comptent pas dans le choix de l'onglet unique
  const own = tabs.filter((t) => looseName(t) !== looseName(FINDER_SHEET_TAB) && !isWholesaleTab(t));
  if (own.length === 1) return `${quoteTab(own[0])}!${cols}`;
  return null;
}

/**
 * Plusieurs onglets possibles (ex. « Feuille 1 » et « Courriels envoyés ») : on garde le seul dont les premières lignes
 * ressemblent à des produits (en-tête « ASIN » ou un ASIN en colonne B). Aucun ou plusieurs : on ne devine pas (null).
 */
export function pickProductTab(samples: { tab: string; rows: string[][] }[]): string | null {
  const looksLikeProducts = (rows: string[][]) =>
    rows.some((r) => /^asin$/i.test((r[1] ?? "").trim()) || extractAsin(r[1], r[2]) !== null);
  const found = samples.filter((s) => looseName(s.tab) !== looseName(FINDER_SHEET_TAB) && !isWholesaleTab(s.tab) && looksLikeProducts(s.rows));
  return found.length === 1 ? found[0].tab : null;
}

/** Lit toutes les lignes d'une Sheet (valeurs formatées, comme affichées). */
export async function readSheet(source: SheetName): Promise<string[][]> {
  const { id, range, idVar } = sheetConfig(source);
  if (!id) throw new Error(`${idVar} manquant dans les variables Railway`);
  const auth = new googleAuth.GoogleAuth({ credentials: credentials(), scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
  const api = googleSheets({ version: "v4", auth });
  const read = async (r: string) => {
    const response = await api.spreadsheets.values.get({ spreadsheetId: id, range: r, valueRenderOption: "FORMATTED_VALUE" });
    return (response.data.values ?? []).map((row) => row.map((c) => (c == null ? "" : String(c))));
  };
  try {
    if (source === "ORDERS" && !range.includes("!")) {
      // Fichier à plusieurs onglets (ex. LEADS et COMMANDES dans le même classeur) : on prend l'onglet des commandes
      const meta = await api.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties.title" });
      const tab = pickOrdersTab((meta.data.sheets ?? []).map((sh) => sh.properties?.title ?? "").filter(Boolean));
      if (tab) return await read(`${quoteTab(tab)}!${range}`);
    }
    return await read(range);
  } catch (e) {
    const status = (e as { code?: number }).code;
    if (status === 403) throw new Error(`Accès refusé à la Sheet ${source} : partagez-la en lecture avec le client_email du compte de service`);
    if (status === 404)
      throw new Error(
        `Sheet ${source} introuvable (ID « ${id} ») : vérifiez ${idVar}. Si le fichier est un Excel (.xlsx) importé dans Drive, ouvrez-le puis Fichier → Enregistrer au format Google Sheets et utilisez l'ID du nouveau fichier.`,
      );
    if (status === 400) {
      const msg = String((e as { message?: string }).message ?? "");
      if (/not supported for this document/i.test(msg))
        throw new Error(`Le fichier ${source} est un Excel (.xlsx), pas une Google Sheet : ouvrez-le puis Fichier → Enregistrer au format Google Sheets, et utilisez l'ID du nouveau fichier.`);
      // Onglet introuvable : on lit les onglets réels du fichier pour corriger ou guider.
      const meta = await api.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties.title" });
      const tabs = (meta.data.sheets ?? []).map((sh) => sh.properties?.title ?? "").filter(Boolean);
      const fixed = resolveRange(range, tabs);
      if (fixed && fixed !== range) return await read(fixed);
      const cols = range.slice(range.lastIndexOf("!") + 1);
      if (source !== "ORDERS") {
        // Plusieurs onglets : on regarde les premières lignes de chacun pour trouver celui des produits
        const candidates = tabs.filter((t) => looseName(t) !== looseName(FINDER_SHEET_TAB) && !isWholesaleTab(t));
        const sample = await api.spreadsheets.values
          .batchGet({ spreadsheetId: id, ranges: candidates.map((t) => `${quoteTab(t)}!A1:C6`), valueRenderOption: "FORMATTED_VALUE" })
          .catch(() => null);
        const rows = sample?.data.valueRanges ?? [];
        const tab = pickProductTab(
          candidates.map((t, i) => ({ tab: t, rows: (rows[i]?.values ?? []).map((r) => r.map((c) => (c == null ? "" : String(c)))) })),
        );
        if (tab) return await read(`${quoteTab(tab)}!${cols}`);
      }
      const rangeVar = `${PREFIX[source]}_SHEET_RANGE`;
      throw new Error(
        `Onglet introuvable pour ${source} (« ${range} »). Onglets de ce fichier : ${tabs.map((t) => `« ${t} »`).join(", ")}. ` +
          `Mettez par exemple ${rangeVar} = ${quoteTab(tabs.find((t) => looseName(t) !== looseName(FINDER_SHEET_TAB)) ?? "Feuille 1")}!${cols}`,
      );
    }
    throw e;
  }
}

"use server";
// Keepa Product Finder : actions serveur (session vérifiée, auteur enregistré). La clé Keepa et la clé
// Google restent sur le serveur.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import type { UserKey } from "@/lib/users";

type Result = { ok: true; message?: string } | { ok: false; error: string };

async function guard(): Promise<UserKey> {
  const user = await currentUser();
  if (!user) throw new Error("Session expirée : reconnectez-vous");
  return user;
}
const refresh = () => revalidatePath("/", "layout");
const fail = (e: unknown, fallback: string): Result => ({ ok: false, error: e instanceof Error ? e.message : fallback });

/** Lance une recherche tout de suite ; elle continue ensuite seule (toutes les 15 minutes). */
export async function runFinderNow(): Promise<Result> {
  try {
    const actor = await guard();
    const { startFinderRun, stepFinder } = await import("@/lib/finderSync");
    const { keepaKey } = await import("@/lib/keepa");
    if (!keepaKey()) return { ok: false, error: "KEEPA_API_KEY n'est pas configurée sur Railway" };
    await startFinderRun(actor);
    // Premier pas en arrière-plan (la page n'attend pas la fin)
    void stepFinder().catch((e) => console.error("[finder]", e instanceof Error ? e.message : e));
    refresh();
    return { ok: true, message: "Recherche lancée : elle avance selon les jetons Keepa disponibles" };
  } catch (e) {
    return fail(e, "Lancement impossible");
  }
}

export async function stopFinder(): Promise<Result> {
  try {
    const actor = await guard();
    const { stopFinderRun } = await import("@/lib/finderSync");
    const r = await stopFinderRun(actor);
    refresh();
    return r ? { ok: true, message: "Recherche arrêtée" } : { ok: false, error: "Aucune recherche en cours" };
  } catch (e) {
    return fail(e, "Arrêt impossible");
  }
}

export async function setFinderEnabled(enabled: boolean): Promise<Result> {
  try {
    const actor = await guard();
    const { getFinderSettings, saveFinderSettings } = await import("@/lib/finderSync");
    await saveFinderSettings({ ...(await getFinderSettings()), enabled: !!enabled }, actor);
    refresh();
    return { ok: true, message: enabled ? "Automatisation activée" : "Automatisation désactivée" };
  } catch (e) {
    return fail(e, "Enregistrement impossible");
  }
}

export async function saveFinderSettingsAction(value: unknown): Promise<Result> {
  try {
    const actor = await guard();
    if (!value || typeof value !== "object" || JSON.stringify(value).length > 400_000) return { ok: false, error: "Réglages invalides" };
    const { saveFinderSettings } = await import("@/lib/finderSync");
    await saveFinderSettings(value, actor);
    refresh();
    return { ok: true, message: "Paramètres enregistrés" };
  } catch (e) {
    return fail(e, "Enregistrement impossible");
  }
}

const money = z.number().finite().min(0).max(1_000_000).nullable();
const patchSchema = z.object({
  supplierName: z.string().trim().max(80).nullable().optional(),
  supplierUrl: z
    .string()
    .trim()
    .max(1000)
    .refine((v) => v === "" || /^https?:\/\//i.test(v), "Lien fournisseur : adresse http(s) attendue")
    .nullable()
    .optional(),
  supplierPrice: money.optional(),
  verifiedFees: money.optional(),
  verifiedSales: z.number().int().min(0).max(10_000_000).nullable().optional(),
  matchChecks: z.record(z.string().max(20), z.boolean()).nullable().optional(),
  matchVerified: z.boolean().optional(),
  notes: z.string().max(5000).nullable().optional(),
  manualReject: z.boolean().optional(),
});
export type FinderPatchInput = z.infer<typeof patchSchema>;

/** Buy Keepa Decision : fournisseur, prix, correspondance, ventes / frais vérifiés, rejet. */
export async function updateFinderCandidate(id: string, input: FinderPatchInput): Promise<Result & { status?: string }> {
  try {
    const actor = await guard();
    const parsed = patchSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Saisie invalide" };
    const patch = { ...parsed.data, ...(parsed.data.supplierUrl === "" ? { supplierUrl: null } : {}), ...(parsed.data.supplierName === "" ? { supplierName: null } : {}) };
    const { updateCandidate, syncFinderSheetNow } = await import("@/lib/finderSync");
    const r = await updateCandidate(String(id), patch, actor);
    // Statut écrit dans la Sheet tout de suite si possible (sinon au prochain passage)
    void syncFinderSheetNow().catch(() => undefined);
    refresh();
    return { ok: true, status: r.status, message: "Enregistré" };
  } catch (e) {
    return fail(e, "Enregistrement impossible");
  }
}

/** Buy Keepa Decision : relit tout de suite les liens fournisseurs (colonnes J et Z) de l'onglet KEEPA SOURCING. */
export async function refreshFinderSheetAction(): Promise<Result> {
  try {
    await guard();
    const { refreshFinderSheet } = await import("@/lib/finderSync");
    const r = await refreshFinderSheet();
    refresh();
    if (!r.ok)
      return {
        ok: false,
        error: r.reason === "BUSY" ? "Keepa travaille en ce moment : réessayez dans une minute" : "Sheet non configurée (LEADS_SHEET_ID ou compte de service Google manquant sur Railway)",
      };
    if (r.error) return { ok: false, error: `Lecture de la Sheet impossible : ${r.error}` };
    return { ok: true, message: r.changed ? `Sheet relue : ${r.changed} lead(s) avec des liens mis à jour` : "Sheet relue : les liens sont déjà à jour" };
  } catch (e) {
    return fail(e, "Rafraîchissement impossible");
  }
}

type CategoryOption = { catId: number; name: string; parent: number; root: boolean };

/** Relit la liste des catégories d'Amazon.ca chez Keepa (1 jeton). */
export async function reloadAmazonCategories(): Promise<{ ok: true; roots: CategoryOption[] } | { ok: false; error: string }> {
  try {
    await guard();
    const { refreshCategoryList } = await import("@/lib/finderSync");
    const r = await refreshCategoryList();
    return { ok: true, roots: r.roots };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Keepa ne répond pas" };
  }
}

/** Cherche une catégorie ou sous-catégorie d'Amazon.ca chez Keepa (1 jeton). */
export async function findAmazonCategories(term: string): Promise<{ ok: true; results: CategoryOption[] } | { ok: false; error: string }> {
  try {
    await guard();
    const { searchKeepaCategories } = await import("@/lib/finderSync");
    return { ok: true, results: await searchKeepaCategories(String(term ?? "")) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Recherche impossible" };
  }
}

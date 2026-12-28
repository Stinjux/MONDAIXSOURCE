"use server";
// Page Marques : envoi tout de suite vers l'onglet WHOLESALE (sinon toutes les heures). La clé Google reste sur le serveur.
import { revalidatePath } from "next/cache";
import { currentUser } from "@/lib/auth";

type Result = { ok: true; message?: string } | { ok: false; error: string };

export async function pushWholesaleAction(): Promise<Result> {
  try {
    if (!(await currentUser())) return { ok: false, error: "Session expirée : reconnectez-vous" };
    const { syncWholesale } = await import("@/lib/wholesale");
    const r = await syncWholesale({ force: true });
    revalidatePath("/brands");
    if (!r.ok) return { ok: false, error: r.message ?? "Envoi impossible" };
    const added = "added" in r ? (r.added ?? 0) : 0;
    const updated = "updated" in r ? (r.updated ?? 0) : 0;
    return { ok: true, message: `Onglet WHOLESALE à jour : ${added} marque(s) ajoutée(s), ${updated} mise(s) à jour` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Envoi impossible" };
  }
}

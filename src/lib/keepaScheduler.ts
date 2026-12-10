// Mise à jour Keepa lancée par le site lui-même : toutes les 15 minutes, tant que KEEPA_API_KEY existe.
// Aucun service Railway supplémentaire n'est nécessaire. Le verrou en base empêche deux passages
// simultanés (plusieurs instances, ou la tâche planifiée facultative keepa:cron en plus).
// Keepa Product Finder passe en premier : tant que la recherche de la semaine est en cours (jusqu'au plafond de
// 150 nouveaux leads), les jetons lui sont réservés. Ensuite, vérification de tous les leads du système, niveau par
// niveau : 1) les leads validés (MondaixSource et Finder), 2) les autres leads actifs, 3) les rejetés et achetés
// (une fois par semaine). Chaque niveau passe avant le suivant tant qu'il reste des jetons.
import { runKeepa, type KeepaTier } from "./keepaSync";
import { activeFinderRun, stepFinder, verifyFinderLeads } from "./finderSync";

const g = globalThis as unknown as { __mondaixKeepaTimer?: ReturnType<typeof setInterval> };

export function startKeepaScheduler() {
  if (g.__mondaixKeepaTimer) return;
  const minutes = Math.max(1, Number(process.env.KEEPA_INTERVAL_MINUTES) || 15);
  const tick = async () => {
    if (!process.env.KEEPA_API_KEY?.trim()) return;
    try {
      const f = await stepFinder();
      if ((f.status !== "IDLE" && f.status !== "SKIPPED") || (f.status === "IDLE" && f.message)) console.log(`[finder] ${f.status}${f.message ? ` · ${f.message}` : ""}`);
      if (f.status === "SKIPPED" && /déjà en cours/.test(f.message ?? "")) return;
      if (await activeFinderRun()) return;
    } catch (e) {
      console.error("[finder] passage impossible :", e instanceof Error ? e.message : e);
    }
    for (const tier of [1, 2, 3] as KeepaTier[]) {
      try {
        const v = await verifyFinderLeads(tier);
        if (v.checked || v.message) console.log(`[finder] vérification niveau ${tier} : ${v.message ?? `${v.checked} lead(s) revérifié(s)`}`);
      } catch (e) {
        console.error("[finder] vérification impossible :", e instanceof Error ? e.message : e);
      }
      try {
        const r = await runKeepa({ trigger: "AUTO", tier });
        if (r.status !== "SKIPPED") console.log(`[keepa] niveau ${tier} · ${r.status} : ${r.updated} lead(s) mis à jour, ${r.tokensLeft ?? "?"} jeton(s) restant(s)${r.message ? ` · ${r.message}` : ""}`);
      } catch (e) {
        console.error("[keepa] passage impossible :", e instanceof Error ? e.message : e);
      }
    }
  };
  // Premier passage une minute après le démarrage, puis à intervalle régulier
  setTimeout(tick, 60_000).unref?.();
  g.__mondaixKeepaTimer = setInterval(tick, minutes * 60_000);
  g.__mondaixKeepaTimer.unref?.();
}

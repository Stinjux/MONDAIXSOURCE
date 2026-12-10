import Link from "next/link";
import { AlertTriangle, CheckCircle2, Coins, Copy, ScanSearch, Sparkles } from "lucide-react";
import { Card, Kpi, PageHeader, Progress } from "@/components/ui";
import { FinderControls, FinderStatusBadge, SourceCompare } from "@/components/FinderWidgets";
import { finderDashboard } from "@/lib/finderQueries";
import { formatDateTime, formatWeekRange } from "@/lib/dates";
import { WEEKDAYS } from "@/lib/finderSettings";

export const metadata = { title: "Keepa Product Finder" };
export const dynamic = "force-dynamic";

const RUN_STATUS: Record<string, string> = { RUNNING: "En cours", SUCCESS: "Terminée", FAILED: "Échec", STOPPED: "Arrêtée" };

export default async function FinderDashboard() {
  const d = await finderDashboard();
  const s = d.settings;
  const missingIds = s.categories.filter((c) => c.enabled && c.keepaId == null).map((c) => c.name);
  return (
    <>
      <PageHeader
        eyebrow="Keepa Product Finder"
        title="Tableau de bord"
        description={`Recherche de leads Amazon.ca par Keepa, ${s.schedule.frequency === "WEEKLY" ? `chaque ${WEEKDAYS[s.schedule.weekday]}` : "chaque jour"} à ${s.schedule.hour} h (heure de Montréal). Jusqu'à ${s.weeklyMax} leads par semaine selon vos paramètres (produits de ${s.prioritySellersMin} à ${s.prioritySellersMax} vendeurs cherchés en premier), puis vérification : les leads du Finder sont revérifiés tous les ${s.recheckDays} jours, puis les leads de MondaixSource. Les critères ne sont jamais assouplis.`}
        actions={<FinderControls running={!!d.active} enabled={s.enabled} configured={d.configured} />}
      />

      {!d.configured && <Notice tone="critical">KEEPA_API_KEY n'est pas configurée sur Railway : aucune recherche possible.</Notice>}
      {d.tokenError && <Notice tone="critical">{d.tokenError}</Notice>}
      {d.sheet && !d.sheet.ok && <Notice tone="warning">Onglet KEEPA SOURCING : {d.sheet.message}</Notice>}
      {missingIds.length > 0 && (
        <Notice tone="warning">
          Identifiant Keepa encore inconnu pour : {missingIds.join(", ")}. Il est lu chez Keepa au début de la prochaine recherche (ou saisissez-le dans les{" "}
          <Link className="link" href="/keepa-finder/parametres">
            paramètres
          </Link>
          ).
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi
          label="Leads cette semaine"
          value={`${d.weekLeads} / ${s.weeklyMax}`}
          icon={<Sparkles size={16} />}
          hint={<Progress value={d.weekLeads} max={s.weeklyMax} label={d.weekLeads >= s.weeklyMax ? "Atteint : vérification en cours" : "Leads de la semaine"} className="mt-1" />}
        />
        <Kpi label="Qualifiés" value={d.weekCounts.QUALIFIED ?? 0} tone="good" icon={<CheckCircle2 size={16} />} hint={`${d.weekCounts.TO_SOURCE ?? 0} à sourcer · ${d.weekCounts.TO_VERIFY ?? 0} à vérifier`} />
        <Kpi label="Doublons exclus" value={d.weekDuplicates} icon={<Copy size={16} />} hint={`${d.weekFound} produits détectés par Keepa cette semaine`} />
        <Kpi
          label="Jetons Keepa"
          value={d.weekTokens}
          icon={<Coins size={16} />}
          hint={d.tokens ? `utilisés cette semaine · ${d.tokens.tokensLeft} disponibles, +${d.tokens.refillRate}/min` : "utilisés cette semaine"}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Recherche" className="lg:col-span-1">
          <dl className="space-y-2 text-sm">
            <Row label="Semaine">{formatWeekRange(d.week)}</Row>
            <Row label="Automatisation">{s.enabled ? "Activée" : "Désactivée"}</Row>
            <Row label="Prochaine recherche">{d.next ? formatDateTime(d.next) : "—"}</Row>
            <Row label="En cours">
              {d.active ? (
                <span>
                  depuis {formatDateTime(d.active.startedAt)} · {d.active.tokensUsed} / {s.tokenBudget} jetons
                </span>
              ) : (
                "Non"
              )}
            </Row>
            {d.active?.message && <p className="text-xs text-ink-3">{d.active.message}</p>}
            <Row label="Rejetés cette semaine">{d.weekCounts.REJECTED ?? 0}</Row>
            <Row label="Sheet">{d.sheet ? (d.sheet.ok ? `à jour (${formatDateTime(d.sheet.at)})` : "erreur") : "pas encore écrite"}</Row>
          </dl>
        </Card>
        <Card
          title="Dernières recherches"
          className="lg:col-span-2"
          padded={false}
          action={
            <Link className="link text-xs" href="/keepa-finder/historique">
              Historique complet
            </Link>
          }
        >
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Début</th>
                  <th>Statut</th>
                  <th className="text-right">Jetons</th>
                  <th className="text-right">Détectés</th>
                  <th className="text-right">Doublons</th>
                  <th className="text-right">Nouveaux</th>
                  <th className="text-right">Qualifiés</th>
                </tr>
              </thead>
              <tbody>
                {d.runs.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {formatDateTime(r.startedAt)} <span className="text-xs text-ink-3">{r.trigger === "AUTO" ? "auto" : "manuel"}</span>
                    </td>
                    <td title={r.message ?? undefined}>{RUN_STATUS[r.status] ?? r.status}</td>
                    <td className="text-right tabular-nums">{r.tokensUsed}</td>
                    <td className="text-right tabular-nums">{r.found}</td>
                    <td className="text-right tabular-nums">{r.duplicates}</td>
                    <td className="text-right tabular-nums">{r.newLeads}</td>
                    <td className="text-right tabular-nums">{r.qualified}</td>
                  </tr>
                ))}
                {!d.runs.length && (
                  <tr>
                    <td colSpan={7} className="text-center text-ink-3">
                      Aucune recherche pour l'instant
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card title="Statuts des leads Keepa de la semaine" className="mt-4">
        <div className="flex flex-wrap gap-3">
          {(["NEW_LEAD", "TO_SOURCE", "TO_VERIFY", "QUALIFIED", "REJECTED"] as const).map((st) => (
            <Link key={st} href={`/keepa-finder/decision?status=${st}`} className="flex items-center gap-2 rounded-sm border border-line px-3 py-2 hover:border-accent">
              <FinderStatusBadge status={st} />
              <span className="font-serif text-lg font-semibold tabular-nums">{d.weekCounts[st] ?? 0}</span>
            </Link>
          ))}
        </div>
      </Card>

      <Card title="Comparatif par source du lead" className="mt-4">
        <SourceCompare stats={d.stats} rows={d.sourceRows} />
      </Card>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-3">
        <ScanSearch size={13} /> Les nouveaux leads Keepa sont ajoutés à l'onglet KEEPA SOURCING du fichier MondaixSource (jamais dans LEADS ni dans les autres onglets).
      </p>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ink-3">{label}</dt>
      <dd className="text-right text-ink">{children}</dd>
    </div>
  );
}

function Notice({ tone, children }: { tone: "warning" | "critical"; children: React.ReactNode }) {
  return (
    <div className={`mb-3 flex items-start gap-2 rounded-sm border px-3 py-2 text-sm ${tone === "critical" ? "border-critical/30 bg-critical/[0.06] text-critical" : "border-warning/35 bg-warning/[0.08] text-warning"}`}>
      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

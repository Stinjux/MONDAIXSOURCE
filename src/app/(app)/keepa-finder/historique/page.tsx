import Link from "next/link";
import { Card, PageHeader, cn } from "@/components/ui";
import { FinderStatusBadge } from "@/components/FinderWidgets";
import { finderHistory } from "@/lib/finderQueries";
import { DUPLICATE_LABELS, type DuplicatePlace } from "@/lib/finder";
import { formatDateTime } from "@/lib/dates";

export const metadata = { title: "Historique Keepa Product Finder" };
export const dynamic = "force-dynamic";

const RUN_STATUS: Record<string, string> = { RUNNING: "En cours", SUCCESS: "Terminée", FAILED: "Échec", STOPPED: "Arrêtée" };
const KINDS = { ALL: "Tous", FOUND: "Trouvés", DUPLICATE: "Doublons", STATUS: "Statuts", SHEET: "Sheet", ERROR: "Erreurs", SETTINGS: "Paramètres", CHECK: "Vérifications" } as const;
type Kind = keyof typeof KINDS;
const who = (a: string | null) => (a === "partner" ? "partenaire" : a ? "propriétaire" : "automatique");

function describe(kind: string, detail: Record<string, unknown> | null) {
  const d = detail ?? {};
  switch (kind) {
    case "DUPLICATE":
      return DUPLICATE_LABELS[d.where as DuplicatePlace] ?? "doublon";
    case "FOUND":
      return `nouveau lead (${String(d.category ?? "")})`;
    case "STATUS":
      return null;
    case "SHEET":
      if (d.action === "LINK") {
        const prev = (d.previous ?? {}) as { sheetSupplierUrl?: string | null; sheetAltUrls?: string[] };
        const main = d.url
          ? `lien fournisseur (colonne J) : ${String(d.url)}`
          : d.sheetSupplierUrl
            ? `lien fournisseur (colonne J) : ${String(d.sheetSupplierUrl)}`
            : "sheetSupplierUrl" in d
              ? `lien fournisseur (colonne J) retiré de la Sheet${prev.sheetSupplierUrl ? ` (avant : ${prev.sheetSupplierUrl})` : ""}`
              : null;
        const alts = Array.isArray(d.sheetAltUrls)
          ? (d.sheetAltUrls as string[]).length
            ? `liens alternatifs (colonne Z) : ${(d.sheetAltUrls as string[]).join(", ")}`
            : `liens alternatifs (colonne Z) retirés de la Sheet${prev.sheetAltUrls?.length ? ` (avant : ${prev.sheetAltUrls.join(", ")})` : ""}`
          : null;
        return [main, alts, d.rowMissing ? "ligne retirée de l'onglet" : null].filter(Boolean).join(" · ");
      }
      return d.action === "APPEND" ? `${d.count} ligne(s) ajoutée(s) à KEEPA SOURCING${d.firstRow ? ` à partir de la ligne ${d.firstRow}` : ""}` : d.action === "STATUS" ? `${d.count} statut(s) mis à jour dans la Sheet` : `ligne(s) retirée(s) de l'onglet, non recréée(s) : ${(d.asins as string[] | undefined)?.join(", ") ?? ""}`;
    case "ERROR":
      return String(d.message ?? "erreur");
    case "CHECK": {
      const label: Record<string, string> = { buyBox: "Buy Box", newOffers: "vendeurs", fbaOffers: "vendeurs FBA", monthlySold: "ventes / mois", salesRank: "Sales Rank", amazonSelling: "Amazon vendeur" };
      const show = (v: unknown) => (v == null ? "—" : typeof v === "boolean" ? (v ? "oui" : "non") : typeof v === "number" ? v.toLocaleString("fr-CA") : String(v));
      const changes = (d.changes ?? {}) as Record<string, [unknown, unknown]>;
      return `revérifié : ${Object.entries(changes).map(([k, [a, b]]) => `${label[k] ?? k} ${show(a)} → ${show(b)}`).join(" · ")}`;
    }
    case "SETTINGS":
      return d.categoriesResolved ? `identifiants de catégories lus chez Keepa : ${(d.categoriesResolved as { name: string; keepaId: number }[]).map((c) => `${c.name} (${c.keepaId})`).join(", ")}` : `paramètres enregistrés (automatisation ${d.enabled ? "activée" : "désactivée"})`;
    default:
      return JSON.stringify(d);
  }
}

export default async function FinderHistoryPage({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  const sp = await searchParams;
  const kind: Kind = sp.kind && sp.kind in KINDS ? (sp.kind as Kind) : "ALL";
  const { runs, events } = await finderHistory();
  const shown = kind === "ALL" ? events : events.filter((e) => e.kind === kind);
  return (
    <>
      <PageHeader eyebrow="Keepa Product Finder" title="Historique" description="Chaque recherche (jetons utilisés, produits obtenus) et chaque événement : doublons écartés, changements de statut, écritures dans la Sheet, erreurs. Rien n'est jamais effacé." />
      <Card title="Recherches" padded={false}>
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Début</th>
                <th>Fin</th>
                <th>Lancée</th>
                <th>Statut</th>
                <th className="text-right">Jetons</th>
                <th className="text-right">Requêtes</th>
                <th className="text-right">Détectés</th>
                <th className="text-right">Doublons</th>
                <th className="text-right">Nouveaux</th>
                <th className="text-right">Analysés</th>
                <th className="text-right">Qualifiés</th>
                <th className="text-right">Rejetés</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>{formatDateTime(r.startedAt)}</td>
                  <td>{r.finishedAt ? formatDateTime(r.finishedAt) : "—"}</td>
                  <td>{r.trigger === "AUTO" ? "automatique" : `à la main (${who(r.actor)})`}</td>
                  <td>{RUN_STATUS[r.status] ?? r.status}</td>
                  <td className="text-right tabular-nums">{r.tokensUsed}</td>
                  <td className="text-right tabular-nums">{r.queries}</td>
                  <td className="text-right tabular-nums">{r.found}</td>
                  <td className="text-right tabular-nums">{r.duplicates}</td>
                  <td className="text-right tabular-nums">{r.newLeads}</td>
                  <td className="text-right tabular-nums">{r.enriched}</td>
                  <td className="text-right tabular-nums">{r.qualified}</td>
                  <td className="text-right tabular-nums">{r.rejected}</td>
                  <td className="max-w-[320px] truncate text-xs text-ink-2" title={r.message ?? undefined}>
                    {r.message ?? ""}
                  </td>
                </tr>
              ))}
              {!runs.length && (
                <tr>
                  <td colSpan={13} className="text-center text-ink-3">
                    Aucune recherche pour l'instant
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Événements" className="mt-4" padded={false}>
        <div className="flex flex-wrap gap-1.5 border-b border-line p-3">
          {(Object.keys(KINDS) as Kind[]).map((k) => (
            <Link key={k} href={k === "ALL" ? "/keepa-finder/historique" : `/keepa-finder/historique?kind=${k}`} className={cn("rounded-sm border px-2.5 py-1 text-xs font-medium", kind === k ? "border-accent bg-accent text-white" : "border-line-strong text-ink-2 hover:text-ink")}>
              {KINDS[k]}
            </Link>
          ))}
        </div>
        <div className="max-h-[70vh] overflow-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>ASIN</th>
                <th>Détail</th>
                <th>Par</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => {
                const d = (e.detail ?? null) as Record<string, unknown> | null;
                return (
                  <tr key={e.id}>
                    <td>{formatDateTime(e.at)}</td>
                    <td>{e.kind === "DUPLICATE" ? <FinderStatusBadge status="DUPLICATE" /> : KINDS[e.kind as Kind] ?? e.kind}</td>
                    <td className="font-mono text-xs">{e.asin ? <Link className="link" href={`/keepa-finder/decision?asin=${e.asin}`}>{e.asin}</Link> : ""}</td>
                    <td className="max-w-[520px] truncate text-xs" title={describe(e.kind, d) ?? undefined}>
                      {e.kind === "STATUS" ? (
                        <span className="inline-flex items-center gap-1.5">
                          <FinderStatusBadge status={String(d?.from ?? "")} /> → <FinderStatusBadge status={String(d?.to ?? "")} />
                          <span className="text-ink-3">{((d?.reasons as string[] | undefined) ?? []).slice(0, 2).join(" · ")}</span>
                        </span>
                      ) : (
                        describe(e.kind, d)
                      )}
                    </td>
                    <td className="text-xs text-ink-2">{who(e.actor)}</td>
                  </tr>
                );
              })}
              {!shown.length && (
                <tr>
                  <td colSpan={5} className="text-center text-ink-3">
                    Aucun événement
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

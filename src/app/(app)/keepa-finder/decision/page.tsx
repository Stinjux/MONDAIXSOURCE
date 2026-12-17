import { PageHeader } from "@/components/ui";
import { FinderDecision } from "@/components/FinderDecision";
import { FinderSheetRefresh } from "@/components/FinderWidgets";
import { loadCandidates } from "@/lib/finderQueries";
import { getFinderSettings, syncSuppliersFromLeads } from "@/lib/finderSync";
import { getTaxConfig } from "@/lib/settings";

export const metadata = { title: "Buy Keepa Decision" };
export const dynamic = "force-dynamic";

export default async function BuyKeepaDecisionPage({ searchParams }: { searchParams: Promise<{ status?: string; asin?: string }> }) {
  const sp = await searchParams;
  // Nouveaux commerces des liens fournisseurs de MondaixSource ajoutés à la liste
  await syncSuppliersFromLeads().catch(() => undefined);
  const settings = await getFinderSettings();
  const [candidates, tax] = await Promise.all([loadCandidates(settings), getTaxConfig()]);
  return (
    <>
      <PageHeader
        eyebrow="Keepa Product Finder"
        title="Buy Keepa Decision"
        description="Leads trouvés par Keepa : cherchez le produit chez les fournisseurs, saisissez le prix et le lien, vérifiez la correspondance exacte. Les critères de cet écran sont ceux du Finder (paramètres), séparés de vos critères d'achat de Buy Decisions."
        actions={<FinderSheetRefresh />}
      />
      <FinderDecision candidates={candidates} settings={settings} tax={tax} initialStatus={sp.status} initialAsin={sp.asin} />
    </>
  );
}

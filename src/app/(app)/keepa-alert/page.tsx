import { KeepaAlertBoard } from "@/components/KeepaAlertBoard";
import { PageHeader } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { keepaKey } from "@/lib/keepa";
import { loadKeepaAlerts } from "@/lib/keepaAlertQueries";

export const metadata = { title: "Keepa Alert" };

export default async function KeepaAlertPage() {
  const me = await requireAdmin();
  const { alerts, thresholds } = await loadKeepaAlerts(me);
  return (
    <>
      <PageHeader
        eyebrow="Keepa"
        title="Keepa Alert"
        description="Les leads devenus profitables à leur dernière analyse Keepa (New good), selon vos critères : avant → maintenant, date et prix extrait."
      />
      <KeepaAlertBoard alerts={alerts} thresholds={thresholds} configured={!!keepaKey()} />
    </>
  );
}

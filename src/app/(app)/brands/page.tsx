import { BrandBrowser } from "@/components/BrandBrowser";
import { PageHeader } from "@/components/ui";
import { loadBrands } from "@/lib/brandQueries";
import { WholesaleButton } from "@/components/WholesaleButton";
import { wholesaleStatus } from "@/lib/wholesale";

export const metadata = { title: "Marques" };
export const dynamic = "force-dynamic";

export default async function BrandsPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const [{ groups, unknown }, last, { m }] = await Promise.all([loadBrands(), wholesaleStatus(), searchParams]);
  return (
    <>
      <PageHeader
        eyebrow="Catalogue"
        title="Marques"
        description="Tous vos listings regroupés par marque : leads MondaixSource et leads trouvés par Keepa. La marque vient de Keepa ; un lead sans marque la reçoit à sa prochaine analyse Keepa. Les marques de 3 produits ou plus vont dans l'onglet WHOLESALE de la Sheet MondaixSource."
        actions={<WholesaleButton last={last} />}
      />
      <BrandBrowser groups={groups} unknown={unknown} initial={m ?? null} />
    </>
  );
}

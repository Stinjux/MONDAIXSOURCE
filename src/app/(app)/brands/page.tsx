import { BrandBrowser } from "@/components/BrandBrowser";
import { PageHeader } from "@/components/ui";
import { loadBrands } from "@/lib/brandQueries";

export const metadata = { title: "Marques" };
export const dynamic = "force-dynamic";

export default async function BrandsPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const [{ groups, unknown }, { m }] = await Promise.all([loadBrands(), searchParams]);
  return (
    <>
      <PageHeader
        eyebrow="Catalogue"
        title="Marques"
        description="Tous vos listings regroupés par marque : leads MondaixSource et leads trouvés par Keepa. La marque vient de Keepa ; un lead sans marque la reçoit à sa prochaine analyse Keepa."
      />
      <BrandBrowser groups={groups} unknown={unknown} initial={m ?? null} />
    </>
  );
}

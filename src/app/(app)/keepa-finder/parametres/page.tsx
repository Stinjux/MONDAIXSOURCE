import { PageHeader } from "@/components/ui";
import { FinderSettingsForm } from "@/components/FinderSettingsForm";
import { getFinderSettings } from "@/lib/finderSync";

export const metadata = { title: "Paramètres Keepa Product Finder" };
export const dynamic = "force-dynamic";

export default async function FinderSettingsPage() {
  const settings = await getFinderSettings();
  return (
    <>
      <PageHeader
        eyebrow="Keepa Product Finder"
        title="Paramètres"
        description="Critères de recherche, catégories, fournisseurs et calendrier. Enregistrés en base : effet immédiat, sans redéploiement. Une recherche déjà en cours garde les paramètres de son lancement pour les requêtes Keepa ; les statuts suivent toujours les critères actuels."
      />
      <FinderSettingsForm initial={settings} />
    </>
  );
}

import { PageHeader } from "@/components/ui";
import { FinderSettingsForm } from "@/components/FinderSettingsForm";
import { getCategoryList, getFinderSettings, refreshCategoryList } from "@/lib/finderSync";
import { keepaKey } from "@/lib/keepa";

export const metadata = { title: "Paramètres Keepa Product Finder" };
export const dynamic = "force-dynamic";

export default async function FinderSettingsPage() {
  const settings = await getFinderSettings();
  // Liste des catégories d'Amazon.ca pour le menu déroulant : lue une fois chez Keepa (1 jeton), puis gardée en base
  let list = await getCategoryList();
  if (!list && keepaKey()) list = await refreshCategoryList().catch(() => null);
  return (
    <>
      <PageHeader
        eyebrow="Keepa Product Finder"
        title="Paramètres"
        description="Critères de recherche, catégories, fournisseurs et calendrier. Enregistrés en base : effet immédiat, sans redéploiement. Une recherche déjà en cours garde les paramètres de son lancement pour les requêtes Keepa ; les statuts suivent toujours les critères actuels."
      />
      <FinderSettingsForm initial={settings} amazonCategories={list?.roots ?? []} categoriesAt={list?.at ?? null} keepaConfigured={!!keepaKey()} />
    </>
  );
}

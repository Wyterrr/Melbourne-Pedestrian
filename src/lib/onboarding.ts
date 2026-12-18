import {
  BarChart3,
  Clock3,
  Compass,
  Download,
  FileText,
  Layers,
  ListFilter,
  Map,
  MapPin,
  PanelRight,
  Radio,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";

export interface OnboardingStep {
  target: string;
  title: string;
  description: string;
  tip: string;
  icon: LucideIcon;
}

const cityStep: OnboardingStep = {
  target: '[data-onboarding="city"]',
  title: "Commencez par une ville",
  description:
    "Choisissez une ville dans ce sélecteur. La carte et les indicateurs se mettent à jour avec son réseau de capteurs piétons.",
  tip: "Un point orange signale une ville sans mesures disponibles. Les périodes couvertes varient selon la ville.",
  icon: MapPin,
};

const navigationStep: OnboardingStep = {
  target: '[data-onboarding="navigation"]',
  title: "À vous d’explorer !",
  description:
    "Passez de la Carte 3D à la Carte Analytique pour comparer les flux, puis au Rapport pour approfondir les résultats et les exporter. La ville sélectionnée est conservée.",
  tip: "Le bouton Tuto relance à tout moment le guide de la vue ouverte. Vous pouvez essayer les outils en quittant ce guide.",
  icon: Compass,
};

const mapSteps: OnboardingStep[] = [
  cityStep,
  {
    target: '[data-onboarding="timeline"]',
    title: "Faites évoluer les flux dans le temps",
    description:
      "Choisissez 24h, 1 mois ou 1 an, puis une date. Déplacez le curseur pour parcourir les heures, les jours ou les mois. Le bouton lecture anime la période choisie.",
    tip: "En mode 1 mois ou 1 an, l’heure reste fixe pour comparer des moments similaires.",
    icon: Clock3,
  },
  {
    target: '[data-onboarding="visualization"]',
    title: "Composez votre visualisation",
    description:
      "Cumulez Par capteurs, Heatmap rues et Piétons 3D pour lire les flux de différentes façons. Vous pouvez aussi basculer en 2D et choisir un fond Plan ou Satellite.",
    tip: "Si la carte ralentit, choisissez la qualité Éco ou réduisez la densité des piétons affichés.",
    icon: Layers,
  },
  {
    target: '[data-onboarding="sensor-legend"]',
    title: "Repérez les capteurs qui vous intéressent",
    description:
      "Avec Par capteurs activé, cliquez sur un anneau de la carte pour consulter un capteur. Dans la légende, les catégories permettent de masquer ou d’afficher les différentes typologies.",
    tip: "La légende s’adapte aux modes actifs : couleurs de la heatmap et densité des piétons 3D.",
    icon: Radio,
  },
  {
    target: '[data-onboarding="map-camera"]',
    title: "Déplacez-vous dans la ville",
    description:
      "Faites glisser la carte pour vous déplacer et utilisez la molette ou les boutons + et − pour zoomer. Sur un écran tactile, pincez avec deux doigts pour zoomer.",
    tip: "Ce bouton avec une boussole rétablit le cadrage initial de la ville.",
    icon: Map,
  },
  navigationStep,
];

const analyticsSteps: OnboardingStep[] = [
  cityStep,
  {
    target: '[data-onboarding="analytics-modes"]',
    title: "Choisissez votre angle d’analyse",
    description:
      "Les six modes explorent l’intensité, l’évolution depuis 2019, la semaine et le week-end, les directions, la vie nocturne ou les rythmes du midi et du soir.",
    tip: "En mode Intensité, choisissez une année. En mode Flux Direction, choisissez une heure. Certains modes nécessitent un historique suffisant.",
    icon: BarChart3,
  },
  {
    target: '[data-onboarding="analytics-legend"]',
    title: "Lisez les couleurs de la carte",
    description:
      "La légende explique l’indicateur affiché et change avec le mode d’analyse. Consultez-la avant de comparer deux zones.",
    tip: "Le bouton sous la légende permet d’afficher ou de masquer les points capteurs.",
    icon: Layers,
  },
  {
    target: '[data-onboarding="analytics-panel"]',
    title: "Passez du réseau à un capteur",
    description:
      "Le panneau Analyse rassemble les indicateurs du réseau et les classements. Sélectionnez un capteur sur la carte ou dans un classement pour ouvrir ses graphiques détaillés.",
    tip: "Si le panneau est replié, ouvrez-le avec Analyse, en haut à droite. Les graphiques dépendent des données disponibles.",
    icon: PanelRight,
  },
  {
    target: '[data-onboarding="analytics-camera"]',
    title: "Explorez les quartiers",
    description:
      "Déplacez la carte et zoomez avec la molette, les boutons + et − ou deux doigts sur un écran tactile pour examiner les zones les plus fréquentées.",
    tip: "Le bouton avec la boussole vous ramène au cadrage initial de la ville.",
    icon: Map,
  },
  navigationStep,
];

const reportSteps: OnboardingStep[] = [
  cityStep,
  {
    target: '[data-onboarding="report-summary"]',
    title: "Prenez connaissance de la synthèse",
    description:
      "Le début du rapport résume la fréquentation, la période observée et les principaux indicateurs. Le sommaire en haut de page permet de rejoindre les différentes sections.",
    tip: "Sur un petit écran, faites défiler le rapport. Vous pouvez copier la synthèse avec le bouton prévu à cet effet.",
    icon: FileText,
  },
  {
    target: '[data-onboarding="report-map"]',
    title: "Situez les flux sur la carte 2D",
    description:
      "La carte du rapport permet de situer les capteurs et les axes fréquentés. Sélectionnez un capteur pour rapprocher sa position des indicateurs présentés.",
    tip: "Les sections suivantes détaillent les rythmes de fréquentation et la répartition des flux entre les capteurs.",
    icon: Map,
  },
  {
    target: '[data-onboarding="report-registry"]',
    title: "Trouvez et comparez les capteurs",
    description:
      "Recherchez une rue, un code ou un identifiant dans le registre. Utilisez les filtres pour cibler un groupe, puis cliquez sur un en-tête de colonne pour trier les résultats.",
    tip: "Le tableau défile horizontalement sur les petits écrans pour accéder à toutes les colonnes.",
    icon: ListFilter,
  },
  {
    target: '[data-onboarding="report-quality"]',
    title: "Vérifiez la qualité des données",
    description:
      "Consultez la couverture, les journées valides et les limites du jeu de données avant d’interpréter une tendance ou de comparer des villes.",
    tip: "Une absence de mesure ne signifie pas forcément une absence de passages.",
    icon: ShieldCheck,
  },
  {
    target: '[data-onboarding="report-export"]',
    title: "Emportez vos résultats",
    description:
      "Exporter CSV télécharge les indicateurs de l’ensemble des capteurs de la ville. Imprimer / PDF ouvre l’impression du navigateur pour imprimer ou enregistrer le rapport en PDF.",
    tip: "Le bouton CSV devient disponible une fois les données du rapport chargées.",
    icon: Download,
  },
  navigationStep,
];

export function getOnboardingTour(pathname: string) {
  if (pathname === "/report") {
    return { label: "Rapport", steps: reportSteps, icon: FileText };
  }
  if (pathname === "/analytics") {
    return { label: "Carte Analytique", steps: analyticsSteps, icon: BarChart3 };
  }
  return { label: "Carte 3D", steps: mapSteps, icon: Map };
}

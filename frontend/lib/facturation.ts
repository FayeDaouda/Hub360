import type {
  BureauARegler,
  Facturation,
  FactureCentrale,
  FeuilleTemps,
  JalonFacture,
  LeadFacturable,
  ModePaiement,
  ProjetRef,
  StatutFacture,
} from './types';
import { apiSociete } from './client-api';

// Facturation d'un projet : page de Finances (phase 1, 14/10/2026 — avant,
// sous /projets/:id/facturation). Seul point qui construit cette adresse.
export function lienFacturationProjet(slug: string, projetId: string): string {
  return `/admin/${slug}/facturation/projets/${projetId}`;
}

// -----------------------------------------------------------------------------
// Facturation client (module admin-only). API NestJS :
//   GET    …/projets/:id/factures
//   POST   …/projets/:id/factures                → facture unique (brouillon)
//   POST   …/projets/:id/factures/echeancier     → 3 factures brouillon (jalons)
//   PATCH  …/factures/:factureId                 → brouillon uniquement
//   POST   …/factures/:factureId/emission        → attribue le numéro, verrouille
//   DELETE …/factures/:factureId                 → brouillon uniquement
//   POST   …/factures/:factureId/avoir           → annule via un avoir
//   POST   …/factures/:factureId/paiements
//   DELETE …/factures/:factureId/paiements/:id
// Toutes les mutations renvoient la Facturation complète (comme l'exécution).
// -----------------------------------------------------------------------------

const base = (projetId: string) => `/projets/${projetId}/factures`;

// Projets de la société, réf. courte — pour la section Facturation.
export function getProjetsFacturation(slug: string): Promise<ProjetRef[]> {
  return apiSociete<ProjetRef[]>(slug, '/factures/projets');
}

export function getFacturation(slug: string, projetId: string): Promise<Facturation> {
  return apiSociete<Facturation>(slug, base(projetId));
}

export type NouvelleFacture = {
  montantHt?: number;
  tauxTva?: number;
  echeanceLe?: string | null;
  libelle?: string;
};

export function creerFacture(slug: string, projetId: string, body: NouvelleFacture): Promise<Facturation> {
  return apiSociete<Facturation>(slug, base(projetId), { method: 'POST', body });
}

export type NouvelEcheancier = {
  tauxTva?: number;
  montants: Record<JalonFacture, number>;
  echeances?: Partial<Record<JalonFacture, string>>;
};

// Facture (brouillon) de la mensualité du mois d'une ligne SU / EX de l'offre.
export function creerMensualite(slug: string, projetId: string, ligneDevisId: string): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/mensualites`, {
    method: 'POST',
    body: { ligneDevisId },
  });
}

// Refacturation des études : une facture, une ligne par étude (bureau × 1,10).
export function refacturerEtudes(slug: string, projetId: string, blocIds: string[]): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/refacturation-etudes`, {
    method: 'POST',
    body: { blocIds },
  });
}

// Facture du bureau d'études d'une étude de l'étape 05 (phase 1) : bureau,
// montant HT, pièce optionnelle.
export function saisirFactureBureau(
  slug: string,
  projetId: string,
  carteId: string,
  body: { bureau: string; montantHt: number; fichier?: { nom: string; url: string } },
): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/etudes/cartes/${carteId}/bureau`, { method: 'PUT', body });
}

// Règlement du bureau d'études (après encaissement du client) — CFO.
export function marquerBureauRegle(slug: string, projetId: string, blocId: string): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/etudes/${blocId}/reglement`, {
    method: 'POST',
  });
}

// Bureaux d'études à régler, toute la société (finances_charges).
export function getBureauxARegler(slug: string): Promise<BureauARegler[]> {
  return apiSociete<BureauARegler[]>(slug, '/factures/bureaux-a-regler');
}

export function creerEcheancier(slug: string, projetId: string, body: NouvelEcheancier): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/echeancier`, {
    method: 'POST',
    body,
  });
}

export function majFacture(
  slug: string,
  projetId: string,
  factureId: string,
  patch: NouvelleFacture,
): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/${factureId}`, {
    method: 'PATCH',
    body: patch,
  });
}

export function emettreFacture(slug: string, projetId: string, factureId: string): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/${factureId}/emission`, {
    method: 'POST',
  });
}

export function supprimerFacture(slug: string, projetId: string, factureId: string): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/${factureId}`, {
    method: 'DELETE',
  });
}

// --- Contrôle interne (revue CFO validée 20/10/2026) --------------------------
// Tout avoir est motivé et le CEO prévenu ; au-delà du seuil (Réglages), il
// attend la validation du CEO. Un mois clôturé n'accepte plus de paiement.
export type MotifAvoir =
  'erreur_facturation' | 'remise_commerciale' | 'litige_client' | 'annulation_prestation' | 'autre';
export const LIBELLE_MOTIF_AVOIR: Record<MotifAvoir, string> = {
  erreur_facturation: 'Erreur de facturation',
  remise_commerciale: 'Remise commerciale',
  litige_client: 'Litige client',
  annulation_prestation: 'Annulation de prestation',
  autre: 'Autre',
};
export type AvoirAValider = {
  id: string;
  factureId: string;
  reference: string | null;
  libelle: string;
  projet: string | null;
  client: string | null;
  montantTtc: number;
  motif: MotifAvoir;
  commentaire: string;
  demandeLe: string;
  demandePar: string | null;
  peutDecider: boolean;
};
export type ChiffresMois = {
  factures: number;
  factureTtc: number;
  avoirs: number;
  avoirsTtc: number;
  paiements: number;
  encaisse: number;
};
export type MoisCloture = {
  mois: string;
  periode: string;
  clos: boolean;
  le: string | null;
  par: string | null;
  derniereReouverture: string | null;
  chiffres: ChiffresMois;
};

export function creerAvoir(
  slug: string,
  projetId: string,
  factureId: string,
  demande: { motif: MotifAvoir; commentaire: string },
): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/${factureId}/avoir`, {
    method: 'POST',
    body: demande,
  });
}
// Avoir par l'id de la facture (Finances), avec ou sans projet.
export function creerAvoirParId(
  slug: string,
  factureId: string,
  demande: { motif: MotifAvoir; commentaire: string },
): Promise<FactureCentrale> {
  return apiSociete<FactureCentrale>(slug, `/factures/${factureId}/avoir`, { method: 'POST', body: demande });
}
export const getAvoirsAValider = (slug: string) => apiSociete<AvoirAValider[]>(slug, '/factures/avoirs/a-valider');
export const deciderAvoir = (slug: string, id: string, valide: boolean, motifRefus?: string) =>
  apiSociete<AvoirAValider[]>(slug, `/factures/avoirs/${id}/decision`, {
    method: 'POST',
    body: { valide, motifRefus },
  });
export const getClotures = (slug: string) => apiSociete<MoisCloture[]>(slug, '/factures/clotures');
export const cloturerMois = (slug: string, mois: string) =>
  apiSociete<MoisCloture[]>(slug, `/factures/clotures/${mois}`, { method: 'POST', body: {} });
export const rouvrirMois = (slug: string, mois: string, motif: string) =>
  apiSociete<MoisCloture[]>(slug, `/factures/clotures/${mois}/reouverture`, { method: 'POST', body: { motif } });

export type NouveauPaiement = {
  date: string;
  montant: number;
  mode?: ModePaiement;
  reference?: string;
};

export function ajouterPaiement(
  slug: string,
  projetId: string,
  factureId: string,
  body: NouveauPaiement,
): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/${factureId}/paiements`, {
    method: 'POST',
    body,
  });
}

// -----------------------------------------------------------------------------
// Vue centralisée (page « Facturation ») — liste à plat, tous projets
// confondus. GET …/factures[?statut&projetId&clientId]. Contrairement à
// Facturation ci-dessus (scopée à un projet, inchangée), sert la page
// centrale : KPI + onglet Factures.
// -----------------------------------------------------------------------------

export function getFacturesCentrale(
  slug: string,
  filtres: { statut?: StatutFacture; projetId?: string; clientId?: string } = {},
): Promise<FactureCentrale[]> {
  const params = new URLSearchParams();
  if (filtres.statut) params.set('statut', filtres.statut);
  if (filtres.projetId) params.set('projetId', filtres.projetId);
  if (filtres.clientId) params.set('clientId', filtres.clientId);
  const qs = params.toString();
  return apiSociete<FactureCentrale[]>(slug, `/factures${qs ? `?${qs}` : ''}`);
}

// Relance MANUELLE d'une facture en retard (cf. cadrage « Devis » §Zervant :
// pas de scheduler dans ce backend, donc pas de relance automatique — c'est
// un geste que l'admin déclenche lui-même, au moment qu'il juge utile).
export function relancerFacture(slug: string, factureId: string): Promise<{ envoye: boolean }> {
  return apiSociete<{ envoye: boolean }>(slug, `/factures/${factureId}/relance`, {
    method: 'POST',
  });
}

export function supprimerPaiement(
  slug: string,
  projetId: string,
  factureId: string,
  paiementId: string,
  motif: string, // obligatoire (14/10/2026), gardé avec la trace
): Promise<Facturation> {
  return apiSociete<Facturation>(slug, `${base(projetId)}/${factureId}/paiements/${paiementId}`, {
    method: 'DELETE',
    body: { motif },
  });
}

// -----------------------------------------------------------------------------
// Facture directe d'un lead (sans offre) — maquette Finances, oct. 2026 :
// préparée « à valider par le CFO avant émission », puis émise par lui.
//   GET    …/factures/leads
//   POST   …/factures/directes            { dossierCrmId, lignes }
//   GET    …/factures/:id
//   POST   …/factures/:id/emission        (validation CFO = émission)
//   DELETE …/factures/:id                 (brouillon)
//   POST   …/factures/:id/paiements
// Valent pour toute facture (celle d'un projet suit les règles du projet).
// -----------------------------------------------------------------------------

export function getLeadsFacturables(slug: string): Promise<LeadFacturable[]> {
  return apiSociete(slug, '/factures/leads');
}

export function creerFactureDirecte(
  slug: string,
  body: { dossierCrmId: string; lignes: { designation: string; montantHt: number }[] },
): Promise<FactureCentrale> {
  return apiSociete(slug, '/factures/directes', { method: 'POST', body });
}

export function getFactureCentrale(slug: string, id: string): Promise<FactureCentrale> {
  return apiSociete(slug, `/factures/${id}`);
}

export function emettreFactureCentrale(slug: string, id: string): Promise<FactureCentrale> {
  return apiSociete(slug, `/factures/${id}/emission`, { method: 'POST' });
}

export function supprimerFactureCentrale(slug: string, id: string): Promise<{ ok: true }> {
  return apiSociete(slug, `/factures/${id}`, { method: 'DELETE' });
}

export function ajouterPaiementCentrale(slug: string, id: string, body: NouveauPaiement): Promise<FactureCentrale> {
  return apiSociete(slug, `/factures/${id}/paiements`, { method: 'POST', body });
}

// Finances · Feuille de temps d'un dossier (finances_marges lecture).
export function getFeuilleTemps(slug: string, dossierId: string): Promise<FeuilleTemps> {
  return apiSociete<FeuilleTemps>(slug, `/finances/feuille-temps/${dossierId}`);
}

// --- Paramètres de facturation (lot 6, à la manière de Zervant) ---------------
export type FormatNumero = {
  prefixe: string;
  formatAnnee: 'AAAA' | 'AA';
  separateur: string;
  chiffres: number;
  numeroDepart: number;
};
export type ProfilFacturation = {
  raisonSociale: string;
  adresse: string;
  ninea: string;
  rccm: string;
  cofi: string; // code fiscal, imprimé après le NINEA
  capital: string;
  telephone: string;
  email: string;
  banque: string;
  rib: string;
  wave: string;
  orangeMoney: string;
  conditionsPaiement: string;
  mentionsPied: string;
  logoDocument?: string | null; // SVG / PNG transparent en data URI ; null = logo de la société
  cgvAnnexe?: AnnexeCgv; // CGV complètes en annexe : 1re facture du projet (défaut), toutes, jamais
  modeCommission?: ModeCommission; // commissions des apporteurs (revue COO)
};
export type AnnexeCgv = 'premiere_facture' | 'toujours' | 'jamais';
export type ModeCommission = 'encaisse_prorata' | 'signature_contrat';
export const MODES_COMMISSION: Record<ModeCommission, string> = {
  encaisse_prorata: '% des honoraires HT encaissés, due à chaque encaissement (au prorata)',
  signature_contrat: '% des honoraires HT du contrat signé, due à la signature',
};
export const ANNEXE_CGV: Record<AnnexeCgv, string> = {
  premiere_facture: 'Sur la première facture de chaque projet',
  toujours: 'Sur toutes les factures',
  jamais: 'Jamais (articles clés cités en page 1 seulement)',
};
export type ParametresFacturation = {
  peutModifier: boolean; // CFO seul
  // Preuve exigée pour changer les coordonnées de paiement : code de double
  // authentification si elle est active sur le compte, sinon mot de passe.
  confirmation: 'code' | 'mot_de_passe';
  annee: number;
  format: FormatNumero;
  parDefaut: boolean;
  verrouille: boolean; // une vraie facture émise cette année : format figé jusqu'au 1er janvier
  prochain: string;
  prefixes: string[];
  historique: { le: string; par: string | null; motif: string; exemple: string }[];
  profil: ProfilFacturation & { parDefaut: boolean };
  penaliteRetardMensuelle: number | null;
};
export const PREFIXE_TEST = 'TEST';
export const getParametresFacturation = (slug: string) =>
  apiSociete<ParametresFacturation>(slug, '/factures/parametres');
export const modifierNumerotation = (slug: string, f: FormatNumero & { motif: string }) =>
  apiSociete<ParametresFacturation>(slug, '/factures/parametres/numerotation', { method: 'POST', body: f });
export const modifierProfilFacturation = (slug: string, p: ProfilFacturation & { confirmation?: string }) =>
  apiSociete<ParametresFacturation>(slug, '/factures/parametres/profil', { method: 'POST', body: p });

// Aperçu d'un format (même règle que le serveur, facturation/numerotation.ts).
export function formaterNumero(f: FormatNumero, annee: number, sequence: number): string {
  const an = f.formatAnnee === 'AA' ? String(annee % 100).padStart(2, '0') : String(annee);
  return [f.prefixe, an, String(sequence).padStart(f.chiffres, '0')].filter(Boolean).join(f.separateur);
}

// Finances du groupe (lot 4, 31/10/2026) : consolidé de toutes les sociétés.
type ChiffresGroupe = {
  offresEnCours: number;
  facture: number;
  encaisse: number;
  resteAEncaisser: number;
  enRetard: { nombre: number; montant: number };
};
export type FinancesGroupe = {
  societes: (ChiffresGroupe & {
    societe: { id: string; nom: string; slug: string };
    aEncaisser: {
      id: string;
      reference: string | null;
      libelle: string;
      client: string | null;
      montantTtc: number;
      resteAPayer: number;
      echeanceLe: string | null;
      joursRetard: number;
    }[];
  })[];
  total: ChiffresGroupe;
};
export const getFinancesGroupe = (slug: string) => apiSociete<FinancesGroupe>(slug, '/factures/groupe');

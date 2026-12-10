import { AnnexeCgv, ModeCommission, MotifAvoir } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { MONTANT_ENTIER } from '../../commun/montant';
import { ModePaiement } from '@prisma/client';
import { UrlFichierJoint } from '../../commun/fichier-joint';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// POST …/factures — une facture unique (mode « facture unique »). Le `type`
// n'est pas dans le body : il découle de la nature du projet (cadrage §2). Le
// `jalon` non plus : une facture d'échéancier passe par POST …/factures/echeancier.
export class CreerFactureDto {
  @IsOptional() @IsInt({ message: MONTANT_ENTIER }) @Min(0) montantHt?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) tauxTva?: number;
  @IsOptional() @Matches(DATE) echeanceLe?: string | null;
  @IsOptional() @IsString() @MaxLength(200) libelle?: string;
}

// PATCH …/factures/:id — modification d'un BROUILLON uniquement (409 sinon,
// cadrage §5 : une facture émise se corrige par un avoir).
export class PatchFactureDto {
  @IsOptional() @IsInt({ message: MONTANT_ENTIER }) @Min(0) montantHt?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) tauxTva?: number;
  @IsOptional() @Matches(DATE) echeanceLe?: string | null;
  @IsOptional() @IsString() @MaxLength(200) libelle?: string;
}

class MontantsJalonsDto {
  @IsInt({ message: MONTANT_ENTIER }) @Min(0) signature!: number;
  @IsInt({ message: MONTANT_ENTIER }) @Min(0) avant_projet!: number;
  @IsInt({ message: MONTANT_ENTIER }) @Min(0) livraison!: number;
}

class EcheancesJalonsDto {
  @IsOptional() @Matches(DATE) signature?: string;
  @IsOptional() @Matches(DATE) avant_projet?: string;
  @IsOptional() @Matches(DATE) livraison?: string;
}

// POST …/factures/echeancier — crée les 3 factures brouillon de l'échéancier
// standard (mandat client). Chaque facture est ensuite émise individuellement
// quand le projet atteint le jalon. Répartition = montant HT explicite par
// jalon (cadrage §10 : saisie manuelle par jalon).
export class CreerEcheancierDto {
  @IsOptional() @IsNumber() @Min(0) @Max(100) tauxTva?: number;
  @IsObject()
  @ValidateNested()
  @Type(() => MontantsJalonsDto)
  montants!: MontantsJalonsDto;
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => EcheancesJalonsDto)
  echeances?: EcheancesJalonsDto;
}

// POST …/factures/:id/paiements — un versement reçu sur une facture émise.
export class AjouterPaiementDto {
  @Matches(DATE) date!: string;
  @IsInt({ message: MONTANT_ENTIER }) @Min(1) montant!: number;
  @IsOptional() @IsEnum(ModePaiement) mode?: ModePaiement;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

// PUT …/factures/etudes/cartes/:carteId/bureau — facture du bureau d'études
// (montant HT, pièce optionnelle en data URI le temps du stockage S3).
class PieceFactureBureauDto {
  @IsString() @MinLength(1) @MaxLength(200) nom!: string;
  @UrlFichierJoint(12_000_000, 'contrat') url!: string;
}
export class FactureBureauDto {
  @IsString() @MinLength(2, { message: 'Indiquez le bureau d’études.' }) @MaxLength(120) bureau!: string;
  @IsInt({ message: MONTANT_ENTIER }) @Min(1, { message: 'Le montant HT doit être positif.' }) montantHt!: number;
  @IsOptional() @ValidateNested() @Type(() => PieceFactureBureauDto) fichier?: PieceFactureBureauDto | null;
}

// DELETE …/factures/:id/paiements/:paiementId — correction tracée : le motif
// est obligatoire (décision du 14/10/2026) et gardé avec la trace.
export class SupprimerPaiementDto {
  @IsString()
  @MinLength(3, { message: 'Indiquez le motif de la suppression (3 caractères au moins).' })
  @MaxLength(300)
  motif!: string;
}

// POST …/factures/mensualites — facture de la mensualité du mois d'une ligne
// SU / EX de l'offre acceptée (étape H2, facturation mensuelle manuelle).
export class CreerMensualiteDto {
  @IsString() ligneDevisId!: string;
}

// POST …/factures/refacturation-etudes — une facture, une ligne par étude
// (étape H3, CGV art. 5).
export class RefacturerEtudesDto {
  @IsArray() @ArrayNotEmpty() @IsString({ each: true }) blocIds!: string[];
}

// Facture directe d'un lead (sans offre) — maquette Finances, oct. 2026 :
// « pour une prestation facturée directement depuis le lead, par exemple un
// diagnostic CO0 au forfait ». Lignes libres (désignation + montant HT).
export class LigneFactureDirecteDto {
  @IsString() @MaxLength(200) designation!: string;
  @IsInt({ message: MONTANT_ENTIER }) @Min(1) @Max(100_000_000_000) montantHt!: number;
}

export class CreerFactureDirecteDto {
  @IsString() dossierCrmId!: string;
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => LigneFactureDirecteDto)
  lignes!: LigneFactureDirecteDto[];
}

// Contrôle interne (revue CFO validée 20/10/2026) : tout avoir est motivé.
export class DemandeAvoirDto {
  @IsEnum(MotifAvoir, { message: 'Le motif de l’avoir est obligatoire.' }) motif!: MotifAvoir;
  @IsString()
  @MinLength(5, { message: 'Précisez le motif de l’avoir (5 caractères au moins).' })
  @MaxLength(500)
  commentaire!: string;
}

export class DecisionAvoirDto {
  @IsBoolean() valide!: boolean;
  @IsOptional() @IsString() @MaxLength(300) motifRefus?: string;
}

export class ReouvertureDto {
  @IsString()
  @MinLength(5, { message: 'Le motif de la réouverture est obligatoire (5 caractères au moins).' })
  @MaxLength(300)
  motif!: string;
}

// Paramètres de facturation (lot 6) : numérotation à la manière de Zervant,
// profil imprimé sur les factures. Règles fines dans le service.
export class FormatNumerotationDto {
  @IsString() @MaxLength(10) prefixe!: string;
  @IsIn(['AAAA', 'AA']) formatAnnee!: 'AAAA' | 'AA';
  @IsIn(['-', '/', '.', '']) separateur!: string;
  @Type(() => Number) @IsInt() @Min(3) @Max(6) chiffres!: number;
  @Type(() => Number) @IsInt() @Min(1) numeroDepart!: number;
  @IsString() @MinLength(3, { message: 'Le motif est obligatoire.' }) @MaxLength(300) motif!: string;
}

export class ProfilFacturationDto {
  @IsString() @MinLength(1) @MaxLength(160) raisonSociale!: string;
  @IsString() @MaxLength(300) adresse!: string;
  @IsString() @MaxLength(40) ninea!: string;
  @IsString() @MaxLength(60) rccm!: string;
  @IsString() @MaxLength(40) cofi!: string;
  @IsString() @MaxLength(60) capital!: string;
  @IsString() @MaxLength(40) telephone!: string;
  @IsString() @MaxLength(120) email!: string;
  @IsString() @MaxLength(120) banque!: string;
  @IsString() @MaxLength(60) rib!: string;
  @IsString() @MaxLength(40) wave!: string;
  @IsString() @MaxLength(40) orangeMoney!: string;
  @IsString() @MaxLength(500) conditionsPaiement!: string;
  @IsString() @MaxLength(600) mentionsPied!: string;
  // undefined = logo inchangé ; null = retiré (logo de la société).
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() logoDocument?: string | null;
  @IsOptional() @IsEnum(AnnexeCgv) cgvAnnexe?: AnnexeCgv;
  @IsOptional() @IsEnum(ModeCommission) modeCommission?: ModeCommission;
  // Mot de passe ou code de double authentification : exigé si les
  // coordonnées de paiement changent (vérifié par le service, jamais stocké).
  @IsOptional() @IsString() @MaxLength(200) confirmation?: string;
}

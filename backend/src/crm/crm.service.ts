import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Client, Prisma, StatutCrm } from '@prisma/client';
import { ETAPE } from '../rights/catalogue';
import { PrismaService } from '../prisma/prisma.service';
import { avecDelegataire } from '../commun/delegation-ceo';
import { versDossierCrm } from '../commun/format-contrat';
import { aLaPermission } from '../commun/permission.guard';
import { DevisService } from '../devis/devis.service';
import { FacturationService } from '../projets/facturation/facturation.service';
import { OnboardingService } from './onboarding.service';
import { statutDevisEffectif } from '../devis/domaine';
import { NotificationsService } from '../notifications/notifications.service';
import { SeuilCeoService } from '../finances/seuil-ceo.service';
import { ActionCrm, REGLES_ACTIONS, ROLE_PROPRIETAIRE_DOSSIER, ficheModifiable, lignesDuCycle } from './cycle';
import { EVENEMENT_PAR_ACTION } from './notifications-crm';
import {
  champsLibresModifies,
  champsPrixModifies,
  commentaireTrace,
  fusionnerTrace,
  messagePrixFige,
  traceARegrouper,
} from './fiche-figee';
import { ApporteurDto, CreerDossierDto, ModifierFicheDto } from './dto';
import { motifFicheIncomplete } from './fiche';
import { ListesCrmService } from './listes-crm.service';
import {
  ErreurFicheProgramme,
  normaliserFiche,
  planchesCalculees,
  resume,
  type FicheProgramme,
} from './fiche-programme';
import {
  codeWithVariant,
  DEFAULT_CRM_PROFILE,
  formatAmount,
  formatDate,
  RIGHT_LABELS,
  ROLE_CEO,
  todayIso,
  toIsoDay,
} from '@hub/domain';

// Qui agit : l'utilisateur connecté et ses droits par étape (relus à chaque requête).
export type Acteur = {
  userId: string;
  role: string;
  permissions: Record<string, string>;
  // Administrateur HUB (carte blanche), quel que soit le rôle endossé.
  adminHub?: boolean;
};

const PERSONNE = { select: { id: true, prenom: true, nom: true } } as const;
const INCLUDE_DOSSIER = {
  client: true,
  localite: true,
  creePar: PERSONNE,
  apporteurUtilisateur: PERSONNE,
  proprietaire: PERSONNE,
  archivePar: PERSONNE,
  // Projet né à l'Onboard (ses équipes s'affectent depuis la fiche).
  projet: { select: { id: true } },
  // L'offre en cours = la plus récente (étape F) — résumée dans la réponse.
  offres: { orderBy: { creeLe: 'desc' }, take: 1, include: { lignes: true } },
  // Dernière transition : celle qui a mené au statut actuel — soumission au
  // CFO (délai de 48 h, tuile « En attente CFO ») ou renvoi par le CFO.
  // (hors traces d'une fiche modifiée : même statut avant et après).
  transitions: {
    where: lignesDuCycle(),
    orderBy: { creeLe: 'desc' },
    take: 1,
    select: { creeLe: true, de: true, vers: true, commentaire: true },
  },
} as const;

@Injectable()
export class CrmService {
  constructor(
    private prisma: PrismaService,
    private devis: DevisService,
    private facturation: FacturationService,
    private notifications: NotificationsService,
    private seuilCeo: SeuilCeoService,
    private onboarding: OnboardingService,
    private listes: ListesCrmService,
  ) {}

  async findAll(societeId: string, acteur: Acteur, q?: string) {
    const terme = q?.trim().toLowerCase();
    const dossiers = await this.prisma.dossierCrm.findMany({
      where: { societeId },
      include: INCLUDE_DOSSIER,
      orderBy: { createdAt: 'desc' },
    });
    const filtres = !terme
      ? dossiers
      : dossiers.filter((d) =>
          [d.code, d.localisation, d.localite?.code, d.programme, d.client.nom, d.type]
            .join(' ')
            .toLowerCase()
            .includes(terme),
        );
    const opts = this.optsFormat(acteur);
    // Revue CEO (22/10/2026) : une offre soumise au-delà du seuil attend le
    // CEO ; le demandeur le voit (« En attente du CEO depuis X j »).
    const chezCeo = new Set<string>();
    for (const d of filtres.filter((x) => x.statut === 'en_validation')) {
      if ((await this.seuilCeo.offreAuDelaDuSeuil(societeId, d.id)) !== null) chezCeo.add(d.id);
    }
    return filtres.map((d) => ({ ...versDossierCrm(d, opts), contresignatureCeo: chezCeo.has(d.id) }));
  }

  async creer(societeId: string, acteur: Acteur, dto: CreerDossierDto) {
    if (!dto.client.id && !dto.client.nouveau) {
      throw new BadRequestException('client.id ou client.nouveau est requis');
    }
    const apporteur = champsApporteur(dto.apporteur);

    const cree = await this.prisma.$transaction(async (tx) => {
      const client = await this.resoudreClient(tx, societeId, dto.client);

      const localite = await tx.localite.findUnique({
        where: { id: dto.localiteId },
        select: { id: true, code: true, nom: true },
      });
      if (!localite) throw new NotFoundException('Localité introuvable');

      const proprietaireId = await this.resoudreProprietaire(tx, societeId, dto.proprietaireId);
      // null à la création = pas encore renseigné (lead incomplet).
      await this.listes.verifier(tx, societeId, 'standing', dto.standing ?? undefined);
      await this.listes.verifier(tx, societeId, 'gamme', dto.gamme ?? undefined);
      const dossier = await tx.dossierCrm.create({
        data: {
          societeId,
          code: await this.resoudreCode(tx, societeId, client, localite.code),
          nature: dto.nature,
          // Lead incomplet permis : null / 0 / "" = à renseigner sur la fiche
          // (les planches, base du tarif CO, sont exigées avant l'offre).
          categorie: dto.categorie ?? null,
          localisation: localite.nom,
          localiteId: localite.id,
          latitude: dto.latitude ?? null,
          longitude: dto.longitude ?? null,
          nbPlanches: dto.nbPlanches ?? 0,
          surfaceTerrain: dto.surfaceTerrain ?? 0,
          standing: dto.standing ?? null,
          gamme: dto.gamme ?? null,
          programme: '',
          // Toujours créé au début du cycle (plus de statut choisi à la
          // création : on ne saute plus d'étape) — première ligne du journal.
          statut: 'nouveau_projet',
          // Le commentaire de la ligne de création garde la fiche apporteur
          // telle que validée (l'historique la montre même après une
          // modification du COO).
          transitions: {
            create: {
              vers: 'nouveau_projet',
              parId: acteur.userId,
              commentaire: `Fiche apporteur : ${resumeApporteur(dto.apporteur)}, validée et verrouillée`,
            },
          },
          clientId: client.id,
          creeParId: acteur.userId,
          ...apporteur,
          proprietaireId,
        },
        include: INCLUDE_DOSSIER,
      });
      return versDossierCrm(dossier, this.optsFormat(acteur));
    });
    // Après la transaction (best-effort, ne lève jamais) : le directeur qui
    // portera le dossier est prévenu de sa création.
    await this.notifications.notifierDossierCrm({
      societeId,
      dossierId: cree.id,
      evenement: 'dossier_cree',
      parId: acteur.userId,
    });
    return cree;
  }

  // Titulaires actifs du rôle propriétaire DANS cette société — la liste
  // proposée à la création (s'il y en a plusieurs) et à la réassignation.
  async proprietairesPossibles(societeId: string) {
    const titulaires = await this.titulairesProprietaire(this.prisma, societeId);
    return titulaires.map((u) => ({ id: u.id, nom: `${u.prenom} ${u.nom}` }));
  }

  // Réassigne le dossier à un autre titulaire du rôle. Qui peut le faire :
  // l'Écriture de « Propriétaire du dossier » (matrice, 31/10/2026 ; au
  // départ les Dir. GC eux-mêmes et l'administration), vérifiée par la route.
  async changerProprietaire(societeId: string, acteur: Acteur, id: string, proprietaireId: string) {
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      select: { archiveLe: true },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    exigerNonArchive(dossier);
    await this.resoudreProprietaire(this.prisma, societeId, proprietaireId);

    const maj = await this.prisma.dossierCrm.update({
      where: { id },
      data: { proprietaireId },
      include: INCLUDE_DOSSIER,
    });
    return versDossierCrm(maj, this.optsFormat(acteur));
  }

  // Modifie la fiche apporteur, verrouillée depuis la création : l'Écriture
  // de « Fiche apporteur » (matrice, 31/10/2026 ; au départ le COO seul),
  // vérifiée par la route. Toute étape du cycle, hors lead archivé ; la
  // modification est tracée dans l'historique de la fiche.
  async modifierApporteur(societeId: string, acteur: Acteur, id: string, dto: ApporteurDto) {
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      select: { statut: true, archiveLe: true },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    exigerNonArchive(dossier);

    const maj = await this.prisma.dossierCrm.update({
      where: { id },
      data: {
        ...champsApporteur(dto),
        // Même statut avant et après : événement de la fiche, pas une
        // étape du cycle (cf. DossierCrmTransition).
        transitions: {
          create: {
            de: dossier.statut,
            vers: dossier.statut,
            parId: acteur.userId,
            commentaire: `Fiche apporteur modifiée : ${resumeApporteur(dto)}`,
          },
        },
      },
      include: INCLUDE_DOSSIER,
    });
    return versDossierCrm(maj, this.optsFormat(acteur));
  }

  // Rattache un dossier antérieur au référentiel (localiteId null) à une
  // localité — une seule fois : un dossier déjà rattaché ne se re-rattache pas
  // (son code a pu être généré à partir de cette localité). Le code du
  // dossier et son libellé historique `localisation` restent inchangés.
  async rattacherLocalite(societeId: string, acteur: Acteur, id: string, localiteId: string) {
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      select: { localiteId: true, archiveLe: true },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    exigerNonArchive(dossier);
    if (dossier.localiteId) {
      throw new ConflictException('Ce dossier est déjà rattaché à une localité.');
    }
    const localite = await this.prisma.localite.findUnique({
      where: { id: localiteId },
      select: { id: true },
    });
    if (!localite) throw new NotFoundException('Localité introuvable');

    const maj = await this.prisma.dossierCrm.update({
      where: { id },
      data: { localiteId },
      include: INCLUDE_DOSSIER,
    });
    return versDossierCrm(maj, this.optsFormat(acteur));
  }

  // Archive un lead (maquette CRM) : la Suppression de « Dossiers et leads »
  // (matrice, 31/10/2026), vérifiée par la route. Seul un lead en « Nouveau projet » s'archive (aucune
  // offre partie) ; jamais supprimé, il reste consultable et son code réservé
  // (la ligne demeure, cf. resoudreCode). Figé tant qu'il est archivé ; les
  // mêmes titulaires peuvent le désarchiver (décision du 29/10/2026).
  async archiver(societeId: string, acteur: Acteur, id: string) {
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      select: { statut: true, archiveLe: true },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    exigerNonArchive(dossier);
    if (dossier.statut !== 'nouveau_projet') {
      throw new ConflictException('Seul un lead en « Nouveau projet » s’archive.');
    }
    // Garde en base : deux archivages simultanés n'en enregistrent qu'un.
    const { count } = await this.prisma.dossierCrm.updateMany({
      where: { id, statut: 'nouveau_projet', archiveLe: null },
      data: { archiveLe: new Date(), archiveParId: acteur.userId },
    });
    if (count === 0) throw new ConflictException('Ce lead vient de changer : recharge la fiche.');
    const maj = await this.prisma.dossierCrm.findUniqueOrThrow({
      where: { id },
      include: INCLUDE_DOSSIER,
    });
    return versDossierCrm(maj, this.optsFormat(acteur));
  }

  // Désarchive un lead (décision du 29/10/2026) : même droit que
  // l'archivage ; il revient en « Nouveau projet », dans tous les calculs.
  // L'archivage effacé reste dans l'historique du dossier (transition).
  async desarchiver(societeId: string, acteur: Acteur, id: string) {
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      select: { archiveLe: true, archivePar: { select: { prenom: true, nom: true } } },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    if (!dossier.archiveLe) throw new ConflictException('Ce lead n’est pas archivé.');
    const archivage = `archivé le ${formatDate(toIsoDay(dossier.archiveLe))}${
      dossier.archivePar ? ` par ${dossier.archivePar.prenom} ${dossier.archivePar.nom}` : ''
    }`;
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.dossierCrm.updateMany({
        where: { id, archiveLe: { not: null } },
        data: { archiveLe: null, archiveParId: null },
      });
      if (count === 0) throw new ConflictException('Ce lead vient de changer : recharge la fiche.');
      await tx.dossierCrmTransition.create({
        data: {
          dossierId: id,
          de: 'nouveau_projet',
          vers: 'nouveau_projet',
          parId: acteur.userId,
          commentaire: `Lead désarchivé (${archivage})`,
        },
      });
    });
    const maj = await this.prisma.dossierCrm.findUniqueOrThrow({ where: { id }, include: INCLUDE_DOSSIER });
    return versDossierCrm(maj, this.optsFormat(acteur));
  }

  // Complète la fiche d'un lead (« Caractéristiques du projet »), champ par
  // champ, tant qu'elle n'est pas verrouillée (« Nouveau projet »). Les
  // planches et la catégorie fixent le tarif CO : pas de changement sous une
  // offre en préparation (le brouillon se supprime d'abord).
  // Fiche d'un dossier : libre en « Nouveau projet » (Écriture des dossiers,
  // vérifiée par la route) ; figée ensuite, sauf pour l'Écriture de
  // « Modifier une fiche figée » (09/11/2026, crm/fiche-figee.ts) — sans les
  // champs du prix, tracé dans l'historique, notifié aux personnes concernées
  // et répercuté sur le projet d'exécution (programme).
  async modifierFiche(societeId: string, acteur: Acteur, id: string, dto: ModifierFicheDto) {
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      select: {
        statut: true,
        archiveLe: true,
        nbPlanches: true,
        categorie: true,
        surfaceTerrain: true,
        standing: true,
        gamme: true,
        ficheProgramme: true,
        projet: { select: { id: true } },
      },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    exigerNonArchive(dossier);
    const figee = !ficheModifiable(dossier.statut);
    if (figee && !aLaPermission(acteur.permissions, ETAPE.crmFicheFigee, 'ecriture')) {
      throw new ConflictException('Fiche verrouillée depuis la soumission de l’offre.');
    }
    // Fiche Programme : programme (résumé) déduit ; planches déduites dès
    // qu'elles se calculent, saisies sinon.
    let fiche: FicheProgramme | undefined;
    try {
      fiche = dto.ficheProgramme ? normaliserFiche(dto.ficheProgramme) : undefined;
    } catch (e) {
      if (e instanceof ErreurFicheProgramme) throw new BadRequestException(e.message);
      throw e;
    }
    // Fiche figée : les planches ne se réécrivent jamais (prix de l'offre).
    // Une fiche Programme qui changerait leur calcul est refusée — on compare
    // le calcul avant / après, pas la valeur stockée (un ancien dossier a pu
    // être saisi à la main).
    let planches = (fiche && planchesCalculees(fiche)) ?? dto.nbPlanches;
    if (figee) {
      const ficheAvant = ficheStockee(dossier.ficheProgramme);
      // La forme bâtie désigne l'ouvrage sur les factures et avoirs déjà
      // émis (relue à l'impression) : figée comme le prix — vérifiée d'abord,
      // changer de forme rend aussi la fiche incomplète.
      if (fiche && fiche.forme !== (ficheAvant?.forme ?? null)) {
        throw new ConflictException(messagePrixFige(['Forme bâtie']));
      }
      // La soumission a exigé un programme : une fiche figée reste complète
      // (avant le calcul des planches : sinon « Nombre de planches » trompe).
      if (fiche && !resume(fiche)) {
        // Type et usage (09/11/2026) : nommés, une fiche migrée attend son usage.
        const manque = [!fiche.typeProjet && 'le type de projet', !fiche.usage && 'l’usage'].filter(Boolean);
        throw new BadRequestException(
          `Fiche Programme incomplète${manque.length ? ` : choisis ${manque.join(' et ')}` : ''} — une fiche figée doit rester complète (le programme de l’offre en dépend).`,
        );
      }
      const avant = ficheAvant ? planchesCalculees(ficheAvant) : null;
      const apres = fiche ? planchesCalculees(fiche) : avant;
      const prix = champsPrixModifies(dossier, {
        categorie: dto.categorie,
        surfaceTerrain: dto.surfaceTerrain,
        nbPlanches: dto.nbPlanches,
      });
      // Sans fiche avant (ancien dossier), la référence est la valeur stockée.
      const calculChange = avant !== null ? apres !== avant : apres !== null && apres !== dossier.nbPlanches;
      if (calculChange && !prix.includes('Nombre de planches')) prix.push('Nombre de planches');
      if (prix.length) throw new ConflictException(messagePrixFige(prix));
      planches = undefined;
    }
    const tarifChange =
      (planches !== undefined && planches !== dossier.nbPlanches) ||
      (dto.categorie !== undefined && dto.categorie !== dossier.categorie);
    if (tarifChange) {
      const brouillon = await this.prisma.devis.count({
        where: { dossierCrmId: id, statut: 'brouillon' },
      });
      if (brouillon > 0) {
        throw new ConflictException(
          'Une offre est en préparation : son tarif dépend des planches et de la catégorie. Supprime le brouillon avant de les changer.',
        );
      }
    }
    // Fiche figée : ce qui change vraiment (rien → ni trace ni notification).
    const changes = figee
      ? champsLibresModifies(dossier, { standing: dto.standing, gamme: dto.gamme, ficheProgramme: fiche })
      : [];

    const maj = await this.prisma.$transaction(async (tx) => {
      // Dans la transaction : une valeur archivée au même instant ne passe pas.
      await this.listes.verifier(tx, societeId, 'standing', dto.standing, dossier.standing);
      await this.listes.verifier(tx, societeId, 'gamme', dto.gamme, dossier.gamme);
      const ecrit = await tx.dossierCrm.update({
        where: { id },
        data: {
          categorie: dto.categorie,
          surfaceTerrain: dto.surfaceTerrain,
          nbPlanches: planches,
          standing: dto.standing,
          gamme: dto.gamme,
          ...(fiche && { ficheProgramme: fiche as unknown as Prisma.InputJsonValue, programme: resume(fiche) }),
        },
        include: INCLUDE_DOSSIER,
      });
      if (changes.length) {
        await this.tracerFicheFigee(tx, id, dossier.statut, acteur.userId, changes);
        // Projet d'exécution ouvert (Onboard) : il garde le même programme.
        if (fiche && dossier.projet) {
          await tx.projet.update({ where: { id: dossier.projet.id }, data: { programme: ecrit.programme } });
        }
      }
      return ecrit;
    });
    if (changes.length) {
      await this.notifications.notifierDossierCrm({
        societeId,
        dossierId: id,
        evenement: 'dossier_modifie',
        parId: acteur.userId,
      });
    }
    return versDossierCrm(maj, this.optsFormat(acteur));
  }

  // Ligne d'historique d'une fiche figée modifiée (même statut avant et
  // après, comme la fiche apporteur) ; des enregistrements rapprochés du
  // même auteur complètent la dernière ligne au lieu d'en empiler.
  private async tracerFicheFigee(
    tx: Prisma.TransactionClient,
    dossierId: string,
    statut: StatutCrm,
    auteurId: string,
    champs: string[],
  ): Promise<void> {
    const derniere = await tx.dossierCrmTransition.findFirst({
      where: { dossierId },
      orderBy: { creeLe: 'desc' },
      select: { id: true, parId: true, commentaire: true, creeLe: true },
    });
    if (derniere && traceARegrouper(derniere, auteurId, new Date())) {
      await tx.dossierCrmTransition.update({
        where: { id: derniere.id },
        data: { commentaire: fusionnerTrace(derniere.commentaire ?? '', champs) },
      });
      return;
    }
    await tx.dossierCrmTransition.create({
      data: { dossierId, de: statut, vers: statut, parId: auteurId, commentaire: commentaireTrace(champs) },
    });
  }

  // Fait avancer un dossier dans le cycle commercial (cf. crm/cycle.ts) :
  // droit de l'acteur sur le module de l'action, statut de départ autorisé,
  // texte obligatoire le cas échéant — puis écriture + ligne de journal dans
  // la même transaction. Le passage à « onboard » est la transaction pivot :
  // il crée le projet d'exécution et sa coquille avant-projet (une seule fois).
  async agir(societeId: string, acteur: Acteur, id: string, action: ActionCrm, commentaireSaisi: string | undefined) {
    const regle = REGLES_ACTIONS[action];
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      include: { projet: { select: { id: true } } },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    exigerNonArchive(dossier);

    if (!aLaPermission(acteur.permissions, regle.module, regle.level)) {
      throw new ForbiddenException(
        `Action « ${action} » : il faut le droit ${RIGHT_LABELS[regle.level]} sur « ${regle.module} ».`,
      );
    }
    // Validation de l'offre : au-delà du seuil de contresignature, le CEO seul
    // (ou son délégataire) ; en deçà, pas le CEO.
    if (regle.module === 'finances_devis' && regle.level === 'validation') {
      await this.seuilCeo.verifierOffreDossier(acteur, societeId, id);
    }
    if (!regle.from.includes(dossier.statut)) {
      throw new ConflictException(`Action « ${action} » impossible depuis le statut « ${dossier.statut} ».`);
    }
    // La fiche se verrouille à la soumission : incomplète, elle le resterait.
    const incomplete = action === 'soumettre' && motifFicheIncomplete(dossier, 'avant de la soumettre au CFO');
    if (incomplete) throw new ConflictException(incomplete);
    // L'Onboard n'est pas un clic : c'est l'acceptation de l'offre par le
    // client qui le déclenche (DevisService, décision du 29/10/2026).
    if (action === 'onboarder') {
      throw new ConflictException('L’Onboard se fait à l’acceptation de l’offre par le client.');
    }
    const commentaire = commentaireSaisi?.trim() || null;
    if (regle.commentRequired && !commentaire) {
      throw new BadRequestException(
        action === 'perdre'
          ? 'Le motif est obligatoire pour déclarer un dossier perdu.'
          : 'Un commentaire est obligatoire pour renvoyer le dossier.',
      );
    }
    await this.verifierOffre(id, action);

    // Bascule du statut + ligne de journal, dans la transaction fournie.
    // Garde de concurrence : ne bascule que si le statut n'a pas changé
    // depuis la lecture (deux personnes qui agissent en même temps).
    const basculer = async (tx: Prisma.TransactionClient) => {
      const { count } = await tx.dossierCrm.updateMany({
        where: { id, statut: dossier.statut },
        data: { statut: regle.to },
      });
      if (count === 0) {
        throw new ConflictException('Le dossier vient de changer de statut — recharge la page.');
      }
      await tx.dossierCrmTransition.create({
        data: { dossierId: id, de: dossier.statut, vers: regle.to, parId: acteur.userId, commentaire },
      });
    };
    const opts = this.optsFormat(acteur);

    // Valider = ENVOYER l'offre (numéro, lien public, validité 7 j) : la
    // bascule du dossier se fait dans la transaction de numérotation du devis.
    if (action === 'valider') {
      const emise = await this.devis.emettreOffre(societeId, id, basculer);
      const d = await this.prisma.dossierCrm.findUniqueOrThrow({
        where: { id },
        include: INCLUDE_DOSSIER,
      });
      await this.notifications.notifierDossierCrm({
        societeId,
        dossierId: id,
        evenement: 'offre_envoyee',
        parId: acteur.userId,
      });
      return {
        projet: versDossierCrm(d, opts),
        projetCree: null,
        offreEmise: {
          reference: emise.reference,
          lienPublic: emise.lienPublic,
          emailEnvoye: emise.emailEnvoye,
        },
        facturesPreparees: 0,
      };
    }

    const dossierMaj = await this.prisma.$transaction(async (tx) => {
      await basculer(tx);
      // Soumise à la DAF : l'offre fige ses parts F1 / F2 / F3 (Réglages).
      if (action === 'soumettre') await this.facturation.figerPartsOffres(tx, societeId, id);
      return tx.dossierCrm.findUniqueOrThrow({ where: { id }, include: INCLUDE_DOSSIER });
    });
    const evenement = EVENEMENT_PAR_ACTION[action];
    if (evenement) {
      await this.notifications.notifierDossierCrm({
        societeId,
        dossierId: id,
        evenement,
        parId: acteur.userId,
        commentaire,
      });
    }
    // Offre au-delà du seuil de contresignature : la validation revient au
    // CEO — il est prévenu en plus de la CFO (14/10/2026).
    if (action === 'soumettre') {
      const montant = await this.seuilCeo.offreAuDelaDuSeuil(societeId, id);
      if (montant !== null) {
        await this.notifications.envoyer({
          societeId,
          type: 'dossier_soumis',
          titre: `${dossierMaj.code} · ${dossierMaj.programme} — offre de ${formatAmount(montant)} TTC à contresigner (au-delà du seuil)`,
          // Le délégataire du CEO en fonction aussi (revue CEO).
          destinataireIds: await avecDelegataire(
            this.prisma,
            societeId,
            await this.notifications.titulairesRole(societeId, ROLE_CEO),
            acteur.userId,
          ),
          parId: acteur.userId,
          dossierCrmId: id,
        });
      }
    }

    return {
      projet: versDossierCrm(dossierMaj, opts),
      projetCree: null,
      offreEmise: null,
      facturesPreparees: 0,
    };
  }

  // Onboard d'un dossier dont l'offre acceptée attend encore (dossier antérieur
  // au 29/10/2026, quand la signature du contrat déclenchait l'Onboard) —
  // déblocage de l'Administrateur HUB. Bascule + `dansTransaction` + projet,
  // TOUT OU RIEN, puis les mêmes notifications qu'une acceptation.
  async onboarderOffreAcceptee(
    societeId: string,
    dossierId: string,
    parId: string | null,
    commentaire: string,
    dansTransaction: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const onboard = await this.prisma.$transaction(async (tx) => {
      const r = await this.onboarding.onboard(tx, societeId, dossierId, parId, commentaire);
      await dansTransaction(tx);
      return r;
    });
    await this.onboarding.openIfDue(societeId, onboard.projet.id);
    await this.notifications.notifierDossierCrm({
      societeId,
      dossierId,
      evenement: 'offre_acceptee',
      parId,
      projetId: onboard.projet.id,
      facturesPreparees: onboard.facturesPreparees,
    });
    return onboard;
  }

  // Conditions posées par l'offre du dossier (étape F).
  private async verifierOffre(dossierId: string, action: ActionCrm): Promise<void> {
    if (action === 'soumettre') {
      // Le brouillon tolère des lignes pas encore chiffrées (maquette
      // Finances) ; le CFO ne reçoit qu'une offre entièrement chiffrée.
      const offre = await this.prisma.devis.findFirst({
        where: { dossierCrmId: dossierId, statut: 'brouillon' },
        select: {
          lignes: {
            select: {
              quantite: true,
              prixUnitaire: true,
              produitService: { select: { code: true, famille: true, prixModifiable: true } },
            },
          },
        },
      });
      const lignes = offre?.lignes ?? [];
      // CO0 / SU0 (09/11/2026) : leur prix se saisit sur l'offre — jamais à 0 chez le CFO.
      const sansTarif = lignes.find(
        (l) =>
          l.produitService?.prixModifiable &&
          ['CO', 'SU'].includes(l.produitService.famille ?? '') &&
          l.prixUnitaire.toNumber() <= 0,
      );
      if (sansTarif) {
        throw new ConflictException(
          `Offre : saisis le prix de ${sansTarif.produitService!.code ?? 'la prestation'} avant de la soumettre au CFO.`,
        );
      }
      if (!lignes.some((l) => l.quantite.toNumber() > 0 && l.prixUnitaire.toNumber() > 0)) {
        throw new ConflictException('Ajoute au moins une prestation chiffrée à l’offre avant de la soumettre au CFO.');
      }
      if (lignes.some((l) => l.quantite.toNumber() <= 0)) {
        throw new ConflictException(
          'Offre : une ligne n’est pas chiffrée (quantité, surface ou planches manquantes) — complète-la ou retire-la avant de la soumettre au CFO.',
        );
      }
    }
    if (action === 'refaire') {
      const offres = await this.prisma.devis.findMany({
        where: { dossierCrmId: dossierId, statut: { in: ['envoye', 'accepte'] } },
        select: { id: true, statut: true, dateValidite: true },
      });
      const aujourdhui = todayIso();
      const enAttente = offres.find((o) => statutDevisEffectif(o, aujourdhui) === 'envoye');
      // Une offre acceptée a fait passer le dossier en Onboard ; si elle attend
      // encore (dossier antérieur au 29/10/2026), c'est un déblocage.
      if (offres.some((o) => o.statut === 'accepte')) {
        throw new ConflictException(
          'L’offre a été acceptée : le dossier passe en Onboard, il ne repart pas pour une nouvelle offre.',
        );
      }
      if (enAttente) {
        throw new ConflictException(
          `L’offre en cours attend encore la réponse du client (valable jusqu’au ${enAttente.dateValidite}) — attends son expiration, ou déclare le dossier perdu.`,
        );
      }
    }
  }

  // Journal du cycle, du plus ancien au plus récent.
  async historique(societeId: string, id: string) {
    const dossier = await this.prisma.dossierCrm.findFirst({
      where: { id, societeId },
      select: { id: true },
    });
    if (!dossier) throw new NotFoundException('Dossier introuvable');
    const lignes = await this.prisma.dossierCrmTransition.findMany({
      where: { dossierId: id },
      include: { par: PERSONNE },
      orderBy: { creeLe: 'asc' },
    });
    return lignes.map((t) => ({
      id: t.id,
      de: t.de,
      vers: t.vers,
      par: t.par ? { id: t.par.id, nom: `${t.par.prenom} ${t.par.nom}` } : null,
      commentaire: t.commentaire,
      le: t.creeLe,
    }));
  }

  private optsFormat(acteur: Acteur) {
    return {
      // Montant de l'offre = donnée devis : absente pour qui n'a pas
      // finances_devis en lecture (le COO voit le cycle, pas le chiffrage).
      voitOffre: aLaPermission(acteur.permissions, 'finances_devis', 'lecture'),
      // Lecture des étapes « Fiche apporteur » et « Propriétaire du dossier ».
      voitApporteur: aLaPermission(acteur.permissions, ETAPE.crmApporteur, 'lecture'),
      voitProprietaire: aLaPermission(acteur.permissions, ETAPE.crmProprietaire, 'lecture'),
    };
  }

  private titulairesProprietaire(tx: Prisma.TransactionClient, societeId: string) {
    return tx.utilisateur.findMany({
      where: {
        actif: true,
        roles: {
          some: {
            societeId,
            role: { societeId, nom: ROLE_PROPRIETAIRE_DOSSIER, supprimeLe: null },
          },
        },
      },
      select: { id: true, prenom: true, nom: true },
      orderBy: [{ prenom: 'asc' }, { nom: 'asc' }],
    });
  }

  // Propriétaire à enregistrer. Choisi explicitement → doit être titulaire du
  // rôle. Sinon : un seul titulaire → lui ; aucun ou plusieurs → null (« à
  // assigner », jamais bloquant : la modale ne propose plus de choix, la
  // fiche se réassigne ensuite).
  private async resoudreProprietaire(
    tx: Prisma.TransactionClient,
    societeId: string,
    choisi: string | undefined,
  ): Promise<string | null> {
    const titulaires = await this.titulairesProprietaire(tx, societeId);
    if (choisi) {
      if (!titulaires.some((u) => u.id === choisi)) {
        throw new BadRequestException(`Le propriétaire doit être titulaire du rôle ${ROLE_PROPRIETAIRE_DOSSIER}.`);
      }
      return choisi;
    }
    return titulaires.length === 1 ? titulaires[0].id : null;
  }

  // Client du dossier : existant (sa fiche ne change pas) ou créé au passage.
  private async resoudreClient(
    tx: Prisma.TransactionClient,
    societeId: string,
    ref: CreerDossierDto['client'],
  ): Promise<Client> {
    if (ref.nouveau) {
      // Référence CL-NNNN : rang suivant de la société (collision concurrente →
      // contrainte unique, la création échoue plutôt que de doublonner).
      const dernier = await tx.client.aggregate({ where: { societeId }, _max: { numero: true } });
      return tx.client.create({ data: { societeId, numero: (dernier._max.numero ?? 0) + 1, ...ref.nouveau } });
    }
    const client = await tx.client.findFirst({ where: { id: ref.id, societeId } });
    if (!client) throw new NotFoundException('Client introuvable');
    return client;
  }

  // Code du dossier, toujours généré (jamais saisi) selon la nomenclature
  // Format du profil CRM (Grey Concrete : CLIENT_LOC.AA), suffixe -2/-3… en cas de doublon dans la
  // société.
  private async resoudreCode(
    tx: Prisma.TransactionClient,
    societeId: string,
    client: { nom: string; type: string; sigle: string | null },
    codeLocalite: string,
  ): Promise<string> {
    const base = DEFAULT_CRM_PROFILE.dossierCode(client, codeLocalite);
    if (!base) {
      throw new BadRequestException('Impossible de générer le code : nom du client manquant.');
    }
    const pris = new Set(
      (
        await tx.dossierCrm.findMany({
          where: { societeId },
          select: { code: true },
        })
      ).map((d) => d.code),
    );
    return codeWithVariant(base, pris);
  }
}

// Un lead archivé est figé : plus aucune action, réassignation ni rattachement.
function exigerNonArchive(dossier: { archiveLe: Date | null }) {
  if (dossier.archiveLe) {
    throw new ConflictException('Lead archivé : consultable seulement.');
  }
}

// Colonnes de la fiche apporteur. « Aucun » = affaire directe : tout à null
// (comme un dossier antérieur à la fiche). Un apporteur interne n'est plus
// saisi : apporteurUtilisateurId repasse à null à toute modification.
function champsApporteur(a: ApporteurDto) {
  const externe = a.type === 'externe';
  return {
    apporteurType: externe ? ('externe' as const) : null,
    apporteurUtilisateurId: null,
    apporteurNom: externe ? a.nom!.trim() : null,
    apporteurStructure: externe ? a.structure?.trim() || null : null,
    apporteurTelephone: externe ? a.telephone?.trim() || null : null,
    apporteurEmail: externe ? a.email?.trim() || null : null,
    commissionApporteur: externe ? a.commission! : null,
  };
}

// Libellé de l'historique : « affaire directe » ou « Aïssatou Ba (Notaire) ».
function resumeApporteur(a: ApporteurDto): string {
  if (a.type !== 'externe') return 'affaire directe';
  const structure = a.structure?.trim();
  return structure ? `${a.nom!.trim()} (${structure})` : a.nom!.trim();
}

// Fiche Programme stockée, relue telle quelle ; une ancienne fiche mal formée
// vaut « pas de fiche » plutôt qu'une erreur 500.
function ficheStockee(brute: unknown): FicheProgramme | null {
  if (!brute) return null;
  try {
    return normaliserFiche(brute as Parameters<typeof normaliserFiche>[0]);
  } catch {
    return null;
  }
}

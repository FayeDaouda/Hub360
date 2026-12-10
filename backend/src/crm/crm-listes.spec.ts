import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OnboardingService } from './onboarding.service';
import { PrismaService } from '../prisma/prisma.service';
import { DevisService } from '../devis/devis.service';
import { FacturationService } from '../projets/facturation/facturation.service';
import { SeuilCeoService } from '../finances/seuil-ceo.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CrmService } from './crm.service';
import { ListesCrmService } from './listes-crm.service';

// Listes du dossier CRM réglables par société (lot 1a du CRM modulaire,
// 10/12/2026), vues depuis le CRM : la création et la fiche n'enregistrent
// qu'une valeur active de la liste de la société ; une valeur archivée se
// garde sur le dossier qui la porte. Le vrai ListesCrmService tourne ici sur
// une table simulée : ce qui est testé, c'est ce que le CRM accepte ou refuse.

type Ligne = { societeId: string; liste: 'standing' | 'gamme'; cle: string; archiveeLe: Date | null };

const ARCHIVEE = new Date('2026-12-01T00:00:00Z');
// Listes de S1 (la société de l'acteur) et de S2 (une autre société).
const LIGNES: Ligne[] = [
  { societeId: 'S1', liste: 'standing', cle: 'economique', archiveeLe: null },
  { societeId: 'S1', liste: 'standing', cle: 'moyen', archiveeLe: null },
  { societeId: 'S1', liste: 'standing', cle: 'luxe', archiveeLe: ARCHIVEE },
  { societeId: 'S1', liste: 'gamme', cle: 'economique', archiveeLe: null },
  { societeId: 'S1', liste: 'gamme', cle: 'moyen', archiveeLe: null },
  { societeId: 'S1', liste: 'gamme', cle: 'ancienne', archiveeLe: ARCHIVEE },
  { societeId: 'S2', liste: 'standing', cle: 'prestige', archiveeLe: null },
];

// Table valeurs_liste_crm simulée (clé unique société + liste + clé).
function tableListes() {
  return {
    findUnique: jest.fn(
      ({ where }: { where: { societeId_liste_cle: { societeId: string; liste: string; cle: string } } }) => {
        const { societeId, liste, cle } = where.societeId_liste_cle;
        const v = LIGNES.find((l) => l.societeId === societeId && l.liste === liste && l.cle === cle);
        return Promise.resolve(v ? { archiveeLe: v.archiveeLe } : null);
      },
    ),
  };
}

// Toute lecture hors du client passé en argument ferait échouer le test.
const PRISMA_INTERDIT = {} as PrismaService;

function nouveauService(prisma: unknown, listes: ListesCrmService, notifications: object = {}) {
  return new CrmService(
    prisma as PrismaService,
    {} as DevisService,
    {} as FacturationService,
    notifications as NotificationsService,
    {} as SeuilCeoService,
    {} as OnboardingService,
    listes,
  );
}

const cio = { userId: 'U-CIO', role: 'CIO (transverse)', permissions: { 'crm.dossiers': 'LE' } };

describe('CrmService.creer · listes de la société', () => {
  const DTO = {
    nature: 'mandat_client',
    localiteId: 'L1',
    client: { id: 'C1' },
    apporteur: { type: 'aucun' },
  };
  const CLIENT = { id: 'C1', nom: 'Awa Sow', type: 'particulier', sigle: null };
  // Relecture du dossier après écriture : la forme minimale que versDossierCrm lit.
  const relu = ({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({
      id: 'D1',
      code: 'AS_ALM.26',
      statut: 'nouveau_projet',
      programme: '',
      commissionApporteur: null,
      ...data,
      client: CLIENT,
      localite: null,
      creePar: null,
      apporteurUtilisateur: null,
      proprietaire: null,
      archivePar: null,
      offres: [],
    });

  function svcCreation(listes?: ListesCrmService) {
    const tx = {
      client: {
        findFirst: jest.fn().mockResolvedValue(CLIENT),
        aggregate: jest.fn().mockResolvedValue({ _max: { numero: 8 } }),
        create: jest.fn(({ data }) => Promise.resolve({ id: 'C-neuf', sigle: null, ...data })),
      },
      localite: { findUnique: jest.fn().mockResolvedValue({ id: 'L1', code: 'ALM', nom: 'Almadies' }) },
      utilisateur: { findMany: jest.fn().mockResolvedValue([]) },
      dossierCrm: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn(relu) },
      valeurListeCrm: tableListes(),
    };
    const $transaction = jest.fn((f: (t: typeof tx) => unknown) => f(tx));
    const notifications = { notifierDossierCrm: jest.fn().mockResolvedValue(undefined) };
    // Hors transaction : pas de table des listes (la vérification doit passer par tx).
    const s = nouveauService({ $transaction }, listes ?? new ListesCrmService(PRISMA_INTERDIT), notifications);
    return { s, tx, $transaction, notifications };
  }

  it('standing et gamme actifs de la liste → leurs clés enregistrées sur le dossier', async () => {
    const { s, tx } = svcCreation();
    const projet = await s.creer('S1', cio, { ...DTO, standing: 'moyen', gamme: 'economique' } as never);
    expect(tx.dossierCrm.create.mock.calls[0][0].data).toMatchObject({ standing: 'moyen', gamme: 'economique' });
    expect(projet).toMatchObject({ standing: 'moyen', gamme: 'economique' });
  });

  it('lead sans standing ni gamme → aucune vérification, champs à null', async () => {
    const { s, tx } = svcCreation();
    await s.creer('S1', cio, DTO as never);
    expect(tx.valeurListeCrm.findUnique).not.toHaveBeenCalled();
    expect(tx.dossierCrm.create.mock.calls[0][0].data).toMatchObject({ standing: null, gamme: null });
  });

  it('standing inconnu de la société → 400, aucun dossier créé ni notifié', async () => {
    const { s, tx, notifications } = svcCreation();
    const appel = s.creer('S1', cio, { ...DTO, standing: 'premium' } as never);
    await expect(appel).rejects.toBeInstanceOf(BadRequestException);
    await expect(appel).rejects.toThrow('Valeur de standing inconnue ou archivée : « premium ».');
    expect(tx.dossierCrm.create).not.toHaveBeenCalled();
    expect(notifications.notifierDossierCrm).not.toHaveBeenCalled();
  });

  it('standing archivé → 400, il ne se choisit plus à la création', async () => {
    const { s, tx, notifications } = svcCreation();
    await expect(s.creer('S1', cio, { ...DTO, standing: 'luxe' } as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.dossierCrm.create).not.toHaveBeenCalled();
    expect(notifications.notifierDossierCrm).not.toHaveBeenCalled();
  });

  it('gamme archivée (standing valide) → 400, aucun dossier créé', async () => {
    const { s, tx } = svcCreation();
    await expect(s.creer('S1', cio, { ...DTO, standing: 'moyen', gamme: 'ancienne' } as never)).rejects.toThrow(
      'Valeur de gamme inconnue ou archivée : « ancienne ».',
    );
    expect(tx.dossierCrm.create).not.toHaveBeenCalled();
  });

  it('une clé d’une autre liste est refusée : chaque liste est vérifiée à part', async () => {
    // « luxe » n'existe qu'en standing : en gamme, il est inconnu.
    const { s, tx } = svcCreation();
    await expect(s.creer('S1', cio, { ...DTO, gamme: 'luxe' } as never)).rejects.toThrow(
      'Valeur de gamme inconnue ou archivée : « luxe ».',
    );
    expect(tx.dossierCrm.create).not.toHaveBeenCalled();
  });

  it('valeur d’une autre société → 400 (seule la liste de la société du créateur compte)', async () => {
    const { s, tx } = svcCreation();
    await expect(s.creer('S1', cio, { ...DTO, standing: 'prestige' } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.valeurListeCrm.findUnique.mock.calls[0][0].where.societeId_liste_cle).toEqual({
      societeId: 'S1',
      liste: 'standing',
      cle: 'prestige',
    });
    expect(tx.dossierCrm.create).not.toHaveBeenCalled();
  });

  it('refus avec un nouveau client : levé DANS la transaction, qui annule le client créé', async () => {
    const { s, tx, $transaction } = svcCreation();
    const appel = s.creer('S1', cio, {
      ...DTO,
      client: { nouveau: { nom: 'Teranga Capital', type: 'entreprise' } },
      standing: 'premium',
    } as never);
    await expect(appel).rejects.toBeInstanceOf(BadRequestException);
    // Le client a été écrit sur le client de transaction, et c'est la
    // transaction elle-même qui échoue : PostgreSQL l'annule avec elle.
    expect(tx.client.create).toHaveBeenCalledTimes(1);
    await expect($transaction.mock.results[0].value).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.dossierCrm.create).not.toHaveBeenCalled();
  });

  it('service des listes qui refuse → rien de créé ; vérifié sur tx, sans valeur actuelle', async () => {
    const refus = new BadRequestException('Valeur de standing inconnue ou archivée : « x ».');
    const verifier = jest.fn().mockRejectedValue(refus);
    const { s, tx, notifications } = svcCreation({ verifier } as unknown as ListesCrmService);
    await expect(s.creer('S1', cio, { ...DTO, standing: 'x', gamme: 'moyen' } as never)).rejects.toBe(refus);
    // À la création, aucune valeur « actuelle » à garder : 4 arguments seulement.
    expect(verifier).toHaveBeenCalledWith(tx, 'S1', 'standing', 'x');
    expect(tx.dossierCrm.create).not.toHaveBeenCalled();
    expect(notifications.notifierDossierCrm).not.toHaveBeenCalled();
  });
});

describe('CrmService.modifierFiche · listes de la société', () => {
  type Dossier = {
    statut: string;
    archiveLe: Date | null;
    nbPlanches: number;
    categorie: string | null;
    surfaceTerrain: number;
    standing: string | null;
    gamme: string | null;
    ficheProgramme: unknown;
    projet: { id: string } | null;
  };
  const LEAD: Dossier = {
    statut: 'nouveau_projet',
    archiveLe: null,
    nbPlanches: 0,
    categorie: 'conception',
    surfaceTerrain: 400,
    standing: 'luxe', // archivé depuis, toujours porté par le dossier
    gamme: 'moyen',
    ficheProgramme: null,
    projet: null,
  };

  function svcFiche(dossier: Dossier | null = LEAD, listes?: ListesCrmService) {
    // L'écriture interrompt le test : seules les données écrites comptent ici.
    const update = jest.fn().mockRejectedValue(new Error('arrêt du test après l’écriture'));
    const prisma: Record<string, unknown> = {
      dossierCrm: { findFirst: jest.fn().mockResolvedValue(dossier), update },
      devis: { count: jest.fn().mockResolvedValue(0) },
      valeurListeCrm: tableListes(),
    };
    prisma.$transaction = jest.fn((f: (tx: unknown) => unknown) => f(prisma));
    const s = nouveauService(prisma, listes ?? new ListesCrmService(PRISMA_INTERDIT));
    return { s, prisma: prisma as { valeurListeCrm: ReturnType<typeof tableListes> }, update };
  }
  const ecrit = (update: jest.Mock) => update.mock.calls[0][0].data;

  it('valeur archivée que le dossier porte, renvoyée telle quelle → acceptée et gardée', async () => {
    const { s, update } = svcFiche();
    await s.modifierFiche('S1', cio, 'D1', { standing: 'luxe' }).catch(() => undefined);
    expect(ecrit(update)).toMatchObject({ standing: 'luxe' });
  });

  it('passer d’une valeur archivée à une valeur active → accepté', async () => {
    const { s, update } = svcFiche();
    await s.modifierFiche('S1', cio, 'D1', { standing: 'moyen' }).catch(() => undefined);
    expect(ecrit(update)).toMatchObject({ standing: 'moyen' });
  });

  it('valeur archivée que le dossier ne porte pas → 400, rien écrit', async () => {
    const { s, update } = svcFiche();
    await expect(s.modifierFiche('S1', cio, 'D1', { gamme: 'ancienne' })).rejects.toThrow(
      'Valeur de gamme inconnue ou archivée : « ancienne ».',
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('une fois quittée, la valeur archivée ne revient plus', async () => {
    const { s, update } = svcFiche({ ...LEAD, standing: 'moyen' });
    await expect(s.modifierFiche('S1', cio, 'D1', { standing: 'luxe' })).rejects.toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
  });

  it('valeur inconnue (ou d’une autre société) → 400, rien écrit', async () => {
    const { s, update } = svcFiche();
    await expect(s.modifierFiche('S1', cio, 'D1', { standing: 'prestige' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(s.modifierFiche('S1', cio, 'D1', { gamme: 'Moyen' })).rejects.toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
  });

  it('une valeur refusée bloque toute la fiche (les autres champs ne s’écrivent pas non plus)', async () => {
    const { s, update } = svcFiche();
    await expect(
      s.modifierFiche('S1', cio, 'D1', { surfaceTerrain: 500, standing: 'moyen', gamme: 'inconnue' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
  });

  it('dossier sans standing ni gamme : une valeur active se choisit', async () => {
    const { s, update } = svcFiche({ ...LEAD, standing: null, gamme: null });
    await s.modifierFiche('S1', cio, 'D1', { standing: 'economique', gamme: 'economique' }).catch(() => undefined);
    expect(ecrit(update)).toMatchObject({ standing: 'economique', gamme: 'economique' });
  });

  it('champs non envoyés → aucune lecture des listes', async () => {
    const { s, prisma, update } = svcFiche();
    await s.modifierFiche('S1', cio, 'D1', { surfaceTerrain: 500 }).catch(() => undefined);
    expect(prisma.valeurListeCrm.findUnique).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('passe au service des listes la valeur que le dossier porte (`actuelle`), liste par liste', async () => {
    const verifier = jest.fn().mockResolvedValue(undefined);
    const { s, prisma } = svcFiche(LEAD, { verifier } as unknown as ListesCrmService);
    await s.modifierFiche('S1', cio, 'D1', { standing: 'moyen' }).catch(() => undefined);
    expect(verifier).toHaveBeenCalledWith(prisma, 'S1', 'standing', 'moyen', 'luxe');
    expect(verifier).toHaveBeenCalledWith(prisma, 'S1', 'gamme', undefined, 'moyen');
  });

  it('dossier sans valeur : `actuelle` = null (pas de passe-droit)', async () => {
    const verifier = jest.fn().mockResolvedValue(undefined);
    const { s, prisma } = svcFiche({ ...LEAD, standing: null, gamme: null }, {
      verifier,
    } as unknown as ListesCrmService);
    await s.modifierFiche('S1', cio, 'D1', { gamme: 'moyen' }).catch(() => undefined);
    expect(verifier).toHaveBeenCalledWith(prisma, 'S1', 'gamme', 'moyen', null);
  });

  it('dossier d’une autre société → 404 avant toute vérification des listes', async () => {
    const verifier = jest.fn().mockResolvedValue(undefined);
    const { s, update } = svcFiche(null, { verifier } as unknown as ListesCrmService);
    await expect(s.modifierFiche('S1', cio, 'D-AUTRE', { standing: 'moyen' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(verifier).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

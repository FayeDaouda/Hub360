import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ReglagesService } from '../reglages/reglages.service';
import { DemandesService } from './demandes.service';
import { reglesConges } from './regles-conges';
import type { NotificationsService } from '../notifications/notifications.service';

const NOTIFS = {
  envoyer: jest.fn().mockResolvedValue(undefined),
  comptesDe: jest.fn().mockResolvedValue(['UX']),
  titulairesRole: jest.fn().mockResolvedValue(['URH']),
} as unknown as NotificationsService;

const DEMANDE = {
  id: 'D1',
  dossierId: 'DOS1',
  type: 'conge_paye',
  dateDebut: '2026-10-05',
  dateFin: '2026-10-09',
  jours: 5,
  statut: 'attente_n1',
  n1CollaborateurId: 'CHEF',
  n1Role: null,
  justificatifCle: null,
};
const TACHE = {
  id: 'T1',
  libelle: 'Plans APS',
  finLe: '2026-10-06',
  carte: { libelle: 'Livrables' },
  projet: { code: 'PRJ.26' },
};

// Réglages : jours fériés vides ; règles de congés à leur valeur par défaut,
// ou celles du test (versions datées).
function reglagesMock(versions: Parameters<typeof reglesConges>[0] = []) {
  return {
    joursFeries: jest
      .fn()
      .mockImplementation((ids: string[]) => Promise.resolve(new Map(ids.map((i) => [i, new Set<string>()])))),
    reglesConges: jest
      .fn()
      .mockImplementation((ids: string[]) => Promise.resolve(new Map(ids.map((i) => [i, reglesConges(versions)])))),
  } as unknown as ReglagesService;
}

function svc(
  o: {
    demande?: object;
    moiCollab?: string;
    taches?: object[];
    moi?: object | null;
    demandeurRh?: boolean;
    versions?: Parameters<typeof reglesConges>[0];
  } = {},
) {
  const update = jest.fn().mockImplementation(({ data }) => ({ ...DEMANDE, ...o.demande, ...data }));
  const majTache = jest.fn().mockReturnValue('majTache');
  const prisma = {
    delegationCeo: { findFirst: jest.fn().mockResolvedValue(null) }, // aucune délégation du CEO en cours
    demandeAbsence: {
      findUnique: jest.fn().mockResolvedValue({ ...DEMANDE, ...o.demande }),
      update,
      create: jest.fn().mockImplementation(({ data }) => ({ ...DEMANDE, ...data })),
    },
    collaborateur: {
      findFirst: jest
        .fn()
        .mockResolvedValue(o.moiCollab === undefined ? { id: 'CHEF' } : o.moiCollab ? { id: o.moiCollab } : null),
      findMany: jest.fn().mockResolvedValue([
        { id: 'X1', prenom: 'Awa', nom: 'Diop' },
        { id: 'X2', prenom: 'Modou', nom: 'Sy' },
        { id: 'COLLAB', prenom: 'Pape', nom: 'Sy' },
      ]),
    },
    dossierPersonnel: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ societeId: 'S', collaborateur: { id: 'COLLAB', celluleId: 'CEL', societeId: 'S' } }),
      // Entré en 2024, sans période d'essai : aucun délai de pose par défaut.
      findFirst: jest
        .fn()
        .mockResolvedValue(
          o.moi === null
            ? null
            : { id: 'DOS1', societeId: 'S', dateEntree: '2024-01-01', finEssai: null, collaborateur: null, ...o.moi },
        ),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        societeId: 'S',
        prenom: 'Awa',
        nom: 'Diop',
        utilisateurId: 'UA',
        collaborateur: null,
        dateEntree: '2024-01-01',
        finEssai: null,
        ...(o.moi ?? {}),
      }),
      // Demandeur RH ? (validation finale par le CEO) — non par défaut.
      count: jest.fn().mockResolvedValue(o.demandeurRh ? 1 : 0),
      findMany: jest.fn().mockResolvedValue(o.demandeurRh ? [{ id: 'DOS1' }] : []),
    },
    tacheProjet: { findMany: jest.fn().mockResolvedValue(o.taches ?? [TACHE]), update: majTache },
    evenementTacheProjet: { create: jest.fn().mockReturnValue('evt') },
    $transaction: jest
      .fn()
      .mockImplementation((ops: unknown[]) => Promise.resolve(ops.map(() => ({ ...DEMANDE, statut: 'accord_n1' })))),
  } as unknown as PrismaService;
  return {
    s: new DemandesService(prisma, reglagesMock(o.versions), NOTIFS),
    update,
    majTache,
  };
}
const CHEF = { userId: 'U', societeId: 'S', role: 'Salarié' };
const CLE = 'tache:T1';

describe('DemandesService.decider (N+1)', () => {
  it('refuse si l’appelant n’est pas le N+1', async () => {
    await expect(
      svc({ moiCollab: 'AUTRE' }).s.decider(CHEF, 'D1', { decision: 'refuser', motif: 'periode_critique' }),
    ).rejects.toThrow(ForbiddenException);
  });
  it('refus : motif obligatoire, commentaire obligatoire si « autre »', async () => {
    const { s } = svc();
    await expect(s.decider(CHEF, 'D1', { decision: 'refuser' })).rejects.toThrow(BadRequestException);
    await expect(s.decider(CHEF, 'D1', { decision: 'refuser', motif: 'autre' })).rejects.toThrow('Autre');
  });
  it('valider : une tâche due pendant l’absence non confiée bloque', async () => {
    await expect(svc().s.decider(CHEF, 'D1', { decision: 'valider', delegations: [] })).rejects.toThrow(
      'Tâche à confier',
    );
  });
  it('valider : tâche confiée à quelqu’un d’autre → réassignée, accord N+1', async () => {
    const { s, majTache } = svc();
    await s.decider(CHEF, 'D1', { decision: 'valider', delegations: [{ livrable: CLE, collaborateurId: 'X1' }] });
    expect(majTache).toHaveBeenCalledWith({ where: { id: 'T1' }, data: { assigneId: 'X1' } });
  });
  it('accord N+1 : salarié, RH et repreneur de la tâche notifiés', async () => {
    (NOTIFS.envoyer as jest.Mock).mockClear();
    const { s } = svc();
    await s.decider(CHEF, 'D1', { decision: 'valider', delegations: [{ livrable: CLE, collaborateurId: 'X1' }] });
    const types = (NOTIFS.envoyer as jest.Mock).mock.calls.map((c) => c[0].type);
    expect(types).toEqual(['absence_decidee', 'absence_a_decider', 'tache_assignee']);
  });
  it('on ne confie pas un livrable au demandeur lui-même', async () => {
    await expect(
      svc().s.decider(CHEF, 'D1', { decision: 'valider', delegations: [{ livrable: CLE, collaborateurId: 'COLLAB' }] }),
    ).rejects.toThrow(BadRequestException);
  });
  it('sous conditions : tâche non délégable gardée par le salarié, date inchangée', async () => {
    const { s, majTache, update } = svc();
    await s.decider(CHEF, 'D1', { decision: 'sous_conditions', nonDelegables: [CLE] });
    expect(majTache).not.toHaveBeenCalled();
    expect(update.mock.calls[0][0].data.traitementLivrables).toEqual([{ livrable: CLE, action: 'conserve' }]);
  });
  it('autres dates : période valide exigée', async () => {
    await expect(
      svc().s.decider(CHEF, 'D1', { decision: 'autres_dates', dateDebut: '2026-10-10', dateFin: '2026-10-01' }),
    ).rejects.toThrow(BadRequestException);
  });
  it('demande déjà tranchée → 409', async () => {
    await expect(
      svc({ demande: { statut: 'validee' } }).s.decider(CHEF, 'D1', { decision: 'refuser', motif: 'periode_critique' }),
    ).rejects.toThrow(ConflictException);
  });
  it('N+1 « Dir. GC » : accepté pour le rôle Dir. GC, refusé pour un autre rôle', async () => {
    const dir = svc({ demande: { n1CollaborateurId: null, n1Role: 'Dir. GC' } });
    await expect(
      dir.s.decider({ ...CHEF, role: 'COO' }, 'D1', { decision: 'refuser', motif: 'periode_critique' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      dir.s.decider({ ...CHEF, role: 'Dir. GC' }, 'D1', { decision: 'refuser', motif: 'periode_critique' }),
    ).resolves.toBeDefined();
  });
  it("N+1 « Dir. GC » : la Dir. GC d'une autre société du groupe ne décide pas", async () => {
    const dir = svc({ demande: { n1CollaborateurId: null, n1Role: 'Dir. GC' } });
    await expect(
      dir.s.decider({ ...CHEF, societeId: 'AUTRE', role: 'Dir. GC' }, 'D1', {
        decision: 'refuser',
        motif: 'periode_critique',
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('DemandesService.deposerAbsence (N+1 selon le compte)', () => {
  const CONGE = { type: 'conge_paye' as const, dateDebut: '2026-10-05', dateFin: '2026-10-09' };
  const deposer = (role: string, moi?: object | null) =>
    svc({ moi }).s.deposerAbsence({ userId: 'U', societeId: 'S', role }, CONGE);
  it('Salarié : chef de sa cellule, sinon Dir. GC', async () => {
    const membre = { id: 'DOS1', collaborateur: { id: 'C1', cellule: { id: 'CEL', dispatcherId: 'CHEF' } } };
    await expect(deposer('Salarié', membre)).resolves.toMatchObject({ n1CollaborateurId: 'CHEF' });
    const chef = { id: 'DOS1', collaborateur: { id: 'CHEF', cellule: { id: 'CEL', dispatcherId: 'CHEF' } } };
    await expect(deposer('Salarié', chef)).resolves.toMatchObject({ n1Role: 'Dir. GC' });
  });
  it('direction : Dir. GC → CTO ; Salarié → Dir. GC ; rôle sans circuit défini refusé', async () => {
    await expect(deposer('Dir. GC')).resolves.toMatchObject({ n1Role: 'CTO (transverse)' });
    await expect(deposer('Salarié')).resolves.toMatchObject({ n1Role: 'Dir. GC' });
    // RH → CFO (revue RH 20/10/2026) ; un rôle sans circuit reste refusé.
    await expect(deposer('RH')).resolves.toMatchObject({ n1Role: 'CFO' });
    await expect(deposer('Rôle inconnu')).rejects.toThrow(ConflictException);
  });
  it('personne ne décide de sa propre demande ; demande de la RH : validation finale par le CEO', async () => {
    // Le demandeur (compte UA) ne valide ni comme RH ni comme CEO.
    const propre = svc({ demande: { statut: 'accord_n1' } });
    await expect(propre.s.validationRh({ userId: 'UA', societeId: 'S', role: 'RH' }, 'D1', true)).rejects.toThrow(
      ForbiddenException,
    );
    const rh = svc({ demande: { statut: 'accord_n1' }, demandeurRh: true });
    await expect(rh.s.validationRh({ userId: 'URH', societeId: 'S', role: 'RH' }, 'D1', true)).rejects.toThrow(/CEO/);
    await expect(rh.s.validationFinaleCeo({ userId: 'UCEO', societeId: 'S', role: 'CFO' }, 'D1', true)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      rh.s.validationFinaleCeo({ userId: 'UCEO', societeId: 'S', role: 'CEO (transverse)' }, 'D1', true),
    ).resolves.toMatchObject({ statut: 'validee' });
  });
  it('directeurs (COO, CFO, CTO, CIO) → CEO ; le CEO va directement à la RH', async () => {
    for (const role of ['COO', 'CFO', 'CTO (transverse)', 'CIO (transverse)']) {
      await expect(deposer(role)).resolves.toMatchObject({ n1Role: 'CEO (transverse)', statut: 'attente_n1' });
    }
    await expect(deposer('CEO (transverse)')).resolves.toMatchObject({ n1Role: null, statut: 'accord_n1' });
  });
  it('N+1 « CEO » : le CEO décide pour un directeur', async () => {
    const ceo = svc({ demande: { n1CollaborateurId: null, n1Role: 'CEO (transverse)' } });
    await expect(
      ceo.s.decider({ ...CHEF, role: 'CTO (transverse)' }, 'D1', { decision: 'refuser', motif: 'periode_critique' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      ceo.s.decider({ ...CHEF, role: 'CEO (transverse)' }, 'D1', { decision: 'refuser', motif: 'periode_critique' }),
    ).resolves.toBeDefined();
  });
  it('compte sans dossier du personnel → 404', async () => {
    await expect(deposer('collaborateur', null)).rejects.toThrow('Aucun dossier');
  });
  it('jours décomptés et mode figés sur la demande (défaut : ouvrables)', async () => {
    await expect(deposer('Salarié')).resolves.toMatchObject({ jours: 5, decompte: 'ouvrables' });
    // Jours ouvrés depuis le 01/10/2026 : semaine du 05/10 → 5 j, samedi exclu.
    const ouvres = svc({ versions: [{ cle: 'decompte_conges', effetLe: '2026-10-01', valeur: 'ouvres' }] });
    await expect(
      ouvres.s.deposerAbsence(
        { userId: 'U', societeId: 'S', role: 'Salarié' },
        { ...CONGE, dateDebut: '2026-10-05', dateFin: '2026-10-10' },
      ),
    ).resolves.toMatchObject({ jours: 5, decompte: 'ouvres' });
  });
  it('maquette : motif facultatif pour un congé payé, requis sinon', async () => {
    const maladie = { type: 'maladie' as const, dateDebut: '2026-10-05', dateFin: '2026-10-06' };
    await expect(svc().s.deposerAbsence({ userId: 'U', societeId: 'S', role: 'Salarié' }, maladie)).rejects.toThrow(
      'motif est requis',
    );
  });
});

describe('DemandesService.deposerRemboursement', () => {
  it('maquette : facture et ordonnance obligatoires', async () => {
    const corps = {
      categorie: 'consultation' as const,
      beneficiaire: 'moi' as const,
      dateSoins: '2026-09-28',
      montant: 25_000,
    };
    await expect(svc().s.deposerRemboursement({ userId: 'U', societeId: 'S', role: 'Salarié' }, corps)).rejects.toThrow(
      'facture',
    );
  });
});

describe('DemandesService.validationRh', () => {
  it('exige l’accord du N+1', async () => {
    await expect(svc().s.validationRh(CHEF, 'D1', true)).rejects.toThrow(ConflictException);
  });
  it('refus RH : motif obligatoire', async () => {
    await expect(svc({ demande: { statut: 'accord_n1' } }).s.validationRh(CHEF, 'D1', false)).rejects.toThrow(
      BadRequestException,
    );
  });
});

// Listes de demandes d'absence (diagnostic du 10/12/2026) : le justificatif
// (data URI de plusieurs Mo) n'est plus lu par les trois listes ; l'écran
// n'en reçoit que l'existence (« aJustificatif »), lue par une requête qui ne
// renvoie que les identifiants des demandes qui ont un fichier.
describe('DemandesService · listes d’absences sans le justificatif', () => {
  const AVEC_PIECE = {
    ...DEMANDE,
    id: 'D1',
    justificatifNom: 'certificat.pdf',
    fichier: true,
    createdAt: new Date('2026-10-01T08:00:00Z'),
  };
  const SANS_PIECE = {
    ...DEMANDE,
    id: 'D2',
    justificatifNom: null,
    fichier: false,
    createdAt: new Date('2026-10-02T08:00:00Z'),
  };
  // Fichier déposé avec un nom vide (le DTO l'accepte) : il existe quand même.
  const PIECE_SANS_NOM = {
    ...DEMANDE,
    id: 'D3',
    justificatifNom: '',
    fichier: true,
    createdAt: new Date('2026-10-03T08:00:00Z'),
  };
  const SALARIE = { prenom: 'Awa', nom: 'Diop', poste: 'Architecte', matricule: 'GH-0001', id: 'DOS1' };

  // Prisma simulé qui, comme une base qui ignorerait la sélection, renvoie
  // aussi le fichier : la réponse ne doit pourtant jamais l'exposer.
  // Second appel (existence des fichiers) : seulement les identifiants.
  function monter(lignes: { id: string; fichier: boolean }[]) {
    const findMany = jest.fn((args: { where?: { justificatifCle?: unknown } }) =>
      Promise.resolve(
        args.where?.justificatifCle
          ? lignes.filter((l) => l.fichier).map((l) => ({ id: l.id }))
          : lignes.map(({ fichier: _f, ...l }) => ({
              ...l,
              justificatifCle: 'data:application/pdf;base64,AAAA',
              dossier: { ...SALARIE, utilisateurId: 'UA', collaborateur: null },
            })),
      ),
    );
    const prisma = {
      delegationCeo: { findFirst: jest.fn().mockResolvedValue(null) },
      demandeAbsence: { findMany },
      demandeRemboursement: { findMany: jest.fn().mockResolvedValue([]) },
      demandeAttestation: { findMany: jest.fn().mockResolvedValue([]) },
      collaborateur: { findFirst: jest.fn().mockResolvedValue({ id: 'CHEF' }) },
      dossierPersonnel: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'DOS1', societeId: 'S', dateEntree: '2024-01-01', collaborateur: null }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    } as unknown as PrismaService;
    const s = new DemandesService(prisma, reglagesMock(), NOTIFS);
    return { s, findMany };
  }

  // L'argument « select » passé à demandeAbsence.findMany.
  const selection = (findMany: jest.Mock) => findMany.mock.calls[0][0].select as Record<string, unknown>;
  const sansFichier = (l: object[]) => l.every((d) => !('justificatifCle' in d));

  it('mes demandes : Prisma ne lit pas le justificatif, toutes les autres colonnes oui', async () => {
    const { s, findMany } = monter([AVEC_PIECE, SANS_PIECE]);
    await s.mesDemandes(CHEF);
    const select = selection(findMany);
    expect(select).not.toHaveProperty('justificatifCle');
    expect(findMany.mock.calls[0][0]).not.toHaveProperty('include');
    // Ce que l'écran affiche reste lu (dont le nom du justificatif).
    for (const champ of ['id', 'type', 'dateDebut', 'dateFin', 'jours', 'statut', 'justificatifNom', 'createdAt']) {
      expect(select[champ]).toBe(true);
    }
  });

  it('mes demandes : « aJustificatif » suit la présence du fichier (même au nom vide), jamais le fichier exposé', async () => {
    const { s, findMany } = monter([AVEC_PIECE, SANS_PIECE, PIECE_SANS_NOM]);
    const r = await s.mesDemandes(CHEF);
    expect(r.absences.map((d) => [d.id, d.aJustificatif])).toEqual([
      ['D1', true],
      ['D2', false],
      ['D3', true],
    ]);
    expect(sansFichier(r.absences)).toBe(true);
    // L'existence est lue sans le fichier : identifiants seulement.
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ['D1', 'D2', 'D3'] }, justificatifCle: { not: null } },
      select: { id: true },
    });
  });

  it('file à décider (N+1) : sélection sans justificatif, demandeur joint, « aJustificatif » renvoyé', async () => {
    const { s, findMany } = monter([AVEC_PIECE, SANS_PIECE]);
    const r = await s.aValider(CHEF);
    const select = selection(findMany);
    expect(select).not.toHaveProperty('justificatifCle');
    expect(select.justificatifNom).toBe(true);
    expect(select.dossier).toEqual({
      select: expect.objectContaining({ prenom: true, nom: true, poste: true }),
    });
    expect(r.map((d) => [d.id, d.aJustificatif])).toEqual([
      ['D1', true],
      ['D2', false],
    ]);
    expect(sansFichier(r)).toBe(true);
    expect(r[0].salarie).toEqual({ prenom: 'Awa', nom: 'Diop', poste: 'Architecte' });
  });

  it('file à décider, historique « Toutes » : même sélection sans justificatif', async () => {
    const { s, findMany } = monter([AVEC_PIECE]);
    const r = await s.aValider(CHEF, true);
    expect(selection(findMany)).not.toHaveProperty('justificatifCle');
    expect(sansFichier(r)).toBe(true);
  });

  it('liste RH : sélection sans justificatif, « aJustificatif » renvoyé, fichier jamais exposé', async () => {
    const { s, findMany } = monter([AVEC_PIECE, SANS_PIECE]);
    const r = await s.listeRh();
    const select = selection(findMany);
    expect(select).not.toHaveProperty('justificatifCle');
    expect(select.justificatifNom).toBe(true);
    expect(r.absences.map((d) => [d.id, d.aJustificatif])).toEqual([
      ['D1', true],
      ['D2', false],
    ]);
    expect(sansFichier(r.absences)).toBe(true);
  });

  it('aucune demande : listes vides, sans erreur', async () => {
    const { s } = monter([]);
    await expect(s.mesDemandes(CHEF)).resolves.toMatchObject({ absences: [] });
    await expect(s.aValider(CHEF)).resolves.toEqual([]);
    await expect(s.listeRh()).resolves.toMatchObject({ absences: [] });
  });
});

// Délai de pose (congés réglables, 10/12/2026) : seul le congé payé est bloqué,
// contrôlé au dépôt, à la proposition d'autres dates et à leur acceptation.
describe('DemandesService · délai de pose des congés payés', () => {
  const SALARIE = { userId: 'U', societeId: 'S', role: 'Salarié' };
  const enEssai = { dateEntree: '2026-09-01', finEssai: '2099-12-31' };
  it('congé payé pendant la période d’essai : refusé avec la date et la raison', async () => {
    await expect(
      svc({ moi: enEssai }).s.deposerAbsence(SALARIE, {
        type: 'conge_paye',
        dateDebut: '2026-10-05',
        dateFin: '2026-10-09',
      }),
    ).rejects.toThrow("à partir du 01/01/2100 (fin de votre période d'essai le 31/12/2099)");
  });
  it('maladie pendant la période d’essai : jamais bloquée', async () => {
    await expect(
      svc({ moi: enEssai }).s.deposerAbsence(SALARIE, {
        type: 'maladie',
        dateDebut: '2026-10-05',
        dateFin: '2026-10-06',
        commentaire: 'Arrêt',
      }),
    ).resolves.toMatchObject({ type: 'maladie' });
  });
  it('sans date d’entrée : congé payé refusé, renvoi vers la RH', async () => {
    await expect(
      svc({ moi: { dateEntree: null } }).s.deposerAbsence(SALARIE, {
        type: 'conge_paye',
        dateDebut: '2026-10-05',
        dateFin: '2026-10-09',
      }),
    ).rejects.toThrow('Voyez avec la RH');
  });
  it('N+1 : d’autres dates trop tôt sont refusées', async () => {
    const { s } = svc({ moi: enEssai });
    await expect(
      s.decider(CHEF, 'D1', { decision: 'autres_dates', dateDebut: '2026-11-02', dateFin: '2026-11-06' }),
    ).rejects.toThrow('date à partir de laquelle Awa peut poser des congés payés');
  });
  it('acceptation d’autres dates : délai revérifié, jours recalculés', async () => {
    const proposees = { statut: 'autres_dates', datesProposeesDebut: '2026-11-02', datesProposeesFin: '2026-11-07' };
    await expect(svc({ moi: enEssai, demande: proposees }).s.repondreAutresDates(SALARIE, 'D1', true)).rejects.toThrow(
      BadRequestException,
    );
    await expect(svc({ demande: proposees }).s.repondreAutresDates(SALARIE, 'D1', true)).resolves.toMatchObject({
      statut: 'attente_n1',
      jours: 6,
      decompte: 'ouvrables',
    });
  });
});

describe('DemandesService · corrections des revues (10/12/2026)', () => {
  const SALARIE = { userId: 'U', societeId: 'S', role: 'Salarié' };
  it('N+1 : une période sans aucun jour décompté est refusée dès la proposition', async () => {
    // Le 04/10/2026 est un dimanche.
    await expect(
      svc().s.decider(CHEF, 'D1', { decision: 'autres_dates', dateDebut: '2026-10-04', dateFin: '2026-10-04' }),
    ).rejects.toThrow('Aucun jour décompté sur cette période (ni dimanche, ni jour férié).');
  });
  it('acceptation de dates trop tôt : message propre à ce cas', async () => {
    const proposees = { statut: 'autres_dates', datesProposeesDebut: '2026-11-02', datesProposeesFin: '2026-11-07' };
    await expect(
      svc({ moi: { dateEntree: '2026-09-01', finEssai: '2099-12-31' }, demande: proposees }).s.repondreAutresDates(
        SALARIE,
        'D1',
        true,
      ),
    ).rejects.toThrow('Les dates proposées commencent avant le 01/01/2100 : vous ne pouvez pas les accepter.');
  });
  it('solde : légende, prochain taux, jours comptés et délai de pose fournis par le serveur', async () => {
    const versions = [{ cle: 'jours_acquis_par_mois', effetLe: '2099-01-01', valeur: 2.5 }];
    const prisma = {
      dossierPersonnel: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'DOS1',
          societeId: 'S',
          dateEntree: '2024-01-01',
          finEssai: null,
          collaborateur: null,
        }),
      },
      demandeAbsence: { findMany: jest.fn().mockResolvedValue([]) },
      demandeRemboursement: { findMany: jest.fn().mockResolvedValue([]) },
    } as unknown as PrismaService;
    const s = new DemandesService(prisma, reglagesMock(versions), NOTIFS);
    const { solde } = await s.mesDemandes(SALARIE);
    expect(solde).toMatchObject({
      regle: '2 j ouvrables par mois de service',
      regleAVenir: 'passera à 2,5 j par mois le 01/01/2099',
      decompte: { code: 'ouvrables', libelle: 'jours ouvrables (lundi → samedi)' },
      posable: { aPartirDu: null, raison: null },
    });
  });
});

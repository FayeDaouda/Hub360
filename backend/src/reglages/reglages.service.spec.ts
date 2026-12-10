import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { todayIso } from '@hub/domain';
import { PrismaService } from '../prisma/prisma.service';
import { GABARIT_GC_CONCEPTION } from './gabarit-gc-conception';
import { ReglagesService } from './reglages.service';
import { NotificationsBus } from '../realtime/notifications.bus';

const V0 = {
  id: 'V0',
  societeId: 'S',
  code: 'GC-CONCEPTION',
  numero: 0,
  libelle: 'bêta 1.0',
  contenu: GABARIT_GC_CONCEPTION,
  createdAt: new Date(),
};

type VersionMock = { id?: string; cle: string; valeur: unknown; effetLe: string | null; motif?: string };

function svc(
  o: {
    slug?: string;
    valeurs?: { cle: string; valeur: unknown }[];
    version?: object | null;
    versions?: VersionMock[];
    titulaires?: string[];
  } = {},
) {
  const prisma = {
    versionReglage: {
      findMany: jest.fn().mockResolvedValue(o.versions ?? []),
      findFirst: jest
        .fn()
        .mockImplementation(({ where }) => Promise.resolve((o.versions ?? []).find((v) => v.id === where.id) ?? null)),
      createMany: jest.fn(),
      update: jest.fn(),
    },
    utilisateurSocieteRole: {
      findMany: jest.fn().mockResolvedValue((o.titulaires ?? []).map((utilisateurId) => ({ utilisateurId }))),
    },
    notification: { createMany: jest.fn() },
    societe: { findUnique: jest.fn().mockResolvedValue({ slug: o.slug ?? 'grey-concrete' }) },
    gabaritVersion: {
      findFirst: jest.fn().mockResolvedValue(o.version === undefined ? V0 : o.version),
      create: jest.fn().mockImplementation(({ data }) => ({ ...data, createdAt: new Date() })),
    },
    reglageSociete: { findMany: jest.fn().mockResolvedValue(o.valeurs ?? []), upsert: jest.fn() },
    journalReglage: { count: jest.fn().mockResolvedValue(0), createMany: jest.fn(), create: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  } as unknown as PrismaService;
  return { s: new ReglagesService(prisma, new NotificationsBus()), prisma };
}

describe('ReglagesService', () => {
  it('société sans gabarit : seules les règles RH communes (jours fériés, congés payés)', async () => {
    const r = await svc({ slug: 'coded' }).s.lire('S');
    expect(r.disponible).toBe(false);
    expect(r.regles.map((x) => x.cle)).toEqual(['jours_feries']);
    expect(r.conges.map((x) => x.cle)).toEqual([
      'jours_acquis_par_mois',
      'decompte_conges',
      'delai_pose_conges',
      'plafond_report_conges',
    ]);
    expect('gabarits' in r).toBe(false);
  });
  it('société sans gabarit : jours fériés réglables, règles de projet refusées', async () => {
    const { s, prisma } = svc({ slug: 'coded' });
    await s.majValeurs('S', 'U', 'regles', { motif: 'CODIR', valeurs: { jours_feries: ['2027-04-05'] } });
    expect(prisma.reglageSociete.upsert).toHaveBeenCalled();
    await expect(
      s.majValeurs('S', 'U', 'regles', { motif: 'CODIR', valeurs: { alerte_avenant_jours: 9 } }),
    ).rejects.toThrow('Réglages non définis');
  });
  it('lecture : valeurs par défaut en service, bêta 1.0 créée à la première lecture', async () => {
    const { s, prisma } = svc({ version: null });
    const r = await s.lire('S');
    expect(prisma.gabaritVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ numero: 0, libelle: 'bêta 1.0' }),
    });
    if (!r.disponible) throw new Error();
    expect(r.regles.find((x) => x.cle === 'parts_factures')?.enService).toEqual({ F1: 40, F2: 40, F3: 20 });
    // Objectifs validés le 14/10/2026 : plus aucun « à fixer ».
    expect(r.objectifs.filter((x) => x.enService === null)).toHaveLength(0);
    expect(r.objectifs.find((x) => x.cle === 'objectif_charge_equipes')?.enService).toEqual({ de: 70, a: 100 });
  });
  it('gabarit : nouvelle version + journal ; conflit de version ; aucune modification', async () => {
    const { s, prisma } = svc();
    const ch = [{ carte: 'livrables', tache: 'esquisses', champ: 'heures' as const, valeur: 32 }];
    await s.majGabarit('S', 'U', 'GC-CONCEPTION', { depuis: 0, motif: 'Décision du CODIR', changements: ch });
    expect(prisma.gabaritVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ numero: 1, libelle: 'bêta 1.1', motif: 'Décision du CODIR' }),
    });
    expect(prisma.journalReglage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          section: 'gabarit',
          libelle: 'GC-CONCEPTION bêta 1.1 · Livrables · Esquisses — temps : 40 h → 32 h',
        }),
      ],
    });
    await expect(
      svc().s.majGabarit('S', 'U', 'GC-CONCEPTION', { depuis: 3, motif: 'x', changements: ch }),
    ).rejects.toThrow(ConflictException);
    await expect(
      svc().s.majGabarit('S', 'U', 'GC-CONCEPTION', {
        depuis: 0,
        motif: 'x',
        changements: [{ carte: 'livrables', champ: 'fin', valeur: 15 }],
      }),
    ).rejects.toThrow('Aucune modification');
  });
  it('règles : validation, seules les valeurs changées sont écrites et journalisées', async () => {
    const { s, prisma } = svc();
    await expect(
      s.majValeurs('S', 'U', 'regles', { motif: 'CODIR', valeurs: { parts_factures: { F1: 50, F2: 50, F3: 10 } } }),
    ).rejects.toThrow(BadRequestException);
    await expect(s.majValeurs('S', 'U', 'regles', { motif: 'CODIR', valeurs: { inconnue: 1 } })).rejects.toThrow(
      'Réglage inconnu',
    );
    await s.majValeurs('S', 'U', 'regles', {
      motif: 'CODIR',
      valeurs: { alerte_avenant_jours: 7, jours_feries: ['2026-12-25'] },
    });
    expect(prisma.journalReglage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ cle: 'jours_feries', libelle: 'Jours fériés : aucun → 25/12/2026', motif: 'CODIR' }),
      ],
    });
  });
});

// Temps réel (09/11/2026) : seuil de gouvernance modifié → notification au
// CEO, puis signal à ses écrans (sa cloche se relit). Ni signal pour l'auteur
// lui-même, ni pour un réglage hors gouvernance, ni si l'écriture échoue.
describe('ReglagesService · signal temps réel au CEO', () => {
  function monter(o: { ceo?: string[]; echec?: boolean } = {}) {
    const bus = new NotificationsBus();
    const signaux: { societeId: string; destinataireIds: string[] }[] = [];
    bus.all().subscribe((x) => signaux.push(x));
    const createMany = o.echec
      ? jest.fn().mockRejectedValue(new Error('base indisponible'))
      : jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      societe: { findUnique: jest.fn().mockResolvedValue({ slug: 'grey-concrete' }) },
      gabaritVersion: { findFirst: jest.fn().mockResolvedValue(V0), create: jest.fn() },
      reglageSociete: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() },
      journalReglage: { count: jest.fn().mockResolvedValue(0), createMany: jest.fn() },
      utilisateurSocieteRole: {
        findMany: jest.fn().mockResolvedValue((o.ceo ?? ['CEO1']).map((utilisateurId) => ({ utilisateurId }))),
      },
      versionReglage: { findMany: jest.fn().mockResolvedValue([]) },
      notification: { createMany },
      $transaction: jest.fn().mockResolvedValue([]),
    } as unknown as PrismaService;
    return { s: new ReglagesService(prisma, bus), createMany, signaux };
  }
  const seuil = { motif: 'CODIR', valeurs: { seuil_contresignature_ceo: 60_000_000 } };

  it('seuil modifié par un autre que le CEO : notification puis signal au CEO', async () => {
    const { s, createMany, signaux } = monter({ ceo: ['CEO1', 'CEO1'] });
    await s.majValeurs('S', 'CFO1', 'regles', seuil);
    expect(createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ destinataireId: 'CEO1', type: 'reglage_gouvernance_modifie' })],
    });
    expect(signaux).toEqual([{ societeId: 'S', destinataireIds: ['CEO1'], kind: 'new' }]);
  });

  it('le CEO modifie lui-même le seuil : ni notification ni signal', async () => {
    const { s, createMany, signaux } = monter();
    await s.majValeurs('S', 'CEO1', 'regles', seuil);
    expect(createMany).not.toHaveBeenCalled();
    expect(signaux).toEqual([]);
  });

  it('réglage hors gouvernance : aucun signal', async () => {
    const { s, signaux } = monter();
    await s.majValeurs('S', 'CFO1', 'regles', { motif: 'CODIR', valeurs: { alerte_avenant_jours: 10 } });
    expect(signaux).toEqual([]);
  });

  it('écriture de la notification en échec : aucun signal', async () => {
    const { s, signaux } = monter({ echec: true });
    await expect(s.majValeurs('S', 'CFO1', 'regles', seuil)).rejects.toThrow('base indisponible');
    expect(signaux).toEqual([]);
  });
});

// Congés payés (10/12/2026) : valeurs versionnées avec une date d'effet.
describe('ReglagesService · congés payés versionnés', () => {
  // Même horloge que le service (heure de Dakar), pas le fuseau de la machine.
  const annee = Number(todayIso().slice(0, 4));
  const futur = `${annee + 1}-07-01`;
  const corps = (valeurs: Record<string, unknown>, effetLe = futur) => ({ motif: 'Décision RH', effetLe, valeurs });

  it('lecture : valeur par défaut « depuis l’origine », puis valeurs programmées', async () => {
    const r = await svc({
      versions: [
        { id: 'V1', cle: 'plafond_report_conges', valeur: 24, effetLe: null, motif: 'Reprise' },
        { id: 'V2', cle: 'jours_acquis_par_mois', valeur: 2.5, effetLe: futur, motif: 'Accord' },
      ],
    }).s.lire('S');
    const de = (cle: string) => r.conges.find((x) => x.cle === cle)!;
    expect(de('plafond_report_conges')).toMatchObject({ enService: 24, depuisLe: null, programmees: [] });
    expect(de('jours_acquis_par_mois')).toMatchObject({
      enService: 2,
      programmees: [{ id: 'V2', valeur: 2.5, effetLe: futur }],
    });
    expect(de('delai_pose_conges').enService).toBe('apres_essai');
  });

  it('lecture : chaque réglage renvoie sa valeur par défaut et ses versions actives, dans l’ordre chronologique', async () => {
    const versions = [
      { id: 'T0', cle: 'jours_acquis_par_mois', valeur: 2, effetLe: null, motif: 'Reprise' },
      { id: 'T1', cle: 'jours_acquis_par_mois', valeur: 2.17, effetLe: `${annee}-01-01`, motif: 'Accord' },
      { id: 'P0', cle: 'plafond_report_conges', valeur: 24, effetLe: null, motif: 'Reprise' },
      { id: 'T2', cle: 'jours_acquis_par_mois', valeur: 2.5, effetLe: futur, motif: 'Accord' },
    ];
    const { s, prisma } = svc({ versions });
    const r = await s.lire('S');
    const de = (cle: string) => r.conges.find((x) => x.cle === cle)!;

    // Versions du réglage seulement, sans motif ni clé : id, valeur, date d'effet.
    expect(de('jours_acquis_par_mois').versions).toEqual([
      { id: 'T0', valeur: 2, effetLe: null },
      { id: 'T1', valeur: 2.17, effetLe: `${annee}-01-01` },
      { id: 'T2', valeur: 2.5, effetLe: futur },
    ]);
    expect(de('jours_acquis_par_mois')).toMatchObject({ defaut: 2, enService: 2.17, depuisLe: `${annee}-01-01` });
    expect(de('plafond_report_conges')).toMatchObject({
      defaut: 0,
      versions: [{ id: 'P0', valeur: 24, effetLe: null }],
    });
    expect(de('decompte_conges')).toMatchObject({ defaut: 'ouvrables', enService: 'ouvrables', versions: [] });
    expect(de('delai_pose_conges')).toMatchObject({ defaut: 'apres_essai', versions: [] });
    expect('annulable' in de('jours_acquis_par_mois')).toBe(false);

    // Versions annulées exclues et ordre chronologique demandés à la base.
    const appel = (prisma.versionReglage.findMany as jest.Mock).mock.calls.find(
      ([a]: [{ where: { cle?: { in?: string[] } } }]) => a.where.cle?.in,
    )![0];
    expect(appel.where).toMatchObject({ societeId: 'S', annuleLe: null });
    expect(appel.where.cle.in).toEqual(
      expect.arrayContaining([
        'jours_acquis_par_mois',
        'decompte_conges',
        'delai_pose_conges',
        'plafond_report_conges',
      ]),
    );
    // « Depuis l'origine » (effetLe null) d'abord : PostgreSQL range les NULL en dernier sinon.
    expect(appel.orderBy).toEqual({ effetLe: { sort: 'asc', nulls: 'first' } });
  });

  it('enregistrement : une version datée + une ligne de journal lisible, avec la date d’effet', async () => {
    const { s, prisma } = svc();
    await s.majConges('S', 'U', corps({ jours_acquis_par_mois: 2.5, decompte_conges: 'ouvres' }));
    expect(prisma.versionReglage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ cle: 'jours_acquis_par_mois', valeur: 2.5, effetLe: futur, motif: 'Décision RH' }),
        expect.objectContaining({ cle: 'decompte_conges', valeur: 'ouvres', effetLe: futur }),
      ],
    });
    expect(prisma.journalReglage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          section: 'conges',
          effetLe: futur,
          libelle: `Jours acquis par mois de service : passe de 2 j/mois à 2,5 j/mois à compter du 01/07/${annee + 1}`,
        }),
        expect.objectContaining({
          libelle: `Jours comptés dans un congé : passe de jours ouvrables (lundi → samedi) à jours ouvrés (lundi → vendredi) à compter du 01/07/${annee + 1}`,
        }),
      ],
    });
  });

  it('date d’effet : un 1er du mois, du 1er janvier de l’année en cours à la fin de l’année + 2', async () => {
    const { s } = svc();
    await expect(s.majConges('S', 'U', corps({ plafond_report_conges: 24 }, `${annee + 1}-07-15`))).rejects.toThrow(
      "le 1er d'un mois",
    );
    await expect(s.majConges('S', 'U', corps({ plafond_report_conges: 24 }, `${annee - 1}-12-01`))).rejects.toThrow(
      'années closes',
    );
    await expect(s.majConges('S', 'U', corps({ plafond_report_conges: 24 }, `${annee + 3}-01-01`))).rejects.toThrow(
      `au plus tard le 01/12/${annee + 2}`,
    );
    await expect(
      s.majConges('S', 'U', corps({ plafond_report_conges: 24 }, `${annee + 2}-12-01`)),
    ).resolves.toBeDefined();
  });

  it('date d’effet déjà atteinte : signalée rétroactive au journal', async () => {
    const { s, prisma } = svc();
    await s.majConges('S', 'U', corps({ plafond_report_conges: 24 }, `${annee}-01-01`));
    expect((prisma.journalReglage.createMany as jest.Mock).mock.calls[0][0].data[0].libelle).toContain(
      "(rétroactif : soldes de l'année recalculés)",
    );
  });

  it('validation : taux à 2 décimales au plus, choix connus, aucune modification refusée', async () => {
    const { s } = svc();
    await expect(s.majConges('S', 'U', corps({ jours_acquis_par_mois: 2.555 }))).rejects.toThrow('2 décimales');
    await expect(s.majConges('S', 'U', corps({ jours_acquis_par_mois: 6 }))).rejects.toThrow(BadRequestException);
    await expect(s.majConges('S', 'U', corps({ decompte_conges: 'dimanche' }))).rejects.toThrow('choix inconnu');
    await expect(s.majConges('S', 'U', corps({ jours_acquis_par_mois: 2 }))).rejects.toThrow('Aucune modification');
    await expect(s.majConges('S', 'U', corps({ parts_factures: 2 }))).rejects.toThrow('Réglage inconnu');
  });

  it('correction : une valeur à la même date est remplacée (l’ancienne annulée), même déjà en vigueur', async () => {
    const enVigueur = `${annee}-01-01`;
    const { s, prisma } = svc({
      versions: [{ id: 'V2', cle: 'jours_acquis_par_mois', valeur: 2.05, effetLe: enVigueur }],
    });
    await s.majConges('S', 'U', corps({ jours_acquis_par_mois: 2.5 }, enVigueur));
    expect(prisma.versionReglage.update).toHaveBeenCalledWith({
      where: { id: 'V2', annuleLe: null },
      data: expect.objectContaining({ annuleParId: 'U' }),
    });
    expect(prisma.versionReglage.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ valeur: 2.5, effetLe: enVigueur })],
    });
    expect((prisma.journalReglage.createMany as jest.Mock).mock.calls[0][0].data[0].libelle).toContain(
      'correction, passe de 2,05 j/mois à 2,5 j/mois',
    );
    // L'annulation passe avant la création (index unique partiel).
    const ops = (prisma.$transaction as jest.Mock).mock.calls[0][0];
    expect(ops).toHaveLength(3);
  });

  it('écritures concurrentes (P2002, P2025) : 409 « recharge la page »', async () => {
    for (const code of ['P2002', 'P2025']) {
      const { s, prisma } = svc();
      (prisma.$transaction as jest.Mock).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('conflit', { code, clientVersion: 'test' }),
      );
      await expect(s.majConges('S', 'U', corps({ plafond_report_conges: 24 }))).rejects.toThrow(ConflictException);
    }
  });

  it('une seule notification par enregistrement, à la RH et au CEO, jamais à l’auteur', async () => {
    const { s, prisma } = svc({ titulaires: ['RH1', 'CEO1', 'U'] });
    await s.majConges('S', 'U', corps({ delai_pose_conges: 'des_entree', plafond_report_conges: 24 }));
    const appel = (prisma.notification.createMany as jest.Mock).mock.calls[0][0];
    expect(appel.data.map((n: { destinataireId: string }) => n.destinataireId)).toEqual(['RH1', 'CEO1']);
    expect(appel.data[0]).toMatchObject({ type: 'reglage_conges_modifie' });
    expect(appel.data[0].titre).toContain(
      "Congés payés modifiés dans Réglages · Congés payés posables : passe de après la période d'essai à dès l'entrée",
    );
    expect(appel.data[0].titre).toContain('Plafond de report des congés (jours) : passe de 0 j à 24 j');
    expect(appel.data[0].titre).toContain('motif : Décision RH');
    const where = (prisma.utilisateurSocieteRole.findMany as jest.Mock).mock.calls[0][0].where;
    expect(where.role.nom.in).toEqual(['RH', 'CEO (transverse)']);
  });

  it('annulation : valeur datée de l’année en cours (future ou en vigueur), marquée annulée et tracée', async () => {
    const versions = [
      { id: 'VF', cle: 'jours_acquis_par_mois', valeur: 2.5, effetLe: futur },
      { id: 'VP', cle: 'jours_acquis_par_mois', valeur: 2.5, effetLe: `${annee}-01-01` },
      { id: 'VO', cle: 'plafond_report_conges', valeur: 24, effetLe: null },
    ];
    const { s, prisma } = svc({ versions });
    await s.annulerConges('S', 'U', 'VF', 'Erreur de saisie');
    expect(prisma.versionReglage.update).toHaveBeenCalledWith({
      where: { id: 'VF', annuleLe: null },
      data: expect.objectContaining({ annuleParId: 'U' }),
    });
    expect(prisma.journalReglage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ section: 'conges', effetLe: futur, motif: 'Erreur de saisie' }),
    });
    await expect(s.annulerConges('S', 'U', 'VP', 'Erreur')).resolves.toBeDefined();
    expect((prisma.journalReglage.create as jest.Mock).mock.calls[1][0].data.libelle).toContain('rétroactif');
    // « Depuis l'origine » : pas annulable.
    await expect(s.annulerConges('S', 'U', 'VO', 'x')).rejects.toThrow('année close');
    await expect(s.annulerConges('S', 'U', 'INCONNUE', 'x')).rejects.toThrow('introuvable');
  });

  it('règles de congés lues par société (versions non annulées)', async () => {
    const { s, prisma } = svc({ versions: [{ cle: 'plafond_report_conges', valeur: 24, effetLe: null }] });
    (prisma.versionReglage.findMany as jest.Mock).mockResolvedValue([
      { societeId: 'S', cle: 'plafond_report_conges', valeur: 24, effetLe: null },
    ]);
    const r = await s.reglesConges(['S', 'S2']);
    expect(r.get('S')!.plafond.versions).toEqual([{ effetLe: null, valeur: 24 }]);
    expect(r.get('S2')!.plafond.versions).toEqual([]);
    expect((prisma.versionReglage.findMany as jest.Mock).mock.calls[0][0].where.annuleLe).toBeNull();
  });

  it('jours fériés : 200 dates au plus', async () => {
    const { s } = svc();
    const dates = Array.from(
      { length: 201 },
      (_, i) => `2027-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
    );
    await expect(
      s.majValeurs('S', 'U', 'regles', { motif: 'CODIR', valeurs: { jours_feries: dates } }),
    ).rejects.toThrow('200 dates au plus');
  });
});

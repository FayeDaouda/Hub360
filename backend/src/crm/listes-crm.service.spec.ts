import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ListesCrmService } from './listes-crm.service';

type Ligne = { liste: 'standing' | 'gamme'; cle: string; libelle: string; ordre: number; archiveeLe: Date | null };

function prismaAvec(lignes: Ligne[]) {
  return {
    valeurListeCrm: {
      findMany: jest.fn().mockResolvedValue(lignes),
      findUnique: jest.fn(({ where }: { where: { societeId_liste_cle: { liste: string; cle: string } } }) => {
        const { liste, cle } = where.societeId_liste_cle;
        const v = lignes.find((l) => l.liste === liste && l.cle === cle);
        return Promise.resolve(v ? { archiveeLe: v.archiveeLe } : null);
      }),
    },
  };
}

const LIGNES: Ligne[] = [
  { liste: 'gamme', cle: 'economique', libelle: 'Économique', ordre: 1, archiveeLe: null },
  { liste: 'standing', cle: 'economique', libelle: 'Économique', ordre: 1, archiveeLe: null },
  { liste: 'standing', cle: 'moyen', libelle: 'Moyen', ordre: 2, archiveeLe: null },
  { liste: 'standing', cle: 'luxe', libelle: 'Luxe', ordre: 3, archiveeLe: new Date('2026-12-01') },
];

describe('ListesCrmService', () => {
  it('lister : valeurs rangées par liste, archivées signalées', async () => {
    const prisma = prismaAvec(LIGNES);
    const svc = new ListesCrmService(prisma as unknown as PrismaService);
    await expect(svc.lister('S1')).resolves.toEqual({
      standing: [
        { cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false },
        { cle: 'moyen', libelle: 'Moyen', ordre: 2, archivee: false },
        { cle: 'luxe', libelle: 'Luxe', ordre: 3, archivee: true },
      ],
      gamme: [{ cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false }],
    });
    expect(prisma.valeurListeCrm.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societeId: 'S1' } }),
    );
  });

  describe('verifier', () => {
    const prisma = prismaAvec(LIGNES);
    const svc = new ListesCrmService(prisma as unknown as PrismaService);
    const db = prisma as unknown as PrismaService;

    it('valeur active de la liste : acceptée', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'moyen')).resolves.toBeUndefined();
    });

    it('champ non envoyé : rien à vérifier', async () => {
      prisma.valeurListeCrm.findUnique.mockClear();
      await expect(svc.verifier(db, 'S1', 'standing', undefined)).resolves.toBeUndefined();
      expect(prisma.valeurListeCrm.findUnique).not.toHaveBeenCalled();
    });

    it('valeur inconnue (ou d’une autre liste) : refusée', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'premium')).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.verifier(db, 'S1', 'gamme', 'moyen')).rejects.toThrow(
        'Valeur de gamme inconnue ou archivée : « moyen ».',
      );
    });

    it('valeur archivée : ne se choisit plus…', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'luxe')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('… mais le dossier qui la porte la garde', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'luxe', 'luxe')).resolves.toBeUndefined();
    });
  });
});

// majListe : écritures, journal des réglages, erreurs traduites en HTTP.
// Transaction simulée : le rappel reçoit `tx`, une erreur qu'il lève fait
// échouer $transaction comme le ferait Prisma.
describe('ListesCrmService · majListe', () => {
  const MAINTENANT = new Date('2026-12-10T09:00:00Z');
  beforeAll(() =>
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }).setSystemTime(MAINTENANT),
  );
  afterAll(() => jest.useRealTimers());

  const STANDING: Ligne[] = LIGNES.filter((l) => l.liste === 'standing');

  function monter(lignes: Ligne[] = STANDING) {
    const tx = {
      valeurListeCrm: {
        findMany: jest.fn().mockResolvedValue(lignes),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      journalReglage: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = {
      ...prismaAvec(LIGNES),
      $transaction: jest.fn((rappel: (t: typeof tx) => Promise<unknown>, _options?: unknown) => rappel(tx)),
    };
    const svc = new ListesCrmService(prisma as unknown as PrismaService);
    return { svc, tx, prisma };
  }

  const telles = (lignes: Ligne[]) =>
    lignes.map((l) => ({ cle: l.cle, libelle: l.libelle, archivee: l.archiveeLe !== null }));

  it('ne lit que la liste demandée de la société du jeton', async () => {
    const { svc, tx } = monter();
    await svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: 'Décision CODIR',
      valeurs: [...telles(STANDING), { libelle: 'Très grand', archivee: false }],
    });
    expect(tx.valeurListeCrm.findMany).toHaveBeenCalledWith({ where: { societeId: 'S1', liste: 'standing' } });
  });

  it('ajout et renommage : crée la nouvelle, met à jour la renommée, ne touche pas aux autres', async () => {
    const { svc, tx } = monter();
    const valeurs = telles(STANDING).map((v) => (v.cle === 'moyen' ? { ...v, libelle: 'Confort' } : v));
    await svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: 'Décision CODIR',
      valeurs: [...valeurs, { libelle: 'Très grand', archivee: false }],
    });
    expect(tx.valeurListeCrm.create).toHaveBeenCalledTimes(1);
    expect(tx.valeurListeCrm.create).toHaveBeenCalledWith({
      data: { societeId: 'S1', liste: 'standing', cle: 'tres_grand', libelle: 'Très grand', ordre: 4 },
    });
    expect(tx.valeurListeCrm.update).toHaveBeenCalledTimes(1);
    // Renommage seul : la date d'archivage n'est pas touchée.
    expect(tx.valeurListeCrm.update).toHaveBeenCalledWith({
      where: { societeId_liste_cle: { societeId: 'S1', liste: 'standing', cle: 'moyen' } },
      data: { libelle: 'Confort', ordre: 2 },
    });
  });

  it('archivage : date d’archivage à l’heure du serveur ; rétablissement : date effacée', async () => {
    const { svc, tx } = monter();
    const valeurs = telles(STANDING).map((v) =>
      v.cle === 'moyen' ? { ...v, archivee: true } : v.cle === 'luxe' ? { ...v, archivee: false } : v,
    );
    await svc.majListe('S1', 'U1', 'standing', { attendu: telles(STANDING), motif: 'Gamme revue', valeurs });
    expect(tx.valeurListeCrm.update).toHaveBeenCalledWith({
      where: { societeId_liste_cle: { societeId: 'S1', liste: 'standing', cle: 'moyen' } },
      data: { libelle: 'Moyen', ordre: 2, archiveeLe: MAINTENANT },
    });
    expect(tx.valeurListeCrm.update).toHaveBeenCalledWith({
      where: { societeId_liste_cle: { societeId: 'S1', liste: 'standing', cle: 'luxe' } },
      data: { libelle: 'Luxe', ordre: 3, archiveeLe: null },
    });
    expect(tx.valeurListeCrm.create).not.toHaveBeenCalled();
  });

  it('journal : une ligne par changement, même lot, motif épuré, auteur, avant nul en JSON', async () => {
    const { svc, tx } = monter();
    const valeurs = telles(STANDING).map((v) => (v.cle === 'moyen' ? { ...v, libelle: 'Confort' } : v));
    await svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: '  Décision CODIR  ',
      valeurs: [...valeurs, { libelle: 'Très grand', archivee: false }],
    });
    expect(tx.journalReglage.createMany).toHaveBeenCalledTimes(1);
    const { data } = tx.journalReglage.createMany.mock.calls[0][0] as { data: Record<string, unknown>[] };
    expect(data).toHaveLength(2);
    expect(new Set(data.map((d) => d.lot)).size).toBe(1);
    expect(data[0].lot).toMatch(/^[0-9a-f-]{36}$/);
    for (const d of data) {
      expect(d).toMatchObject({ societeId: 'S1', section: 'listes_crm', motif: 'Décision CODIR', parId: 'U1' });
    }
    expect(data).toEqual([
      expect.objectContaining({ cle: 'standing.moyen', avant: 'Moyen', apres: 'Confort' }),
      expect.objectContaining({ cle: 'standing.tres_grand', avant: Prisma.JsonNull, apres: 'Très grand' }),
    ]);
  });

  it('renvoie les listes relues après l’enregistrement', async () => {
    const { svc, prisma } = monter();
    const res = await svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: 'Décision CODIR',
      valeurs: [...telles(STANDING), { libelle: 'Très grand', archivee: false }],
    });
    expect(prisma.valeurListeCrm.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societeId: 'S1' } }),
    );
    expect(res.standing.map((v) => v.cle)).toEqual(['economique', 'moyen', 'luxe']);
  });

  it('saisie refusée par les règles (ErreurListe) : 400 avec le message, rien d’écrit', async () => {
    const { svc, tx } = monter();
    const envoi = svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: 'Décision CODIR',
      valeurs: [...telles(STANDING), { libelle: 'MOYEN', archivee: false }],
    });
    await expect(envoi).rejects.toBeInstanceOf(BadRequestException);
    await expect(envoi).rejects.toThrow('« MOYEN » figure deux fois dans la liste Standing.');
    expect(tx.valeurListeCrm.create).not.toHaveBeenCalled();
    expect(tx.valeurListeCrm.update).not.toHaveBeenCalled();
    expect(tx.journalReglage.createMany).not.toHaveBeenCalled();
  });

  it('liste changée entre-temps (valeur absente de l’envoi) : 400 qui invite à recharger', async () => {
    const { svc } = monter();
    await expect(
      svc.majListe('S1', 'U1', 'standing', {
        attendu: telles(STANDING),
        motif: 'Décision CODIR',
        valeurs: telles(STANDING).slice(0, 2),
      }),
    ).rejects.toThrow(/recharge la page/);
  });

  it('clé déjà prise par un enregistrement simultané (P2002) : 409', async () => {
    const { svc, tx } = monter();
    tx.valeurListeCrm.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: '5.22.0' }),
    );
    const envoi = svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: 'Décision CODIR',
      valeurs: [...telles(STANDING), { libelle: 'Très grand', archivee: false }],
    });
    await expect(envoi).rejects.toBeInstanceOf(ConflictException);
    await expect(envoi).rejects.toThrow('La liste a changé entre-temps : recharge la page.');
  });

  it('transaction sérialisable : deux enregistrements simultanés ne valident pas sur la même lecture', async () => {
    const { svc, prisma } = monter();
    await svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: 'Décision CODIR',
      valeurs: [...telles(STANDING), { libelle: 'Très grand', archivee: false }],
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('transaction sérialisable refusée par la base (P2034) : 409', async () => {
    const { svc, tx } = monter();
    tx.journalReglage.createMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Transaction failed due to a write conflict or a deadlock', {
        code: 'P2034',
        clientVersion: '5.22.0',
      }),
    );
    const envoi = svc.majListe('S1', 'U1', 'standing', {
      attendu: telles(STANDING),
      motif: 'Décision CODIR',
      valeurs: [...telles(STANDING), { libelle: 'Très grand', archivee: false }],
    });
    await expect(envoi).rejects.toBeInstanceOf(ConflictException);
    await expect(envoi).rejects.toThrow('La liste a changé entre-temps : recharge la page.');
  });

  it.each([
    [
      'un libellé changé',
      (a: ReturnType<typeof telles>) => a.map((v, i) => (i === 1 ? { ...v, libelle: 'Confort' } : v)),
    ],
    ['un archivage', (a: ReturnType<typeof telles>) => a.map((v, i) => (i === 0 ? { ...v, archivee: true } : v))],
    ['un autre ordre', (a: ReturnType<typeof telles>) => [a[1], a[0], ...a.slice(2)]],
    ['une valeur de plus', (a: ReturnType<typeof telles>) => a.slice(0, 2)],
  ])('liste chargée par l’écran différente de la base (%s) : 409, rien d’écrit', async (_cas, chargee) => {
    const { svc, tx } = monter();
    const attendu = chargee(telles(STANDING));
    const envoi = svc.majListe('S1', 'U1', 'standing', {
      attendu,
      motif: 'Décision CODIR',
      valeurs: [...attendu.map((v) => ({ ...v })), { libelle: 'Très grand', archivee: false }],
    });
    await expect(envoi).rejects.toBeInstanceOf(ConflictException);
    await expect(envoi).rejects.toThrow(/modifiée entre-temps par quelqu’un d’autre/);
    expect(tx.valeurListeCrm.create).not.toHaveBeenCalled();
    expect(tx.valeurListeCrm.update).not.toHaveBeenCalled();
    expect(tx.journalReglage.createMany).not.toHaveBeenCalled();
  });

  it('autre erreur de la base : remontée telle quelle', async () => {
    const { svc, tx } = monter();
    const panne = new Prisma.PrismaClientKnownRequestError('Record to update not found.', {
      code: 'P2025',
      clientVersion: '5.22.0',
    });
    tx.valeurListeCrm.update.mockRejectedValue(panne);
    const valeurs = telles(STANDING).map((v) => (v.cle === 'moyen' ? { ...v, libelle: 'Confort' } : v));
    await expect(
      svc.majListe('S1', 'U1', 'standing', { attendu: telles(STANDING), motif: 'Décision CODIR', valeurs }),
    ).rejects.toBe(panne);
  });
});

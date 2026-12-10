import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { COMPTES, SLUG, api, connecter, demarrer } from './app';
import { urlBaseE2e } from './base';

// Édition des listes du dossier CRM dans Réglages › Administration (lot 1b,
// 10/12/2026) : CIO et Administrateur HUB seulement ; la liste entière avec
// un motif ; chaque changement entre au journal des réglages.
describe('Réglages · listes du dossier CRM', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let cio: ReturnType<typeof api>;
  let societeId: string;
  let depart: { liste: 'standing' | 'gamme'; cle: string; libelle: string; ordre: number; archiveeLe: Date | null }[];

  const standingTel = () => [
    { cle: 'economique', libelle: 'Économique', archivee: false },
    { cle: 'moyen', libelle: 'Moyen', archivee: false },
    { cle: 'grand', libelle: 'Grand', archivee: false },
  ];

  beforeAll(async () => {
    app = await demarrer();
    prisma = new PrismaClient({ datasources: { db: { url: urlBaseE2e() } } });
    societeId = (await prisma.societe.findUniqueOrThrow({ where: { slug: SLUG } })).id;
    depart = await prisma.valeurListeCrm.findMany({
      where: { societeId },
      select: { liste: true, cle: true, libelle: true, ordre: true, archiveeLe: true },
    });
    cio = api(app, await connecter(app, COMPTES.cio));
  });
  afterAll(async () => {
    // Listes et journal remis comme au départ (base partagée par les e2e).
    await prisma.journalReglage.deleteMany({ where: { societeId, section: 'listes_crm' } });
    await prisma.valeurListeCrm.deleteMany({
      where: { societeId, NOT: { OR: depart.map((v) => ({ liste: v.liste, cle: v.cle })) } },
    });
    for (const v of depart) {
      await prisma.valeurListeCrm.update({
        where: { societeId_liste_cle: { societeId, liste: v.liste, cle: v.cle } },
        data: { libelle: v.libelle, ordre: v.ordre, archiveeLe: v.archiveeLe },
      });
    }
    await prisma.$disconnect();
    await app.close();
  });

  it('réservé au CIO et à l’Administrateur HUB : le Dir. GC et le CFO sont refusés', async () => {
    for (const compte of [COMPTES.dirgc, COMPTES.cfo]) {
      const autre = api(app, await connecter(app, compte));
      await autre.get('/listes-crm').expect(403);
      await autre.put('/listes-crm/standing', { motif: 'essai', valeurs: standingTel() }).expect(403);
    }
  });

  it('le CIO ajoute, renomme, réordonne ; tout entre au journal avec le motif', async () => {
    const [economique, moyen, grand] = standingTel();
    const { body } = await cio
      .put('/listes-crm/standing', {
        motif: 'Décision CODIR du 10/12',
        valeurs: [grand, { ...moyen, libelle: 'Confort' }, economique, { libelle: 'Très grand', archivee: false }],
      })
      .expect(200);
    expect(body.standing).toEqual([
      { cle: 'grand', libelle: 'Grand', ordre: 1, archivee: false },
      { cle: 'moyen', libelle: 'Confort', ordre: 2, archivee: false },
      { cle: 'economique', libelle: 'Économique', ordre: 3, archivee: false },
      { cle: 'tres_grand', libelle: 'Très grand', ordre: 4, archivee: false },
    ]);
    // La gamme n'a pas bougé.
    expect(body.gamme.map((v: { cle: string }) => v.cle)).toEqual(['economique', 'moyen', 'grand']);

    const journal = await prisma.journalReglage.findMany({
      where: { societeId, section: 'listes_crm' },
      select: { libelle: true, motif: true, lot: true },
    });
    expect(journal.map((j) => j.libelle).sort()).toEqual(
      [
        'Standing · Moyen → Confort',
        'Standing · ajout : Très grand',
        'Standing · ordre : Économique, Moyen, Grand → Grand, Confort, Économique',
      ].sort(),
    );
    expect(new Set(journal.map((j) => j.motif))).toEqual(new Set(['Décision CODIR du 10/12']));
    expect(new Set(journal.map((j) => j.lot)).size).toBe(1);

    // Les écrans du CRM voient la nouvelle liste ; la fiche accepte la nouvelle clé.
    const dirgc = api(app, await connecter(app, COMPTES.dirgc));
    const listes = await dirgc.get('/dossiers/listes').expect(200);
    expect(listes.body.standing.map((v: { libelle: string }) => v.libelle)).toEqual([
      'Grand',
      'Confort',
      'Économique',
      'Très grand',
    ]);
  });

  it('suppression, liste sans valeur active ou motif absent : refusés, rien d’écrit', async () => {
    const avant = await prisma.valeurListeCrm.count({ where: { societeId } });
    const actuelle = (await cio.get('/listes-crm').expect(200)).body.gamme as {
      cle: string;
      libelle: string;
      archivee: boolean;
    }[];
    const r1 = await cio.put('/listes-crm/gamme', { motif: 'retrait', valeurs: actuelle.slice(1) }).expect(400);
    expect(r1.body.message).toMatch(/ne se supprime pas/);
    await cio
      .put('/listes-crm/gamme', { motif: 'tout archiver', valeurs: actuelle.map((v) => ({ ...v, archivee: true })) })
      .expect(400);
    await cio.put('/listes-crm/gamme', { motif: '', valeurs: actuelle }).expect(400);
    await cio.put('/listes-crm/inconnue', { motif: 'liste inconnue', valeurs: actuelle }).expect(400);
    expect(await prisma.valeurListeCrm.count({ where: { societeId } })).toBe(avant);
  });

  it('une valeur archivée ici ne se choisit plus sur la fiche', async () => {
    const actuelle = (await cio.get('/listes-crm').expect(200)).body.gamme as {
      cle: string;
      libelle: string;
      archivee: boolean;
    }[];
    await cio
      .put('/listes-crm/gamme', {
        motif: 'Gamme grand abandonnée',
        valeurs: actuelle.map((v) => (v.cle === 'grand' ? { ...v, archivee: true } : v)),
      })
      .expect(200);
    const dossier = await prisma.dossierCrm.findFirstOrThrow({
      where: {
        societeId,
        statut: 'nouveau_projet',
        archiveLe: null,
        // Gamme vide comprise : en SQL, NOT (gamme = 'grand') écarte aussi NULL.
        OR: [{ gamme: null }, { gamme: { not: 'grand' } }],
      },
    });
    const dirgc = api(app, await connecter(app, COMPTES.dirgc));
    await dirgc.patch(`/dossiers/${dossier.id}/fiche`, { gamme: 'grand' }).expect(400);
  });
});

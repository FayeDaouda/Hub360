import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { COMPTES, SLUG, api, connecter, demarrer } from './app';
import { urlBaseE2e } from './base';

// Listes du dossier CRM réglables par société (lot 1 du CRM modulaire,
// 10/12/2026) : la société lit ses listes, la fiche n'accepte qu'une valeur
// active de la liste de la société ; une valeur archivée se garde sur le
// dossier qui la porte mais ne se choisit plus.
describe('Listes du dossier CRM (standing, gamme)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let dirgc: ReturnType<typeof api>;
  let dossierId: string;
  let societeId: string;

  beforeAll(async () => {
    app = await demarrer();
    prisma = new PrismaClient({ datasources: { db: { url: urlBaseE2e() } } });
    societeId = (await prisma.societe.findUniqueOrThrow({ where: { slug: SLUG } })).id;
    dossierId = (
      await prisma.dossierCrm.findFirstOrThrow({
        where: { societeId, statut: 'nouveau_projet', archiveLe: null },
        orderBy: { createdAt: 'asc' },
      })
    ).id;
    dirgc = api(app, await connecter(app, COMPTES.dirgc));
  });
  afterAll(async () => {
    await prisma.valeurListeCrm.updateMany({ where: { societeId }, data: { archiveeLe: null } });
    await prisma.$disconnect();
    await app.close();
  });

  it('la société lit ses listes, dans l’ordre réglé', async () => {
    const { body } = await dirgc.get('/dossiers/listes').expect(200);
    const valeurs = [
      { cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false },
      { cle: 'moyen', libelle: 'Moyen', ordre: 2, archivee: false },
      { cle: 'grand', libelle: 'Grand', ordre: 3, archivee: false },
    ];
    expect(body).toEqual({ standing: valeurs, gamme: valeurs });
  });

  it('la fiche refuse une valeur hors liste et accepte une valeur de la liste', async () => {
    await dirgc.patch(`/dossiers/${dossierId}/fiche`, { standing: 'premium' }).expect(400);
    await dirgc.patch(`/dossiers/${dossierId}/fiche`, { gamme: 'Grand' }).expect(400); // clé, pas libellé
    const { body } = await dirgc
      .patch(`/dossiers/${dossierId}/fiche`, { standing: 'grand', gamme: 'moyen' })
      .expect(200);
    expect(body).toMatchObject({ standing: 'grand', gamme: 'moyen' });
  });

  it('une valeur archivée reste sur le dossier mais ne se choisit plus', async () => {
    await prisma.valeurListeCrm.update({
      where: { societeId_liste_cle: { societeId, liste: 'standing', cle: 'grand' } },
      data: { archiveeLe: new Date() },
    });
    const { body } = await dirgc.get('/dossiers/listes').expect(200);
    expect(body.standing).toContainEqual({ cle: 'grand', libelle: 'Grand', ordre: 3, archivee: true });

    // Le dossier porte « grand » : la renvoyer telle quelle passe.
    await dirgc.patch(`/dossiers/${dossierId}/fiche`, { standing: 'grand' }).expect(200);
    await dirgc.patch(`/dossiers/${dossierId}/fiche`, { standing: 'moyen' }).expect(200);
    // Partie, elle ne revient plus.
    await dirgc.patch(`/dossiers/${dossierId}/fiche`, { standing: 'grand' }).expect(400);
  });
});

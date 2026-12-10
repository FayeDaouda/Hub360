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
  let valeursDeDepart: { standing: string | null; gamme: string | null };
  const crees: string[] = [];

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
    valeursDeDepart = await prisma.dossierCrm.findUniqueOrThrow({
      where: { id: dossierId },
      select: { standing: true, gamme: true },
    });
    dirgc = api(app, await connecter(app, COMPTES.dirgc));
  });
  afterAll(async () => {
    // Dossiers créés ici : retirés (avec leurs notifications) pour ne pas
    // peser sur les autres fichiers de la base partagée.
    await prisma.notification.deleteMany({ where: { dossierCrmId: { in: crees } } });
    await prisma.dossierCrm.deleteMany({ where: { id: { in: crees } } });
    await prisma.valeurListeCrm.updateMany({ where: { societeId }, data: { archiveeLe: null } });
    // Le dossier de démo modifié ici reprend ses valeurs de départ.
    await prisma.dossierCrm.update({ where: { id: dossierId }, data: valeursDeDepart });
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

  // Création d'un dossier (« Nouveau projet ») : mêmes règles que la fiche,
  // vérifiées dans la transaction de création. À ce stade, le standing
  // « grand » est archivé (test précédent).
  describe('à la création du dossier', () => {
    let localiteId: string;
    let clientId: string;
    const corps = (champs: object = {}) => ({
      nature: 'mandat_client',
      localiteId,
      client: { id: clientId },
      apporteur: { type: 'aucun' },
      ...champs,
    });
    const nbDossiers = () => prisma.dossierCrm.count({ where: { societeId } });
    const nbClients = () => prisma.client.count({ where: { societeId } });

    beforeAll(async () => {
      localiteId = (await prisma.localite.findFirstOrThrow({ orderBy: { code: 'asc' } })).id;
      clientId = (await prisma.client.findFirstOrThrow({ where: { societeId }, orderBy: { numero: 'asc' } })).id;
    });

    it('refuse un standing ou une gamme hors liste, et ne crée aucun dossier', async () => {
      const avant = await nbDossiers();
      const { body } = await dirgc.post('/dossiers', corps({ standing: 'premium' })).expect(400);
      expect(body.message).toBe('Valeur de standing inconnue ou archivée : « premium ».');
      await dirgc.post('/dossiers', corps({ standing: 'moyen', gamme: 'inconnue' })).expect(400);
      expect(await nbDossiers()).toBe(avant);
    });

    it('refuse une valeur archivée de la liste', async () => {
      const avant = await nbDossiers();
      const { body } = await dirgc.post('/dossiers', corps({ standing: 'grand' })).expect(400);
      expect(body.message).toBe('Valeur de standing inconnue ou archivée : « grand ».');
      expect(await nbDossiers()).toBe(avant);
    });

    it('refus avec un nouveau client : la transaction est annulée, aucun client créé', async () => {
      const [dossiers, clients] = [await nbDossiers(), await nbClients()];
      await dirgc
        .post(
          '/dossiers',
          corps({ client: { nouveau: { nom: 'Client Refusé E2E', type: 'particulier' } }, gamme: 'premium' }),
        )
        .expect(400);
      expect(await nbDossiers()).toBe(dossiers);
      expect(await nbClients()).toBe(clients);
    });

    it.each([
      ['un libellé au lieu de la clé', 'Moyen'],
      ['une espace', 'haut standing'],
      ['plus de 40 caractères', 'x'.repeat(41)],
    ])('refuse une clé mal formée (%s) dès la validation', async (_cas, cle) => {
      const avant = await nbDossiers();
      const { body } = await dirgc.post('/dossiers', corps({ standing: cle })).expect(400);
      expect(body.message).toEqual(expect.arrayContaining([expect.stringMatching(/^standing /)]));
      expect(await nbDossiers()).toBe(avant);
    });

    it('enregistre les clés de valeurs actives', async () => {
      const { body } = await dirgc.post('/dossiers', corps({ standing: 'moyen', gamme: 'economique' })).expect(201);
      crees.push(body.id);
      expect(body).toMatchObject({ standing: 'moyen', gamme: 'economique', statut: 'nouveau_projet' });
      const enBase = await prisma.dossierCrm.findUniqueOrThrow({ where: { id: body.id } });
      expect(enBase).toMatchObject({ societeId, standing: 'moyen', gamme: 'economique' });
    });
  });

  it('la fiche refuse d’effacer le standing (null) : 400, la valeur reste', async () => {
    // Une valeur se corrige, jamais ne s'efface (ModifierFicheDto).
    const avant = (await prisma.dossierCrm.findUniqueOrThrow({ where: { id: dossierId } })).standing;
    expect(avant).not.toBeNull();
    const { body } = await dirgc.patch(`/dossiers/${dossierId}/fiche`, { standing: null }).expect(400);
    expect(body.message).toBe('Le standing ne s’efface pas : choisis une autre valeur de la liste.');
    const apres = (await prisma.dossierCrm.findUniqueOrThrow({ where: { id: dossierId } })).standing;
    expect(apres).toBe(avant);
  });
});

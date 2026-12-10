import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { addDays, formatDate, todayIso } from '@hub/domain';
import { hacherMotDePasse } from '../../src/auth/mot-de-passe';
import { api, COMPTES, connecter, demarrer, MOT_DE_PASSE, SLUG } from './app';
import { urlBaseE2e } from './base';

// Congés réglables (10/12/2026) : règles de congés payés versionnées avec une
// date d'effet, réglées par le CIO (ou l'admin de la société), communes à
// toutes les sociétés même sans gabarit ; délai de pose appliqué dans Mon espace.
// Toutes les dates sont calculées depuis aujourd'hui (heure de Dakar), comme le
// serveur : le test ne dépend pas du jour où il tourne.

type Programmee = { id: string; valeur: unknown; effetLe: string; motif: string };
type Conge = { cle: string; enService: unknown; depuisLe: string | null; programmees: Programmee[] };
type Reglages = {
  disponible: boolean;
  regles: { cle: string; enService: unknown }[];
  conges: Conge[];
};

// Grey Holding : créée par le seed, sans gabarit (GABARITS_PAR_SOCIETE).
const HOLDING = { slug: 'grey-holding', email: 'admin.conges.holding@hub.group' };
// Motif commun : les versions créées ici se retrouvent au nettoyage.
const MOTIF = 'E2E congés réglables';

const aujourdhui = todayIso();
const annee = Number(aujourdhui.slice(0, 4));
// 1er du mois, `n` mois après le mois en cours (toujours dans le futur pour n ≥ 1).
function premierDuMois(n: number): string {
  const d = new Date(Date.UTC(annee, Number(aujourdhui.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}

const conge = (r: Reglages, cle: string) => r.conges.find((c) => c.cle === cle)!;

describe('Congés réglables', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let cio: ReturnType<typeof api>;
  let greyId: string;
  let holdingId: string;
  let holding: {
    get: (c: string) => request.Test;
    put: (c: string, b?: object) => request.Test;
    post: (c: string, b?: object) => request.Test;
  };
  let holdingAdminId: string;

  beforeAll(async () => {
    app = await demarrer();
    // Explicitement la base de test, jamais celle de backend/.env.
    prisma = new PrismaClient({ datasources: { db: { url: urlBaseE2e() } } });
    cio = api(app, await connecter(app, COMPTES.cio));
    greyId = (await prisma.societe.findUniqueOrThrow({ where: { slug: SLUG } })).id;
    holdingId = (await prisma.societe.findUniqueOrThrow({ where: { slug: HOLDING.slug } })).id;

    // Compte d'administration de Grey Holding (societe_admin), comme le test d'isolation.
    const role = await prisma.role.findFirstOrThrow({ where: { societeId: null, nom: 'societe_admin' } });
    const admin = await prisma.utilisateur.create({
      data: {
        email: HOLDING.email,
        prenom: 'Admin',
        nom: 'Holding',
        motDePasseHash: await hacherMotDePasse(MOT_DE_PASSE),
      },
    });
    holdingAdminId = admin.id;
    await prisma.utilisateurSocieteRole.create({
      data: { utilisateurId: admin.id, societeId: holdingId, roleId: role.id },
    });
    const r = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: HOLDING.email, motDePasse: MOT_DE_PASSE, societeSlug: HOLDING.slug })
      .expect(200);
    const auth = { Authorization: `Bearer ${r.body.access_token}` };
    const s = request(app.getHttpServer());
    const chemin = (c: string) => `/api/societes/${HOLDING.slug}${c}`;
    holding = {
      get: (c) => s.get(chemin(c)).set(auth),
      put: (c, b = {}) => s.put(chemin(c)).set(auth).send(b),
      post: (c, b = {}) => s.post(chemin(c)).set(auth).send(b),
    };
  });

  afterAll(async () => {
    // Remis en l'état pour les autres parcours, même si un test échoue en route :
    // versions et notifications créées ici, jours fériés de Grey Holding.
    // Le journal des réglages, lui, ne se supprime jamais.
    await prisma.versionReglage.deleteMany({ where: { motif: { startsWith: MOTIF } } });
    await prisma.notification.deleteMany({ where: { type: 'reglage_conges_modifie' } });
    await prisma.reglageSociete.deleteMany({ where: { societeId: holdingId, cle: 'jours_feries' } });
    await prisma.$disconnect();
    await app.close();
  });

  describe('programmer une valeur (CIO de Grey Concrete)', () => {
    it('enregistre une valeur datée, visible dans les valeurs programmées, sans changer la valeur en service', async () => {
      const effetLe = premierDuMois(1);
      const r = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · taux`,
          effetLe,
          valeurs: { jours_acquis_par_mois: 2.5 },
        })
        .expect(200);
      const apres = conge(r.body as Reglages, 'jours_acquis_par_mois');
      expect(apres.programmees).toEqual([expect.objectContaining({ valeur: 2.5, effetLe })]);
      // Future : la valeur en service reste celle d'avant (défaut légal).
      expect(apres.enService).toBe(2);

      const lu = (await cio.get('/reglages').expect(200)).body as Reglages;
      expect(conge(lu, 'jours_acquis_par_mois').programmees).toEqual([
        expect.objectContaining({ id: apres.programmees[0].id, valeur: 2.5, effetLe }),
      ]);
    });

    it('prévient la RH et le CEO de la société, pas l’auteur', async () => {
      const [rh, ceo, auteur] = await Promise.all(
        [COMPTES.rh, COMPTES.ceo, COMPTES.cio].map((email) =>
          prisma.utilisateur.findUniqueOrThrow({ where: { email } }),
        ),
      );
      const recus = async (destinataireId: string) =>
        prisma.notification.count({
          where: { societeId: greyId, destinataireId, type: 'reglage_conges_modifie' },
        });
      expect(await recus(rh.id)).toBeGreaterThan(0);
      expect(await recus(ceo.id)).toBeGreaterThan(0);
      expect(await recus(auteur.id)).toBe(0);
    });

    it('refuse une date d’effet qui n’est pas le 1er du mois (400), sans rien enregistrer', async () => {
      const avant = await prisma.versionReglage.count({ where: { societeId: greyId } });
      const r = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · date invalide`,
          effetLe: premierDuMois(1).replace(/-01$/, '-15'),
          valeurs: { decompte_conges: 'ouvres' },
        })
        .expect(400);
      expect(JSON.stringify(r.body.message)).toContain('1er d');
      expect(await prisma.versionReglage.count({ where: { societeId: greyId } })).toBe(avant);
    });

    it('refuse une date d’effet antérieure au 1er janvier de l’année en cours (400)', async () => {
      const avant = await prisma.versionReglage.count({ where: { societeId: greyId } });
      const r = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · année close`,
          effetLe: `${annee - 1}-12-01`,
          valeurs: { decompte_conges: 'ouvres' },
        })
        .expect(400);
      expect(r.body.message).toContain(`au plus tôt le 01/01/${annee}`);
      expect(await prisma.versionReglage.count({ where: { societeId: greyId } })).toBe(avant);
    });

    it('refuse une date d’effet au-delà du 01/12 de l’année + 2 (400)', async () => {
      const avant = await prisma.versionReglage.count({ where: { societeId: greyId } });
      const r = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · trop loin`,
          effetLe: `${annee + 3}-01-01`,
          valeurs: { decompte_conges: 'ouvres' },
        })
        .expect(400);
      expect(r.body.message).toContain(`au plus tard le 01/12/${annee + 2}`);
      expect(await prisma.versionReglage.count({ where: { societeId: greyId } })).toBe(avant);
    });

    it('une nouvelle valeur à une date déjà programmée remplace l’ancienne (correction)', async () => {
      const effetLe = premierDuMois(3);
      const premiere = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · plafond`,
          effetLe,
          valeurs: { plafond_report_conges: 5 },
        })
        .expect(200);
      const ancienne = conge(premiere.body as Reglages, 'plafond_report_conges').programmees[0];
      expect(ancienne).toEqual(expect.objectContaining({ valeur: 5, effetLe }));

      const seconde = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · plafond corrigé`,
          effetLe,
          valeurs: { plafond_report_conges: 10 },
        })
        .expect(200);
      // Une seule valeur programmée à cette date : la nouvelle.
      const programmees = conge(seconde.body as Reglages, 'plafond_report_conges').programmees;
      expect(programmees).toEqual([expect.objectContaining({ valeur: 10, effetLe })]);
      expect(programmees[0].id).not.toBe(ancienne.id);
      // L'ancienne est marquée annulée, jamais effacée ; le journal dit « correction ».
      const v = await prisma.versionReglage.findUniqueOrThrow({ where: { id: ancienne.id } });
      expect(v.annuleLe).not.toBeNull();
      const journal = await prisma.journalReglage.findFirst({
        where: { societeId: greyId, section: 'conges', motif: `${MOTIF} · plafond corrigé` },
      });
      expect(journal?.libelle).toContain('correction');
    });
  });

  describe('droits : réservé au CIO et à l’administration de la société', () => {
    it.each([
      ['la RH', COMPTES.rh],
      ['le CFO', COMPTES.cfo],
      ['un salarié', COMPTES.salarie],
    ])('réglage des congés refusé (403) : %s', async (_qui, email) => {
      const avant = await prisma.versionReglage.count({ where: { societeId: greyId } });
      const compte = api(app, await connecter(app, email));
      await compte
        .put('/reglages/conges', {
          motif: `${MOTIF} · intrusion`,
          effetLe: premierDuMois(3),
          valeurs: { plafond_report_conges: 10 },
        })
        .expect(403);
      await compte.post(`/reglages/conges/versions/${randomUUID()}/annulation`, { motif: 'Intrusion' }).expect(403);
      expect(await prisma.versionReglage.count({ where: { societeId: greyId } })).toBe(avant);
    });
  });

  describe('annuler une valeur programmée', () => {
    let versionId: string;
    beforeAll(async () => {
      const r = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · à annuler`,
          effetLe: premierDuMois(2),
          valeurs: { decompte_conges: 'ouvres' },
        })
        .expect(200);
      versionId = conge(r.body as Reglages, 'decompte_conges').programmees[0].id;
    });

    it('annule une valeur future : elle quitte les valeurs programmées, marquée annulée et tracée au journal', async () => {
      const r = await cio
        .post(`/reglages/conges/versions/${versionId}/annulation`, { motif: 'Erreur de saisie' })
        .expect(201);
      expect(conge(r.body as Reglages, 'decompte_conges').programmees).toEqual([]);
      // Marquée, jamais effacée.
      const v = await prisma.versionReglage.findUniqueOrThrow({ where: { id: versionId } });
      expect(v.annuleLe).not.toBeNull();
      const journal = await prisma.journalReglage.findFirst({
        where: { societeId: greyId, section: 'conges', cle: 'decompte_conges', motif: 'Erreur de saisie' },
      });
      expect(journal?.libelle).toContain('annulé');
    });

    // Une valeur annulée n'est plus active : elle est « introuvable » (choix retenu).
    it('une seconde annulation répond 404 et ne retrace rien', async () => {
      const avant = await prisma.versionReglage.findUniqueOrThrow({ where: { id: versionId } });
      const r = await cio
        .post(`/reglages/conges/versions/${versionId}/annulation`, { motif: 'Seconde annulation' })
        .expect(404);
      expect(r.body.message).toBe('Valeur introuvable.');
      expect(await prisma.journalReglage.count({ where: { societeId: greyId, motif: 'Seconde annulation' } })).toBe(0);
      const apres = await prisma.versionReglage.findUniqueOrThrow({ where: { id: versionId } });
      expect(apres.annuleLe).toEqual(avant.annuleLe);
    });

    it('annule une valeur de l’année en cours déjà en vigueur : la valeur précédente s’applique de nouveau', async () => {
      const effetLe = `${annee}-01-01`;
      const r = await cio
        .put('/reglages/conges', {
          motif: `${MOTIF} · en vigueur`,
          effetLe,
          valeurs: { jours_acquis_par_mois: 2.5 },
        })
        .expect(200);
      const enVigueur = conge(r.body as Reglages, 'jours_acquis_par_mois');
      expect(enVigueur).toEqual(expect.objectContaining({ enService: 2.5, depuisLe: effetLe }));
      const version = await prisma.versionReglage.findFirstOrThrow({
        where: { societeId: greyId, cle: 'jours_acquis_par_mois', effetLe, annuleLe: null },
      });

      const apres = await cio
        .post(`/reglages/conges/versions/${version.id}/annulation`, { motif: 'Taux saisi par erreur' })
        .expect(201);
      expect(conge(apres.body as Reglages, 'jours_acquis_par_mois')).toEqual(
        expect.objectContaining({ enService: 2, depuisLe: null }),
      );
    });

    it('refuse d’annuler la valeur « depuis l’origine » (409)', async () => {
      // Seule la reprise de migration crée une telle valeur : posée ici directement.
      const origine = await prisma.versionReglage.create({
        data: {
          societeId: greyId,
          cle: 'plafond_report_conges',
          valeur: 3,
          effetLe: null,
          motif: `${MOTIF} · origine`,
        },
      });
      await cio.post(`/reglages/conges/versions/${origine.id}/annulation`, { motif: 'Tentative' }).expect(409);
      const v = await prisma.versionReglage.findUniqueOrThrow({ where: { id: origine.id } });
      expect(v.annuleLe).toBeNull();
    });

    it('refuse un identifiant inconnu (404)', async () => {
      await cio.post(`/reglages/conges/versions/${randomUUID()}/annulation`, { motif: 'Inconnue' }).expect(404);
    });
  });

  describe('société sans gabarit (Grey Holding) et isolation', () => {
    const ferie = `${annee + 1}-04-04`;
    let versionHolding: string;

    it('ses réglages ne proposent que les règles RH communes', async () => {
      const r = (await holding.get('/reglages').expect(200)).body as Reglages;
      expect(r.disponible).toBe(false);
      expect(r.regles.map((x) => x.cle)).toEqual(['jours_feries']);
      expect(r.conges.map((c) => c.cle)).toEqual(
        expect.arrayContaining(['jours_acquis_par_mois', 'decompte_conges', 'delai_pose_conges']),
      );
    });

    it('règle ses congés payés', async () => {
      const effetLe = premierDuMois(1);
      const r = await holding
        .put('/reglages/conges', {
          motif: `${MOTIF} · holding`,
          effetLe,
          valeurs: { delai_pose_conges: 'apres_12_mois' },
        })
        .expect(200);
      const programmees = conge(r.body as Reglages, 'delai_pose_conges').programmees;
      expect(programmees).toEqual([expect.objectContaining({ valeur: 'apres_12_mois', effetLe })]);
      versionHolding = programmees[0].id;
      const v = await prisma.versionReglage.findUniqueOrThrow({ where: { id: versionHolding } });
      expect(v.societeId).toBe(holdingId);
    });

    it('règle ses jours fériés', async () => {
      const r = await holding
        .put('/reglages/regles', { motif: `${MOTIF} · fériés`, valeurs: { jours_feries: [ferie] } })
        .expect(200);
      expect((r.body as Reglages).regles.find((x) => x.cle === 'jours_feries')?.enService).toEqual([ferie]);
    });

    it('ne peut pas régler une règle de projet (404), même accompagnée d’une règle commune', async () => {
      await holding
        .put('/reglages/regles', { motif: `${MOTIF} · projet`, valeurs: { alerte_avenant_jours: 10 } })
        .expect(404);
      await holding
        .put('/reglages/regles', {
          motif: `${MOTIF} · projet`,
          valeurs: { jours_feries: [ferie, `${annee + 1}-05-01`], alerte_avenant_jours: 10 },
        })
        .expect(404);
      expect(await prisma.reglageSociete.count({ where: { societeId: holdingId, cle: 'alerte_avenant_jours' } })).toBe(
        0,
      );
      // Rien d'enregistré à moitié : les fériés restent ceux d'avant.
      const r = (await holding.get('/reglages').expect(200)).body as Reglages;
      expect(r.regles.find((x) => x.cle === 'jours_feries')?.enService).toEqual([ferie]);
    });

    it('ses réglages n’apparaissent pas chez Grey Concrete', async () => {
      const grey = (await cio.get('/reglages').expect(200)).body as Reglages;
      const ids = grey.conges.flatMap((c) => c.programmees.map((p) => p.id));
      expect(ids).not.toContain(versionHolding);
      expect(conge(grey, 'delai_pose_conges').programmees).toEqual([]);
      expect(grey.regles.find((x) => x.cle === 'jours_feries')?.enService).not.toContain(ferie);
    });

    it('le CIO de Grey Concrete ne peut pas annuler une valeur de Grey Holding (404)', async () => {
      await cio.post(`/reglages/conges/versions/${versionHolding}/annulation`, { motif: 'Hors société' }).expect(404);
      const v = await prisma.versionReglage.findUniqueOrThrow({ where: { id: versionHolding } });
      expect(v.annuleLe).toBeNull();
    });

    it('l’administration de Grey Holding ne peut pas régler les congés de Grey Concrete (403)', async () => {
      const s = request(app.getHttpServer());
      const jeton = (
        await s
          .post('/api/auth/login')
          .send({ email: HOLDING.email, motDePasse: MOT_DE_PASSE, societeSlug: HOLDING.slug })
          .expect(200)
      ).body.access_token as string;
      await s
        .put(`/api/societes/${SLUG}/reglages/conges`)
        .set('Authorization', `Bearer ${jeton}`)
        .send({ motif: `${MOTIF} · intrusion`, effetLe: premierDuMois(1), valeurs: { decompte_conges: 'ouvres' } })
        .expect(403);
      expect(await prisma.versionReglage.count({ where: { societeId: greyId, creeParId: holdingAdminId } })).toBe(0);
    });
  });

  describe('délai de pose dans Mon espace (règle par défaut : après la période d’essai)', () => {
    let salarie: ReturnType<typeof api>;
    let dossier: { id: string; dateEntree: string | null; finEssai: string | null };
    const finEssai = addDays(aujourdhui, 120);
    const debut = addDays(aujourdhui, 40);
    const fin = addDays(aujourdhui, 44);

    beforeAll(async () => {
      const compte = await prisma.utilisateur.findUniqueOrThrow({ where: { email: COMPTES.salarie } });
      // Même recherche que Mon espace (ouDossierDuCompte).
      dossier = await prisma.dossierPersonnel.findFirstOrThrow({
        where: {
          archiveLe: null,
          OR: [{ utilisateurId: compte.id }, { collaborateur: { utilisateurId: compte.id } }],
        },
        select: { id: true, dateEntree: true, finEssai: true },
      });
      // Entré il y a un mois, encore en période d'essai pour 4 mois.
      await prisma.dossierPersonnel.update({
        where: { id: dossier.id },
        data: { dateEntree: addDays(aujourdhui, -30), finEssai },
      });
      salarie = api(app, await connecter(app, COMPTES.salarie));
    });

    afterAll(async () => {
      await prisma.demandeAbsence.deleteMany({
        where: { dossierId: dossier.id, dateDebut: { gte: debut }, commentaire: { startsWith: MOTIF } },
      });
      await prisma.dossierPersonnel.update({
        where: { id: dossier.id },
        data: { dateEntree: dossier.dateEntree, finEssai: dossier.finEssai },
      });
    });

    it('Mon espace annonce la date à partir de laquelle un congé payé est posable', async () => {
      const r = await salarie.get('/mon-espace/demandes').expect(200);
      expect(r.body.solde.posable).toEqual(expect.objectContaining({ aPartirDu: addDays(finEssai, 1) }));
    });

    it('refuse un congé payé pendant la période d’essai (400), sans créer de demande', async () => {
      const r = await salarie
        .post('/mon-espace/absences', {
          type: 'conge_paye',
          dateDebut: debut,
          dateFin: fin,
          commentaire: `${MOTIF} · congé payé`,
        })
        .expect(400);
      expect(r.body.message).toMatch(
        new RegExp(
          `^Vos congés payés peuvent commencer à partir du ${formatDate(addDays(finEssai, 1))} ` +
            `\\(fin de votre période d'essai le ${formatDate(finEssai)}\\)\\. ` +
            'Vous pouvez déjà en faire la demande pour des dates à partir de celle-ci\\.',
        ),
      );
      expect(
        await prisma.demandeAbsence.count({ where: { dossierId: dossier.id, type: 'conge_paye', dateDebut: debut } }),
      ).toBe(0);
    });

    it('accepte une maladie pendant la période d’essai', async () => {
      const r = await salarie
        .post('/mon-espace/absences', {
          type: 'maladie',
          dateDebut: debut,
          dateFin: fin,
          commentaire: `${MOTIF} · maladie`,
        })
        .expect(201);
      expect(r.body).toEqual(expect.objectContaining({ type: 'maladie', dateDebut: debut, dateFin: fin }));
      expect(r.body.jours).toBeGreaterThan(0);
    });
  });
});

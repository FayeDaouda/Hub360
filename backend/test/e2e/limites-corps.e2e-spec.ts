import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { COMPTES, connecter, demarrer } from './app';

// Taille des corps (diagnostic du 10/12/2026) : routes publiques et de
// connexion sans fichier bornées à 1 Mo (3 Mo pour la signature d'un
// contrat) ; 30 Mo partout ailleurs, fichiers en data URI.
const corpsDe = (octets: number) => ({ remplissage: 'x'.repeat(octets) });
const MO = 1024 * 1024;

describe('Taille maximale des corps de requête', () => {
  let app: INestApplication;
  let jeton: string;
  beforeAll(async () => {
    app = await demarrer();
    jeton = await connecter(app, COMPTES.cio);
  });
  afterAll(() => app.close());

  it.each([
    ['connexion', '/api/auth/login'],
    ['mot de passe oublié', '/api/auth/mot-de-passe-oublie'],
    ['activation d’un compte', '/api/auth/activation'],
    ['double authentification', '/api/auth/double-facteur/preparation'],
    ['réponse publique à un devis', '/api/devis-public/jeton-inconnu/reponse'],
  ])('%s : au-delà de 1 Mo → 413', async (_cas, chemin) => {
    await request(app.getHttpServer())
      .post(chemin)
      .send(corpsDe(2 * MO))
      .expect(413);
  });

  it('connexion : un corps ordinaire passe toujours', async () => {
    const r = await request(app.getHttpServer()).post('/api/auth/login').send({ email: 'x@y.z', motDePasse: 'abc' });
    expect(r.status).not.toBe(413);
  });

  it('signature publique d’un contrat : un tracé de 2 Mo passe, au-delà de 3 Mo → 413', async () => {
    const passe = await request(app.getHttpServer())
      .post('/api/contrats-public/jeton-inconnu/signature')
      .send(corpsDe(2.5 * MO));
    expect(passe.status).not.toBe(413);
    await request(app.getHttpServer())
      .post('/api/contrats-public/jeton-inconnu/signature')
      .send(corpsDe(4 * MO))
      .expect(413);
  });

  it('routes avec fichiers : la photo de profil (sous /auth/moi) garde 30 Mo', async () => {
    const r = await request(app.getHttpServer())
      .put('/api/auth/moi/photo')
      .set({ Authorization: `Bearer ${jeton}` })
      .send(corpsDe(5 * MO));
    expect(r.status).not.toBe(413);
  });
});

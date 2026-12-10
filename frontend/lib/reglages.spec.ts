import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiSociete } from './client-api';
import {
  afficher,
  annulerConges,
  enregistrerConges,
  valeurCongesAu,
  versionCongesAu,
  type TypeValeur,
} from './reglages';

vi.mock('./client-api', () => ({ apiSociete: vi.fn() }));
const api = vi.mocked(apiSociete);

const reglage = (valeur: TypeValeur) => ({ valeur });
const TAUX = reglage({ type: 'decimal', min: 0, max: 5, unite: 'j/mois' });

// Réglages · Congés payés (10/12/2026) : un taux décimal s'affiche en
// français (« 2,08 j/mois »), comme le journal côté serveur.
describe('afficher · nombre décimal', () => {
  it('affiche « 2,08 j/mois » avec une virgule décimale et son unité', () => {
    expect(afficher(TAUX, 2.08)).toBe('2,08 j/mois');
  });

  it('affiche un taux entier sans décimale : « 2 j/mois »', () => {
    expect(afficher(TAUX, 2)).toBe('2 j/mois');
  });

  it('affiche « 2,5 j/mois » sans zéro inutile', () => {
    expect(afficher(TAUX, 2.5)).toBe('2,5 j/mois');
  });

  it('affiche le nombre seul, en français, quand le réglage n’a pas d’unité', () => {
    expect(afficher(reglage({ type: 'decimal', min: 0, max: 5 }), 1.75)).toBe('1,75');
  });

  it('affiche « à fixer » quand aucune valeur n’est en service', () => {
    expect(afficher(TAUX, null)).toBe('à fixer');
  });

  it('garde l’affichage des entiers avec unité (plafond de report « 10 j »)', () => {
    expect(afficher(reglage({ type: 'entier', min: 0, max: 60, unite: 'j' }), 10)).toBe('10 j');
  });
});

// Contrat d'API des congés payés : date d'effet à l'enregistrement, motif à l'annulation.
describe('enregistrerConges et annulerConges', () => {
  beforeEach(() => api.mockReset());

  it('enregistre par PUT /reglages/conges avec motif, date d’effet et valeurs', async () => {
    api.mockResolvedValue({ disponible: true });
    const corps = { motif: 'Accord d’entreprise', effetLe: '2027-01-01', valeurs: { jours_acquis_par_mois: 2.5 } };
    await enregistrerConges('gc', corps);
    expect(api).toHaveBeenCalledWith('gc', '/reglages/conges', { method: 'PUT', body: corps });
  });

  it('annule une valeur par POST /reglages/conges/versions/:id/annulation avec le motif', async () => {
    api.mockResolvedValue({ disponible: true });
    await annulerConges('gc', 'v9', 'Erreur de saisie');
    expect(api).toHaveBeenCalledWith('gc', '/reglages/conges/versions/v9/annulation', {
      method: 'POST',
      body: { motif: 'Erreur de saisie' },
    });
  });
});

// Valeur en vigueur à une date (10/12/2026) : même règle que versionAu côté
// serveur. Une date d'effet null vaut « depuis l'origine », plus ancienne que
// toute version datée ; sans version applicable, la valeur par défaut.
describe('versionCongesAu et valeurCongesAu', () => {
  const ORIGINE = { id: 'V0', valeur: 24, effetLe: null };
  const JANVIER = { id: 'V1', valeur: 10, effetLe: '2027-01-01' };
  const JUILLET = { id: 'V2', valeur: 5, effetLe: '2027-07-01' };
  const historique = (...versions: { id: string; valeur: unknown; effetLe: string | null }[]) => ({
    defaut: 0,
    versions,
  });

  it('sans aucune version, ne retient rien et rend la valeur par défaut', () => {
    expect(versionCongesAu(historique(), '2027-03-01')).toBeNull();
    expect(valeurCongesAu(historique(), '2027-03-01')).toBe(0);
  });

  it('une version « depuis l’origine » s’applique à toute date', () => {
    expect(versionCongesAu(historique(ORIGINE), '1990-01-01')).toBe(ORIGINE);
    expect(valeurCongesAu(historique(ORIGINE), '2030-12-31')).toBe(24);
  });

  it('avant la première date d’effet, la version « depuis l’origine » reste en vigueur', () => {
    expect(valeurCongesAu(historique(ORIGINE, JANVIER), '2026-12-31')).toBe(24);
  });

  it('une version datée s’applique dès son jour d’effet (borne comprise)', () => {
    expect(versionCongesAu(historique(ORIGINE, JANVIER), '2027-01-01')).toBe(JANVIER);
  });

  it('retient la version la plus récente dont la date d’effet est passée', () => {
    const h = historique(ORIGINE, JANVIER, JUILLET);
    expect(valeurCongesAu(h, '2027-06-30')).toBe(10);
    expect(valeurCongesAu(h, '2027-07-01')).toBe(5);
    expect(valeurCongesAu(h, '2028-01-01')).toBe(5);
  });

  it('ne dépend pas de l’ordre reçu (« depuis l’origine » en dernier, comme un tri SQL)', () => {
    const h = historique(JUILLET, JANVIER, ORIGINE);
    expect(valeurCongesAu(h, '2026-06-01')).toBe(24);
    expect(valeurCongesAu(h, '2027-02-01')).toBe(10);
    expect(valeurCongesAu(h, '2027-08-01')).toBe(5);
    // La liste d'origine n'est pas réordonnée.
    expect(h.versions.map((v) => v.id)).toEqual(['V2', 'V1', 'V0']);
  });

  it('avant une seule version datée et sans « origine », rend la valeur par défaut', () => {
    expect(versionCongesAu(historique(JUILLET), '2027-06-30')).toBeNull();
    expect(
      valeurCongesAu(
        { defaut: 'ouvrables', versions: [{ id: 'D', valeur: 'ouvres', effetLe: '2027-07-01' }] },
        '2027-06-30',
      ),
    ).toBe('ouvrables');
  });
});

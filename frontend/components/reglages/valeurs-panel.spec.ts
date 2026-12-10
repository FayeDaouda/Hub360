import { describe, expect, it } from 'vitest';
import type { TypeValeur } from '@/lib/reglages';
import { versSaisie, versValeur } from './valeurs-panel';

// Saisie d'un nombre décimal (taux d'acquisition des congés, 10/12/2026) :
// virgule française acceptée, deux décimales au plus, dans les bornes. Le
// serveur revalide tout ; ici, l'erreur doit être lisible avant l'envoi.
const TAUX = { valeur: { type: 'decimal', min: 0, max: 5, unite: 'j/mois' } as TypeValeur, enService: 2 };
const lire = (saisie: string) => versValeur(TAUX, saisie);

describe('versValeur · nombre décimal', () => {
  describe('saisies acceptées', () => {
    it('accepte la virgule décimale : « 2,5 » donne 2,5', () => {
      expect(lire('2,5')).toEqual({ valeur: 2.5 });
    });

    it('accepte aussi le point décimal : « 2.08 » donne 2,08', () => {
      expect(lire('2.08')).toEqual({ valeur: 2.08 });
    });

    it('ignore les espaces autour et dans la saisie', () => {
      expect(lire(' 2,08 ')).toEqual({ valeur: 2.08 });
      expect(lire('2, 5')).toEqual({ valeur: 2.5 });
    });

    it('accepte deux décimales sans erreur d’arrondi (0,29 ; 1,1 ; 4,35)', () => {
      expect(lire('0,29')).toEqual({ valeur: 0.29 });
      expect(lire('1,1')).toEqual({ valeur: 1.1 });
      expect(lire('4,35')).toEqual({ valeur: 4.35 });
    });

    it('accepte les bornes elles-mêmes : 0 et 5', () => {
      expect(lire('0')).toEqual({ valeur: 0 });
      expect(lire('5')).toEqual({ valeur: 5 });
    });
  });

  describe('saisies refusées', () => {
    it('refuse plus de deux décimales', () => {
      expect(lire('2,083')).toEqual({ erreur: 'deux décimales au plus' });
    });

    it('refuse une valeur au-dessus du maximum', () => {
      expect(lire('5,01')).toEqual({ erreur: 'entre 0 et 5' });
    });

    it('refuse une valeur négative', () => {
      expect(lire('-0,5')).toEqual({ erreur: 'entre 0 et 5' });
    });

    it('refuse une saisie vide ou faite d’espaces', () => {
      expect(lire('')).toEqual({ erreur: 'nombre attendu, par exemple 2,5' });
      expect(lire('   ')).toEqual({ erreur: 'nombre attendu, par exemple 2,5' });
    });

    it('refuse un texte qui n’est pas un nombre', () => {
      expect(lire('deux')).toEqual({ erreur: 'nombre attendu, par exemple 2,5' });
      expect(lire('2,5,1')).toEqual({ erreur: 'nombre attendu, par exemple 2,5' });
    });
  });
});

// Valeur en service présentée dans le champ : virgule décimale française.
describe('versSaisie · nombre décimal', () => {
  it('présente 2,08 avec une virgule dans le champ', () => {
    expect(versSaisie({ ...TAUX, enService: 2.08 })).toBe('2,08');
  });

  it('présente un taux entier sans décimale', () => {
    expect(versSaisie({ ...TAUX, enService: 2 })).toBe('2');
  });

  it('laisse le champ vide sans valeur en service', () => {
    expect(versSaisie({ ...TAUX, enService: null })).toBe('');
  });

  it('relue par versValeur, la saisie présentée redonne la même valeur', () => {
    expect(versValeur(TAUX, versSaisie({ ...TAUX, enService: 2.08 }))).toEqual({ valeur: 2.08 });
  });
});

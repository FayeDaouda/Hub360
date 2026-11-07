import { describe, expect, it } from 'vitest';
import { TAUX_TVA_DEFAUT, tauxTvaSaisi } from './types';

// Taux de TVA saisi dans un formulaire (audit du 07/11/2026) : le défaut
// seulement si le champ est vide ou illisible — une exonération (0) reste 0.
describe('tauxTvaSaisi', () => {
  it('prend le taux par défaut (18) quand le champ est vide', () => {
    expect(TAUX_TVA_DEFAUT).toBe(18);
    expect(tauxTvaSaisi('')).toBe(18);
  });

  it('prend le taux par défaut quand le champ ne contient que des espaces', () => {
    expect(tauxTvaSaisi('   ')).toBe(18);
  });

  it('garde 0 quand la facture est exonérée', () => {
    expect(tauxTvaSaisi('0')).toBe(0);
    expect(tauxTvaSaisi(' 0 ')).toBe(0);
  });

  it('garde le taux saisi', () => {
    expect(tauxTvaSaisi('10')).toBe(10);
  });

  it('accepte la virgule décimale française', () => {
    expect(tauxTvaSaisi('5,5')).toBe(5.5);
    expect(tauxTvaSaisi('5.5')).toBe(5.5);
  });

  it('prend le taux par défaut quand la saisie est illisible', () => {
    expect(tauxTvaSaisi('abc')).toBe(18);
    expect(tauxTvaSaisi('5,5,5')).toBe(18);
    expect(tauxTvaSaisi('Infinity')).toBe(18);
  });
});

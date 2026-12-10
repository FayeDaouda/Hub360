import { describe, expect, it, vi } from 'vitest';
import { joursDemande } from './demandes';

vi.mock('./client-api', () => ({ apiSociete: vi.fn() }));

// Jours d'une demande d'absence (Réglages › Congés payés, 10/12/2026) : le
// nombre en français, suivi du type de jours de la règle en vigueur à son
// premier jour.
describe('joursDemande', () => {
  it('affiche « 3 j ouvrables » pour une demande comptée en jours ouvrables', () => {
    expect(joursDemande({ jours: 3, decompte: 'ouvrables' })).toBe('3 j ouvrables');
  });

  it('affiche « 2,5 j ouvrés » avec une virgule décimale pour une demande en jours ouvrés', () => {
    expect(joursDemande({ jours: 2.5, decompte: 'ouvres' })).toBe('2,5 j ouvrés');
  });

  it('affiche « 1 j ouvrables » pour une seule journée (libellé inchangé)', () => {
    expect(joursDemande({ jours: 1, decompte: 'ouvrables' })).toBe('1 j ouvrables');
  });

  it('affiche « 0 j ouvrés » pour une demande sans jour décompté (fériés seulement)', () => {
    expect(joursDemande({ jours: 0, decompte: 'ouvres' })).toBe('0 j ouvrés');
  });
});

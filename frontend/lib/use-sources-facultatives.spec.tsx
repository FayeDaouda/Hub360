import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './client-api';
import { estAbsenceNormale, useSourcesFacultatives } from './use-sources-facultatives';

// Tableau de bord : une source refusée disparaît sans bruit, une panne se voit
// et se relance (diagnostic du 10/12/2026).
describe('estAbsenceNormale', () => {
  it.each([401, 403, 404])('refus attendu : %i', (status) => {
    expect(estAbsenceNormale(new ApiError('refusé', status))).toBe(true);
  });

  it.each([
    ['erreur serveur', new ApiError('Erreur 500', 500)],
    ['service indisponible', new ApiError('Erreur 503', 503)],
    ['conflit', new ApiError('Conflit', 409)],
    ['réseau coupé', new TypeError('Failed to fetch')],
  ])('panne : %s', (_cas, e) => {
    expect(estAbsenceNormale(e)).toBe(false);
  });
});

describe('useSourcesFacultatives', () => {
  it('refus : la source est vidée, aucune panne signalée', () => {
    const { result } = renderHook(() => useSourcesFacultatives());
    const vider = vi.fn();
    act(() => result.current.siEchec(vider)(new ApiError('Interdit', 403)));
    expect(vider).toHaveBeenCalledTimes(1);
    expect(result.current.enPanne).toBe(false);
  });

  it('panne : la source est vidée et la panne signalée ; « Réessayer » l’efface et relance', () => {
    const { result } = renderHook(() => useSourcesFacultatives());
    const vider = vi.fn();
    act(() => result.current.siEchec(vider)(new TypeError('Failed to fetch')));
    expect(vider).toHaveBeenCalledTimes(1);
    expect(result.current.enPanne).toBe(true);
    const avant = result.current.essai;
    act(() => result.current.reessayer());
    expect(result.current.enPanne).toBe(false);
    expect(result.current.essai).toBe(avant + 1);
  });
});

import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as clientApi from './client-api';
import { libelleListe, ListesCrmProvider, useListesCrm, valeursProposees, type ListesCrm } from './listes-crm';

const LISTES: ListesCrm = {
  standing: [
    { cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false },
    { cle: 'luxe', libelle: 'Luxe', ordre: 2, archivee: true },
  ],
  gamme: [{ cle: 'moyen', libelle: 'Moyen', ordre: 1, archivee: false }],
};

afterEach(() => vi.restoreAllMocks());

describe('listes du dossier CRM', () => {
  it('libellé d’une clé, archivée comprise ; la clé tant que les listes manquent', () => {
    expect(libelleListe(LISTES, 'standing', 'economique')).toBe('Économique');
    expect(libelleListe(LISTES, 'standing', 'luxe')).toBe('Luxe');
    expect(libelleListe(LISTES, 'gamme', 'inconnue')).toBe('inconnue');
    expect(libelleListe(null, 'gamme', 'moyen')).toBe('moyen');
  });

  it('valeurs proposées : actives, plus l’archivée que le dossier porte', () => {
    expect(valeursProposees(LISTES, 'standing', null).map((v) => v.cle)).toEqual(['economique']);
    expect(valeursProposees(LISTES, 'standing', 'luxe').map((v) => v.cle)).toEqual(['economique', 'luxe']);
    expect(valeursProposees(null, 'standing', 'luxe').map((v) => v.cle)).toEqual(['luxe']);
    expect(valeursProposees(null, 'standing', null)).toEqual([]);
  });

  it('le fournisseur charge les listes de la société une fois', async () => {
    const appel = vi.spyOn(clientApi, 'apiSociete').mockResolvedValue(LISTES);
    function Lecteur() {
      const listes = useListesCrm();
      return <span>{listes ? libelleListe(listes, 'gamme', 'moyen') : 'chargement'}</span>;
    }
    render(
      <ListesCrmProvider slug="grey-concrete">
        <Lecteur />
      </ListesCrmProvider>,
    );
    await waitFor(() => expect(screen.getByText('Moyen')).toBeTruthy());
    expect(appel).toHaveBeenCalledTimes(1);
    expect(appel).toHaveBeenCalledWith('grey-concrete', '/dossiers/listes');
  });

  it('lecture refusée : les listes restent absentes, sans erreur', async () => {
    vi.spyOn(clientApi, 'apiSociete').mockRejectedValue(new clientApi.ApiError('refus', 403));
    function Lecteur() {
      return <span>{useListesCrm() ? 'listes' : 'aucune'}</span>;
    }
    render(
      <ListesCrmProvider slug="grey-concrete">
        <Lecteur />
      </ListesCrmProvider>,
    );
    await waitFor(() => expect(screen.getByText('aucune')).toBeTruthy());
  });
});

describe('listes du dossier CRM · cas limites', () => {
  it('valeur que le dossier porte mais absente de la liste : proposée telle quelle', () => {
    expect(valeursProposees(LISTES, 'gamme', 'ancienne').map((v) => v.cle)).toEqual(['moyen', 'ancienne']);
  });

  it('chargement en échec (hors refus) : un second essai', async () => {
    vi.useFakeTimers();
    const appel = vi
      .spyOn(clientApi, 'apiSociete')
      .mockRejectedValueOnce(new clientApi.ApiError('panne', 500))
      .mockResolvedValueOnce(LISTES);
    function Lecteur() {
      const listes = useListesCrm();
      return <span>{listes ? 'listes' : 'aucune'}</span>;
    }
    render(
      <ListesCrmProvider slug="grey-concrete">
        <Lecteur />
      </ListesCrmProvider>,
    );
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByText('listes')).toBeTruthy());
    expect(appel).toHaveBeenCalledTimes(2);
  });

  it('lecture du CRM refusée (403) : pas de second essai', async () => {
    vi.useFakeTimers();
    const appel = vi.spyOn(clientApi, 'apiSociete').mockRejectedValue(new clientApi.ApiError('refus', 403));
    render(
      <ListesCrmProvider slug="grey-concrete">
        <span />
      </ListesCrmProvider>,
    );
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    expect(appel).toHaveBeenCalledTimes(1);
  });
});

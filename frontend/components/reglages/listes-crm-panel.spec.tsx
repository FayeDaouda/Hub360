import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as listesCrm from '@/lib/listes-crm';
import type { ListesCrm } from '@/lib/listes-crm';
import { compterModifications, ListesCrmPanel } from './listes-crm-panel';

// Réglages › Administration › Listes du CRM (lot 1b) : édition d'une liste,
// motif obligatoire, la liste entière part au serveur dans l'ordre voulu.

vi.setConfig({ testTimeout: 30_000 });

const ECHELLE = [
  { cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false },
  { cle: 'moyen', libelle: 'Moyen', ordre: 2, archivee: false },
  { cle: 'grand', libelle: 'Grand', ordre: 3, archivee: false },
];
const LISTES: ListesCrm = { standing: ECHELLE, gamme: ECHELLE };

afterEach(() => vi.restoreAllMocks());

function monter() {
  vi.spyOn(listesCrm, 'getListesCrmReglages').mockResolvedValue(LISTES);
  const maj = vi.spyOn(listesCrm, 'majListeCrm').mockImplementation(async (_slug, liste, corps) => ({
    ...LISTES,
    [liste]: corps.valeurs.map((v, i) => ({
      cle: v.cle ?? 'tres_grand',
      libelle: v.libelle,
      ordre: i + 1,
      archivee: v.archivee,
    })),
  }));
  render(<ListesCrmPanel slug="grey-concrete" />);
  return maj;
}

describe('compterModifications', () => {
  const lignes = () => ECHELLE.map((v) => ({ id: v.cle, cle: v.cle, libelle: v.libelle, archivee: v.archivee }));

  it('rien de changé : 0 ; espaces en trop ignorés', () => {
    expect(compterModifications(LISTES, 'standing', lignes())).toBe(0);
    expect(
      compterModifications(
        LISTES,
        'standing',
        lignes().map((l) => ({ ...l, libelle: ` ${l.libelle} ` })),
      ),
    ).toBe(0);
  });

  it('ajout, renommage, archivage, nouvel ordre : un chacun', () => {
    const [e, m, g] = lignes();
    expect(
      compterModifications(LISTES, 'standing', [
        { ...g, archivee: true },
        { ...m, libelle: 'Confort' },
        e,
        { id: 'n', libelle: 'Très grand', archivee: false },
      ]),
    ).toBe(4);
  });
});

describe('ListesCrmPanel', () => {
  it('affiche la liste du standing avec ses clés', async () => {
    monter();
    expect(await screen.findByLabelText('Libellé de Moyen')).toHaveProperty('value', 'Moyen');
    expect(screen.getByText('Clé enregistrée sur les dossiers : grand')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Aucune modification/ })).toHaveProperty('disabled', true);
  });

  it('renomme, ajoute, réordonne puis enregistre avec un motif : la liste entière part', async () => {
    const user = userEvent.setup();
    const maj = monter();
    const champ = await screen.findByLabelText('Libellé de Moyen');
    await user.clear(champ);
    await user.type(champ, 'Confort');
    await user.type(screen.getByLabelText('Nouvelle valeur de standing'), 'Très grand{Enter}');
    await user.click(screen.getByRole('button', { name: 'Monter Grand' }));

    // Enregistrer exige un motif.
    const enregistrer = screen.getByRole('button', { name: /Enregistrer · 3/ });
    expect(enregistrer).toHaveProperty('disabled', true);
    await user.type(screen.getByLabelText('Motif de la modification'), 'Décision CODIR');
    await user.click(enregistrer);

    await waitFor(() => expect(maj).toHaveBeenCalledTimes(1));
    expect(maj).toHaveBeenCalledWith('grey-concrete', 'standing', {
      motif: 'Décision CODIR',
      valeurs: [
        { cle: 'economique', libelle: 'Économique', archivee: false },
        { cle: 'grand', libelle: 'Grand', archivee: false },
        { cle: 'moyen', libelle: 'Confort', archivee: false },
        { libelle: 'Très grand', archivee: false },
      ],
    });
    // Enregistré : plus rien en attente.
    await waitFor(() => expect(screen.getByRole('button', { name: /Aucune modification/ })).toBeTruthy());
  });

  it('archiver une valeur existante ; une nouvelle valeur se retire, elle ne s’archive pas', async () => {
    const user = userEvent.setup();
    monter();
    await screen.findByLabelText('Libellé de Grand');
    const ligneGrand = screen.getByLabelText('Libellé de Grand').closest('li')!;
    await user.click(within(ligneGrand).getByRole('button', { name: 'Archiver' }));
    expect(within(ligneGrand).getByText('Archivée')).toBeTruthy();
    expect(within(ligneGrand).getByRole('button', { name: 'Rétablir' })).toBeTruthy();

    await user.type(screen.getByLabelText('Nouvelle valeur de standing'), 'Luxe{Enter}');
    const ligneLuxe = screen.getByLabelText('Libellé de la nouvelle valeur').closest('li')!;
    await user.click(within(ligneLuxe).getByRole('button', { name: 'Retirer' }));
    expect(screen.queryByLabelText('Libellé de la nouvelle valeur')).toBeNull();
  });

  it('la gamme se modifie à part', async () => {
    const user = userEvent.setup();
    monter();
    await screen.findByLabelText('Libellé de Moyen');
    await user.click(screen.getByRole('button', { name: 'Gamme' }));
    expect(screen.getByLabelText('Nouvelle valeur de gamme')).toBeTruthy();
  });
});

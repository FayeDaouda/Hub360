import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/client-api';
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

function monter(onModifie?: () => void) {
  const lire = vi.spyOn(listesCrm, 'getListesCrmReglages').mockResolvedValue(LISTES);
  const maj = vi.spyOn(listesCrm, 'majListeCrm').mockImplementation(async (_slug, liste, corps) => ({
    ...LISTES,
    [liste]: corps.valeurs.map((v, i) => ({
      cle: v.cle ?? 'tres_grand',
      libelle: v.libelle,
      ordre: i + 1,
      archivee: v.archivee,
    })),
  }));
  render(<ListesCrmPanel slug="grey-concrete" onModifie={onModifie} />);
  return Object.assign(maj, { lire });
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
      // La liste telle que l'écran l'a chargée : le serveur refuse si elle a
      // changé depuis.
      attendu: ECHELLE.map(({ cle, libelle, archivee }) => ({ cle, libelle, archivee })),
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

// Cas limites du lot 1b : Annuler, erreurs du serveur, bornes de l'ordre,
// rétablissement.
describe('ListesCrmPanel · Annuler', () => {
  it('Annuler remet la liste du serveur et ne laisse rien en attente', async () => {
    const user = userEvent.setup();
    monter();
    const champ = await screen.findByLabelText('Libellé de Moyen');
    const annuler = screen.getByRole('button', { name: /Annuler/ });
    expect(annuler).toBeDisabled();

    await user.clear(champ);
    await user.type(champ, 'Confort');
    await user.type(screen.getByLabelText('Nouvelle valeur de standing'), 'Luxe{Enter}');
    await user.click(screen.getByRole('button', { name: 'Monter Grand' }));
    expect(screen.getByRole('button', { name: /Enregistrer · 3/ })).toBeTruthy();

    await user.click(annuler);
    expect(screen.getByLabelText('Libellé de Moyen')).toHaveValue('Moyen');
    expect(screen.queryByLabelText('Libellé de la nouvelle valeur')).toBeNull();
    expect(screen.getAllByLabelText(/^Libellé de /).map((c) => (c as HTMLInputElement).value)).toEqual([
      'Économique',
      'Moyen',
      'Grand',
    ]);
    expect(screen.getByRole('button', { name: /Aucune modification/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Annuler/ })).toBeDisabled();
  });

  it('Annuler ne touche que la liste affichée : le brouillon de l’autre liste reste', async () => {
    const user = userEvent.setup();
    monter();
    const champ = await screen.findByLabelText('Libellé de Moyen');
    await user.clear(champ);
    await user.type(champ, 'Confort');

    // Le standing signale ses modifications en attente.
    expect(screen.getByRole('button', { name: 'Standing •' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Gamme' }));
    await user.type(screen.getByLabelText('Nouvelle valeur de gamme'), 'Premium{Enter}');
    await user.click(screen.getByRole('button', { name: /Annuler/ }));
    expect(screen.queryByLabelText('Libellé de la nouvelle valeur')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Standing •' }));
    expect(screen.getByLabelText('Libellé de Moyen')).toHaveValue('Confort');
    expect(screen.getByRole('button', { name: /Enregistrer · 1/ })).toBeTruthy();
  });

  it('descendre puis remonter la même valeur : rien en attente', async () => {
    const user = userEvent.setup();
    monter();
    await screen.findByLabelText('Libellé de Moyen');
    await user.click(screen.getByRole('button', { name: 'Descendre Moyen' }));
    expect(screen.getByRole('button', { name: /Enregistrer · 1/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Monter Moyen' }));
    expect(screen.getByRole('button', { name: /Aucune modification/ })).toBeDisabled();
  });
});

describe('ListesCrmPanel · erreurs du serveur', () => {
  async function enregistrerUnRenommage(user: ReturnType<typeof userEvent.setup>) {
    const champ = await screen.findByLabelText('Libellé de Moyen');
    await user.clear(champ);
    await user.type(champ, 'Confort');
    await user.type(screen.getByLabelText('Motif de la modification'), 'Décision CODIR');
    await user.click(screen.getByRole('button', { name: /Enregistrer · 1/ }));
  }

  it('refus du serveur : son message s’affiche et le brouillon est gardé pour réessayer', async () => {
    const user = userEvent.setup();
    const maj = monter();
    maj.mockRejectedValueOnce(new ApiError('« Confort » figure deux fois dans la liste Standing.', 400));
    await enregistrerUnRenommage(user);

    expect(await screen.findByText('« Confort » figure deux fois dans la liste Standing.')).toBeTruthy();
    expect(screen.getByLabelText('Libellé de Moyen')).toHaveValue('Confort');
    expect(screen.getByLabelText('Motif de la modification')).toHaveValue('Décision CODIR');
    expect(screen.getByRole('button', { name: /Enregistrer · 1/ })).toBeEnabled();
  });

  it('conflit (409) : le message « recharge la page » s’affiche', async () => {
    const user = userEvent.setup();
    const maj = monter();
    maj.mockRejectedValueOnce(new ApiError('La liste a changé entre-temps : recharge la page.', 409));
    await enregistrerUnRenommage(user);
    expect(await screen.findByText('La liste a changé entre-temps : recharge la page.')).toBeTruthy();
  });

  it('conflit (409) : « Recharger la liste » relit le serveur et abandonne le brouillon', async () => {
    const user = userEvent.setup();
    const maj = monter();
    maj.mockRejectedValueOnce(new ApiError('La liste Standing a été modifiée entre-temps.', 409));
    await enregistrerUnRenommage(user);
    const frais = { ...LISTES, standing: ECHELLE.map((v) => (v.cle === 'grand' ? { ...v, archivee: true } : v)) };
    maj.lire.mockResolvedValueOnce(frais);
    await user.click(await screen.findByRole('button', { name: 'Recharger la liste' }));
    await waitFor(() => expect(screen.getByLabelText('Libellé de Moyen')).toHaveValue('Moyen'));
    expect(within(screen.getByLabelText('Libellé de Grand').closest('li')!).getByText('Archivée')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Recharger la liste' })).toBeNull();
    expect(screen.getByRole('button', { name: /Aucune modification/ })).toBeDisabled();
  });

  it('refus ordinaire (400) : pas de bouton de rechargement', async () => {
    const user = userEvent.setup();
    const maj = monter();
    maj.mockRejectedValueOnce(new ApiError('Libellé vide dans la liste Standing.', 400));
    await enregistrerUnRenommage(user);
    await screen.findByText('Libellé vide dans la liste Standing.');
    expect(screen.queryByRole('button', { name: 'Recharger la liste' })).toBeNull();
  });

  it('enregistré : prévient la page (compteur des modifications tracées)', async () => {
    const user = userEvent.setup();
    const onModifie = vi.fn();
    monter(onModifie);
    await enregistrerUnRenommage(user);
    await waitFor(() => expect(onModifie).toHaveBeenCalledTimes(1));
  });

  it('changer de liste repart d’un motif et d’un message vides', async () => {
    const user = userEvent.setup();
    const maj = monter();
    maj.mockRejectedValueOnce(new ApiError('Libellé vide dans la liste Standing.', 400));
    await enregistrerUnRenommage(user);
    await screen.findByText('Libellé vide dans la liste Standing.');
    await user.click(screen.getByRole('button', { name: /^Gamme/ }));
    expect(screen.queryByText('Libellé vide dans la liste Standing.')).toBeNull();
    expect(screen.getByLabelText('Motif de la modification')).toHaveValue('');
  });

  it('panne inattendue : message générique', async () => {
    const user = userEvent.setup();
    const maj = monter();
    maj.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await enregistrerUnRenommage(user);
    expect(await screen.findByText('Enregistrement impossible.')).toBeTruthy();
    expect(screen.queryByText('Failed to fetch')).toBeNull();
  });

  it('chargement refusé : le message du serveur s’affiche à la place du panneau', async () => {
    vi.spyOn(listesCrm, 'getListesCrmReglages').mockRejectedValue(new ApiError('Accès réservé au CIO.', 403));
    render(<ListesCrmPanel slug="grey-concrete" />);
    expect(await screen.findByText('Accès réservé au CIO.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Listes du dossier CRM' })).toBeNull();
  });

  it('chargement en panne : message générique', async () => {
    vi.spyOn(listesCrm, 'getListesCrmReglages').mockRejectedValue(new TypeError('Failed to fetch'));
    render(<ListesCrmPanel slug="grey-concrete" />);
    expect(await screen.findByText('Impossible de charger les listes.')).toBeTruthy();
  });
});

describe('ListesCrmPanel · monter et descendre', () => {
  it('aux extrémités : monter le premier et descendre le dernier sont désactivés', async () => {
    monter();
    await screen.findByLabelText('Libellé de Moyen');
    expect(screen.getByRole('button', { name: 'Monter Économique' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Descendre Économique' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Monter Moyen' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Descendre Moyen' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Monter Grand' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Descendre Grand' })).toBeDisabled();
  });

  it('les bornes suivent les déplacements et les ajouts', async () => {
    const user = userEvent.setup();
    monter();
    await screen.findByLabelText('Libellé de Moyen');
    await user.click(screen.getByRole('button', { name: 'Monter Grand' }));
    await user.click(screen.getByRole('button', { name: 'Monter Grand' }));
    expect(screen.getByRole('button', { name: 'Monter Grand' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Monter Économique' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Descendre Moyen' })).toBeDisabled();

    await user.type(screen.getByLabelText('Nouvelle valeur de standing'), 'Luxe{Enter}');
    expect(screen.getByRole('button', { name: 'Descendre Moyen' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Descendre Luxe' })).toBeDisabled();
  });

  it('une seule valeur : monter et descendre désactivés', async () => {
    vi.spyOn(listesCrm, 'getListesCrmReglages').mockResolvedValue({ standing: [ECHELLE[0]], gamme: ECHELLE });
    render(<ListesCrmPanel slug="grey-concrete" />);
    await screen.findByLabelText('Libellé de Économique');
    expect(screen.getByRole('button', { name: 'Monter Économique' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Descendre Économique' })).toBeDisabled();
  });
});

describe('ListesCrmPanel · ajout et rétablissement', () => {
  it('un libellé fait d’espaces ne s’ajoute pas', async () => {
    const user = userEvent.setup();
    monter();
    await screen.findByLabelText('Libellé de Moyen');
    const nouvelle = screen.getByLabelText('Nouvelle valeur de standing');
    await user.type(nouvelle, '   ');
    expect(screen.getByRole('button', { name: 'Ajouter' })).toBeDisabled();
    await user.type(nouvelle, '{Enter}');
    expect(screen.queryByLabelText('Libellé de la nouvelle valeur')).toBeNull();
  });

  it('les champs de libellé limitent la saisie à 40 caractères', async () => {
    monter();
    await screen.findByLabelText('Libellé de Moyen');
    expect(screen.getByLabelText('Libellé de Moyen')).toHaveAttribute('maxLength', '40');
    expect(screen.getByLabelText('Nouvelle valeur de standing')).toHaveAttribute('maxLength', '40');
  });

  it('rétablir une valeur archivée : elle part active au serveur', async () => {
    const user = userEvent.setup();
    const avecArchive = ECHELLE.map((v) => (v.cle === 'grand' ? { ...v, archivee: true } : v));
    vi.spyOn(listesCrm, 'getListesCrmReglages').mockResolvedValue({ standing: avecArchive, gamme: ECHELLE });
    const maj = vi.spyOn(listesCrm, 'majListeCrm').mockResolvedValue({ standing: ECHELLE, gamme: ECHELLE });
    render(<ListesCrmPanel slug="grey-concrete" />);

    const ligneGrand = (await screen.findByLabelText('Libellé de Grand')).closest('li')!;
    expect(within(ligneGrand).getByText('Archivée')).toBeTruthy();
    await user.click(within(ligneGrand).getByRole('button', { name: 'Rétablir' }));
    expect(within(ligneGrand).queryByText('Archivée')).toBeNull();

    await user.type(screen.getByLabelText('Motif de la modification'), 'Retour au catalogue');
    await user.click(screen.getByRole('button', { name: /Enregistrer · 1/ }));
    await waitFor(() => expect(maj).toHaveBeenCalledTimes(1));
    expect(maj.mock.calls[0][2].valeurs).toContainEqual({ cle: 'grand', libelle: 'Grand', archivee: false });
  });
});

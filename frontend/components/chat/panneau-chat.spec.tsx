import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CanalChat, MessageChat } from '@/lib/types';
import { PanneauChat } from './panneau-chat';

// Panneau du chat (diagnostic du 10/12/2026) : un chargement en échec est
// annoncé avec « Réessayer », au lieu d'une liste ou d'un fil vides.
// Les sous-composants sont simulés : seul l'état du panneau est en jeu ici.
vi.mock('./fil-messages', () => ({
  FilMessages: ({ messages }: { messages: MessageChat[] }) => (
    <ul aria-label="Fil">
      {messages.map((m) => (
        <li key={m.id}>{m.texte}</li>
      ))}
    </ul>
  ),
}));
vi.mock('./saisie-chat', () => ({ SaisieChat: () => null }));
vi.mock('./recherche-chat', () => ({ RechercheChat: () => null }));
vi.mock('./groupe-chat', () => ({ InfosGroupe: () => null, NouveauGroupe: () => null }));
vi.mock('@/components/contacts/fiche-contact', () => ({ FicheContactModal: () => null }));

const CANAL: CanalChat = { id: 'C1', type: 'groupe', nom: 'Chantier Almadies', nonLus: 0, dernierMessageLe: null };
const MESSAGE: MessageChat = {
  id: 'M1',
  canalId: 'C1',
  texte: 'Plans envoyés ce matin',
  envoyeLe: '2026-12-10T09:00:00.000Z',
  auteur: { id: 'U2', nom: 'Awa Diop' },
};
const AUCUN_CANAL = 'Aucun canal.';
const AUCUN_MESSAGE = 'Aucun message. Lance la conversation.';

type Props = ComponentProps<typeof PanneauChat>;
function rendre(p: Partial<Props> = {}) {
  const props: Props = {
    slug: 'gc',
    moiId: 'U1',
    ecriture: true,
    etatFlux: 'ouvert',
    canaux: [],
    canalActif: null,
    messages: [],
    curseur: null,
    chargement: false,
    panneCanaux: false,
    panneMessages: false,
    onReessayerCanaux: vi.fn(),
    onReessayerMessages: vi.fn(),
    envoiEnCours: false,
    vue: 'liste',
    annuaire: null,
    onFermer: vi.fn(),
    onChoisirCanal: vi.fn(),
    onRetourListe: vi.fn(),
    onChargerPlus: vi.fn(),
    onEnvoyer: vi.fn().mockResolvedValue(true),
    onOuvrirAnnuaire: vi.fn(),
    onNouveauDm: vi.fn(),
    onVue: vi.fn(),
    onCreerGroupe: vi.fn().mockResolvedValue(undefined),
    onGroupeQuitte: vi.fn(),
    onCanauxMaj: vi.fn(),
    onOuvrirAnnuaireSansVue: vi.fn(),
    ecrivent: [],
    lectures: [],
    messageCible: null,
    onMessageMaj: vi.fn(),
    onOuvrirResultat: vi.fn(),
    ...p,
  };
  render(<PanneauChat {...props} />);
  return props;
}

describe('PanneauChat · liste des conversations', () => {
  it('aucune conversation, sans panne : « Aucun canal. », pas de message d’erreur', () => {
    rendre();
    expect(screen.getByText(AUCUN_CANAL)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('panne des conversations : le message d’erreur à la place de « Aucun canal. »', () => {
    rendre({ panneCanaux: true });
    expect(screen.getByRole('alert')).toHaveTextContent('Les conversations n’ont pas pu être chargées.');
    expect(screen.queryByText(AUCUN_CANAL)).not.toBeInTheDocument();
  });

  it('« Réessayer » relance les conversations, pas les messages', async () => {
    const props = rendre({ panneCanaux: true });
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(props.onReessayerCanaux).toHaveBeenCalledTimes(1);
    expect(props.onReessayerMessages).not.toHaveBeenCalled();
  });

  it('panne au rafraîchissement : les conversations déjà connues restent, avec l’avertissement', () => {
    rendre({ panneCanaux: true, canaux: [CANAL] });
    expect(screen.getByRole('button', { name: /Chantier Almadies/ })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Les conversations n’ont pas pu être chargées.');
  });

  it('la panne des messages ne s’affiche pas sur la liste des conversations', () => {
    rendre({ panneMessages: true });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(AUCUN_CANAL)).toBeInTheDocument();
  });
});

describe('PanneauChat · messages d’une conversation', () => {
  it('conversation vide, sans panne : « Aucun message… », pas de message d’erreur', () => {
    rendre({ canalActif: CANAL, canaux: [CANAL] });
    expect(screen.getByText(AUCUN_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('panne des messages : le message d’erreur à la place de « Aucun message… »', () => {
    rendre({ canalActif: CANAL, canaux: [CANAL], panneMessages: true });
    expect(screen.getByRole('alert')).toHaveTextContent('Les messages n’ont pas pu être chargés.');
    expect(screen.queryByText(AUCUN_MESSAGE)).not.toBeInTheDocument();
  });

  it('« Réessayer » relance les messages, pas les conversations', async () => {
    const props = rendre({ canalActif: CANAL, canaux: [CANAL], panneMessages: true });
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(props.onReessayerMessages).toHaveBeenCalledTimes(1);
    expect(props.onReessayerCanaux).not.toHaveBeenCalled();
  });

  it('échec des messages plus anciens : le fil déjà chargé reste affiché, avec l’avertissement', () => {
    rendre({ canalActif: CANAL, canaux: [CANAL], messages: [MESSAGE], curseur: 'K1', panneMessages: true });
    expect(screen.getByText('Plans envoyés ce matin')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Les messages n’ont pas pu être chargés.');
    expect(screen.getByRole('button', { name: 'Messages plus anciens' })).toBeInTheDocument();
  });

  it('pendant le chargement : ni « Aucun message… », ni message d’erreur', () => {
    rendre({ canalActif: CANAL, canaux: [CANAL], chargement: true });
    expect(screen.queryByText(AUCUN_MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('la panne des conversations ne s’affiche pas dans une conversation ouverte', () => {
    rendre({ canalActif: CANAL, canaux: [CANAL], panneCanaux: true });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(AUCUN_MESSAGE)).toBeInTheDocument();
  });
});

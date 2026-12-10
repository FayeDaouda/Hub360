import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TsElementsService } from './ts-elements.service';

// Retrait d'un élément en TS dont l'avenant n'a pas pu être écrit
// (diagnostic du 10/12/2026) : seule une tâche TS encore sans avenant part,
// avec ses heures du budget atelier du projet.
describe('TsElementsService.cancel', () => {
  function monter(tache: { heures: Prisma.Decimal | null } | null) {
    const tx = {
      tacheProjet: {
        findFirst: jest.fn().mockResolvedValue(tache),
        delete: jest.fn().mockResolvedValue({}),
      },
      projet: { update: jest.fn().mockResolvedValue({}) },
    };
    const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
    return { s: new TsElementsService(prisma as unknown as PrismaService), tx, prisma };
  }

  it('retire la tâche TS sans avenant et retranche ses heures du budget du projet', async () => {
    const { s, tx, prisma } = monter({ heures: new Prisma.Decimal(12) });
    await s.cancel('P1', 'T1');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.tacheProjet.delete).toHaveBeenCalledWith({ where: { id: 'T1' } });
    expect(tx.projet.update).toHaveBeenCalledWith({
      where: { id: 'P1' },
      data: { budgetHeures: { decrement: 12 } },
    });
  });

  it('heures décimales : le même nombre d’heures est retranché (pas d’arrondi)', async () => {
    const { s, tx } = monter({ heures: new Prisma.Decimal('7.5') });
    await s.cancel('P1', 'T1');
    expect(tx.projet.update).toHaveBeenCalledWith({
      where: { id: 'P1' },
      data: { budgetHeures: { decrement: 7.5 } },
    });
  });

  it('ne cherche que dans le projet, une tâche « ts_ » encore sans avenant', async () => {
    const { s, tx } = monter({ heures: new Prisma.Decimal(4) });
    await s.cancel('P1', 'T1');
    expect(tx.tacheProjet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'T1', projetId: 'P1', devisTsId: null, cle: { startsWith: 'ts_' } },
      }),
    );
  });

  // Les trois cas « rien à retirer » se lisent pareil côté base : le filtre
  // ci-dessus ne renvoie aucune tâche.
  it.each([
    ['la tâche a déjà un avenant (devisTsId renseigné)'],
    ['la tâche n’est pas une tâche « ts_ » (tâche du gabarit)'],
    ['la tâche n’existe pas, ou appartient à un autre projet'],
  ])('ne fait rien si %s', async () => {
    const { s, tx } = monter(null);
    await expect(s.cancel('P1', 'T1')).resolves.toBeUndefined();
    expect(tx.tacheProjet.delete).not.toHaveBeenCalled();
    expect(tx.projet.update).not.toHaveBeenCalled();
  });

  it('heures nulles : la tâche est retirée, le budget reste inchangé', async () => {
    const { s, tx } = monter({ heures: null });
    await s.cancel('P1', 'T1');
    expect(tx.tacheProjet.delete).toHaveBeenCalledWith({ where: { id: 'T1' } });
    expect(tx.projet.update).not.toHaveBeenCalled();
  });

  it('heures à zéro : la tâche est retirée, le budget reste inchangé', async () => {
    const { s, tx } = monter({ heures: new Prisma.Decimal(0) });
    await s.cancel('P1', 'T1');
    expect(tx.tacheProjet.delete).toHaveBeenCalledTimes(1);
    // Decimal(0) est un objet, vrai pour un « if » : le budget n'est pas réécrit.
    expect(tx.projet.update).not.toHaveBeenCalled();
  });

  it('la suppression échoue : le budget n’est pas touché, l’erreur remonte (transaction annulée)', async () => {
    const { s, tx } = monter({ heures: new Prisma.Decimal(12) });
    tx.tacheProjet.delete.mockRejectedValue(new Error('base indisponible'));
    await expect(s.cancel('P1', 'T1')).rejects.toThrow('base indisponible');
    expect(tx.projet.update).not.toHaveBeenCalled();
  });
});

import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ListesCrmService } from './listes-crm.service';

type Ligne = { liste: 'standing' | 'gamme'; cle: string; libelle: string; ordre: number; archiveeLe: Date | null };

function prismaAvec(lignes: Ligne[]) {
  return {
    valeurListeCrm: {
      findMany: jest.fn().mockResolvedValue(lignes),
      findUnique: jest.fn(({ where }: { where: { societeId_liste_cle: { liste: string; cle: string } } }) => {
        const { liste, cle } = where.societeId_liste_cle;
        const v = lignes.find((l) => l.liste === liste && l.cle === cle);
        return Promise.resolve(v ? { archiveeLe: v.archiveeLe } : null);
      }),
    },
  };
}

const LIGNES: Ligne[] = [
  { liste: 'gamme', cle: 'economique', libelle: 'Économique', ordre: 1, archiveeLe: null },
  { liste: 'standing', cle: 'economique', libelle: 'Économique', ordre: 1, archiveeLe: null },
  { liste: 'standing', cle: 'moyen', libelle: 'Moyen', ordre: 2, archiveeLe: null },
  { liste: 'standing', cle: 'luxe', libelle: 'Luxe', ordre: 3, archiveeLe: new Date('2026-12-01') },
];

describe('ListesCrmService', () => {
  it('lister : valeurs rangées par liste, archivées signalées', async () => {
    const prisma = prismaAvec(LIGNES);
    const svc = new ListesCrmService(prisma as unknown as PrismaService);
    await expect(svc.lister('S1')).resolves.toEqual({
      standing: [
        { cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false },
        { cle: 'moyen', libelle: 'Moyen', ordre: 2, archivee: false },
        { cle: 'luxe', libelle: 'Luxe', ordre: 3, archivee: true },
      ],
      gamme: [{ cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false }],
    });
    expect(prisma.valeurListeCrm.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societeId: 'S1' } }),
    );
  });

  describe('verifier', () => {
    const prisma = prismaAvec(LIGNES);
    const svc = new ListesCrmService(prisma as unknown as PrismaService);
    const db = prisma as unknown as PrismaService;

    it('valeur active de la liste : acceptée', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'moyen')).resolves.toBeUndefined();
    });

    it('champ non envoyé : rien à vérifier', async () => {
      prisma.valeurListeCrm.findUnique.mockClear();
      await expect(svc.verifier(db, 'S1', 'standing', undefined)).resolves.toBeUndefined();
      expect(prisma.valeurListeCrm.findUnique).not.toHaveBeenCalled();
    });

    it('valeur inconnue (ou d’une autre liste) : refusée', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'premium')).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.verifier(db, 'S1', 'gamme', 'moyen')).rejects.toThrow(
        'Valeur de gamme inconnue ou archivée : « moyen ».',
      );
    });

    it('valeur archivée : ne se choisit plus…', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'luxe')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('… mais le dossier qui la porte la garde', async () => {
      await expect(svc.verifier(db, 'S1', 'standing', 'luxe', 'luxe')).resolves.toBeUndefined();
    });
  });
});

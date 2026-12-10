import type { Prisma } from '@prisma/client';
import { memoriserNumeroLegal, prochainNumeroLegal } from './numerotation-base';

// Numéro légal jamais réattribué (audit du 07/11/2026) : le prochain numéro
// part du plus grand des deux — la plus grande facture encore présente, ou la
// marque mémorisée (SequenceFacture) du dernier numéro attribué.
function db(o: { maxFactures?: number | null; marque?: number | null; format?: object | null } = {}) {
  return {
    numerotationFactures: { findFirst: jest.fn().mockResolvedValue(o.format ?? null) },
    societe: { findUniqueOrThrow: jest.fn().mockResolvedValue({ nom: 'Grey Concrete' }) },
    facture: { aggregate: jest.fn().mockResolvedValue({ _max: { refSequence: o.maxFactures ?? null } }) },
    sequenceFacture: {
      findUnique: jest
        .fn()
        .mockResolvedValue(o.marque === undefined || o.marque === null ? null : { derniereSequence: o.marque }),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
}
const client = (d: ReturnType<typeof db>) => d as unknown as Prisma.TransactionClient;

describe('prochainNumeroLegal', () => {
  it('prend la marque quand elle dépasse la plus grande facture restante (facture supprimée)', async () => {
    const d = db({ maxFactures: 41, marque: 45 });
    expect(await prochainNumeroLegal(client(d), 'S1', 2026)).toEqual({
      reference: 'GC-2026-0046',
      refPrefixe: 'GC',
      refAnnee: 2026,
      refSequence: 46,
    });
  });

  it('prend la plus grande facture quand la marque est en retard', async () => {
    const d = db({ maxFactures: 41, marque: 30 });
    expect((await prochainNumeroLegal(client(d), 'S1', 2026)).refSequence).toBe(42);
  });

  it('sans marque, part de la plus grande facture (données antérieures à la marque)', async () => {
    const d = db({ maxFactures: 41 });
    expect((await prochainNumeroLegal(client(d), 'S1', 2026)).refSequence).toBe(42);
  });

  it('marque seule (toutes les factures de l’année supprimées) : la suite continue après elle', async () => {
    const d = db({ marque: 12 });
    expect((await prochainNumeroLegal(client(d), 'S1', 2026)).refSequence).toBe(13);
  });

  it('ni facture ni marque : le numéro de départ du format', async () => {
    const d = db({ format: { prefixe: 'GC', formatAnnee: 'AAAA', separateur: '-', chiffres: 4, numeroDepart: 120 } });
    expect((await prochainNumeroLegal(client(d), 'S1', 2026)).refSequence).toBe(120);
  });

  it('lit la marque de la même société, du même préfixe et de la même année', async () => {
    const d = db();
    await prochainNumeroLegal(client(d), 'S1', 2026);
    expect(d.sequenceFacture.findUnique).toHaveBeenCalledWith({
      where: { societeId_refPrefixe_refAnnee: { societeId: 'S1', refPrefixe: 'GC', refAnnee: 2026 } },
      select: { derniereSequence: true },
    });
    expect(d.facture.aggregate).toHaveBeenCalledWith({
      where: { societeId: 'S1', refPrefixe: 'GC', refAnnee: 2026 },
      _max: { refSequence: true },
    });
  });
});

describe('memoriserNumeroLegal', () => {
  it('crée ou met à jour la marque de la société pour ce préfixe et cette année', async () => {
    const d = db();
    await memoriserNumeroLegal(client(d), 'S1', { refPrefixe: 'GC', refAnnee: 2026, refSequence: 46 });
    expect(d.sequenceFacture.upsert).toHaveBeenCalledWith({
      where: { societeId_refPrefixe_refAnnee: { societeId: 'S1', refPrefixe: 'GC', refAnnee: 2026 } },
      create: { societeId: 'S1', refPrefixe: 'GC', refAnnee: 2026, derniereSequence: 46 },
      update: { derniereSequence: 46 },
    });
  });
});

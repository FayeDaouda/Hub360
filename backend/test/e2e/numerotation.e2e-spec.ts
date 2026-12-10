import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { api, COMPTES, connecter, demarrer, SLUG } from './app';
import { urlBaseE2e } from './base';

// Numérotation légale des factures (lot 6 CFO) : attribuée à l'émission,
// chronologique, continue, sans trou ni doublon — y compris quand plusieurs
// émissions arrivent en même temps. Un brouillon n'a pas de numéro : le
// supprimer ne laisse pas de trou.
type Facture = { id: string; statut: string; reference: string | null };

describe('Numérotation des factures à l’émission', () => {
  // Les émissions d'une société sont sérialisées par un verrou par année
  // (ADR 0003) : toutes aboutissent, quel que soit leur nombre.
  const SIMULTANEES = 20;
  let app: INestApplication;
  let prisma: PrismaClient;
  let cfo: ReturnType<typeof api>;
  let societeId: string;

  beforeAll(async () => {
    app = await demarrer();
    // Un seul serveur à l'écoute pour toutes les requêtes simultanées (sinon
    // supertest en ouvre un éphémère par requête : connexions coupées).
    await app.listen(0);
    prisma = new PrismaClient({ datasources: { db: { url: urlBaseE2e() } } });
    societeId = (await prisma.societe.findUniqueOrThrow({ where: { slug: SLUG } })).id;
    cfo = api(app, await connecter(app, COMPTES.cfo));
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  const brouillon = async (designation: string): Promise<Facture> => {
    const [lead] = (await cfo.get('/factures/leads').expect(200)).body as { id: string }[];
    return (
      await cfo
        .post('/factures/directes', { dossierCrmId: lead.id, lignes: [{ designation, montantHt: 10_000 }] })
        .expect(201)
    ).body as Facture;
  };

  it('des émissions simultanées reçoivent des numéros consécutifs, uniques, chronologiques ; la séquence reste continue', async () => {
    const supprime = await brouillon('Brouillon supprimé');
    expect(supprime.reference).toBeNull();
    await cfo.delete(`/factures/${supprime.id}`).expect(200);

    const brouillons = await Promise.all(
      Array.from({ length: SIMULTANEES }, (_, i) => brouillon(`Émission simultanée ${i + 1}`)),
    );
    const emises: Facture[] = await Promise.all(
      brouillons.map(async (b) => (await cfo.post(`/factures/${b.id}/emission`).expect(201)).body as Facture),
    );
    expect(emises.every((f) => f.statut === 'emise' && f.reference)).toBe(true);

    const lignes = await prisma.facture.findMany({
      where: { id: { in: emises.map((f) => f.id) } },
      select: { numero: true, refSequence: true, emiseLe: true, ordreEmission: true },
      orderBy: { refSequence: 'asc' },
    });
    const sequences = lignes.map((l) => l.refSequence!);
    // Consécutifs et uniques : un bloc continu de SIMULTANEES numéros.
    expect(new Set(sequences).size).toBe(SIMULTANEES);
    expect(sequences[SIMULTANEES - 1] - sequences[0]).toBe(SIMULTANEES - 1);
    // Numéro interne : même garantie.
    const numeros = lignes.map((l) => l.numero!).sort((a, b) => a - b);
    expect(numeros[SIMULTANEES - 1] - numeros[0]).toBe(SIMULTANEES - 1);
    // Chronologiques : dans l'ordre des numéros, émission jamais antérieure,
    // et ordre réel des événements (séquence du journal) strictement croissant.
    for (let i = 1; i < lignes.length; i++) {
      expect(lignes[i].emiseLe!.getTime()).toBeGreaterThanOrEqual(lignes[i - 1].emiseLe!.getTime());
      expect(lignes[i].ordreEmission! > lignes[i - 1].ordreEmission!).toBe(true);
    }

    // Toute la séquence légale de la société, émissions précédentes comprises :
    // sans trou, et aucun numéro porté par deux factures. Depuis le 07/11/2026,
    // le numéro d'une facture supprimée par l'Administrateur HUB n'est jamais
    // réattribué : il reste dans l'archive de la suppression, et compte dans
    // la séquence (sinon l'ordre des fichiers de test ferait varier le résultat).
    const presents = await prisma.facture.findMany({
      where: { societeId, refSequence: { not: null } },
      select: { refPrefixe: true, refAnnee: true, refSequence: true },
    });
    const suppressions = await prisma.interventionHub.findMany({
      where: { societeId, type: 'suppression' },
      select: { archive: true },
    });
    type Numero = { refPrefixe: string | null; refAnnee: number | null; refSequence: number | null };
    const archives = suppressions.flatMap((s) =>
      ((s.archive as { factures?: Numero[] } | null)?.factures ?? []).filter((f) => f.refSequence != null),
    );
    const series = new Map<string, number[]>();
    for (const f of [...presents, ...archives]) {
      const cle = `${f.refPrefixe}|${f.refAnnee}`;
      series.set(cle, [...(series.get(cle) ?? []), f.refSequence!]);
    }
    expect(series.size).toBeGreaterThan(0);
    for (const sequences of series.values()) {
      const min = Math.min(...sequences);
      const max = Math.max(...sequences);
      // Aucun trou ni doublon, numéros supprimés compris.
      expect(new Set(sequences).size).toBe(sequences.length);
      expect(max - min + 1).toBe(sequences.length);
    }
    const doublons = await prisma.facture.groupBy({
      by: ['refPrefixe', 'refAnnee', 'refSequence'],
      where: { societeId, refSequence: { not: null } },
      _count: { id: true },
      having: { id: { _count: { gt: 1 } } },
    });
    expect(doublons).toEqual([]);
  });
});

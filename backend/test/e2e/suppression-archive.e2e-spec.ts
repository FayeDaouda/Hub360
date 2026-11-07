import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { todayIso } from '@hub/domain';
import { api, COMPTES, connecter, demarrer, SLUG } from './app';
import { urlBaseE2e } from './base';

// Suppression définitive d'un dossier facturé par l'Administrateur HUB (lot 1
// facturation légale, 07/11/2026) : la copie complète de ce qui est effacé
// (factures, paiements) reste au journal, et le numéro légal de la facture
// supprimée n'est jamais réattribué.
type Facture = { id: string; statut: string; reference: string | null; montantTtc: number };

describe('Suppression d’un dossier facturé : archive et numéro jamais réattribué', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let cfo: ReturnType<typeof api>;
  let cio: ReturnType<typeof api>;
  let societeId: string;
  const suffixe = Date.now().toString(36).toUpperCase().slice(-3);
  const CODE_SUPPRIME = `E2E_SUP${suffixe}.26`;
  const CODE_SUIVANT = `E2E_SUI${suffixe}.26`;

  // Lead neuf, propre à ce test : aucun dossier de démo n'est touché.
  const creerLead = async (code: string) => {
    const client = await prisma.client.create({
      data: { societeId, nom: `Client ${code}`, type: 'particulier' },
    });
    return prisma.dossierCrm.create({
      data: { societeId, code, nature: 'mandat_client', localisation: 'Dakar', clientId: client.id },
    });
  };
  const emettreFactureDirecte = async (dossierCrmId: string, designation: string): Promise<Facture> => {
    const brouillon = (
      await cfo.post('/factures/directes', { dossierCrmId, lignes: [{ designation, montantHt: 10_000 }] }).expect(201)
    ).body as Facture;
    return (await cfo.post(`/factures/${brouillon.id}/emission`).expect(201)).body as Facture;
  };

  beforeAll(async () => {
    app = await demarrer();
    prisma = new PrismaClient({ datasources: { db: { url: urlBaseE2e() } } });
    societeId = (await prisma.societe.findUniqueOrThrow({ where: { slug: SLUG } })).id;
    cfo = api(app, await connecter(app, COMPTES.cfo));
    cio = api(app, await connecter(app, COMPTES.cio));
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  it('archive la facture et son paiement, puis l’émission suivante prend le numéro d’après', async () => {
    const lead = await creerLead(CODE_SUPPRIME);
    const emise = await emettreFactureDirecte(lead.id, 'Facture vouée à la suppression');
    expect(emise.statut).toBe('emise');
    const ligne = await prisma.facture.findUniqueOrThrow({
      where: { id: emise.id },
      select: { refPrefixe: true, refAnnee: true, refSequence: true },
    });

    // Trop-perçu refusé, paiement du solde accepté.
    await cfo
      .post(`/factures/${emise.id}/paiements`, { date: todayIso(), montant: emise.montantTtc + 1, mode: 'virement' })
      .expect(409);
    await cfo
      .post(`/factures/${emise.id}/paiements`, { date: todayIso(), montant: emise.montantTtc, mode: 'virement' })
      .expect(201);

    // Suppression définitive par l'Administrateur HUB (compte à accès complet).
    await cio.post('/interventions/suppression', { code: CODE_SUPPRIME, motif: 'Test de suppression e2e' }).expect(200);
    expect(await prisma.facture.findUnique({ where: { id: emise.id } })).toBeNull();
    expect(await prisma.dossierCrm.findUnique({ where: { id: lead.id } })).toBeNull();

    const intervention = await prisma.interventionHub.findFirstOrThrow({
      where: { societeId, cible: CODE_SUPPRIME, type: 'suppression' },
    });
    const archive = intervention.archive as {
      factures: { id: string; reference: string; paiements: { montant: string }[] }[];
      offres: unknown[];
      contrats: unknown[];
    };
    expect(archive.factures).toHaveLength(1);
    expect(archive.factures[0]).toMatchObject({ id: emise.id, reference: emise.reference });
    expect(archive.factures[0].paiements).toHaveLength(1);
    expect(Number(archive.factures[0].paiements[0].montant)).toBe(emise.montantTtc);
    expect(archive.offres).toEqual([]);
    expect(archive.contrats).toEqual([]);
    // L'historique de l'écran Déblocages ne renvoie pas l'archive.
    const etat = (await cio.get(`/interventions?code=${encodeURIComponent(CODE_SUPPRIME)}`).expect(200)).body as {
      historique: Record<string, unknown>[];
    };
    expect(etat.historique.length).toBeGreaterThan(0);
    expect(etat.historique[0]).not.toHaveProperty('archive');

    // La marque garde le numéro supprimé ; la suivante ne le réutilise pas.
    const marque = await prisma.sequenceFacture.findUniqueOrThrow({
      where: {
        societeId_refPrefixe_refAnnee: { societeId, refPrefixe: ligne.refPrefixe!, refAnnee: ligne.refAnnee! },
      },
    });
    expect(marque.derniereSequence).toBe(ligne.refSequence);

    const suivant = await creerLead(CODE_SUIVANT);
    const apres = await emettreFactureDirecte(suivant.id, 'Facture après suppression');
    const ligneApres = await prisma.facture.findUniqueOrThrow({
      where: { id: apres.id },
      select: { refPrefixe: true, refAnnee: true, refSequence: true },
    });
    expect(ligneApres.refPrefixe).toBe(ligne.refPrefixe);
    expect(ligneApres.refSequence).toBe(ligne.refSequence! + 1);
    expect(apres.reference).not.toBe(emise.reference);
  });
});

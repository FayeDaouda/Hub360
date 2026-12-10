import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EmailService } from '../../email/email.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ReglagesService } from '../../reglages/reglages.service';
import { FacturationService } from './facturation.service';
import { ProjectOpeningService } from '../../projects/project-opening.service';
import { SeuilCeoService } from '../../finances/seuil-ceo.service';
import { NotificationsService } from '../../notifications/notifications.service';

// Ouverture selon le gabarit : sans objet ici (aucune F1 d'un projet à gabarit).
// Notification « facture à valider » : sans objet ici.
const NOTIFS = { notifierFactureAValider: jest.fn() } as unknown as NotificationsService;
// Montant de l'affaire : la facture elle-même (sans offre), suffisant ici.
const SEUIL_CEO = {
  montantsAffaire: jest
    .fn()
    .mockImplementation((fs: { id: string }[]) => Promise.resolve(new Map(fs.map((f) => [f.id, 0])))),
} as unknown as SeuilCeoService;
const OUVERTURE = {
  prepare: jest.fn().mockResolvedValue(null),
  save: jest.fn(),
} as unknown as ProjectOpeningService;

// FacturationService.relancer() — relance MANUELLE d'une facture en retard
// (cf. cadrage « Devis » §Zervant : pas de scheduler dans ce backend, donc
// pas de relance automatique — l'admin déclenche lui-même). Trois axes :
// hors périmètre (pas en retard), donnée manquante (pas d'email), et le cas
// nominal où l'envoi est réellement tenté avec les bonnes infos.

// Mock minimal de Prisma.Decimal — seules les méthodes réellement appelées
// par le service (toNumber/lte/negated). `negated` retourne un `dec` lui-même
// pour rester chaînable si jamais un test l'inspecte plus loin.
const dec = (n: number) => ({
  toNumber: () => n,
  lte: (x: number) => n <= x,
  negated: () => dec(-n),
});
const HIER = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const DEMAIN = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

function factureRow(opts: { echeanceLe: string | null; clientEmail: string | null }) {
  return {
    id: 'F1',
    societeId: 'S1',
    numero: 1,
    statut: 'emise' as const,
    estAvoir: false,
    montantHt: dec(100000),
    tauxTva: dec(18),
    echeanceLe: opts.echeanceLe,
    emiseLe: new Date(),
    paiements: [],
    projet: { client: { id: 'C1', nom: 'Client X', email: opts.clientEmail } },
    devisOrigine: null,
    societe: { nom: 'Grey Concrete' },
  };
}

function setup(row: ReturnType<typeof factureRow> | null) {
  const findFirst = jest.fn().mockResolvedValue(row);
  const prisma = { facture: { findFirst } } as unknown as PrismaService;
  const envoyerRelanceFacture = jest.fn().mockResolvedValue({ envoye: true });
  const email = { envoyerRelanceFacture } as unknown as EmailService;
  const service = new FacturationService(
    prisma,
    email,
    { partsFactures: jest.fn().mockResolvedValue({ F1: 40, F2: 40, F3: 20 }) } as unknown as ReglagesService,
    OUVERTURE,
    NOTIFS,
    SEUIL_CEO,
  );
  return { service, envoyerRelanceFacture, findFirst };
}

describe('FacturationService.relancer', () => {
  it('facture introuvable dans SA société → 404', async () => {
    const { service } = setup(null);
    await expect(service.relancer('S1', 'F1')).rejects.toThrow(NotFoundException);
  });

  it('HORS PÉRIMÈTRE : facture pas en retard (échéance future) → 409, aucun email tenté', async () => {
    const { service, envoyerRelanceFacture } = setup(
      factureRow({ echeanceLe: DEMAIN, clientEmail: 'client@exemple.sn' }),
    );
    await expect(service.relancer('S1', 'F1')).rejects.toThrow(ConflictException);
    expect(envoyerRelanceFacture).not.toHaveBeenCalled();
  });

  it('client sans email → 422 (donnée manquante, pas un échec de transport)', async () => {
    const { service, envoyerRelanceFacture } = setup(factureRow({ echeanceLe: HIER, clientEmail: null }));
    await expect(service.relancer('S1', 'F1')).rejects.toThrow(UnprocessableEntityException);
    expect(envoyerRelanceFacture).not.toHaveBeenCalled();
  });

  it('AUTORISÉ : facture en retard + client avec email → relance envoyée avec les bonnes infos', async () => {
    const { service, envoyerRelanceFacture } = setup(
      factureRow({ echeanceLe: HIER, clientEmail: 'client@exemple.sn' }),
    );
    const res = await service.relancer('S1', 'F1');
    expect(res.envoye).toBe(true);
    expect(envoyerRelanceFacture).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'client@exemple.sn',
        clientNom: 'Client X',
        societeNom: 'Grey Concrete',
        echeanceLe: HIER,
      }),
    );
  });
});

// -----------------------------------------------------------------------------
// Vague B — extension de la couverture service-level (facturation en premier :
// c'est le module où une régression coûte le plus cher réellement — montants,
// numérotation légale, correction par avoir). Les fonctions pures qui portent
// le calcul (ventilationTva, statutFactureEffectif, joursRetardFacture) sont
// déjà couvertes dans gardes.spec.ts ; ce qui suit teste l'ORCHESTRATION que
// ces specs-là ne voient pas : gardes métier, transactions, séquencement.

const PROJET_MANDAT = { id: 'P1', nature: 'mandat_client', categorie: 'conception' };
const PROJET_VENTE = { id: 'P1', nature: 'promotion_interne', categorie: 'conception' };

function mockPrisma() {
  const facture = {
    findFirst: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockImplementation(({ data }) => ({ id: 'NEW', ...data })),
    createMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    count: jest.fn().mockResolvedValue(0),
    delete: jest.fn(),
    deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    aggregate: jest.fn().mockResolvedValue({ _max: { numero: 0 } }),
    // Relecture sous verrou au paiement : TTC 1 180 000, rien payé par défaut.
    findUniqueOrThrow: jest.fn().mockResolvedValue({ montantHt: dec(1_000_000), tauxTva: dec(18), paiements: [] }),
    // Notification « facture payée » (jamais bloquante) : rien à signaler par défaut.
    findUnique: jest.fn().mockResolvedValue(null),
  };
  const paiement = { create: jest.fn(), deleteMany: jest.fn(), findFirst: jest.fn(), delete: jest.fn() };
  // Devis d'origine d'une conversion (creerDepuisDevis, suppression du brouillon).
  const devis = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
  const paiementSupprime = { create: jest.fn() };
  const projet = {
    findFirst: jest.fn().mockResolvedValue(PROJET_MANDAT),
    findUniqueOrThrow: jest.fn().mockResolvedValue({ phase: 'avant_projet' }),
    // Verrou de l'échéancier (mise à jour neutre en tête de transaction).
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  // Lignes SU / EX d'offre (facturation mensuelle, étape H2) : aucune par défaut.
  const ligneDevis = { findMany: jest.fn().mockResolvedValue([]) };
  // Études (refacturation, étape H3) : aucune par défaut.
  const blocEtude = {
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn(),
    findUnique: jest.fn().mockResolvedValue(null),
    update: jest.fn(),
    upsert: jest.fn((a: unknown) => a),
  };
  // Cartes de l'étape 05 du gabarit (études) : aucune par défaut.
  const carteProjet = { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() };
  const etudes = { upsert: jest.fn((a: unknown) => a) };
  const ligneFacture = { count: jest.fn().mockResolvedValue(0) };
  // Numérotation (lot 6) : aucun format réglé → défaut « GC », séquence vide.
  const numerotation = {
    numerotationFactures: { findFirst: jest.fn().mockResolvedValue(null) },
    societe: { findUniqueOrThrow: jest.fn().mockResolvedValue({ nom: 'Grey Concrete' }) },
    // Verrou d'émission par société et par année (ADR 0003).
    verrouNumerotation: { upsert: jest.fn().mockResolvedValue({}) },
    // Marque du dernier numéro légal attribué (numéro jamais réattribué).
    sequenceFacture: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
  };
  const tx = { facture, paiement, devis, projet, ...numerotation };
  const prisma = {
    facture,
    paiement,
    devis,
    projet,
    ligneDevis,
    blocEtude,
    ligneFacture,
    paiementSupprime,
    carteProjet,
    etudes,
    // Clôture mensuelle : aucun mois clos, sauf test dédié.
    journalCloture: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((arg: unknown) =>
      Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: unknown) => unknown)(tx),
    ),
  } as unknown as PrismaService;
  return {
    prisma,
    facture,
    paiement,
    paiementSupprime,
    carteProjet,
    projet,
    ligneDevis,
    blocEtude,
    ligneFacture,
    devis,
    verrou: numerotation.verrouNumerotation,
    sequence: numerotation.sequenceFacture,
  };
}

function service(prisma: PrismaService) {
  const email = {} as unknown as EmailService;
  return new FacturationService(
    prisma,
    email,
    { partsFactures: jest.fn().mockResolvedValue({ F1: 40, F2: 40, F3: 20 }) } as unknown as ReglagesService,
    OUVERTURE,
    NOTIFS,
    SEUIL_CEO,
  );
}

describe('FacturationService.creerEcheancier', () => {
  it('HORS PÉRIMÈTRE : projet promotion_interne → 422, aucune ligne créée', async () => {
    const { prisma, facture, projet } = mockPrisma();
    projet.findFirst.mockResolvedValue(PROJET_VENTE);
    const svc = service(prisma);
    await expect(
      svc.creerEcheancier('S1', 'P1', {
        montants: { signature: 100, avant_projet: 100, livraison: 100 },
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(facture.createMany).not.toHaveBeenCalled();
  });

  it('un échéancier existe déjà pour ce projet → 409', async () => {
    const { prisma, facture } = mockPrisma();
    facture.count.mockResolvedValue(3);
    const svc = service(prisma);
    await expect(
      svc.creerEcheancier('S1', 'P1', {
        montants: { signature: 100, avant_projet: 100, livraison: 100 },
      }),
    ).rejects.toThrow(ConflictException);
    expect(facture.createMany).not.toHaveBeenCalled();
  });

  it('AUTORISÉ : mandat client sans échéancier existant → 3 jalons créés avec le bon montant chacun', async () => {
    const { prisma, facture } = mockPrisma();
    const svc = service(prisma);
    await svc.creerEcheancier('S1', 'P1', {
      montants: { signature: 1000, avant_projet: 2000, livraison: 3000 },
      tauxTva: 10,
    });
    expect(facture.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ jalon: 'signature', montantHt: 1000, tauxTva: 10 }),
        expect.objectContaining({ jalon: 'avant_projet', montantHt: 2000, tauxTva: 10 }),
        expect.objectContaining({ jalon: 'livraison', montantHt: 3000, tauxTva: 10 }),
      ],
    });
  });

  it('double envoi : le projet est verrouillé dans la transaction AVANT le contrôle « déjà un échéancier »', async () => {
    const { prisma, facture, projet } = mockPrisma();
    const svc = service(prisma);
    await svc.creerEcheancier('S1', 'P1', { montants: { signature: 1, avant_projet: 1, livraison: 1 } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(projet.updateMany).toHaveBeenCalledWith({
      where: { id: 'P1', societeId: 'S1' },
      data: { updatedAt: expect.any(Date) },
    });
    const verrou = projet.updateMany.mock.invocationCallOrder[0];
    expect(verrou).toBeLessThan(facture.count.mock.invocationCallOrder[0]);
    expect(facture.count.mock.invocationCallOrder[0]).toBeLessThan(facture.createMany.mock.invocationCallOrder[0]);
  });
});

describe('FacturationService.emettre', () => {
  it('montant HT à zéro → 422, jamais de numéro consommé', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', montantHt: dec(0) });
    const svc = service(prisma);
    await expect(svc.emettre('S1', 'P1', 'F1', 'U1')).rejects.toThrow(UnprocessableEntityException);
    expect(facture.updateMany).not.toHaveBeenCalled();
  });

  it('facture déjà émise entre-temps (course concurrente) → 409', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', montantHt: dec(1000) });
    facture.updateMany.mockResolvedValue({ count: 0 }); // 2ᵉ émission : plus rien à jour
    const svc = service(prisma);
    await expect(svc.emettre('S1', 'P1', 'F1', 'U1')).rejects.toThrow(ConflictException);
  });

  it('AUTORISÉ : numéro = max existant + 1, conditionné sur statut=brouillon', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', montantHt: dec(1000) });
    facture.aggregate.mockResolvedValue({ _max: { numero: 7 } });
    const svc = service(prisma);
    await svc.emettre('S1', 'P1', 'F1', 'U1');
    expect(facture.updateMany).toHaveBeenCalledWith({
      where: { id: 'F1', statut: 'brouillon' },
      data: expect.objectContaining({ numero: 8, statut: 'emise', emiseParId: 'U1' }),
    });
  });

  it('numéro légal figé à l’émission (lot 6) : format par défaut, séquence de l’année', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', montantHt: dec(1000) });
    // Séquence globale 7, séquence « GC » de l'année : 41 déjà émises.
    facture.aggregate.mockImplementation(({ _max }: { _max: Record<string, boolean> }) =>
      Promise.resolve(_max.refSequence ? { _max: { refSequence: 41 } } : { _max: { numero: 7 } }),
    );
    await service(prisma).emettre('S1', 'P1', 'F1', 'U1');
    const annee = new Date().getUTCFullYear();
    expect(facture.updateMany).toHaveBeenCalledWith({
      where: { id: 'F1', statut: 'brouillon' },
      data: expect.objectContaining({
        reference: `GC-${annee}-0042`,
        refPrefixe: 'GC',
        refAnnee: annee,
        refSequence: 42,
      }),
    });
  });

  it('le verrou de la société pour l’année est pris avant de lire le plus grand numéro (ADR 0003)', async () => {
    const { prisma, facture, verrou } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', montantHt: dec(1000) });
    await service(prisma).emettre('S1', 'P1', 'F1', 'U1');
    const annee = new Date().getUTCFullYear();
    expect(verrou.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societeId_annee: { societeId: 'S1', annee } } }),
    );
    expect(verrou.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      Math.min(...facture.aggregate.mock.invocationCallOrder),
    );
  });
});

describe('FacturationService.creerAvoir', () => {
  it('facture introuvable dans SA société → 404', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(null);
    const svc = service(prisma);
    await expect(svc.creerAvoir('S1', 'P1', 'F1', 'U1')).rejects.toThrow(NotFoundException);
  });

  it('HORS PÉRIMÈTRE : un avoir ne s’annule pas par un autre avoir → 409', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: true });
    const svc = service(prisma);
    await expect(svc.creerAvoir('S1', 'P1', 'F1', 'U1')).rejects.toThrow(ConflictException);
  });

  it('facture pas encore émise (brouillon) → 409, rien à corriger', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', estAvoir: false });
    const svc = service(prisma);
    await expect(svc.creerAvoir('S1', 'P1', 'F1', 'U1')).rejects.toThrow(ConflictException);
  });

  it('AUTORISÉ : avoir créé avec le montant NÉGATIF, lié à la facture d’origine', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({
      id: 'F1',
      statut: 'emise',
      estAvoir: false,
      numero: 12,
      emiseLe: new Date('2026-03-01'),
      type: 'honoraires',
      jalon: null,
      montantHt: dec(500000),
      tauxTva: dec(18),
    });
    const svc = service(prisma);
    await svc.creerAvoir('S1', 'P1', 'F1', 'U1');

    // L'originale bascule en annulée, conditionnée sur son statut actuel —
    // exclut une course où elle aurait déjà un avoir.
    expect(facture.updateMany).toHaveBeenCalledWith({
      where: { id: 'F1', statut: 'emise', estAvoir: false },
      data: expect.objectContaining({ statut: 'annulee' }),
    });
    // Le nouvel avoir porte le montant en négatif et pointe vers l'originale.
    // (comparé via .toNumber() plutôt qu'une égalité profonde : le mock
    // Decimal génère un nouvel objet à chaque .negated(), jamais égal par
    // référence à celui construit dans l'assertion.)
    const creation = facture.create.mock.calls[0][0].data;
    expect(creation.estAvoir).toBe(true);
    expect(creation.factureOrigineId).toBe('F1');
    expect(creation.montantHt.toNumber()).toBe(-500000);
    expect(creation.libelle).toContain('Avoir sur');
    // Route du projet : la recherche reste bornée au projet ; le code du
    // dossier est lu avec la facture (projet, sinon dossier CRM).
    expect(facture.findFirst).toHaveBeenCalledWith({
      where: { id: 'F1', societeId: 'S1', projetId: 'P1' },
      include: { projet: { select: { code: true } }, dossierCrm: { select: { code: true } } },
    });
    expect(facture.create.mock.calls[0][0].select).toEqual({ id: true });
  });

  it('course concurrente : deux avoirs sur la même facture → le 2ᵉ voit 409', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({
      id: 'F1',
      statut: 'emise',
      estAvoir: false,
      numero: 12,
      emiseLe: new Date(),
      type: 'honoraires',
      jalon: null,
      montantHt: dec(500000),
      tauxTva: dec(18),
    });
    facture.updateMany.mockResolvedValue({ count: 0 }); // déjà annulée par le 1er avoir
    const svc = service(prisma);
    await expect(svc.creerAvoir('S1', 'P1', 'F1', 'U1')).rejects.toThrow(ConflictException);
    expect(facture.create).not.toHaveBeenCalled();
  });
});

// Avoir avec ou sans projet (audit du 07/11/2026) : facture directe d'un lead,
// devis libre converti. `apres` écrit la décision du contrôle interne dans la
// transaction de l'avoir.
describe('FacturationService.emettreAvoir', () => {
  const FACTURE_LEAD = {
    id: 'F1',
    statut: 'emise',
    estAvoir: false,
    numero: 12,
    emiseLe: new Date('2026-03-01'),
    type: 'honoraires',
    jalon: null,
    montantHt: dec(500000),
    tauxTva: dec(18),
    projetId: null,
    projet: null,
    dossierCrmId: 'D1',
    dossierCrm: { code: 'D_ALM.26' },
  };

  it('émet l’avoir d’une facture sans projet, cherchée par son id dans la société', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(FACTURE_LEAD);
    await service(prisma).emettreAvoir('S1', 'F1', 'U1');
    expect(facture.findFirst.mock.calls[0][0].where).toEqual({ id: 'F1', societeId: 'S1' });
    const creation = facture.create.mock.calls[0][0].data;
    expect(creation).toMatchObject({ projetId: null, dossierCrmId: 'D1', estAvoir: true, factureOrigineId: 'F1' });
    expect(creation.montantHt.toNumber()).toBe(-500000);
  });

  it('reprend le code du dossier CRM quand la facture n’a pas de projet', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(FACTURE_LEAD);
    await service(prisma).emettreAvoir('S1', 'F1', 'U1');
    expect(facture.aggregate).toHaveBeenCalledWith({
      where: { societeId: 'S1', codeDossier: 'D_ALM.26' },
      _max: { rangDossier: true },
    });
    expect(facture.create.mock.calls[0][0].data.codeDossier).toBe('D_ALM.26');
  });

  it('préfère le code du projet à celui du dossier CRM', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ ...FACTURE_LEAD, projetId: 'P1', projet: { code: 'TC_ALM.26' } });
    await service(prisma).emettreAvoir('S1', 'F1', 'U1');
    expect(facture.create.mock.calls[0][0].data.codeDossier).toBe('TC_ALM.26');
  });

  it('sans code de dossier, aucun rang de dossier n’est attribué', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ ...FACTURE_LEAD, dossierCrmId: null, dossierCrm: null });
    await service(prisma).emettreAvoir('S1', 'F1', 'U1');
    expect(facture.create.mock.calls[0][0].data).toMatchObject({ codeDossier: null, rangDossier: null });
  });

  it('renvoie l’id de l’avoir et le passe au rappel `apres`, dans la transaction', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(FACTURE_LEAD);
    const apres = jest.fn().mockResolvedValue(undefined);
    const id = await service(prisma).emettreAvoir('S1', 'F1', 'U1', { apres });
    expect(id).toBe('NEW');
    expect(apres).toHaveBeenCalledTimes(1);
    const [tx, avoirId] = apres.mock.calls[0];
    expect(avoirId).toBe('NEW');
    // Le client de transaction, pas le client global.
    expect(tx).toEqual(expect.objectContaining({ facture, sequenceFacture: expect.any(Object) }));
    expect(apres.mock.invocationCallOrder[0]).toBeGreaterThan(facture.create.mock.invocationCallOrder[0]);
  });

  it('fait remonter l’erreur levée par `apres` (la transaction de l’avoir échoue avec elle)', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(FACTURE_LEAD);
    const apres = jest.fn().mockRejectedValue(new ConflictException('Cette demande a déjà été décidée.'));
    await expect(service(prisma).emettreAvoir('S1', 'F1', 'U1', { apres })).rejects.toThrow(
      'Cette demande a déjà été décidée.',
    );
  });

  it('exécute `avant` en tête de la transaction, avant l’annulation de la facture et l’avoir', async () => {
    const { prisma, facture, verrou } = mockPrisma();
    facture.findFirst.mockResolvedValue(FACTURE_LEAD);
    const avant = jest.fn().mockResolvedValue(undefined);
    const apres = jest.fn().mockResolvedValue(undefined);
    await service(prisma).emettreAvoir('S1', 'F1', 'U1', { avant, apres });
    expect(avant).toHaveBeenCalledTimes(1);
    expect(avant.mock.calls[0][0]).toEqual(expect.objectContaining({ facture }));
    // Sous le verrou de numérotation, avant l'annulation et la création.
    expect(verrou.upsert.mock.invocationCallOrder[0]).toBeLessThan(avant.mock.invocationCallOrder[0]);
    expect(avant.mock.invocationCallOrder[0]).toBeLessThan(facture.updateMany.mock.invocationCallOrder[0]);
    expect(avant.mock.invocationCallOrder[0]).toBeLessThan(facture.create.mock.invocationCallOrder[0]);
    expect(apres.mock.invocationCallOrder[0]).toBeGreaterThan(facture.create.mock.invocationCallOrder[0]);
  });

  it('si `avant` lève, la facture n’est pas annulée et aucun avoir n’est créé', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(FACTURE_LEAD);
    const avant = jest.fn().mockRejectedValue(new ConflictException('Cette demande a déjà été décidée.'));
    const apres = jest.fn();
    await expect(service(prisma).emettreAvoir('S1', 'F1', 'U1', { avant, apres })).rejects.toThrow(
      'Cette demande a déjà été décidée.',
    );
    expect(facture.updateMany).not.toHaveBeenCalled();
    expect(facture.create).not.toHaveBeenCalled();
    expect(apres).not.toHaveBeenCalled();
  });

  it('n’appelle pas `apres` si la facture a déjà été annulée entre-temps', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(FACTURE_LEAD);
    facture.updateMany.mockResolvedValue({ count: 0 });
    const apres = jest.fn();
    await expect(service(prisma).emettreAvoir('S1', 'F1', 'U1', { apres })).rejects.toThrow(ConflictException);
    expect(apres).not.toHaveBeenCalled();
    expect(facture.create).not.toHaveBeenCalled();
  });

  it('refuse une facture d’une autre société ou inconnue → 404', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(null);
    await expect(service(prisma).emettreAvoir('S2', 'F1', 'U1')).rejects.toThrow(NotFoundException);
  });
});

// Numéro légal jamais réattribué (audit du 07/11/2026) : chaque émission
// mémorise, sous le verrou, le numéro qu'elle vient d'attribuer.
describe('FacturationService · mémoire du dernier numéro légal', () => {
  it('l’émission mémorise le numéro légal attribué, après le verrou', async () => {
    const { prisma, facture, verrou, sequence } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', montantHt: dec(1000) });
    facture.aggregate.mockImplementation(({ _max }: { _max: Record<string, boolean> }) =>
      Promise.resolve(_max.refSequence ? { _max: { refSequence: 41 } } : { _max: { numero: 7 } }),
    );
    await service(prisma).emettre('S1', 'P1', 'F1', 'U1');
    const annee = new Date().getUTCFullYear();
    expect(sequence.upsert).toHaveBeenCalledWith({
      where: { societeId_refPrefixe_refAnnee: { societeId: 'S1', refPrefixe: 'GC', refAnnee: annee } },
      create: { societeId: 'S1', refPrefixe: 'GC', refAnnee: annee, derniereSequence: 42 },
      update: { derniereSequence: 42 },
    });
    expect(verrou.upsert.mock.invocationCallOrder[0]).toBeLessThan(sequence.upsert.mock.invocationCallOrder[0]);
  });

  it('un numéro dont la facture a été supprimée n’est pas réattribué : la marque prime sur les factures restantes', async () => {
    const { prisma, facture, sequence } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', montantHt: dec(1000) });
    // Plus grande facture restante : 41 ; dernier numéro attribué : 45 (supprimé depuis).
    facture.aggregate.mockImplementation(({ _max }: { _max: Record<string, boolean> }) =>
      Promise.resolve(_max.refSequence ? { _max: { refSequence: 41 } } : { _max: { numero: 7 } }),
    );
    sequence.findUnique.mockResolvedValue({ derniereSequence: 45 });
    await service(prisma).emettre('S1', 'P1', 'F1', 'U1');
    expect(facture.updateMany.mock.calls[0][0].data).toMatchObject({ refSequence: 46 });
    expect(sequence.upsert.mock.calls[0][0].update).toEqual({ derniereSequence: 46 });
  });

  it('l’avoir mémorise aussi son numéro légal', async () => {
    const { prisma, facture, sequence } = mockPrisma();
    facture.findFirst.mockResolvedValue({
      id: 'F1',
      statut: 'emise',
      estAvoir: false,
      numero: 12,
      emiseLe: new Date(),
      type: 'honoraires',
      jalon: null,
      montantHt: dec(500000),
      tauxTva: dec(18),
      projetId: 'P1',
      projet: { code: 'TC_ALM.26' },
    });
    await service(prisma).creerAvoir('S1', 'P1', 'F1', 'U1');
    expect(sequence.upsert).toHaveBeenCalledTimes(1);
    expect(sequence.upsert.mock.calls[0][0].create).toMatchObject({ derniereSequence: 1 });
  });
});

describe('FacturationService.ajouterPaiement', () => {
  const PAIEMENT = { date: '2026-03-10', montant: 100_000 };

  it('facture introuvable → 404', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue(null);
    const svc = service(prisma);
    await expect(svc.ajouterPaiement('S1', 'P1', 'F1', PAIEMENT, 'U1')).rejects.toThrow(NotFoundException);
  });

  it('HORS PÉRIMÈTRE : un avoir ne reçoit pas de paiement → 409', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: true });
    const svc = service(prisma);
    await expect(svc.ajouterPaiement('S1', 'P1', 'F1', PAIEMENT, 'U1')).rejects.toThrow(ConflictException);
  });

  it('facture encore brouillon → 409, pas de paiement possible avant émission', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'brouillon', estAvoir: false });
    const svc = service(prisma);
    await expect(svc.ajouterPaiement('S1', 'P1', 'F1', PAIEMENT, 'U1')).rejects.toThrow(ConflictException);
  });

  it('REFUSÉ : paiement daté d’un mois clôturé (contrôle interne)', async () => {
    const { prisma, facture, paiement } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: false });
    (prisma.journalCloture.findMany as jest.Mock).mockResolvedValue([
      { mois: PAIEMENT.date.slice(0, 7), action: 'cloture' },
    ]);
    await expect(service(prisma).ajouterPaiement('S1', 'P1', 'F1', PAIEMENT, 'U1')).rejects.toThrow(/clôturé/);
    expect(paiement.create).not.toHaveBeenCalled();
    // Rouvert ensuite par le CEO : de nouveau possible.
    (prisma.journalCloture.findMany as jest.Mock).mockResolvedValue([
      { mois: PAIEMENT.date.slice(0, 7), action: 'cloture' },
      { mois: PAIEMENT.date.slice(0, 7), action: 'reouverture' },
    ]);
    await service(prisma).ajouterPaiement('S1', 'P1', 'F1', PAIEMENT, 'U1');
    expect(paiement.create).toHaveBeenCalled();
  });

  it('AUTORISÉ : facture émise → paiement enregistré avec les bons montants', async () => {
    const { prisma, facture, paiement } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: false });
    const svc = service(prisma);
    await svc.ajouterPaiement('S1', 'P1', 'F1', { ...PAIEMENT, reference: 'CHQ-1' }, 'U1');
    expect(paiement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        factureId: 'F1',
        montant: 100_000,
        reference: 'CHQ-1',
        creeParId: 'U1',
      }),
    });
  });

  // Trop-perçu refusé (décision du 07/11/2026) : le paiement est plafonné au
  // reste à payer, relu sous verrou dans la transaction.
  describe('plafonné au reste à payer', () => {
    // Facture de 100 000 HT à 18 % : 118 000 TTC.
    const relue = (dejaPaye: number[]) => ({
      montantHt: dec(100_000),
      tauxTva: dec(18),
      paiements: dejaPaye.map((m) => ({ montant: dec(m) })),
    });

    it('refuse un paiement qui dépasse le reste à payer, en citant le reste → 409', async () => {
      const { prisma, facture, paiement } = mockPrisma();
      facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: false });
      facture.findUniqueOrThrow.mockResolvedValue(relue([50_000])); // reste 68 000
      const essai = service(prisma).ajouterPaiement('S1', 'P1', 'F1', { ...PAIEMENT, montant: 68_001 }, 'U1');
      await expect(essai).rejects.toThrow(ConflictException);
      await expect(essai).rejects.toThrow(/dépasse le reste à payer \(68\s000/);
      expect(paiement.create).not.toHaveBeenCalled();
    });

    it('refuse tout paiement sur une facture déjà entièrement payée → 409', async () => {
      const { prisma, facture, paiement } = mockPrisma();
      facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: false });
      facture.findUniqueOrThrow.mockResolvedValue(relue([100_000, 18_000]));
      await expect(
        service(prisma).ajouterPaiement('S1', 'P1', 'F1', { ...PAIEMENT, montant: 1 }, 'U1'),
      ).rejects.toThrow('Cette facture est déjà entièrement payée.');
      expect(paiement.create).not.toHaveBeenCalled();
    });

    it('accepte un paiement égal au reste à payer', async () => {
      const { prisma, facture, paiement } = mockPrisma();
      facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: false });
      facture.findUniqueOrThrow.mockResolvedValue(relue([50_000]));
      await service(prisma).ajouterPaiement('S1', 'P1', 'F1', { ...PAIEMENT, montant: 68_000 }, 'U1');
      expect(paiement.create).toHaveBeenCalledWith({ data: expect.objectContaining({ montant: 68_000 }) });
    });

    it('refuse le paiement si la facture n’est plus émise au moment du verrou → 409', async () => {
      const { prisma, facture, paiement } = mockPrisma();
      facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: false });
      facture.updateMany.mockResolvedValue({ count: 0 }); // annulée par un avoir entre-temps
      await expect(service(prisma).ajouterPaiement('S1', 'P1', 'F1', PAIEMENT, 'U1')).rejects.toThrow(
        'Seule une facture émise reçoit des paiements.',
      );
      expect(facture.findUniqueOrThrow).not.toHaveBeenCalled();
      expect(paiement.create).not.toHaveBeenCalled();
    });

    it('verrouille la facture (mise à jour conditionnée sur « émise ») avant de relire le reste', async () => {
      const { prisma, facture } = mockPrisma();
      facture.findFirst.mockResolvedValue({ id: 'F1', statut: 'emise', estAvoir: false });
      await service(prisma).ajouterPaiement('S1', 'P1', 'F1', PAIEMENT, 'U1');
      expect(facture.updateMany).toHaveBeenCalledWith({
        where: { id: 'F1', statut: 'emise' },
        data: { statut: 'emise' },
      });
      expect(facture.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        facture.findUniqueOrThrow.mock.invocationCallOrder[0],
      );
    });

    it('applique le même plafond à une facture sans projet (route Finances)', async () => {
      const { prisma, facture, paiement } = mockPrisma();
      facture.findFirst.mockResolvedValue({ id: 'F1', projetId: null, statut: 'emise', estAvoir: false });
      facture.findUniqueOrThrow.mockResolvedValue(relue([50_000]));
      const svc = service(prisma);
      jest.spyOn(svc, 'factureCentrale').mockResolvedValue({} as never);
      await expect(svc.ajouterPaiementParId('S1', 'F1', { ...PAIEMENT, montant: 70_000 }, 'U1')).rejects.toThrow(
        /dépasse le reste à payer/,
      );
      expect(paiement.create).not.toHaveBeenCalled();
      await svc.ajouterPaiementParId('S1', 'F1', { ...PAIEMENT, montant: 68_000 }, 'U1');
      expect(paiement.create).toHaveBeenCalledTimes(1);
    });
  });

  it('suppression tracée : copie dans PaiementSupprime (auteur + supprimeur) puis delete', async () => {
    const { prisma, facture, paiement, paiementSupprime } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1' });
    const creeLe = new Date('2026-10-01');
    paiement.findFirst.mockResolvedValue({
      id: 'PA1',
      factureId: 'F1',
      date: '2026-10-01',
      montant: 50_000,
      mode: 'virement',
      reference: 'VIR-9',
      creeLe,
      creeParId: 'U7',
    });
    await service(prisma).supprimerPaiement('S1', 'P1', 'F1', 'PA1', 'U1', 'Saisi deux fois');
    expect(paiementSupprime.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paiementId: 'PA1',
        factureId: 'F1',
        societeId: 'S1',
        montant: 50_000,
        creeLe,
        creeParId: 'U7',
        supprimeParId: 'U1',
        motif: 'Saisi deux fois',
      }),
    });
    expect(paiement.delete).toHaveBeenCalledWith({ where: { id: 'PA1' } });
  });

  it('suppression sans motif (ou motif vide) → 400, rien n’est supprimé', async () => {
    const { prisma, facture, paiement, paiementSupprime } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1' });
    await expect(service(prisma).supprimerPaiement('S1', 'P1', 'F1', 'PA1', 'U1', '  ')).rejects.toThrow(
      BadRequestException,
    );
    expect(paiementSupprime.create).not.toHaveBeenCalled();
    expect(paiement.delete).not.toHaveBeenCalled();
  });

  it('suppression d’un paiement inexistant : rien n’est tracé', async () => {
    const { prisma, facture, paiement, paiementSupprime } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1' });
    paiement.findFirst.mockResolvedValue(null);
    await service(prisma).supprimerPaiement('S1', 'P1', 'F1', 'PA1', 'U1', 'Saisi deux fois');
    expect(paiementSupprime.create).not.toHaveBeenCalled();
  });
});

describe('FacturationService.get (résumé calculé par formater())', () => {
  it('totalFactureTtc exclut les brouillons ; un avoir compense sa facture (les deux TTC s’annulent)', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findMany.mockResolvedValue([
      {
        id: 'F1',
        numero: 1,
        statut: 'emise',
        estAvoir: false,
        montantHt: dec(100_000),
        tauxTva: dec(18),
        echeanceLe: null,
        emiseLe: new Date('2026-01-01'),
        creeLe: new Date('2026-01-01'),
        annuleeLe: new Date('2026-02-01'),
        factureOrigineId: null,
        paiements: [],
        lignes: [],
      },
      {
        id: 'AV1',
        numero: 2,
        statut: 'emise',
        estAvoir: true,
        montantHt: dec(-100_000),
        tauxTva: dec(18),
        echeanceLe: null,
        emiseLe: new Date('2026-02-01'),
        creeLe: new Date('2026-02-01'),
        annuleeLe: null,
        factureOrigineId: 'F1',
        paiements: [],
        lignes: [],
      },
      {
        id: 'BR1',
        numero: null,
        statut: 'brouillon',
        estAvoir: false,
        montantHt: dec(999_999), // ne doit compter nulle part dans le résumé
        tauxTva: dec(18),
        echeanceLe: null,
        emiseLe: null,
        creeLe: new Date('2026-03-01'),
        annuleeLe: null,
        factureOrigineId: null,
        paiements: [],
        lignes: [],
      },
    ]);
    const svc = service(prisma);
    const res = await svc.get('S1', 'P1');
    expect(res.resume.totalFactureTtc).toBe(0); // 118 000 + (−118 000)
    expect(res.factures).toHaveLength(3);
  });
});

describe('FacturationService.findAllPourSociete', () => {
  it('résout le client via devisOrigine quand la facture n’a pas de projet (devis libre)', async () => {
    const { prisma, facture } = mockPrisma();
    facture.findMany.mockResolvedValue([
      {
        id: 'F1',
        numero: 1,
        statut: 'emise',
        estAvoir: false,
        montantHt: dec(100_000),
        tauxTva: dec(18),
        echeanceLe: null,
        emiseLe: new Date(),
        creeLe: new Date(),
        annuleeLe: null,
        factureOrigineId: null,
        devisOrigineId: 'D1',
        projetId: null,
        projet: null,
        devisOrigine: { numero: 3, client: { id: 'C1', nom: 'Client Libre' } },
        paiements: [],
        lignes: [],
      },
    ]);
    (facture as unknown as { groupBy: jest.Mock }).groupBy = jest.fn().mockResolvedValue([]);
    const svc = service(prisma);
    const res = await svc.findAllPourSociete('S1', {});
    expect(res[0].client).toEqual({ id: 'C1', nom: 'Client Libre' });
    expect(res[0].projet).toBeNull();
    // Sans dossier : référence de la séquence de la société.
    expect(res[0].reference).toMatch(/^F\d{4}-0001$/);
  });
});

describe('refFacture · numérotation unique de la société', () => {
  it('une seule suite par société, dossier ou non (décision du 14/10/2026)', () => {
    const { refFacture } = jest.requireActual('../domaine/config');
    expect(
      refFacture({ numero: 42, emiseLe: '2026-09-23', estAvoir: false, codeDossier: 'D_ALM.26', rangDossier: 1 }),
    ).toBe('F2026-0042');
    expect(refFacture({ numero: 7, emiseLe: '2026-09-23', estAvoir: true })).toBe('AV2026-0007');
    expect(refFacture({ numero: null, emiseLe: null, estAvoir: false })).toBeNull();
  });
});

// Facturation mensuelle manuelle (SU / EX de l'offre acceptée, étape H2).
describe('FacturationService.creerMensualite', () => {
  const ceMois = new Date();
  const moisDernier = new Date(ceMois.getFullYear(), ceMois.getMonth() - 1, 15);
  const ligneSu = (
    mensualites: { statut: string; estAvoir: boolean; creeLe: Date }[],
    o: { prix?: number; remisePct?: number | null } = {},
  ) => ({
    id: 'L-SU',
    designation: 'SU2 — Suivi de chantier — projet intermédiaire',
    quantite: dec(6),
    prixUnitaire: dec(o.prix ?? 500000),
    tauxTva: dec(18),
    produitService: { code: 'SU2' },
    // Remise de l'offre acceptée (09/11/2026) : aucune par défaut.
    devis: { remisePct: o.remisePct ?? null },
    mensualites,
  });
  const facturee = (creeLe: Date, statut = 'emise') => ({ statut, estAvoir: false, creeLe });

  function monter(
    phase: string,
    mensualites: ReturnType<typeof facturee>[],
    o: { prix?: number; remisePct?: number | null } = {},
  ) {
    const m = mockPrisma();
    m.projet.findFirst.mockResolvedValue({ ...PROJET_MANDAT, phase });
    m.projet.findUniqueOrThrow.mockResolvedValue({ phase });
    m.ligneDevis.findMany.mockResolvedValue([ligneSu(mensualites, o)]);
    return { ...m, svc: service(m.prisma) };
  }

  it('crée la mensualité suivante au prix mensuel du catalogue, en brouillon', async () => {
    const { svc, facture } = monter('chantier', [facturee(moisDernier)]);
    await svc.creerMensualite('S1', 'P1', 'L-SU');
    expect(facture.create.mock.calls[0][0].data).toMatchObject({
      montantHt: 500000,
      tauxTva: 18,
      ligneDevisId: 'L-SU',
    });
    expect(facture.create.mock.calls[0][0].data.libelle).toMatch(/^SU2 — .* mensualité 2\/6 /);
  });

  it('offre acceptée remisée : la mensualité porte la remise', async () => {
    const { svc, facture } = monter('chantier', [facturee(moisDernier)], { remisePct: 10 });
    await svc.creerMensualite('S1', 'P1', 'L-SU');
    expect(facture.create.mock.calls[0][0].data.montantHt).toBe(450000);
  });

  it('offre remisée à prix impair : la somme des mensualités égale exactement le HT remisé de la ligne', async () => {
    // 6 × 333 333 × 95 % = 1 899 998,1 → 1 899 998 (htLigne de la ligne entière).
    const montants: number[] = [];
    for (let n = 0; n < 6; n++) {
      const deja = Array.from({ length: n }, (_, i) => facturee(new Date(2025, i, 10)));
      const { svc, facture } = monter('chantier', deja, { prix: 333_333, remisePct: 5 });
      await svc.creerMensualite('S1', 'P1', 'L-SU');
      montants.push(facture.create.mock.calls[0][0].data.montantHt);
    }
    expect(montants.reduce((s, x) => s + x, 0)).toBe(1_899_998);
    expect(Math.max(...montants) - Math.min(...montants)).toBeLessThanOrEqual(1);
  });

  it('rappel des mensualités : le prix mensuel affiché est remisé', async () => {
    const res = await monter('chantier', [], { remisePct: 20 }).svc.get('S1', 'P1');
    expect(res.mensualites[0].prixMensuelHt).toBe(400000);
  });

  it('déjà facturée ce mois-ci → 409', async () => {
    const { svc } = monter('chantier', [facturee(ceMois)]);
    await expect(svc.creerMensualite('S1', 'P1', 'L-SU')).rejects.toThrow(ConflictException);
  });

  it('toutes les mensualités prévues facturées → 409 (une annulée ne compte pas)', async () => {
    const six = Array.from({ length: 6 }, (_, i) => facturee(new Date(2025, i, 10)));
    await expect(monter('chantier', six).svc.creerMensualite('S1', 'P1', 'L-SU')).rejects.toThrow('déjà facturées');
    const avecAnnulee = [...six.slice(0, 5), facturee(new Date(2025, 5, 10), 'annulee')];
    await expect(monter('chantier', avecAnnulee).svc.creerMensualite('S1', 'P1', 'L-SU')).resolves.toBeDefined();
  });

  it('rappel « à facturer ce mois » : seulement en chantier et sans mensualité ce mois-ci', async () => {
    const enChantier = await monter('chantier', [facturee(moisDernier)]).svc.get('S1', 'P1');
    expect(enChantier.mensualites[0]).toMatchObject({ moisPrevus: 6, moisFactures: 1, aFacturerCeMois: true });
    const avantChantier = await monter('permis', []).svc.get('S1', 'P1');
    expect(avantChantier.mensualites[0].aFacturerCeMois).toBe(false);
  });
});

// Refacturation des études techniques (étape H3, option B, CGV art. 5).
describe('FacturationService — refacturation des études', () => {
  const bloc = (o: Record<string, unknown> = {}) => ({
    id: 'B1',
    libelle: 'Étude de sol',
    interlocuteur: 'Géotech SARL',
    factureMontant: dec(1_000_000),
    bureauRegleLe: null,
    lignesFacture: [],
    ...o,
  });

  it('une facture, une ligne par étude, bureau × 1,10, TVA unique 18 %', async () => {
    const m = mockPrisma();
    m.blocEtude.findMany.mockResolvedValueOnce([
      bloc(),
      bloc({ id: 'B2', libelle: 'Étude béton armé', interlocuteur: 'Structura', factureMontant: dec(500_000) }),
    ]);
    await service(m.prisma).refacturerEtudes('S1', 'P1', ['B1', 'B2']);
    const data = m.facture.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ montantHt: 1_650_000, tauxTva: 18 });
    expect(data.lignes.create).toEqual([
      {
        designation: 'Étude de sol — Géotech SARL',
        montantBase: 1_000_000,
        montantHt: 1_100_000,
        blocEtudeId: 'B1',
        ordre: 0,
      },
      {
        designation: 'Étude béton armé — Structura',
        montantBase: 500_000,
        montantHt: 550_000,
        blocEtudeId: 'B2',
        ordre: 1,
      },
    ]);
  });

  it('étude sans bureau ou sans montant → 422 ; déjà refacturée (facture active) → 409', async () => {
    const m = mockPrisma();
    m.blocEtude.findMany.mockResolvedValueOnce([bloc({ interlocuteur: ' ' })]);
    await expect(service(m.prisma).refacturerEtudes('S1', 'P1', ['B1'])).rejects.toThrow(UnprocessableEntityException);
    const m2 = mockPrisma();
    m2.blocEtude.findMany.mockResolvedValueOnce([
      bloc({ lignesFacture: [{ facture: { statut: 'emise', estAvoir: false } }] }),
    ]);
    await expect(service(m2.prisma).refacturerEtudes('S1', 'P1', ['B1'])).rejects.toThrow(ConflictException);
  });

  it('refacturation annulée par avoir → l’étude redevient refacturable', async () => {
    const m = mockPrisma();
    m.blocEtude.findMany.mockResolvedValueOnce([
      bloc({ lignesFacture: [{ facture: { statut: 'annulee', estAvoir: false } }] }),
    ]);
    await expect(service(m.prisma).refacturerEtudes('S1', 'P1', ['B1'])).resolves.toBeDefined();
  });

  it('modification d’un brouillon : conditionnée sur « brouillon »', async () => {
    const m = mockPrisma();
    m.facture.findFirst.mockResolvedValue({ id: 'F1', projetId: 'P1', statut: 'brouillon' });
    await service(m.prisma).patch('S1', 'P1', 'F1', { montantHt: 250_000, libelle: '  Acompte ' });
    expect(m.facture.updateMany).toHaveBeenCalledWith({
      where: { id: 'F1', statut: 'brouillon' },
      data: { montantHt: 250_000, libelle: 'Acompte' },
    });
    expect(m.facture.update).not.toHaveBeenCalled();
  });

  it('modification d’un brouillon émis entre-temps → 409', async () => {
    const m = mockPrisma();
    m.facture.findFirst.mockResolvedValue({ id: 'F1', projetId: 'P1', statut: 'brouillon' });
    m.facture.updateMany.mockResolvedValue({ count: 0 });
    await expect(service(m.prisma).patch('S1', 'P1', 'F1', { montantHt: 1 })).rejects.toThrow(
      'Facture émise — non modifiable. Créez un avoir pour la corriger.',
    );
  });

  it('montant d’une facture à lignes non modifiable à la main', async () => {
    const m = mockPrisma();
    m.facture.findFirst.mockResolvedValue({ id: 'F1', projetId: 'P1', statut: 'brouillon' });
    m.ligneFacture.count.mockResolvedValue(2);
    await expect(service(m.prisma).patch('S1', 'P1', 'F1', { montantHt: 1 })).rejects.toThrow('somme de ses lignes');
  });

  it('régler le bureau avant l’encaissement complet du client → 409', async () => {
    const m = mockPrisma();
    m.blocEtude.findFirst.mockResolvedValue({ id: 'B1', bureauRegleLe: null });
    // Facture de refacturation émise, rien payé → en attente d'encaissement.
    m.facture.findMany.mockResolvedValue([
      {
        id: 'F9',
        numero: 3,
        statut: 'emise',
        estAvoir: false,
        montantHt: dec(1_100_000),
        tauxTva: dec(18),
        echeanceLe: null,
        emiseLe: new Date(),
        creeLe: new Date(),
        paiements: [],
        lignes: [],
      },
    ]);
    m.blocEtude.findMany.mockResolvedValue([
      { ...bloc(), lignesFacture: [{ factureId: 'F9', montantHt: dec(1_100_000) }] },
    ]);
    await expect(service(m.prisma).marquerBureauRegle('S1', 'P1', 'B1', 'U-CFO')).rejects.toThrow(
      'après l’encaissement complet',
    );
    expect(m.blocEtude.update).not.toHaveBeenCalled();
  });

  it('client soldé → bureau « à régler », puis réglé par la CFO', async () => {
    const m = mockPrisma();
    m.blocEtude.findFirst.mockResolvedValue({ id: 'B1', bureauRegleLe: null });
    m.facture.findMany.mockResolvedValue([
      {
        id: 'F9',
        numero: 3,
        statut: 'emise',
        estAvoir: false,
        montantHt: dec(1_100_000),
        tauxTva: dec(18),
        echeanceLe: null,
        emiseLe: new Date(),
        creeLe: new Date(),
        lignes: [],
        paiements: [
          { id: 'PA', date: '2026-09-27', montant: dec(1_298_000), mode: 'wave', reference: '', creeLe: new Date() },
        ],
      },
    ]);
    m.blocEtude.findMany.mockResolvedValue([
      { ...bloc(), lignesFacture: [{ factureId: 'F9', montantHt: dec(1_100_000) }] },
    ]);
    const avant = await service(m.prisma).get('S1', 'P1');
    expect(avant.etudes[0].statutReglement).toBe('a_regler');
    await service(m.prisma).marquerBureauRegle('S1', 'P1', 'B1', 'U-CFO');
    expect(m.blocEtude.update.mock.calls[0][0].data).toMatchObject({ bureauRegleParId: 'U-CFO' });
  });
});

describe('FacturationService · parts F1 / F2 / F3 (Réglages)', () => {
  const reglages = {
    partsFactures: jest.fn().mockResolvedValue({ F1: 30, F2: 50, F3: 20 }),
  } as unknown as ReglagesService;
  const service = new FacturationService({} as PrismaService, {} as never, reglages, OUVERTURE, NOTIFS, SEUIL_CEO);
  it('soumission à la DAF : fige le réglage en service sur les offres brouillon pas encore figées', async () => {
    const tx = { devis: { updateMany: jest.fn() } };
    await service.figerPartsOffres(tx as never, 'S1', 'D1');
    expect(tx.devis.updateMany).toHaveBeenCalledWith({
      where: { dossierCrmId: 'D1', statut: 'brouillon', partsFactures: { equals: expect.anything() } },
      data: { partsFactures: { F1: 30, F2: 50, F3: 20 } },
    });
  });
  it('Onboard : les parts figées de l’offre priment sur le réglage courant', async () => {
    const tx = {
      ligneDevis: {
        findMany: jest.fn().mockResolvedValue([
          {
            designation: 'CO2',
            quantite: { toNumber: () => 1 },
            prixUnitaire: { toNumber: () => 1_000_000 },
            tauxTva: { toNumber: () => 18 },
            produitService: { code: 'CO2', famille: 'CO' },
          },
        ]),
      },
      devis: { findUnique: jest.fn().mockResolvedValue({ partsFactures: { F1: 40, F2: 40, F3: 20 } }) },
      facture: { createMany: jest.fn() },
    };
    await service.preparerDepuisOffre(tx as never, 'S1', { id: 'P1', nature: 'mandat_client' as never }, 'DV1');
    const { data } = tx.facture.createMany.mock.calls[0][0];
    expect(data.map((f: { montantHt: number }) => f.montantHt)).toEqual([400_000, 400_000, 200_000]);
    expect(reglages.partsFactures).not.toHaveBeenCalled();
  });

  // Remise de l'offre (09/11/2026) : les factures de l'Onboard portent sur le HT remisé.
  const ligneOffre = (code: string, famille: string, quantite: number, prix: number) => ({
    designation: code,
    quantite: { toNumber: () => quantite },
    prixUnitaire: { toNumber: () => prix },
    tauxTva: { toNumber: () => 18 },
    produitService: { code, famille },
  });
  function onboard(lignes: ReturnType<typeof ligneOffre>[], remisePct: number | null) {
    return {
      ligneDevis: { findMany: jest.fn().mockResolvedValue(lignes) },
      devis: { findUnique: jest.fn().mockResolvedValue({ partsFactures: { F1: 40, F2: 40, F3: 20 }, remisePct }) },
      facture: { createMany: jest.fn() },
    };
  }

  it('Onboard d’une offre remisée : tranches de conception sur le HT remisé', async () => {
    const tx = onboard([ligneOffre('CO2', 'CO', 1, 1_000_000)], 10);
    await service.preparerDepuisOffre(tx as never, 'S1', { id: 'P1', nature: 'mandat_client' as never }, 'DV1');
    const { data } = tx.facture.createMany.mock.calls[0][0];
    expect(data.map((f: { montantHt: number }) => f.montantHt)).toEqual([360_000, 360_000, 180_000]);
    expect(data.every((f: { devisEcheancierId: string }) => f.devisEcheancierId === 'DV1')).toBe(true);
  });

  it('Onboard d’une offre remisée : permis et autres prestations remisés, total des factures = HT remisé hors mensuel', async () => {
    const tx = onboard(
      [
        ligneOffre('CO1', 'CO', 300, 5_000),
        ligneOffre('DPC', 'PC', 1, 333_333),
        ligneOffre('IM1', 'IM', 2, 150_000),
        // Suivi mensuel : facturé au mois, jamais à l'Onboard.
        ligneOffre('SU1', 'SU', 3, 300_000),
      ],
      5,
    );
    await service.preparerDepuisOffre(tx as never, 'S1', { id: 'P1', nature: 'mandat_client' as never }, 'DV1');
    const { data } = tx.facture.createMany.mock.calls[0][0];
    const montants = data.map((f: { montantHt: number }) => f.montantHt);
    // CO 1 425 000 + DPC 316 666 (333 333 × 95 % arrondi) + IM 285 000.
    expect(montants.reduce((s: number, m: number) => s + m, 0)).toBe(1_425_000 + 316_666 + 285_000);
    expect(data.some((f: { libelle: string }) => f.libelle.includes('SU1'))).toBe(false);
  });

  it('Onboard d’une offre sans remise (null) : HT brut', async () => {
    const tx = onboard([ligneOffre('CO2', 'CO', 1, 1_000_000)], null);
    await service.preparerDepuisOffre(tx as never, 'S1', { id: 'P1', nature: 'mandat_client' as never }, 'DV1');
    const { data } = tx.facture.createMany.mock.calls[0][0];
    expect(data.map((f: { montantHt: number }) => f.montantHt)).toEqual([400_000, 400_000, 200_000]);
  });
});

describe('FacturationService — études de l’étape 05 (facture du bureau dans Finances)', () => {
  it('liste une ligne par carte d’étude, même sans facture de bureau saisie', async () => {
    const { prisma, carteProjet } = mockPrisma();
    carteProjet.findMany.mockResolvedValue([{ id: 'CA1', libelle: 'Étude de sol (ETS)' }]);
    const res = await service(prisma).get('S1', 'P1');
    expect(res.etudes).toEqual([
      expect.objectContaining({
        blocId: null,
        carteId: 'CA1',
        libelle: 'Étude de sol (ETS)',
        montantBureauHt: null,
        refacturable: false,
      }),
    ]);
  });

  it('saisir la facture du bureau : crée le bloc relié à la carte, avec bureau et montant', async () => {
    const { prisma, carteProjet, blocEtude } = mockPrisma();
    carteProjet.findFirst.mockResolvedValue({ id: 'CA1', libelle: 'Étude de sol (ETS)' });
    await service(prisma).saisirFactureBureau('S1', 'P1', 'CA1', { bureau: ' Géotec ', montantHt: 1_000_000 });
    expect(blocEtude.upsert).toHaveBeenCalledWith({
      where: { projetId_carteProjetId: { projetId: 'P1', carteProjetId: 'CA1' } },
      update: { interlocuteur: 'Géotec', factureMontant: 1_000_000 },
      create: {
        projetId: 'P1',
        carteProjetId: 'CA1',
        libelle: 'Étude de sol (ETS)',
        interlocuteur: 'Géotec',
        factureMontant: 1_000_000,
      },
    });
  });

  it('étude déjà refacturée → 409, rien n’est modifié', async () => {
    const { prisma, carteProjet, blocEtude } = mockPrisma();
    carteProjet.findFirst.mockResolvedValue({ id: 'CA1', libelle: 'ETS' });
    blocEtude.findUnique.mockResolvedValue({ lignesFacture: [{ facture: { statut: 'emise', estAvoir: false } }] });
    await expect(service(prisma).saisirFactureBureau('S1', 'P1', 'CA1', { bureau: 'X', montantHt: 1 })).rejects.toThrow(
      ConflictException,
    );
    expect(blocEtude.upsert).not.toHaveBeenCalled();
  });

  it('carte qui n’est pas une étude de ce projet → 404', async () => {
    const { prisma, carteProjet } = mockPrisma();
    carteProjet.findFirst.mockResolvedValue(null);
    await expect(service(prisma).saisirFactureBureau('S1', 'P1', 'CX', { bureau: 'X', montantHt: 1 })).rejects.toThrow(
      NotFoundException,
    );
  });
});

// Conversion d'un devis accepté (décision du 07/11/2026) : la facture naît
// brouillon, sans numéro ; le devis passe à « transformé » dans la même
// transaction, une seule fois.
describe('FacturationService.creerDepuisDevis', () => {
  const DONNEES = {
    projetId: null,
    type: 'honoraires' as const,
    libelle: 'D2026-0003 converti — 1 ligne',
    montantHt: 100_000,
    tauxTva: 18,
    devisOrigineId: 'DV1',
  };

  it('crée une facture brouillon, sans numéro, liée au devis', async () => {
    const { prisma, facture, devis, verrou } = mockPrisma();
    const id = await service(prisma).creerDepuisDevis('S1', DONNEES);
    expect(id).toBe('NEW');
    expect(devis.updateMany).toHaveBeenCalledWith({
      where: { id: 'DV1', societeId: 'S1', statut: 'accepte' },
      data: { statut: 'transforme' },
    });
    const data = facture.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ statut: 'brouillon', montantHt: 100_000, tauxTva: 18, devisOrigineId: 'DV1' });
    for (const champ of ['numero', 'reference', 'refSequence', 'emiseLe', 'emiseParId']) {
      expect(data).not.toHaveProperty(champ);
    }
    // Aucun numéro consommé : pas de passage par la numérotation.
    expect(verrou.upsert).not.toHaveBeenCalled();
  });

  it('refuse une seconde conversion du même devis (déjà transformé) → 409, aucune facture créée', async () => {
    const { prisma, facture, devis } = mockPrisma();
    devis.updateMany.mockResolvedValue({ count: 0 });
    await expect(service(prisma).creerDepuisDevis('S1', DONNEES)).rejects.toThrow(
      'Ce devis a déjà été converti en facture.',
    );
    expect(facture.create).not.toHaveBeenCalled();
  });

  it('passe le devis à « transformé » avant de créer la facture', async () => {
    const { prisma, facture, devis } = mockPrisma();
    await service(prisma).creerDepuisDevis('S1', DONNEES);
    expect(devis.updateMany.mock.invocationCallOrder[0]).toBeLessThan(facture.create.mock.invocationCallOrder[0]);
  });
});

describe('FacturationService · suppression d’un brouillon', () => {
  it('le brouillon né d’une conversion rend son devis « accepté » (route Finances, sans projet)', async () => {
    const { prisma, facture, devis } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', projetId: null, statut: 'brouillon', devisOrigineId: 'DV1' });
    await expect(service(prisma).supprimerParId('S1', 'F1')).resolves.toEqual({ ok: true });
    expect(facture.deleteMany).toHaveBeenCalledWith({ where: { id: 'F1', statut: 'brouillon' } });
    expect(devis.updateMany).toHaveBeenCalledWith({
      where: { id: 'DV1', statut: 'transforme' },
      data: { statut: 'accepte' },
    });
  });

  it('le brouillon converti d’un projet rend aussi son devis « accepté » (route du projet)', async () => {
    const { prisma, facture, devis } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', projetId: 'P1', statut: 'brouillon', devisOrigineId: 'DV1' });
    await service(prisma).supprimer('S1', 'P1', 'F1');
    expect(devis.updateMany).toHaveBeenCalledWith({
      where: { id: 'DV1', statut: 'transforme' },
      data: { statut: 'accepte' },
    });
  });

  it('un brouillon sans devis d’origine ne touche à aucun devis', async () => {
    const { prisma, facture, devis } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', projetId: null, statut: 'brouillon', devisOrigineId: null });
    await service(prisma).supprimerParId('S1', 'F1');
    expect(facture.deleteMany).toHaveBeenCalled();
    expect(devis.updateMany).not.toHaveBeenCalled();
  });

  it('un brouillon émis entre-temps n’est pas supprimé et son devis reste transformé → 409', async () => {
    const { prisma, facture, devis } = mockPrisma();
    facture.findFirst.mockResolvedValue({ id: 'F1', projetId: null, statut: 'brouillon', devisOrigineId: 'DV1' });
    facture.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service(prisma).supprimerParId('S1', 'F1')).rejects.toThrow(ConflictException);
    expect(devis.updateMany).not.toHaveBeenCalled();
  });
});

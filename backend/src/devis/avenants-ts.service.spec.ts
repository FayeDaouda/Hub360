import { Prisma } from '@prisma/client';
import { Logger, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ReglagesService } from '../reglages/reglages.service';
import { TsElementsService } from '../projects/ts-elements.service';
import { AvenantsTsService } from './avenants-ts.service';
import { DevisService } from './devis.service';

// Droits de départ du lot 5 (matrice, 31/10/2026), par rôle.
const DG = {
  projets: 'LE',
  'projets.assignation': 'E',
  'projets.validation': 'V',
  'projets.visa': 'V',
  'projets.prolongations': 'V',
  'projets.ts': 'E',
  'projets.fils': 'E',
  'projets.production': 'L',
};
const CTO_P = {
  projets: 'LE',
  'projets.assignation': 'E',
  'projets.validation': 'V',
  'projets.prolongations': 'V',
  'projets.ts': 'EV',
  'projets.fils': 'E',
  'projets.production': 'L',
};
const CEO_P = { projets: 'L', 'projets.fils': 'E', 'projets.production': 'L' };
const SAL = { projets: 'L', 'projets.fils': 'E' };

const dec = (n: number) => new Prisma.Decimal(n);

function svc(
  o: {
    produit?: unknown;
    enCours?: unknown;
    verification?: Error;
    prix?: { quantite: number; prixUnitaire: number };
    demande?: unknown;
  } = {},
) {
  const majTache = jest.fn();
  const projet = { code: 'GC-01', clientId: 'CL1', dossierCrm: { proprietaireId: 'P9' } };
  const prisma = {
    projet: { findFirst: jest.fn().mockResolvedValue(projet), findFirstOrThrow: jest.fn().mockResolvedValue(projet) },
    // Contexte du jour : un CTO, aucune absence.
    utilisateurSocieteRole: {
      findMany: jest.fn(({ where }: { where: { role: { nom: string } } }) =>
        Promise.resolve(where.role.nom === 'CTO (transverse)' ? [{ utilisateurId: 'CTO1' }] : []),
      ),
    },
    demandeAbsence: { findMany: jest.fn().mockResolvedValue([]) },
    collaborateur: { findMany: jest.fn().mockResolvedValue([]) },
    demandeTs: {
      create: jest.fn().mockResolvedValue({ id: 'DTS1' }),
      findFirst: jest.fn().mockResolvedValue(o.demande ?? null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    produitService: { findFirst: jest.fn().mockResolvedValue(o.produit === undefined ? { id: 'TSMIN' } : o.produit) },
    devis: { findFirst: jest.fn().mockResolvedValue(o.enCours ?? null) },
    tacheProjet: { update: majTache },
  } as unknown as PrismaService;
  const devis = {
    verifierLignesProjet: o.verification
      ? jest.fn().mockRejectedValue(o.verification)
      : jest.fn().mockResolvedValue([o.prix ?? { quantite: 1, prixUnitaire: 100_000 }]),
    creer: jest.fn().mockResolvedValue({ id: 'DV-NEUF' }),
    patch: jest.fn().mockResolvedValue({ id: 'DV-EN-COURS' }),
  };
  const tsElements = {
    add: jest.fn().mockResolvedValue({ id: 'T9', libelle: 'TS1 · Pièce intérieure · Bureau' }),
    cancel: jest.fn().mockResolvedValue(undefined),
  };
  const notifications = { envoyer: jest.fn(), titulairesRole: jest.fn().mockResolvedValue(['CFO1']) };
  const s = new AvenantsTsService(
    prisma,
    devis as unknown as DevisService,
    tsElements as unknown as TsElementsService,
    notifications as unknown as NotificationsService,
    { regle: jest.fn().mockResolvedValue(500_000) } as unknown as ReglagesService,
  );
  return { s, devis, tsElements, notifications, majTache, prisma };
}

const acteur = { userId: 'DPLG1', role: 'Dir. GC', permissions: DG };
const mineure = { carteId: 'C1', element: 'Bureau', reprise: 'mineure' as const };

describe('AvenantsTsService.ajouterTs', () => {
  it('sans avenant en préparation : crée le devis, relie la tâche, prévient propriétaire + CFO', async () => {
    const { s, devis, majTache, notifications } = svc();
    const r = await s.ajouterTs('S1', acteur, 'P1', mineure);
    expect(devis.creer).toHaveBeenCalledWith(
      'S1',
      expect.objectContaining({
        clientId: 'CL1',
        projetId: 'P1',
        lignes: [
          expect.objectContaining({
            produitServiceId: 'TSMIN',
            designation: 'TS1 · Pièce intérieure · Bureau',
            quantite: 1,
          }),
        ],
      }),
    );
    expect(majTache).toHaveBeenCalledWith({ where: { id: 'T9' }, data: { devisTsId: 'DV-NEUF' } });
    expect(notifications.envoyer).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'avenant_ts', destinataireIds: ['P9', 'CFO1'] }),
    );
    expect('devisId' in r && r.devisId).toBe('DV-NEUF');
  });

  it('avenant en brouillon : la ligne s’ajoute aux siennes', async () => {
    const existante = {
      produitServiceId: 'TSMIN',
      designation: 'TS0',
      quantite: dec(1),
      prixUnitaire: dec(100_000),
      tauxTva: dec(18),
      surfaceM2: null,
      planches: null,
    };
    const { s, devis } = svc({ enCours: { id: 'DV-EN-COURS', lignes: [existante] } });
    await s.ajouterTs('S1', acteur, 'P1', { ...mineure, reprise: 'majeure', surfaceM2: 40, planches: 2 });
    expect(devis.creer).not.toHaveBeenCalled();
    const lignes = devis.patch.mock.calls[0][2].lignes;
    expect(lignes).toHaveLength(2);
    expect(lignes[1]).toEqual(expect.objectContaining({ surfaceM2: 40, planches: 2 }));
  });

  it('chiffrage refusé : aucune tâche créée', async () => {
    const { s, tsElements } = svc({ verification: new UnprocessableEntityException('catégorie CO inconnue') });
    await expect(s.ajouterTs('S1', acteur, 'P1', mineure)).rejects.toThrow('catégorie CO');
    expect(tsElements.add).not.toHaveBeenCalled();
  });

  it('produit TS absent du catalogue : refus clair', async () => {
    await expect(svc({ produit: null }).s.ajouterTs('S1', acteur, 'P1', mineure)).rejects.toThrow(
      'TS-MIN absent du catalogue',
    );
  });
});

// Seuil des Réglages (revue Dir. GC, 21/10/2026) : 500 000 FCFA HT par défaut.
describe('AvenantsTsService · TS au-delà du seuil', () => {
  const majeure = {
    carteId: 'C1',
    element: 'Nouvelle planche R+2',
    reprise: 'majeure' as const,
    surfaceM2: 120,
    planches: 1,
  };
  const grosPrix = { quantite: 120, prixUnitaire: 7_000 }; // 840 000 FCFA HT

  it('Dir. GC au-delà du seuil : rien n’est ajouté, demande au CTO', async () => {
    const { s, tsElements, notifications, prisma } = svc({ prix: grosPrix });
    const r = await s.ajouterTs('S1', acteur, 'P1', majeure);
    expect(r).toEqual({ enAttente: true, demandeId: 'DTS1', montantHt: 840_000, seuil: 500_000 });
    expect(tsElements.add).not.toHaveBeenCalled();
    expect(prisma.demandeTs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ montantHt: 840_000, demandeParId: 'DPLG1', surfaceM2: 120, planches: 1 }),
    });
    expect(notifications.envoyer).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ts_a_valider', destinataireIds: ['CTO1'] }),
    );
  });

  it('le CTO l’ajoute directement, même au-delà du seuil', async () => {
    const { s, tsElements } = svc({ prix: grosPrix });
    await s.ajouterTs('S1', { userId: 'CTO1', role: 'CTO (transverse)', permissions: CTO_P }, 'P1', majeure);
    expect(tsElements.add).toHaveBeenCalled();
  });

  it('décision : la Validation des TS (le CTO au départ) ; accepté → ajouté, demandeur prévenu ; refus motivé', async () => {
    const demande = {
      id: 'DTS1',
      projetId: 'P1',
      carteId: 'C1',
      element: 'Nouvelle planche R+2',
      reprise: 'majeure',
      surfaceM2: 120,
      planches: 1,
      demandeParId: 'DPLG1',
      projet: { code: 'GC-01' },
    };
    await expect(svc({ demande }).s.deciderDemande('S1', acteur, 'P1', 'DTS1', true)).rejects.toThrow(
      'Validation de « Travaux supplémentaires »',
    );
    const cto = { userId: 'CTO1', role: 'CTO (transverse)', permissions: CTO_P };
    const ok = svc({ demande, prix: grosPrix });
    expect(await ok.s.deciderDemande('S1', cto, 'P1', 'DTS1', true)).toEqual({ statut: 'acceptee', tacheId: 'T9' });
    expect(ok.tsElements.add).toHaveBeenCalledWith('S1', cto, 'P1', 'C1', 'Nouvelle planche R+2');
    expect(ok.notifications.envoyer).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ts_decide', destinataireIds: ['DPLG1'] }),
    );
    await expect(svc({ demande }).s.deciderDemande('S1', cto, 'P1', 'DTS1', false)).rejects.toThrow('motif');
  });
});

// Avenant qui échoue après l'ajout de la tâche (diagnostic du 10/12/2026) : la
// tâche est retirée, rien n'est relié, et la demande du CTO reste à trancher.
describe('AvenantsTsService · avenant en échec', () => {
  it('ajout direct : la tâche TS créée est retirée, l’erreur remonte, rien n’est relié ni notifié', async () => {
    const { s, devis, tsElements, majTache, notifications } = svc();
    devis.creer.mockRejectedValue(new Error('écriture du devis impossible'));
    await expect(s.ajouterTs('S1', acteur, 'P1', mineure)).rejects.toThrow('écriture du devis impossible');
    expect(tsElements.cancel).toHaveBeenCalledWith('P1', 'T9');
    expect(majTache).not.toHaveBeenCalled();
    expect(notifications.envoyer).not.toHaveBeenCalled();
  });

  it('retrait de la tâche en échec lui aussi : c’est l’erreur de l’avenant qui remonte, le retrait est journalisé', async () => {
    const { s, devis, tsElements } = svc();
    devis.creer.mockRejectedValue(new Error('écriture du devis impossible'));
    tsElements.cancel.mockRejectedValue(new Error('base indisponible'));
    const journal = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(s.ajouterTs('S1', acteur, 'P1', mineure)).rejects.toThrow('écriture du devis impossible');
    expect(journal).toHaveBeenCalledWith(expect.stringContaining('T9'), expect.any(String));
    journal.mockRestore();
  });

  it('avenant en cours qui échoue aussi : même retrait', async () => {
    const { s, devis, tsElements } = svc({ enCours: { id: 'DV-EN-COURS', lignes: [] } });
    devis.patch.mockRejectedValue(new Error('brouillon déjà envoyé'));
    await expect(s.ajouterTs('S1', acteur, 'P1', mineure)).rejects.toThrow('brouillon déjà envoyé');
    expect(tsElements.cancel).toHaveBeenCalledWith('P1', 'T9');
  });

  it('décision du CTO : tâche retirée ET demande remise « à valider », redécidable sans doublon', async () => {
    const demande = {
      id: 'DTS1',
      projetId: 'P1',
      carteId: 'C1',
      element: 'Bureau',
      reprise: 'mineure',
      demandeParId: 'DPLG1',
      projet: { code: 'GC-01' },
    };
    const cto = { userId: 'CTO1', role: 'CTO (transverse)', permissions: CTO_P };
    const { s, devis, tsElements, prisma } = svc({ demande });
    devis.creer.mockRejectedValue(new Error('écriture du devis impossible'));
    await expect(s.deciderDemande('S1', cto, 'P1', 'DTS1', true)).rejects.toThrow('écriture du devis impossible');
    expect(tsElements.cancel).toHaveBeenCalledWith('P1', 'T9');
    expect(prisma.demandeTs.update).toHaveBeenCalledWith({
      where: { id: 'DTS1' },
      data: { statut: 'a_valider', decideParId: null, decideLe: null },
    });
  });
});

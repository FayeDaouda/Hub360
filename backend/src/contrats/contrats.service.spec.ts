import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { EmailService } from '../email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReglagesService } from '../reglages/reglages.service';
import { ContratsService } from './contrats.service';
import { hacherJeton } from '../auth/jetons';

// Contrat (étape G) — ContratsService contre un Prisma simulé. Depuis le
// 29/10/2026, le contrat se prépare sur un dossier déjà en Onboard.
const dec = (n: number) => ({ toNumber: () => n });
const ligne = (ht: number) => ({ quantite: dec(1), prixUnitaire: dec(ht), tauxTva: dec(18) });

const SOCIETE = {
  nom: 'Grey Concrete',
  contratModele:
    'Entre {{societe}} et {{client}} pour {{montant_offre_ht}}. Signé : {{signataire_nom}}, {{signataire_fonction}}.',
  contratSignataireNom: 'Gérant Test',
  contratSignataireFonction: 'Gérant',
  contratSignataireCeoNom: 'CEO Test',
  contratSignataireCeoFonction: 'Directeur général',
  contratSeuilSurMesureHt: dec(50_000_000),
};

function monter(o: { societe?: object; offreHt?: number; contrat?: object | null; statut?: string } = {}) {
  const dossier = {
    id: 'D1',
    statut: o.statut ?? 'onboard',
    code: 'AS_ALM.26',
    programme: 'Villa',
    localisation: 'Almadies',
    client: { nom: 'Awa Sow', email: 'awa@exemple.sn' },
    societe: { ...SOCIETE, ...o.societe },
    contrat: o.contrat ?? null,
    offres: [{ id: 'O1', numero: 1, dateEnvoi: new Date('2026-09-20'), lignes: [ligne(o.offreHt ?? 3_500_000)] }],
  };
  const prisma = {
    dossierCrm: { findFirst: jest.fn().mockResolvedValue(dossier) },
    annexeContratGabarit: {
      findMany: jest.fn().mockResolvedValue([
        { libelle: 'Offre acceptée', automatique: 'offre', ordre: 0 },
        { libelle: 'Planning', automatique: null, ordre: 1 },
      ]),
    },
    contrat: {
      create: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    societe: { update: jest.fn(), findUniqueOrThrow: jest.fn().mockResolvedValue(SOCIETE) },
  };
  const notifications = { notifierDossierCrm: jest.fn().mockResolvedValue(undefined) };
  const svc = new ContratsService(
    prisma as unknown as PrismaService,
    notifications as unknown as NotificationsService,
    { envoyerContrat: jest.fn().mockResolvedValue({ envoye: false }) } as unknown as EmailService,
    { regle: jest.fn().mockResolvedValue(50_000_000) } as unknown as ReglagesService, // seuil CEO (TTC)
  );
  return { svc, prisma, notifications };
}

describe('ContratsService.preparer', () => {
  it('sous le seuil : texte généré depuis le modèle, offre jointe d’office', async () => {
    const { svc, prisma } = monter();
    await svc.preparer('S1', 'D1');
    const data = prisma.contrat.create.mock.calls[0][0].data;
    expect(data.mode).toBe('modele');
    // Intl sépare les milliers par une espace fine insécable (voulue à
    // l'impression) — comparaison indépendante du type d'espace.
    expect(data.contenu.replace(/\s/g, ' ')).toBe(
      'Entre Grey Concrete et Awa Sow pour 3 500 000 FCFA. Signé : Gérant Test, Gérant.',
    );
    expect(data.annexes.create).toEqual([
      { libelle: 'Offre acceptée', automatique: 'offre', statut: 'jointe', ordre: 0 },
      { libelle: 'Planning', automatique: null, statut: 'a_joindre', ordre: 1 },
    ]);
  });

  it('au-dessus du seuil : sur mesure, aucun texte généré (document à déposer)', async () => {
    const { svc, prisma } = monter({ offreHt: 60_000_000 });
    await svc.preparer('S1', 'D1');
    expect(prisma.contrat.create.mock.calls[0][0].data).toMatchObject({ mode: 'sur_mesure', contenu: null });
  });

  it('modèle ou signataire non renseignés → 422 qui dit quoi remplir, rien créé', async () => {
    const { svc, prisma } = monter({ societe: { contratModele: null, contratSignataireNom: null } });
    await expect(svc.preparer('S1', 'D1')).rejects.toThrow('nom du signataire (Dir. GC), modèle de contrat');
    expect(prisma.contrat.create).not.toHaveBeenCalled();
  });

  it('sur mesure : le modèle vide n’est PAS exigé (seul le signataire l’est)', async () => {
    const { svc, prisma } = monter({ offreHt: 60_000_000, societe: { contratModele: null } });
    await svc.preparer('S1', 'D1');
    expect(prisma.contrat.create).toHaveBeenCalled();
  });

  it('dossier pas encore en Onboard → 409, rien créé', async () => {
    const { svc, prisma } = monter({ statut: 'offre_envoyee' });
    await expect(svc.preparer('S1', 'D1')).rejects.toThrow('Onboard');
    expect(prisma.contrat.create).not.toHaveBeenCalled();
  });

  it('contrat déjà préparé → 409', async () => {
    const { svc } = monter({ contrat: { id: 'C1' } });
    await expect(svc.preparer('S1', 'D1')).rejects.toThrow(ConflictException);
  });
});

describe('ContratsService — envoi et signature', () => {
  const contrat = (o: object = {}) => ({
    id: 'C1',
    societeId: 'S1',
    dossierCrmId: 'D1',
    mode: 'modele',
    statut: 'brouillon',
    documentUrl: null,
    annexes: [
      { id: 'A1', libelle: 'Offre acceptée', automatique: 'offre', statut: 'jointe' },
      { id: 'A2', libelle: 'Planning', automatique: null, statut: 'a_joindre' },
    ],
    dossier: { code: 'AS_ALM.26', statut: 'onboard', client: { nom: 'Awa Sow', email: 'a@b.sn' } },
    societe: { nom: 'Grey Concrete' },
    devis: { lignes: [] },
    ...o,
  });

  it('envoi avec une annexe encore « à joindre » → 422 qui la nomme', async () => {
    const { svc, prisma } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat());
    await expect(svc.envoyer('S1', 'D1')).rejects.toThrow('Planning');
    expect(prisma.contrat.update).not.toHaveBeenCalled();
  });

  it('l’offre acceptée ne se modifie pas (annexe automatique) → 409', async () => {
    const { svc, prisma } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat());
    await expect(svc.majAnnexe('S1', 'D1', 'A1', 'non_necessaire')).rejects.toThrow(ConflictException);
  });

  it('signature en ligne : contrat marqué signé (régularisation), propriétaire prévenu', async () => {
    const { svc, prisma, notifications } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat({ statut: 'envoye' }));
    await svc.signerPublic('jeton', { mode: 'bouton', nom: 'Awa Sow' }, '10.0.0.1').catch(() => undefined);
    expect(prisma.contrat.updateMany).toHaveBeenCalledWith({
      // Liée au jeton présenté : un contrat renvoyé entre-temps (autre lien) n'est pas signé.
      where: { id: 'C1', statut: 'envoye', tokenPublicHash: hacherJeton('jeton') },
      data: expect.objectContaining({ statut: 'signe', modeSignature: 'bouton', signeParNom: 'Awa Sow' }),
    });
    expect(notifications.notifierDossierCrm).toHaveBeenCalledWith({
      societeId: 'S1',
      dossierId: 'D1',
      evenement: 'contrat_signe',
      parId: null,
    });
  });

  it('signature par un ancien lien (contrat retiré puis renvoyé entre-temps) → 409, aucune notification', async () => {
    const { svc, prisma, notifications } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat({ statut: 'envoye' }));
    prisma.contrat.updateMany.mockResolvedValue({ count: 0 }); // le hash du jeton ne correspond plus
    await expect(svc.signerPublic('ancien-jeton', { mode: 'bouton', nom: 'Awa Sow' }, null)).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.contrat.updateMany.mock.calls[0][0].where).toEqual({
      id: 'C1',
      statut: 'envoye',
      tokenPublicHash: hacherJeton('ancien-jeton'),
    });
    expect(notifications.notifierDossierCrm).not.toHaveBeenCalled();
  });

  it('signature d’un contrat non envoyé → 409, rien signé', async () => {
    const { svc, prisma, notifications } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat({ statut: 'brouillon' }));
    await expect(svc.signerPublic('jeton', { mode: 'bouton', nom: 'Awa' }, null)).rejects.toThrow(ConflictException);
    expect(prisma.contrat.updateMany).not.toHaveBeenCalled();
    expect(notifications.notifierDossierCrm).not.toHaveBeenCalled();
  });

  // Écritures conditionnées sur le statut lu (audit du 07/11/2026) : une
  // signature arrivée entre-temps gagne.
  const SCAN = { nom: 'contrat-signe.pdf', url: '/fichiers/contrat-signe.pdf' };

  it('retrait de l’envoi : conditionné sur « envoyé », le contrat redevient brouillon', async () => {
    const { svc, prisma } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat({ statut: 'envoye' }));
    jest.spyOn(svc, 'get').mockResolvedValue({} as never);
    await svc.retirerEnvoi('S1', 'D1');
    expect(prisma.contrat.updateMany).toHaveBeenCalledWith({
      where: { id: 'C1', statut: 'envoye' },
      data: { statut: 'brouillon', tokenPublicHash: null, dateEnvoi: null },
    });
  });

  it('retrait de l’envoi d’un contrat signé entre-temps → 409', async () => {
    const { svc, prisma } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat({ statut: 'envoye' }));
    prisma.contrat.updateMany.mockResolvedValue({ count: 0 });
    jest.spyOn(svc, 'get').mockResolvedValue({} as never);
    await expect(svc.retirerEnvoi('S1', 'D1')).rejects.toThrow('Ce contrat vient d’être signé — il ne se retire plus.');
  });

  it('signature papier : conditionnée sur le statut lu, propriétaire prévenu', async () => {
    const { svc, prisma, notifications } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat({ statut: 'envoye' }));
    jest.spyOn(svc, 'get').mockResolvedValue({} as never);
    await svc.signerPapier('S1', 'D1', 'U1', SCAN);
    expect(prisma.contrat.updateMany).toHaveBeenCalledWith({
      where: { id: 'C1', statut: 'envoye' },
      data: expect.objectContaining({ statut: 'signe', modeSignature: 'papier', scanNom: 'contrat-signe.pdf' }),
    });
    expect(notifications.notifierDossierCrm).toHaveBeenCalledWith(
      expect.objectContaining({ evenement: 'contrat_signe', parId: 'U1' }),
    );
  });

  it('signature papier d’un contrat qui vient de changer (signé en ligne entre-temps) → 409, aucune notification', async () => {
    const { svc, prisma, notifications } = monter();
    prisma.contrat.findFirst.mockResolvedValue(contrat({ statut: 'envoye' }));
    prisma.contrat.updateMany.mockResolvedValue({ count: 0 });
    jest.spyOn(svc, 'get').mockResolvedValue({} as never);
    await expect(svc.signerPapier('S1', 'D1', 'U1', SCAN)).rejects.toThrow(
      'Ce contrat vient de changer — rechargez la page.',
    );
    expect(notifications.notifierDossierCrm).not.toHaveBeenCalled();
  });
});

describe('ContratsService — réglages', () => {
  it('modèle avec champ inconnu → 422 (faute de frappe signalée)', async () => {
    const { svc, prisma } = monter();
    await expect(svc.majParametres('S1', { modele: 'Prix : {{montant_ofre_ht}}' })).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(prisma.societe.update).not.toHaveBeenCalled();
  });
});

describe('ContratsService · seuil de contresignature CEO (Réglages, TTC)', () => {
  it('en deçà du seuil TTC : le Dir. GC signe pour la société', async () => {
    const { svc, prisma } = monter({ offreHt: 40_000_000 }); // 47,2 M TTC
    await svc.preparer('S1', 'D1');
    expect(prisma.contrat.create.mock.calls[0][0].data).toMatchObject({
      signataireNom: 'Gérant Test',
      signataireFonction: 'Gérant',
    });
  });
  it('au-delà du seuil TTC (même si le HT est en deçà) : le CEO', async () => {
    const { svc, prisma } = monter({ offreHt: 45_000_000 }); // 53,1 M TTC
    await svc.preparer('S1', 'D1');
    expect(prisma.contrat.create.mock.calls[0][0].data).toMatchObject({
      signataireNom: 'CEO Test',
      signataireFonction: 'Directeur général',
    });
  });
  it('au-delà du seuil sans CEO renseigné : préparation refusée, réglage nommé', async () => {
    const { svc } = monter({ offreHt: 45_000_000, societe: { contratSignataireCeoNom: null } });
    await expect(svc.preparer('S1', 'D1')).rejects.toThrow('nom du signataire au-delà du seuil (CEO)');
  });
  it('préparation : signataire prévu exposé avec le montant TTC et le seuil', async () => {
    const { svc } = monter({ offreHt: 45_000_000 });
    const r = await svc.get('S1', 'D1');
    expect(r.preparation.signataire).toEqual({
      qui: 'ceo',
      seuilTtc: 50_000_000,
      nom: 'CEO Test',
      fonction: 'Directeur général',
    });
    expect(r.preparation.offreAcceptee?.montantTtc).toBe(53_100_000);
  });
});

// Fiche du contrat d'un dossier (diagnostic du 10/12/2026) : jamais le
// document sur mesure, le scan ni les pièces des annexes (data URI de
// plusieurs Mo), servis à part par leurs routes.
describe('ContratsService.get · le contrat sans ses fichiers', () => {
  const CONTRAT = {
    id: 'C1',
    mode: 'sur_mesure',
    statut: 'signe',
    contenu: null,
    montantOffreHt: dec(3_500_000),
    signataireNom: 'Gérant Test',
    signataireFonction: 'Gérant',
    documentNom: 'contrat.pdf',
    documentUrl: 'data:application/pdf;base64,DOC',
    dateEnvoi: new Date('2026-10-01'),
    signeLe: new Date('2026-10-03'),
    modeSignature: 'papier',
    signeParNom: null,
    signatureTrace: null,
    scanNom: 'scan.pdf',
    scanUrl: 'data:application/pdf;base64,SCAN',
    annexes: [
      {
        id: 'A1',
        libelle: 'Planning',
        automatique: null,
        statut: 'jointe',
        fichierNom: 'planning.pdf',
        fichierUrl: 'data:application/pdf;base64,ANNEXE',
      },
    ],
  };
  const selectionContrat = (findFirst: jest.Mock) =>
    findFirst.mock.calls[0][0].include.contrat as { select: Record<string, unknown> & { annexes: { select: object } } };

  it('la sélection du contrat n’inclut ni documentUrl, ni scanUrl', async () => {
    const { svc, prisma } = monter({ contrat: CONTRAT });
    await svc.get('S1', 'D1');
    const { select } = selectionContrat(prisma.dossierCrm.findFirst);
    expect(select).not.toHaveProperty('documentUrl');
    expect(select).not.toHaveProperty('scanUrl');
    // Lecture par sélection explicite, pas l'objet complet.
    expect(selectionContrat(prisma.dossierCrm.findFirst)).not.toHaveProperty('include');
    // Ce que l'écran affiche reste lu.
    expect(select).toMatchObject({ documentNom: true, scanNom: true, signatureTrace: true });
  });

  it('les annexes sont lues sans leur fichier (fichierUrl), dans l’ordre', async () => {
    const { svc, prisma } = monter({ contrat: CONTRAT });
    await svc.get('S1', 'D1');
    const { annexes } = selectionContrat(prisma.dossierCrm.findFirst).select;
    expect(annexes).toEqual({
      orderBy: { ordre: 'asc' },
      select: { id: true, libelle: true, automatique: true, statut: true, fichierNom: true },
    });
    expect(annexes.select).not.toHaveProperty('fichierUrl');
  });

  it('la fiche renvoyée garde les noms des fichiers et n’expose aucune URL', async () => {
    const { svc } = monter({ contrat: CONTRAT });
    const r = await svc.get('S1', 'D1');
    expect(r.contrat).toMatchObject({
      document: { nom: 'contrat.pdf' },
      scan: { nom: 'scan.pdf' },
      annexes: [{ id: 'A1', libelle: 'Planning', statut: 'jointe', fichierNom: 'planning.pdf' }],
    });
    expect(JSON.stringify(r)).not.toMatch(/data:application/);
    expect(r.contrat).not.toHaveProperty('documentUrl');
    expect(r.contrat).not.toHaveProperty('scanUrl');
    expect(r.contrat!.annexes[0]).not.toHaveProperty('fichierUrl');
  });

  it('contrat pas encore préparé : null, la préparation reste décrite', async () => {
    const { svc } = monter({ contrat: null });
    const r = await svc.get('S1', 'D1');
    expect(r.contrat).toBeNull();
    expect(r.preparation.offreAcceptee).toMatchObject({ id: 'O1', montantHt: 3_500_000 });
  });

  it('dossier d’une autre société ou inexistant → 404', async () => {
    const { svc, prisma } = monter();
    prisma.dossierCrm.findFirst.mockResolvedValue(null);
    await expect(svc.get('S1', 'DX')).rejects.toThrow('Dossier introuvable');
  });
});

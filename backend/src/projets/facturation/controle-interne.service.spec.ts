import { Prisma } from '@prisma/client';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ReglagesService } from '../../reglages/reglages.service';
import { ControleInterneService } from './controle-interne.service';
import { FacturationService } from './facturation.service';

const dec = (n: number) => new Prisma.Decimal(n);
const CFO = { userId: 'U-CFO', role: 'CFO' };
const CEO = { userId: 'U-CEO', role: 'CEO (transverse)', permissions: { 'finances.contresignature': 'V' } };

function svc(
  o: {
    montantHt?: number;
    enAttente?: number;
    demande?: Record<string, unknown>;
    clotures?: { mois: string; action: string }[];
    facture?: Record<string, unknown>;
  } = {},
) {
  const prisma = {
    facture: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'F1',
        numero: 3,
        emiseLe: new Date('2026-09-10'),
        estAvoir: false,
        statut: 'emise',
        montantHt: dec(o.montantHt ?? 500_000),
        tauxTva: dec(18),
        projet: { code: 'TC_ALM.26' },
        dossierCrm: { code: 'TC_ALM.26' },
        ...o.facture,
      }),
    },
    delegationCeo: { findFirst: jest.fn().mockResolvedValue(null) }, // aucune délégation du CEO en cours
    demandeAvoir: {
      count: jest.fn().mockResolvedValue(o.enAttente ?? 0),
      create: jest.fn(({ data }) => Promise.resolve({ id: 'D1', ...data })),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue({
        id: 'D1',
        factureId: 'F1',
        statut: 'a_valider',
        demandeParId: CFO.userId,
        facture: { id: 'F1', numero: 3, emiseLe: new Date('2026-09-10'), estAvoir: false, projetId: 'P1' },
        ...o.demande,
      }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    journalCloture: { findMany: jest.fn().mockResolvedValue(o.clotures ?? []), create: jest.fn() },
    utilisateur: { findMany: jest.fn().mockResolvedValue([]) },
  } as unknown as PrismaService;
  const reglages = { regle: jest.fn().mockResolvedValue(1_000_000) } as unknown as ReglagesService;
  const notifications = { envoyer: jest.fn(), titulairesRole: jest.fn().mockResolvedValue(['U-CEO']) };
  // Client de la transaction de l'avoir : la décision s'y écrit, pas sur le client global.
  // Ordre des écritures dans la transaction, pour vérifier « demande, puis avoir ».
  const ordre: string[] = [];
  const tx = {
    demandeAvoir: {
      create: jest.fn(async () => (ordre.push('demande'), { id: 'D-NEW' })),
      updateMany: jest.fn(async () => (ordre.push('decision'), { count: 1 })),
      update: jest.fn(async () => void ordre.push('rattachement')),
    },
  };
  type Options = {
    projetId?: string;
    avant?: (t: typeof tx) => Promise<void>;
    apres?: (t: typeof tx, avoirId: string) => Promise<void>;
  };
  // Comme FacturationService.emettreAvoir : `avant`, l'avoir, puis `apres`.
  const emettreAvoir = jest.fn(async (_s: string, _f: string, _u: string, opts: Options = {}) => {
    if (opts.avant) await opts.avant(tx);
    ordre.push('avoir');
    if (opts.apres) await opts.apres(tx, 'AV1');
    return 'AV1';
  });
  const facturation = { emettreAvoir } as unknown as FacturationService;
  const s = new ControleInterneService(prisma, reglages, notifications as unknown as NotificationsService, facturation);
  // Clôtures : la liste des mois n'est pas sous test ici.
  jest.spyOn(s, 'clotures').mockResolvedValue([]);
  return { s, prisma, notifications, facturation, emettreAvoir, tx, ordre };
}

const DEMANDE = { motif: 'erreur_facturation' as const, commentaire: 'Mauvais taux de TVA appliqué' };

describe('ControleInterneService · avoirs (revue CFO 20/10/2026)', () => {
  it('sous le seuil : avoir émis aussitôt, motif gardé, CEO prévenu', async () => {
    const { s, prisma, notifications, emettreAvoir, tx } = svc({ montantHt: 500_000 }); // 590 000 TTC
    expect(await s.demanderAvoir('S1', 'P1', 'F1', DEMANDE, CFO)).toEqual({ emis: true, seuil: 1_000_000 });
    expect(emettreAvoir).toHaveBeenCalledWith('S1', 'F1', CFO.userId, {
      projetId: 'P1',
      avant: expect.any(Function),
      apres: expect.any(Function),
    });
    // La demande validée est écrite dans la transaction de l'avoir, avant lui.
    expect(tx.demandeAvoir.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        statut: 'valide',
        motif: 'erreur_facturation',
        factureId: 'F1',
        demandeParId: CFO.userId,
      }),
      select: { id: true },
    });
    // Puis l'avoir y est rattaché.
    expect(tx.demandeAvoir.update).toHaveBeenCalledWith({ where: { id: 'D-NEW' }, data: { avoirId: 'AV1' } });
    expect(prisma.demandeAvoir.create).not.toHaveBeenCalled();
    expect(prisma.demandeAvoir.update).not.toHaveBeenCalled();
    expect(notifications.envoyer).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'avoir_emis', destinataireIds: ['U-CEO'] }),
    );
  });

  it('sous le seuil : la demande précède l’avoir (ordre du journal), demandée et décidée au même instant', async () => {
    const { s, tx, ordre } = svc();
    await s.demanderAvoir('S1', 'P1', 'F1', DEMANDE, CFO);
    expect(ordre).toEqual(['demande', 'avoir', 'rattachement']);
    const { data } = (
      tx.demandeAvoir.create.mock.calls[0] as unknown as [{ data: { demandeLe: Date; decideLe: Date } }]
    )[0];
    expect(data.demandeLe).toBeInstanceOf(Date);
    expect(data.decideLe).toBe(data.demandeLe);
  });

  it('sous le seuil : si l’avoir échoue, aucune demande validée ne reste et le CEO n’est pas prévenu', async () => {
    const { s, prisma, notifications, emettreAvoir, tx } = svc();
    emettreAvoir.mockRejectedValueOnce(new Error('Facture déjà annulée.'));
    await expect(s.demanderAvoir('S1', 'P1', 'F1', DEMANDE, CFO)).rejects.toThrow('Facture déjà annulée.');
    expect(tx.demandeAvoir.create).not.toHaveBeenCalled();
    expect(prisma.demandeAvoir.create).not.toHaveBeenCalled();
    expect(notifications.envoyer).not.toHaveBeenCalled();
  });

  it('facture sans projet (projetId null) : cherchée par son id, avoir émis sans restriction de projet', async () => {
    const { s, prisma, notifications, emettreAvoir, tx } = svc({
      facture: { projet: null, dossierCrm: { code: 'D_ALM.26' } },
    });
    expect((await s.demanderAvoir('S1', null, 'F1', DEMANDE, CFO)).emis).toBe(true);
    expect((prisma.facture.findFirst as jest.Mock).mock.calls[0][0].where).toEqual({ id: 'F1', societeId: 'S1' });
    const options = emettreAvoir.mock.calls[0][3];
    expect(options).not.toHaveProperty('projetId');
    expect(tx.demandeAvoir.update).toHaveBeenCalledWith({ where: { id: 'D-NEW' }, data: { avoirId: 'AV1' } });
    // Le libellé reprend le code du dossier CRM à défaut de projet.
    expect(notifications.envoyer).toHaveBeenCalledWith(
      expect.objectContaining({ titre: expect.stringContaining('(D_ALM.26)') }),
    );
  });

  it('au-delà du seuil : en attente du CEO, facture intacte', async () => {
    const { s, prisma, notifications, emettreAvoir } = svc({ montantHt: 2_000_000 });
    expect((await s.demanderAvoir('S1', 'P1', 'F1', DEMANDE, CFO)).emis).toBe(false);
    expect(prisma.demandeAvoir.create).toHaveBeenCalledWith({
      data: expect.not.objectContaining({ statut: 'valide' }),
    });
    expect(emettreAvoir).not.toHaveBeenCalled();
    expect(notifications.envoyer).toHaveBeenCalledWith(expect.objectContaining({ type: 'avoir_a_valider' }));
    await expect(svc({ enAttente: 1 }).s.demanderAvoir('S1', 'P1', 'F1', DEMANDE, CFO)).rejects.toThrow(/attend déjà/);
    await expect(svc().s.demanderAvoir('S1', 'P1', 'F1', { ...DEMANDE, commentaire: 'x' }, CFO)).rejects.toThrow(
      /Précisez/,
    );
  });

  it('décision : la contresignature (le CEO au départ), jamais sur sa propre demande ; refus motivé', async () => {
    const { s, emettreAvoir } = svc();
    await s.deciderAvoir('S1', 'D1', CEO, true);
    expect(emettreAvoir).toHaveBeenCalledWith('S1', 'F1', CEO.userId, {
      avant: expect.any(Function),
      apres: expect.any(Function),
    });
    await expect(svc().s.deciderAvoir('S1', 'D1', CFO, true)).rejects.toThrow(/CEO/);
    await expect(svc({ demande: { demandeParId: CEO.userId } }).s.deciderAvoir('S1', 'D1', CEO, true)).rejects.toThrow(
      /propre demande/,
    );
    await expect(svc().s.deciderAvoir('S1', 'D1', CEO, false)).rejects.toThrow(/motif du refus/);
  });

  it('validation : décision écrite dans la transaction avant l’avoir, avoir rattaché après', async () => {
    const { s, prisma, tx, ordre } = svc();
    await s.deciderAvoir('S1', 'D1', CEO, true);
    expect(tx.demandeAvoir.updateMany).toHaveBeenCalledWith({
      where: { id: 'D1', statut: 'a_valider' },
      data: expect.objectContaining({ statut: 'valide', decideParId: CEO.userId, motifRefus: '' }),
    });
    expect(tx.demandeAvoir.update).toHaveBeenCalledWith({ where: { id: 'D1' }, data: { avoirId: 'AV1' } });
    expect(ordre).toEqual(['decision', 'avoir', 'rattachement']);
    expect(prisma.demandeAvoir.updateMany).not.toHaveBeenCalled();
  });

  it('validation d’une demande sur une facture sans projet : l’avoir est bien émis', async () => {
    const { s, emettreAvoir, tx } = svc({
      demande: { facture: { id: 'F1', numero: 3, emiseLe: new Date('2026-09-10'), estAvoir: false, projetId: null } },
    });
    await s.deciderAvoir('S1', 'D1', CEO, true);
    expect(emettreAvoir).toHaveBeenCalledTimes(1);
    expect(tx.demandeAvoir.updateMany).toHaveBeenCalled();
  });

  it('validation concurrente (demande décidée entre-temps dans la transaction) → 409 avant tout avoir', async () => {
    const { s, tx, notifications, ordre } = svc();
    tx.demandeAvoir.updateMany.mockResolvedValue({ count: 0 });
    await expect(s.deciderAvoir('S1', 'D1', CEO, true)).rejects.toThrow('Cette demande a déjà été décidée.');
    // Levée dans `avant` : l'avoir n'est ni créé ni rattaché.
    expect(ordre).not.toContain('avoir');
    expect(tx.demandeAvoir.update).not.toHaveBeenCalled();
    expect(notifications.envoyer).not.toHaveBeenCalled();
  });

  it('refus : décision écrite hors avoir, motif gardé, aucun avoir émis', async () => {
    const { s, prisma, emettreAvoir, notifications } = svc();
    await s.deciderAvoir('S1', 'D1', CEO, false, '  Remise non justifiée ');
    expect(emettreAvoir).not.toHaveBeenCalled();
    expect(prisma.demandeAvoir.updateMany).toHaveBeenCalledWith({
      where: { id: 'D1', statut: 'a_valider' },
      data: expect.objectContaining({ statut: 'refuse', decideParId: CEO.userId, motifRefus: 'Remise non justifiée' }),
    });
    expect(notifications.envoyer).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'avoir_decide', destinataireIds: [CFO.userId] }),
    );
  });

  it('refus concurrent (décidée entre-temps) → 409', async () => {
    const { s, prisma } = svc();
    (prisma.demandeAvoir.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    await expect(s.deciderAvoir('S1', 'D1', CEO, false, 'Remise non justifiée')).rejects.toThrow(
      'Cette demande a déjà été décidée.',
    );
  });

  it('demande déjà décidée → 409, ni avoir ni écriture', async () => {
    const { s, prisma, emettreAvoir } = svc({ demande: { statut: 'valide' } });
    await expect(s.deciderAvoir('S1', 'D1', CEO, true)).rejects.toThrow('Cette demande a déjà été décidée.');
    expect(emettreAvoir).not.toHaveBeenCalled();
    expect(prisma.demandeAvoir.updateMany).not.toHaveBeenCalled();
  });
});

describe('ControleInterneService · clôture mensuelle', () => {
  it('seul un mois terminé se clôture, une fois', async () => {
    const courant = new Date().toISOString().slice(0, 7);
    await expect(svc().s.cloturer('S1', courant, CFO)).rejects.toThrow(/terminé/);
    await expect(
      svc({ clotures: [{ mois: '2026-09', action: 'cloture' }] }).s.cloturer('S1', '2026-09', CFO),
    ).rejects.toThrow(/déjà/);
    const { s, prisma } = svc();
    await s.cloturer('S1', '2026-09', CFO);
    expect(prisma.journalCloture.create).toHaveBeenCalledWith({
      data: { societeId: 'S1', mois: '2026-09', action: 'cloture', parId: CFO.userId },
    });
  });

  // Qui rouvre : la Suppression de « Clôture du mois », vérifiée par la route.
  it('réouverture : avec un motif ; le CFO est prévenu', async () => {
    const clos = { clotures: [{ mois: '2026-09', action: 'cloture' }] };
    await expect(svc(clos).s.rouvrir('S1', '2026-09', CEO, 'x')).rejects.toThrow(/motif/);
    const { s, prisma, notifications } = svc(clos);
    await s.rouvrir('S1', '2026-09', CEO, 'Paiement du 30/09 mal daté');
    expect(prisma.journalCloture.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'reouverture', motif: 'Paiement du 30/09 mal daté' }),
    });
    expect(notifications.envoyer).toHaveBeenCalledWith(expect.objectContaining({ type: 'cloture_a_faire' }));
  });
});

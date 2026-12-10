import { joursOuvrables, moisComplets, soldeConges, veille } from './regles-conges';

describe('règles de congés (hypothèses de travail)', () => {
  it('semaine complète = 6 jours ouvrables (samedi compté, dimanche exclu)', () => {
    expect(joursOuvrables('2026-09-21', '2026-09-27')).toBe(6); // lundi → dimanche
  });
  it('un dimanche seul = 0', () => expect(joursOuvrables('2026-09-27', '2026-09-27')).toBe(0));
  it('veille franchit le mois', () => expect(veille('2026-10-01')).toBe('2026-09-30'));
  it('mois complets', () => {
    expect(moisComplets('2026-01-15', '2026-09-14')).toBe(7);
    expect(moisComplets('2026-01-15', '2026-09-15')).toBe(8);
    expect(moisComplets(null, '2026-09-15')).toBe(0);
  });
  it('solde : 2 j/mois, congés payés validés et en attente déduits, maladie non', () => {
    const s = soldeConges(
      '2026-01-01',
      [
        { type: 'conge_paye', statut: 'validee', jours: 5, dateDebut: '2026-03-02' },
        { type: 'conge_paye', statut: 'attente_n1', jours: 2, dateDebut: '2026-10-05' },
        { type: 'conge_paye', statut: 'refusee', jours: 9, dateDebut: '2026-04-01' },
        { type: 'maladie', statut: 'validee', jours: 3, dateDebut: '2026-05-04' },
      ],
      '2026-09-01',
    );
    expect(s).toEqual({ annee: 2026, report: 0, plafondReport: 0, acquis: 16, pris: 5, enAttente: 2, disponible: 9 });
  });

  it('année civile (maquette : « Acquis 2026 ») : entrée en 2023, au 30/09 → 16 j, report 0', () => {
    const s = soldeConges(
      '2023-02-01',
      [{ type: 'conge_paye', statut: 'validee', jours: 10, dateDebut: '2025-08-04' }],
      '2026-09-30',
    );
    expect(s).toEqual({ annee: 2026, report: 0, plafondReport: 0, acquis: 16, pris: 0, enAttente: 0, disponible: 16 });
  });

  it('entrée en cours d’année : acquis depuis l’entrée', () => {
    expect(soldeConges('2026-06-15', [], '2026-09-30').acquis).toBe(6);
  });
});

describe('joursOuvrables · jours fériés', () => {
  it('un férié n’est pas décompté du congé', () => {
    const { joursOuvrables } = jest.requireActual('./regles-conges');
    expect(joursOuvrables('2026-12-21', '2026-12-26')).toBe(6);
    expect(joursOuvrables('2026-12-21', '2026-12-26', new Set(['2026-12-25']))).toBe(5);
  });

  // Report plafonné (user, 19/10/2026), compté depuis 2026.
  it('report : restant de l’année passée, plafonné', () => {
    const pris = [{ type: 'conge_paye', statut: 'validee', jours: 10, dateDebut: '2026-08-03' }];
    // 2026 : 24 acquis − 10 pris = 14 restants → plafond 5.
    expect(soldeConges('2020-01-01', pris, '2027-03-15', 5)).toMatchObject({ report: 5, acquis: 4, disponible: 9 });
    expect(soldeConges('2020-01-01', pris, '2027-03-15', 30).report).toBe(14);
    // Sans plafond (0) : pas de report ; et rien avant 2026.
    expect(soldeConges('2020-01-01', pris, '2027-03-15').report).toBe(0);
    expect(soldeConges('2020-01-01', [], '2026-03-15', 30).report).toBe(0);
  });
});

// --- Congés réglables (10/12/2026) ------------------------------------------------
import {
  congePosable,
  joursDecomptes,
  legendeAcquisition,
  messagePose,
  moisAccompli,
  posable,
  reglesConges,
  reglesFixes,
  tauxDeLAnnee,
  valeurAu,
} from './regles-conges';

// Calcul d'avant le 10/12/2026, recopié tel quel : la référence de la
// non-régression (2 j/mois fixes, bilan qui repart chaque 1er janvier).
function ancienSolde(
  dateEntree: string | null,
  conges: { type: string; statut: string; jours: number; dateDebut: string }[],
  aujourdhui: string,
  plafondReport = 0,
) {
  const bilan = (annee: number, jusqua: string) => {
    const debutAnnee = `${annee}-01-01`;
    const depuis = dateEntree && dateEntree > debutAnnee ? dateEntree : debutAnnee;
    const acquis = dateEntree ? moisComplets(depuis, jusqua) * 2 : 0;
    const cp = conges.filter((c) => c.type === 'conge_paye' && c.dateDebut.startsWith(String(annee)));
    const pris = cp.filter((c) => c.statut === 'validee').reduce((t, c) => t + c.jours, 0);
    return { acquis, pris, cp };
  };
  const annee = Number(aujourdhui.slice(0, 4));
  let report = 0;
  for (let a = 2026; a < annee; a++) {
    const b = bilan(a, `${a + 1}-01-01`);
    report = Math.min(plafondReport, Math.max(0, report + b.acquis - b.pris));
  }
  const { acquis, pris, cp } = bilan(annee, aujourdhui);
  const enAttente = cp
    .filter((c) => ['attente_n1', 'autres_dates', 'accord_n1'].includes(c.statut))
    .reduce((t, c) => t + c.jours, 0);
  return { annee, report, plafondReport, acquis, pris, enAttente, disponible: report + acquis - pris - enAttente };
}

// Générateur pseudo-aléatoire reproductible (mêmes cas à chaque lancement).
function aleatoire(graine: number) {
  let x = graine;
  return (n: number) => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x % n;
  };
}
const jourIso = (t: number) => new Date(t).toISOString().slice(0, 10);

describe('congés réglables · non-régression avec les valeurs de départ', () => {
  const tirer = aleatoire(20261210);
  const debut2020 = Date.UTC(2020, 0, 1);
  const cas = Array.from({ length: 4000 }, () => {
    const entree = jourIso(debut2020 + tirer(365 * 7) * 86_400_000); // 2020 → 2026
    const t = jourIso(Date.UTC(2026, 0, 1) + tirer(365) * 86_400_000); // une date de 2026
    const conges = Array.from({ length: tirer(4) }, () => ({
      type: tirer(3) ? 'conge_paye' : 'maladie',
      statut: ['validee', 'attente_n1', 'refusee', 'accord_n1'][tirer(4)],
      jours: 1 + tirer(10),
      dateDebut: jourIso(Date.UTC(2026, 0, 1) + tirer(365) * 86_400_000),
    }));
    return { entree, t, conges };
  });

  it('toute date de 2026 : solde identique à l’ancien calcul, entrée de 2020 à 2026', () => {
    for (const c of cas) {
      expect([c, soldeConges(c.entree, c.conges, c.t, reglesFixes())]).toEqual([
        c,
        ancienSolde(c.entree, c.conges, c.t),
      ]);
    }
  });

  it('entrée un 1er du mois : identique aussi les années suivantes (report compris)', () => {
    const t2 = aleatoire(7);
    for (let i = 0; i < 1500; i++) {
      const entree = `${2020 + t2(7)}-${String(1 + t2(12)).padStart(2, '0')}-01`;
      const t = jourIso(Date.UTC(2026, 0, 1) + t2(365 * 3) * 86_400_000);
      const plafond = t2(30);
      const conges = [{ type: 'conge_paye', statut: 'validee', jours: 1 + t2(20), dateDebut: `2026-0${1 + t2(9)}-10` }];
      expect([entree, t, soldeConges(entree, conges, t, plafond)]).toEqual([
        entree,
        t,
        ancienSolde(entree, conges, t, plafond),
      ]);
    }
  });

  it('jours comptés : identiques à l’ancien décompte (lundi → samedi, fériés exclus)', () => {
    const feries = new Set(['2026-04-06', '2026-12-25']);
    for (let i = 0; i < 500; i++) {
      const d = Date.UTC(2026, 0, 1) + tirer(360) * 86_400_000;
      const [debut, fin] = [jourIso(d), jourIso(d + tirer(30) * 86_400_000)];
      expect(joursDecomptes(debut, fin, feries, reglesFixes())).toBe(joursOuvrables(debut, fin, feries));
    }
  });
});

describe('congés réglables · moisAccompli (convention de moisComplets)', () => {
  it('premier jour où k mois sont accomplis', () => {
    expect(moisAccompli('2026-01-01', 1)).toBe('2026-02-01');
    expect(moisAccompli('2026-06-15', 1)).toBe('2026-07-15');
    expect(moisAccompli('2026-01-31', 1)).toBe('2026-03-01'); // février trop court
    expect(moisAccompli('2026-03-15', 12)).toBe('2027-03-15');
  });
  it('cohérent avec moisComplets, entrées du 1er au 31', () => {
    for (let j = 1; j <= 31; j++) {
      const ancre = `2026-01-${String(j).padStart(2, '0')}`;
      for (let k = 1; k <= 14; k++) {
        const jour = moisAccompli(ancre, k);
        expect(moisComplets(ancre, jour)).toBeGreaterThanOrEqual(k);
        expect(moisComplets(ancre, veille(jour))).toBeLessThan(k);
      }
    }
  });
});

describe('congés réglables · critères du cadrage', () => {
  it('décompte continu : entrée le 15/06/2026, aucun jour perdu au changement d’année', () => {
    expect(soldeConges('2026-06-15', [], '2027-01-01', 0).acquis).toBe(0);
    expect(soldeConges('2026-06-15', [], '2026-12-31', 0).acquis).toBe(12); // 15/06 → 14/12
    // Le mois du 15/12/2026 au 14/01/2027 compte pour 2027.
    expect(soldeConges('2026-06-15', [], '2027-01-15', 0).acquis).toBe(2);
    // Douze mois de 2027 (dernier jour en 2027) : 24 j, report 2026 = 12 (plafond 24).
    expect(soldeConges('2026-06-15', [], '2027-12-31', 24)).toMatchObject({ report: 12, acquis: 24 });
  });

  it('taux qui change en cours d’année (2 puis 2,5 au 01/07/2027) : 19,5 j au 15/10/2027', () => {
    const regles = reglesConges([
      { cle: 'jours_acquis_par_mois', effetLe: '2027-07-01', valeur: 2.5 },
      { cle: 'plafond_report_conges', effetLe: '2027-01-01', valeur: 24 },
    ]);
    const pris = [{ type: 'conge_paye', statut: 'validee', jours: 10, dateDebut: '2026-03-02' }];
    const s = soldeConges('2020-01-01', pris, '2027-10-15', regles);
    // juillet → septembre à 2,5 (dernier jour en vigueur) ; octobre pas encore accompli.
    expect(s).toMatchObject({ report: 14, acquis: 19.5, disponible: 33.5, plafondReport: 24 });
    expect(tauxDeLAnnee(regles, 2027)).toEqual([
      { valeur: 2, depuis: null },
      { valeur: 2.5, depuis: '2027-07-01' },
    ]);
    expect(legendeAcquisition(regles, '2027-10-15')).toBe(
      '2 puis 2,5 j ouvrables par mois de service (depuis le 01/07/2027)',
    );
  });

  it('centièmes sans arrondi : 12 × 2,08 = 24,96', () => {
    expect(soldeConges('2020-01-01', [], '2027-01-01', reglesFixes({ taux: 2.08 })).acquis).toBe(0);
    expect(soldeConges('2020-01-01', [], '2026-12-31', reglesFixes({ taux: 2.08 })).acquis).toBe(22.88);
    expect(soldeConges('2020-01-01', [], '2027-01-01', reglesFixes({ taux: 2.08, plafond: 60 })).report).toBe(24.96);
  });

  it('plafond : 24 au 01/01/2027 → report 14 ; une baisse au 01/01/2028 ne touche pas le report 2027', () => {
    const regles = reglesConges([
      { cle: 'plafond_report_conges', effetLe: '2027-01-01', valeur: 24 },
      { cle: 'plafond_report_conges', effetLe: '2028-01-01', valeur: 10 },
    ]);
    const pris = [{ type: 'conge_paye', statut: 'validee', jours: 10, dateDebut: '2026-08-03' }];
    expect(soldeConges('2020-01-01', pris, '2027-06-01', regles)).toMatchObject({ report: 14, plafondReport: 24 });
    expect(soldeConges('2020-01-01', pris, '2028-02-01', regles)).toMatchObject({ report: 10, plafondReport: 10 });
  });

  it('jours comptés jour par jour : passage aux jours ouvrés au 01/03/2027 → 11 j', () => {
    const regles = reglesConges([{ cle: 'decompte_conges', effetLe: '2027-03-01', valeur: 'ouvres' }]);
    expect(joursDecomptes('2027-02-22', '2027-03-06', new Set(), regles)).toBe(11);
    expect(valeurAu(regles.decompte, '2027-02-28')).toBe('ouvrables');
  });

  it('valeur en vigueur : la plus récente ≤ date, « depuis l’origine » sinon, défaut sans version', () => {
    const h = {
      defaut: 2,
      versions: [
        { effetLe: '2027-07-01', valeur: 3 },
        { effetLe: null, valeur: 1 },
      ],
    };
    expect(valeurAu(h, '2027-06-30')).toBe(1);
    expect(valeurAu(h, '2027-07-01')).toBe(3);
    expect(valeurAu({ defaut: 2, versions: [] }, '2027-07-01')).toBe(2);
  });
});

describe('congés réglables · délai de pose', () => {
  const apresEssai = reglesFixes({ delaiPose: 'apres_essai' });
  it('par défaut : après la période d’essai', () => {
    expect(posable(reglesConges(), { dateEntree: '2027-01-01', finEssai: '2027-03-31' }, '2027-02-10')).toEqual({
      aPartirDu: '2027-04-01',
      raison: 'essai',
    });
  });
  it('fin d’essai le 31/03/2027 : un congé qui commence le 31/03 est refusé, le 01/04 accepté', () => {
    const p = posable(apresEssai, { dateEntree: '2027-01-01', finEssai: '2027-03-31' }, '2027-02-10');
    expect(congePosable(p, '2027-03-31')).toBe(false);
    expect(congePosable(p, '2027-04-01')).toBe(true);
    expect(messagePose(p, '2027-03-31')).toContain(
      "à partir du 01/04/2027 (fin de votre période d'essai le 31/03/2027)",
    );
  });
  it('sans fin d’essai : considéré sans période d’essai', () => {
    const p = posable(apresEssai, { dateEntree: '2027-01-01', finEssai: null }, '2027-02-10');
    expect(p).toEqual({ aPartirDu: null, raison: null });
    expect(congePosable(p, '2027-02-11')).toBe(true);
  });
  it('après 12 mois : entrée le 15/03/2026 → refus le 14/03/2027, accepté le 15/03/2027', () => {
    const p = posable(
      reglesFixes({ delaiPose: 'apres_12_mois' }),
      { dateEntree: '2026-03-15', finEssai: null },
      '2026-06-01',
    );
    expect(congePosable(p, '2027-03-14')).toBe(false);
    expect(congePosable(p, '2027-03-15')).toBe(true);
  });
  it('dès l’entrée : aucune restriction', () => {
    const p = posable(
      reglesFixes({ delaiPose: 'des_entree' }),
      { dateEntree: '2027-01-01', finEssai: '2027-03-31' },
      '2027-02-10',
    );
    expect(congePosable(p, '2027-01-02')).toBe(true);
  });
  it('sans date d’entrée : aucun congé payé posable, quel que soit le mode', () => {
    for (const delaiPose of ['des_entree', 'apres_essai', 'apres_12_mois'] as const) {
      const p = posable(reglesFixes({ delaiPose }), { dateEntree: null, finEssai: null }, '2027-02-10');
      expect(congePosable(p, '2030-01-01')).toBe(false);
      expect(messagePose(p, null)).toContain("date d'entrée n'est pas renseignée");
    }
  });
  it('règle en vigueur le jour de la demande', () => {
    const regles = reglesConges([{ cle: 'delai_pose_conges', effetLe: '2027-06-01', valeur: 'des_entree' }]);
    const dossier = { dateEntree: '2027-01-01', finEssai: '2027-12-31' };
    expect(posable(regles, dossier, '2027-05-31').raison).toBe('essai');
    expect(posable(regles, dossier, '2027-06-01').raison).toBeNull();
  });
});

describe('congés réglables · corrections des revues (10/12/2026)', () => {
  const { prochainTaux, messagePoseAutresDates, messageAucunJour } = jest.requireActual('./regles-conges');
  const regles = reglesConges([{ cle: 'jours_acquis_par_mois', effetLe: '2027-07-01', valeur: 2.5 }]);

  it('légende : un changement programmé plus tard n’est pas annoncé comme appliqué', () => {
    expect(legendeAcquisition(regles, '2027-03-10')).toBe('2 j ouvrables par mois de service');
    expect(prochainTaux(regles, '2027-03-10')).toBe('passera à 2,5 j par mois le 01/07/2027');
    expect(legendeAcquisition(regles, '2027-07-01')).toBe(
      '2 puis 2,5 j ouvrables par mois de service (depuis le 01/07/2027)',
    );
    expect(prochainTaux(regles, '2027-07-01')).toBeNull();
  });

  it('messages : la demande peut être faite à l’avance ; dates du N+1 trop tôt', () => {
    const p = { aPartirDu: '2027-04-01', raison: 'essai' as const };
    expect(messagePose(p, '2027-03-31')).toContain(
      'Vous pouvez déjà en faire la demande pour des dates à partir de celle-ci.',
    );
    expect(messagePoseAutresDates(p, '2027-03-31')).toContain(
      'Les dates proposées commencent avant le 01/04/2027 : vous ne pouvez pas les accepter.',
    );
  });

  it('aucun jour décompté : la raison selon le mode', () => {
    expect(messageAucunJour('ouvrables')).toContain('ni dimanche, ni jour férié');
    expect(messageAucunJour('ouvres')).toContain('ni samedi, ni dimanche, ni jour férié');
  });
});

import { cleDepuisLibelle, ErreurListe, normaliserLibelle, planifierListe, type ValeurExistante } from './listes-crm';

// Édition d'une liste du dossier CRM (lot 1b) : contrôle de la saisie et
// lignes du journal des réglages, sans base.

const GC: ValeurExistante[] = [
  { cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false },
  { cle: 'moyen', libelle: 'Moyen', ordre: 2, archivee: false },
  { cle: 'grand', libelle: 'Grand', ordre: 3, archivee: false },
];
const telles = (vs: ValeurExistante[]) => vs.map(({ cle, libelle, archivee }) => ({ cle, libelle, archivee }));

describe('cleDepuisLibelle / normaliserLibelle', () => {
  it('minuscules sans accents, « _ » entre les mots', () => {
    expect(cleDepuisLibelle('Très grand standing', new Set())).toBe('tres_grand_standing');
    expect(cleDepuisLibelle('  Haut-de-gamme ! ', new Set())).toBe('haut_de_gamme');
  });

  it('clé déjà prise : suffixe _2, _3…', () => {
    expect(cleDepuisLibelle('Grand', new Set(['grand']))).toBe('grand_2');
    expect(cleDepuisLibelle('Grand', new Set(['grand', 'grand_2']))).toBe('grand_3');
  });

  it('libellé sans lettre ni chiffre : « valeur » ; long : coupé, format de la fiche respecté', () => {
    expect(cleDepuisLibelle('— ? —', new Set())).toBe('valeur');
    const cle = cleDepuisLibelle('a'.repeat(30) + ' ' + 'b'.repeat(30), new Set());
    expect(cle).toMatch(/^[a-z0-9_]{1,40}$/);
  });

  it('espaces en trop retirés', () => {
    expect(normaliserLibelle('  Très   grand ')).toBe('Très grand');
  });
});

describe('planifierListe', () => {
  it('ajout : clé tirée du libellé, placée à l’ordre voulu, une ligne de journal', () => {
    const { valeurs, journal } = planifierListe('standing', GC, [
      ...telles(GC),
      { libelle: 'Très grand', archivee: false },
    ]);
    expect(valeurs.at(-1)).toMatchObject({ cle: 'tres_grand', libelle: 'Très grand', ordre: 4, nouvelle: true });
    expect(valeurs.filter((v) => v.modifiee).map((v) => v.cle)).toEqual(['tres_grand']);
    expect(journal).toEqual([
      { cle: 'standing.tres_grand', libelle: 'Standing · ajout : Très grand', avant: null, apres: 'Très grand' },
    ]);
  });

  it('renommage : la clé ne bouge pas', () => {
    const saisie = telles(GC).map((v) => (v.cle === 'moyen' ? { ...v, libelle: 'Confort' } : v));
    const { valeurs, journal } = planifierListe('gamme', GC, saisie);
    expect(valeurs[1]).toMatchObject({ cle: 'moyen', libelle: 'Confort', modifiee: true });
    expect(journal).toEqual([
      { cle: 'gamme.moyen', libelle: 'Gamme · Moyen → Confort', avant: 'Moyen', apres: 'Confort' },
    ]);
  });

  it('archivage puis rétablissement', () => {
    const archive = planifierListe(
      'standing',
      GC,
      telles(GC).map((v) => (v.cle === 'grand' ? { ...v, archivee: true } : v)),
    );
    expect(archive.journal[0].libelle).toBe('Standing · valeur archivée : Grand');
    const avecArchive = GC.map((v) => (v.cle === 'grand' ? { ...v, archivee: true } : v));
    const retabli = planifierListe('standing', avecArchive, telles(GC));
    expect(retabli.journal[0].libelle).toBe('Standing · valeur rétablie : Grand');
  });

  it('nouvel ordre : une ligne qui montre l’avant et l’après', () => {
    const [e, m, g] = telles(GC);
    const { valeurs, journal } = planifierListe('standing', GC, [g, m, e]);
    expect(valeurs.map((v) => [v.cle, v.ordre])).toEqual([
      ['grand', 1],
      ['moyen', 2],
      ['economique', 3],
    ]);
    expect(journal).toEqual([
      {
        cle: 'standing.ordre',
        libelle: 'Standing · ordre : Économique, Moyen, Grand → Grand, Moyen, Économique',
        avant: ['economique', 'moyen', 'grand'],
        apres: ['grand', 'moyen', 'economique'],
      },
    ]);
  });

  it('ajout en tête : l’ordre des valeurs existantes ne change pas, pas de ligne « ordre »', () => {
    const { journal } = planifierListe('standing', GC, [{ libelle: 'Social', archivee: false }, ...telles(GC)]);
    expect(journal.map((j) => j.cle)).toEqual(['standing.social']);
  });

  it('rien de changé : refusé', () => {
    expect(() => planifierListe('standing', GC, telles(GC))).toThrow('Aucune modification à enregistrer.');
  });

  it('une valeur ne se supprime pas (ou la liste a changé entre-temps)', () => {
    expect(() => planifierListe('standing', GC, telles(GC).slice(0, 2))).toThrow(/ne se supprime pas.*Grand/);
  });

  it('clé inconnue ou en double : refusée', () => {
    expect(() =>
      planifierListe('standing', GC, [...telles(GC), { cle: 'luxe', libelle: 'Luxe', archivee: false }]),
    ).toThrow('Valeur inconnue dans la liste Standing : « luxe ».');
    expect(() => planifierListe('standing', GC, [...telles(GC), telles(GC)[0]])).toThrow(/en double/);
  });

  it('libellés : vide, trop long ou en double (casse et accents ignorés) refusés', () => {
    const avec = (libelle: string) => [...telles(GC), { libelle, archivee: false }];
    expect(() => planifierListe('gamme', GC, avec('   '))).toThrow('Libellé vide dans la liste Gamme.');
    expect(() => planifierListe('gamme', GC, avec('x'.repeat(41)))).toThrow(/40 caractères au plus/);
    expect(() => planifierListe('gamme', GC, avec('economique'))).toThrow(/figure deux fois/);
  });

  it('au moins une valeur active ; une nouvelle valeur ne se crée pas archivée', () => {
    expect(() =>
      planifierListe(
        'standing',
        GC,
        telles(GC).map((v) => ({ ...v, archivee: true })),
      ),
    ).toThrow(/au moins une valeur active/);
    expect(() => planifierListe('standing', GC, [...telles(GC), { libelle: 'Luxe', archivee: true }])).toThrow(
      /ne se crée pas archivée/,
    );
  });

  it('liste trop longue : refusée', () => {
    const trop = Array.from({ length: 31 }, (_, i) => ({ libelle: `V${i}`, archivee: false }));
    expect(() => planifierListe('standing', [], trop)).toThrow(ErreurListe);
  });
});

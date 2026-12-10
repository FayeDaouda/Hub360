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
        cle: 'standing.#ordre',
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

// Cas limites du lot 1b : collisions de clé, doublons de libellé (casse,
// accents, espaces), limites 30 / 40, rétablissement et ordre.

const AVEC_LUXE_ARCHIVE: ValeurExistante[] = [...GC, { cle: 'luxe', libelle: 'Luxe', ordre: 4, archivee: true }];

describe('planifierListe · collisions de clé', () => {
  it('un libellé nouveau dont la clé est déjà prise reçoit le suffixe _2', () => {
    // « Grand ! » n'est pas un doublon de « Grand » (ponctuation), mais sa clé l'est.
    const { valeurs, journal } = planifierListe('standing', GC, [
      ...telles(GC),
      { libelle: 'Grand !', archivee: false },
    ]);
    expect(valeurs.at(-1)).toMatchObject({ cle: 'grand_2', libelle: 'Grand !', nouvelle: true });
    expect(journal.map((j) => j.cle)).toEqual(['standing.grand_2']);
  });

  it('la clé d’une valeur renommée reste prise : un nouveau « Grand » reçoit grand_2', () => {
    const saisie = [
      ...telles(GC).map((v) => (v.cle === 'grand' ? { ...v, libelle: 'Supérieur' } : v)),
      { libelle: 'Grand', archivee: false },
    ];
    const { valeurs } = planifierListe('standing', GC, saisie);
    expect(valeurs.map((v) => [v.cle, v.libelle])).toEqual([
      ['economique', 'Économique'],
      ['moyen', 'Moyen'],
      ['grand', 'Supérieur'],
      ['grand_2', 'Grand'],
    ]);
  });

  it('deux nouvelles valeurs qui donnent la même clé : la seconde reçoit _2', () => {
    const { valeurs, journal } = planifierListe('gamme', GC, [
      ...telles(GC),
      { libelle: 'Haut de gamme', archivee: false },
      { libelle: 'Haut-de-gamme', archivee: false },
    ]);
    expect(valeurs.slice(-2).map((v) => v.cle)).toEqual(['haut_de_gamme', 'haut_de_gamme_2']);
    expect(journal.map((j) => j.cle)).toEqual(['gamme.haut_de_gamme', 'gamme.haut_de_gamme_2']);
  });

  it('la clé d’une valeur archivée reste prise', () => {
    const { valeurs } = planifierListe('standing', AVEC_LUXE_ARCHIVE, [
      ...telles(AVEC_LUXE_ARCHIVE),
      { libelle: 'Luxe !', archivee: false },
    ]);
    expect(valeurs.at(-1)?.cle).toBe('luxe_2');
  });

  it('libellé de 40 caractères dont la clé est prise : clé suffixée, au format de la fiche', () => {
    const base = 'a'.repeat(36);
    const actuelles: ValeurExistante[] = [{ cle: base, libelle: 'Existante', ordre: 1, archivee: false }];
    const { valeurs } = planifierListe('standing', actuelles, [
      ...telles(actuelles),
      { libelle: 'a'.repeat(40), archivee: false },
    ]);
    expect(valeurs.at(-1)?.cle).toBe(`${base}_2`);
    expect(valeurs.at(-1)?.cle).toMatch(/^[a-z0-9_]{1,40}$/);
  });
});

describe('planifierListe · libellés en double (casse, accents, espaces)', () => {
  it.each(['ÉCONOMIQUE', 'economique', 'Economique', '  économique  ', 'ÉcOnOmIqUe'])(
    '« %s » est un doublon de « Économique » : refusé',
    (libelle) => {
      expect(() => planifierListe('standing', GC, [...telles(GC), { libelle, archivee: false }])).toThrow(
        /figure deux fois dans la liste Standing/,
      );
    },
  );

  it('deux nouvelles valeurs qui ne diffèrent que par les espaces et la casse : refusées', () => {
    expect(() =>
      planifierListe('standing', GC, [
        ...telles(GC),
        { libelle: 'Très  grand', archivee: false },
        { libelle: 'très grand', archivee: false },
      ]),
    ).toThrow('« très grand » figure deux fois dans la liste Standing.');
  });

  it('renommer une valeur avec le libellé d’une autre (autre casse) : refusé', () => {
    const saisie = telles(GC).map((v) => (v.cle === 'moyen' ? { ...v, libelle: 'GRAND' } : v));
    expect(() => planifierListe('standing', GC, saisie)).toThrow(/figure deux fois/);
  });

  it('reprendre le libellé d’une valeur archivée : refusé (elle se rétablit)', () => {
    expect(() =>
      planifierListe('standing', AVEC_LUXE_ARCHIVE, [
        ...telles(AVEC_LUXE_ARCHIVE),
        { libelle: 'luxe', archivee: false },
      ]),
    ).toThrow('« luxe » existe déjà dans la liste Standing, archivée : rétablis-la plutôt.');
  });

  it('corriger seulement la casse ou les accents de sa propre valeur : accepté, une ligne de renommage', () => {
    const saisie = telles(GC).map((v) => (v.cle === 'economique' ? { ...v, libelle: 'Economique' } : v));
    const { journal } = planifierListe('standing', GC, saisie);
    expect(journal).toEqual([
      {
        cle: 'standing.economique',
        libelle: 'Standing · Économique → Economique',
        avant: 'Économique',
        apres: 'Economique',
      },
    ]);
  });

  it('échanger les libellés de deux valeurs : accepté, deux renommages, clés inchangées', () => {
    const saisie = telles(GC).map((v) =>
      v.cle === 'moyen' ? { ...v, libelle: 'Grand' } : v.cle === 'grand' ? { ...v, libelle: 'Moyen' } : v,
    );
    const { valeurs, journal } = planifierListe('standing', GC, saisie);
    expect(valeurs.map((v) => [v.cle, v.libelle])).toEqual([
      ['economique', 'Économique'],
      ['moyen', 'Grand'],
      ['grand', 'Moyen'],
    ]);
    expect(journal.map((j) => j.libelle)).toEqual(['Standing · Moyen → Grand', 'Standing · Grand → Moyen']);
  });

  it('un renommage qui n’ajoute que des espaces n’est pas une modification', () => {
    const saisie = telles(GC).map((v) => (v.cle === 'moyen' ? { ...v, libelle: '  Moyen  ' } : v));
    expect(() => planifierListe('standing', GC, saisie)).toThrow('Aucune modification à enregistrer.');
  });
});

describe('planifierListe · limites de 30 valeurs et de 40 caractères', () => {
  const nouvelles = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ libelle: `Valeur ${i + 1}`, archivee: false }));

  it('30 valeurs : acceptées, numérotées de 1 à 30', () => {
    const { valeurs, journal } = planifierListe('standing', [], nouvelles(30));
    expect(valeurs).toHaveLength(30);
    expect(valeurs.at(-1)).toMatchObject({ cle: 'valeur_30', ordre: 30 });
    expect(journal).toHaveLength(30);
  });

  it('31 valeurs actives : refusées avec le message de la limite', () => {
    expect(() => planifierListe('standing', [], nouvelles(31))).toThrow(
      '30 valeurs actives au plus par liste : archives-en une.',
    );
  });

  it('les archivées ne comptent pas dans les 30 actives : la liste ne se fige pas', () => {
    const actuelles: ValeurExistante[] = Array.from({ length: 30 }, (_, i) => ({
      cle: `v${i + 1}`,
      libelle: `V${i + 1}`,
      ordre: i + 1,
      archivee: i >= 2,
    }));
    expect(
      planifierListe('standing', actuelles, [...telles(actuelles), { libelle: 'Nouvelle', archivee: false }]).journal,
    ).toHaveLength(1);
  });

  it('101 valeurs en tout (archivées comprises) : refusées', () => {
    const actuelles: ValeurExistante[] = Array.from({ length: 100 }, (_, i) => ({
      cle: `v${i + 1}`,
      libelle: `V${i + 1}`,
      ordre: i + 1,
      archivee: i >= 2,
    }));
    expect(() =>
      planifierListe('standing', actuelles, [...telles(actuelles), { libelle: 'Nouvelle', archivee: false }]),
    ).toThrow('100 valeurs au plus par liste.');
  });

  it.each([
    ['espace sans chasse', 'Gr\u200Band'],
    ['inversion du sens d’écriture', 'Grand\u202E'],
    ['caractère de contrôle', 'Grand\u0007'],
  ])('libellé avec un caractère invisible (%s) : refusé', (_cas, libelle) => {
    expect(() => planifierListe('gamme', GC, [...telles(GC), { libelle, archivee: false }])).toThrow(
      /contient un caractère invisible/,
    );
  });

  it('libellé en forme décomposée (e + accent) : ramené à la forme composée, doublon détecté', () => {
    expect(() =>
      planifierListe('gamme', GC, [...telles(GC), { libelle: 'E\u0301conomique', archivee: false }]),
    ).toThrow(/figure deux fois/);
  });

  it('libellé de 40 caractères : accepté ; 41 : refusé', () => {
    const avec = (libelle: string) => [...telles(GC), { libelle, archivee: false }];
    expect(planifierListe('gamme', GC, avec('x'.repeat(40))).valeurs.at(-1)?.libelle).toHaveLength(40);
    expect(() => planifierListe('gamme', GC, avec('x'.repeat(41)))).toThrow(
      `« ${'x'.repeat(41)} » : 40 caractères au plus.`,
    );
  });

  it('la limite se mesure après retrait des espaces en trop', () => {
    const brut = `  ${'a'.repeat(20)}   ${'b'.repeat(19)}  `; // 46 caractères saisis, 40 retenus
    const { valeurs } = planifierListe('gamme', GC, [...telles(GC), { libelle: brut, archivee: false }]);
    expect(valeurs.at(-1)?.libelle).toBe(`${'a'.repeat(20)} ${'b'.repeat(19)}`);
  });

  it('renommer une valeur existante au-delà de 40 caractères : refusé', () => {
    const saisie = telles(GC).map((v) => (v.cle === 'moyen' ? { ...v, libelle: 'm'.repeat(41) } : v));
    expect(() => planifierListe('gamme', GC, saisie)).toThrow(/40 caractères au plus/);
  });
});

describe('planifierListe · rétablissement', () => {
  it('rétablir : valeur active, modifiée, ligne « archivee → active » sur sa clé', () => {
    const { valeurs, journal } = planifierListe(
      'standing',
      AVEC_LUXE_ARCHIVE,
      telles(AVEC_LUXE_ARCHIVE).map((v) => (v.cle === 'luxe' ? { ...v, archivee: false } : v)),
    );
    expect(valeurs.at(-1)).toMatchObject({ cle: 'luxe', archivee: false, modifiee: true, nouvelle: false });
    expect(valeurs.filter((v) => v.modifiee).map((v) => v.cle)).toEqual(['luxe']);
    expect(journal).toEqual([
      { cle: 'standing.luxe', libelle: 'Standing · valeur rétablie : Luxe', avant: 'archivee', apres: 'active' },
    ]);
  });

  it('rétablir et renommer ensemble : le renommage puis le rétablissement, sous le nouveau libellé', () => {
    const { journal } = planifierListe(
      'standing',
      AVEC_LUXE_ARCHIVE,
      telles(AVEC_LUXE_ARCHIVE).map((v) => (v.cle === 'luxe' ? { ...v, libelle: 'Prestige', archivee: false } : v)),
    );
    expect(journal.map((j) => j.libelle)).toEqual([
      'Standing · Luxe → Prestige',
      'Standing · valeur rétablie : Prestige',
    ]);
  });

  it('rétablir la seule valeur archivée en archivant toutes les autres : accepté (une active reste)', () => {
    const saisie = telles(AVEC_LUXE_ARCHIVE).map((v) => ({ ...v, archivee: v.cle !== 'luxe' }));
    const { valeurs, journal } = planifierListe('standing', AVEC_LUXE_ARCHIVE, saisie);
    expect(valeurs.filter((v) => !v.archivee).map((v) => v.cle)).toEqual(['luxe']);
    expect(journal).toHaveLength(4);
  });

  it('une valeur archivée laissée telle quelle n’est ni réécrite ni journalisée', () => {
    const { valeurs, journal } = planifierListe('standing', AVEC_LUXE_ARCHIVE, [
      ...telles(AVEC_LUXE_ARCHIVE),
      { libelle: 'Social', archivee: false },
    ]);
    expect(valeurs.find((v) => v.cle === 'luxe')).toMatchObject({ archivee: true, modifiee: false });
    expect(journal.map((j) => j.cle)).toEqual(['standing.social']);
  });
});

describe('planifierListe · ordre', () => {
  it('ajouts en fin seulement : existantes non modifiées, nouvelles à la suite, pas de ligne « ordre »', () => {
    const { valeurs, journal } = planifierListe('standing', GC, [
      ...telles(GC),
      { libelle: 'Très grand', archivee: false },
      { libelle: 'Luxe', archivee: false },
    ]);
    expect(valeurs.map((v) => [v.cle, v.ordre, v.modifiee])).toEqual([
      ['economique', 1, false],
      ['moyen', 2, false],
      ['grand', 3, false],
      ['tres_grand', 4, true],
      ['luxe', 5, true],
    ]);
    expect(journal.map((j) => j.cle)).toEqual(['standing.tres_grand', 'standing.luxe']);
  });

  it('ajout au milieu : les suivantes changent de rang (réécrites) sans ligne « ordre »', () => {
    const [e, m, g] = telles(GC);
    const { valeurs, journal } = planifierListe('standing', GC, [e, { libelle: 'Social', archivee: false }, m, g]);
    expect(valeurs.filter((v) => v.modifiee).map((v) => v.cle)).toEqual(['social', 'moyen', 'grand']);
    expect(journal.map((j) => j.cle)).toEqual(['standing.social']);
  });

  it('ordres en base non contigus ou ex æquo (départagés par la clé) : pas de fausse ligne « ordre »', () => {
    const actuelles: ValeurExistante[] = [
      { cle: 'moyen', libelle: 'Moyen', ordre: 5, archivee: false },
      { cle: 'grand', libelle: 'Grand', ordre: 1, archivee: false },
      { cle: 'economique', libelle: 'Économique', ordre: 1, archivee: false },
    ];
    // Ordre affiché par l'écran (ordre puis clé) : economique, grand, moyen.
    const affichees = [actuelles[2], actuelles[1], actuelles[0]];
    const { journal } = planifierListe('standing', actuelles, [
      ...telles(affichees),
      { libelle: 'Luxe', archivee: false },
    ]);
    expect(journal.map((j) => j.cle)).toEqual(['standing.luxe']);
  });

  it('archiver et déplacer la même valeur : une ligne d’archivage et une ligne d’ordre', () => {
    const [e, m, g] = telles(GC);
    const { journal } = planifierListe('standing', GC, [{ ...g, archivee: true }, e, m]);
    expect(journal.map((j) => j.cle)).toEqual(['standing.grand', 'standing.#ordre']);
  });
});

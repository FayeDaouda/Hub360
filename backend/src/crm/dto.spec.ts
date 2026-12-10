import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreerDossierDto, ModifierFicheDto } from './dto';

// Standing et gamme du dossier CRM (lot 1a du CRM modulaire, 10/12/2026) :
// la requête porte la CLÉ d'une valeur de la liste de la société (minuscules,
// chiffres, _ ; 40 caractères au plus) — jamais le libellé. L'appartenance à
// la liste se vérifie ensuite dans le service (listes-crm.service.ts). Ici,
// la forme seule, comme le ValidationPipe global (whitelist + transform).

const erreurs = <T extends object>(classe: new () => T, corps: object) =>
  validateSync(plainToInstance(classe, corps), { whitelist: true }).map((e) => e.property);

// Création minimale valide (lead incomplet).
const CREATION = {
  nature: 'mandat_client',
  localiteId: 'L1',
  client: { id: 'C1' },
  apporteur: { type: 'aucun' },
};

const CAS: [string, new () => object, object][] = [
  ['CreerDossierDto', CreerDossierDto, CREATION],
  ['ModifierFicheDto', ModifierFicheDto, {}],
];

describe.each(CAS)('%s · clés de standing et de gamme', (_nom, classe, base) => {
  it('accepte l’absence des deux champs', () => {
    expect(erreurs(classe, base)).toEqual([]);
  });

  it.each([
    ['simple', 'moyen'],
    ['avec _', 'r_plus_2'],
    ['avec chiffres', 'gamme2026'],
    ['d’un caractère', 'a'],
    ['de 40 caractères (borne)', 'x'.repeat(40)],
  ])('accepte une clé %s', (_cas, cle) => {
    expect(erreurs(classe, { ...base, standing: cle, gamme: cle })).toEqual([]);
  });

  it.each([
    ['une majuscule (libellé envoyé à la place de la clé)', 'Grand'],
    ['tout en majuscules', 'MOYEN'],
    ['une espace', 'haut standing'],
    ['une espace en bord', ' moyen'],
    ['un accent', 'économique'],
    ['un tiret', 'haut-de-gamme'],
    ['un point', 'grand.'],
    ['un caractère d’injection', "moyen'; --"],
    ['la chaîne vide', ''],
    ['plus de 40 caractères', 'x'.repeat(41)],
  ])('refuse une clé avec %s', (_cas, cle) => {
    expect(erreurs(classe, { ...base, standing: cle })).toEqual(['standing']);
    expect(erreurs(classe, { ...base, gamme: cle })).toEqual(['gamme']);
  });

  it.each([
    ['un nombre', 3],
    ['un tableau', ['moyen']],
    ['un objet', { cle: 'moyen' }],
    ['un booléen', true],
  ])('refuse %s à la place d’une clé', (_cas, valeur) => {
    expect(erreurs(classe, { ...base, standing: valeur, gamme: valeur })).toEqual(['standing', 'gamme']);
  });
});

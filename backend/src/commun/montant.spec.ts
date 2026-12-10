import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import { LigneDevisDto } from '../devis/dto';
import { CreerProduitServiceDto, PatchProduitServiceDto } from '../devis/produits-services.dto';
import {
  AjouterPaiementDto,
  CreerEcheancierDto,
  CreerFactureDto,
  FactureBureauDto,
  LigneFactureDirecteDto,
  PatchFactureDto,
} from '../projets/facturation/dto';
import { MONTANT_ENTIER } from './montant';

// Montants en FCFA entiers (décision n° 4) : une décimale est refusée avec un
// message clair, au lieu d'être arrondie en silence par la base. Les taux de
// TVA et les quantités gardent leurs décimales.
const messages = <T extends object>(classe: new () => T, corps: object): string[] => {
  const aplatir = (e: ValidationError): string[] => [
    ...Object.values(e.constraints ?? {}),
    ...(e.children ?? []).flatMap(aplatir),
  ];
  return validateSync(plainToInstance(classe, corps), { whitelist: true }).flatMap(aplatir);
};

describe('Montants entiers (FCFA)', () => {
  it.each([
    ['prix d’une ligne de devis', LigneDevisDto, { designation: 'CO1', quantite: 1, prixUnitaire: 1500.5 }],
    ['prix au catalogue (création)', CreerProduitServiceDto, { designation: 'TS-MIN', prixUnitaire: 99.9 }],
    ['prix au catalogue (modification)', PatchProduitServiceDto, { prixUnitaire: 0.5 }],
    ['montant HT d’une facture', CreerFactureDto, { montantHt: 1000.25 }],
    ['montant HT d’un brouillon modifié', PatchFactureDto, { montantHt: 1000.25 }],
    ['paiement', AjouterPaiementDto, { date: '2026-12-10', montant: 2500.5 }],
    ['facture d’un bureau d’études', FactureBureauDto, { bureau: 'BET Sahel', montantHt: 10.1 }],
    ['ligne de facture directe', LigneFactureDirecteDto, { designation: 'Diagnostic CO0', montantHt: 1.5 }],
    [
      'jalon d’un échéancier',
      CreerEcheancierDto,
      { montants: { signature: 100.5, avant_projet: 100, livraison: 100 } },
    ],
  ])('refuse une décimale : %s', (_cas, classe, corps) => {
    expect(messages(classe as new () => object, corps)).toContain(MONTANT_ENTIER);
  });

  it('accepte un montant entier, et garde les décimales des taux et des quantités', () => {
    expect(messages(LigneDevisDto, { designation: 'SU', quantite: 2.5, prixUnitaire: 150_000, tauxTva: 18.5 })).toEqual(
      [],
    );
    expect(messages(CreerFactureDto, { montantHt: 1_000_000, tauxTva: 10.5 })).toEqual([]);
    expect(messages(AjouterPaiementDto, { date: '2026-12-10', montant: 2_500 })).toEqual([]);
  });
});

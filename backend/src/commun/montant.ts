// Montants en francs CFA, toujours entiers (décision n° 4, feuille de route) :
// la base les stocke en Decimal(14, 0) et arrondirait une décimale sans rien
// dire. Les pourcentages (TVA, remise) et les quantités gardent leurs
// décimales. Message commun à tous les champs de montant validés par
// `@IsInt({ message: MONTANT_ENTIER })`.
export const MONTANT_ENTIER = 'Montant en francs CFA, sans décimales.';

import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import {
  formaterNumero,
  formatParDefaut,
  prochaineSequence,
  type FormatAnnee,
  type FormatNumero,
} from './numerotation';

type Client = PrismaService | Prisma.TransactionClient;

// Format de numérotation en vigueur : le dernier réglage du CFO, sinon le
// format par défaut (initiales de la société).
export async function formatEnVigueur(db: Client, societeId: string): Promise<FormatNumero> {
  const l = await db.numerotationFactures.findFirst({ where: { societeId }, orderBy: { createdAt: 'desc' } });
  if (l)
    return {
      prefixe: l.prefixe,
      formatAnnee: l.formatAnnee as FormatAnnee,
      separateur: l.separateur,
      chiffres: l.chiffres,
      numeroDepart: l.numeroDepart,
    };
  const s = await db.societe.findUniqueOrThrow({ where: { id: societeId }, select: { nom: true } });
  return formatParDefaut(s.nom);
}

// Verrou d'émission (ADR 0003) : met à jour la ligne de la société pour
// l'année, en tête de la transaction d'émission. Une autre émission de la même
// société attend la fin de celle-ci avant de lire le plus grand numéro émis :
// les numéros sont attribués un par un, dans l'ordre d'émission.
export async function verrouillerNumerotation(tx: Prisma.TransactionClient, societeId: string, annee: number) {
  await tx.verrouNumerotation.upsert({
    where: { societeId_annee: { societeId, annee } },
    create: { societeId, annee },
    update: { derniereEmissionLe: new Date() },
  });
}

// Prochain numéro légal : séquence (préfixe, année), le plus grand attribué + 1
// ou le numéro de départ. « Attribué » = le plus grand émis encore présent OU
// la marque mémorisée (SequenceFacture) : un numéro dont la facture a été
// supprimée n'est jamais réattribué. Appelé dans la transaction d'émission,
// après le verrou ; la contrainte unique (société, préfixe, année, séquence)
// exclut le doublon.
export async function prochainNumeroLegal(db: Client, societeId: string, annee = new Date().getUTCFullYear()) {
  const format = await formatEnVigueur(db, societeId);
  const [dernier, marque] = await Promise.all([
    db.facture.aggregate({
      where: { societeId, refPrefixe: format.prefixe, refAnnee: annee },
      _max: { refSequence: true },
    }),
    db.sequenceFacture.findUnique({
      where: { societeId_refPrefixe_refAnnee: { societeId, refPrefixe: format.prefixe, refAnnee: annee } },
      select: { derniereSequence: true },
    }),
  ]);
  const emis = [dernier._max.refSequence, marque?.derniereSequence].filter((n): n is number => n != null);
  const sequence = prochaineSequence(emis.length ? Math.max(...emis) : null, format.numeroDepart);
  return {
    reference: formaterNumero(format, annee, sequence),
    refPrefixe: format.prefixe,
    refAnnee: annee,
    refSequence: sequence,
  };
}

// Mémorise le numéro légal qui vient d'être attribué (même transaction que
// l'émission, sous le verrou).
export async function memoriserNumeroLegal(
  tx: Prisma.TransactionClient,
  societeId: string,
  n: { refPrefixe: string; refAnnee: number; refSequence: number },
) {
  await tx.sequenceFacture.upsert({
    where: { societeId_refPrefixe_refAnnee: { societeId, refPrefixe: n.refPrefixe, refAnnee: n.refAnnee } },
    create: { societeId, refPrefixe: n.refPrefixe, refAnnee: n.refAnnee, derniereSequence: n.refSequence },
    update: { derniereSequence: n.refSequence },
  });
}

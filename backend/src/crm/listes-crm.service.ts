import { randomUUID } from 'crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ListeCrm, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ConflitListe,
  ErreurListe,
  planifierListe,
  verifierAttendu,
  type ValeurAttendue,
  type ValeurSaisie,
} from './listes-crm';

// Listes du dossier CRM réglables par société (lot 1 du CRM modulaire,
// 10/12/2026) : standing et gamme. La clé est fixe et c'est elle que le
// dossier enregistre ; libellé et ordre se règlent dans Réglages ›
// Administration (lot 1b, CIO et Administrateur HUB), avec motif et journal.
// Une valeur archivée n'est plus proposée mais reste affichée sur les
// dossiers qui la portent.

const json = (v: unknown) => (v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue));

export type ValeurListe = { cle: string; libelle: string; ordre: number; archivee: boolean };
export type ListesCrm = Record<ListeCrm, ValeurListe[]>;

@Injectable()
export class ListesCrmService {
  constructor(private prisma: PrismaService) {}

  async lister(societeId: string): Promise<ListesCrm> {
    const valeurs = await this.prisma.valeurListeCrm.findMany({
      where: { societeId },
      orderBy: [{ liste: 'asc' }, { ordre: 'asc' }, { cle: 'asc' }],
    });
    const listes: ListesCrm = { standing: [], gamme: [] };
    for (const v of valeurs) {
      listes[v.liste].push({ cle: v.cle, libelle: v.libelle, ordre: v.ordre, archivee: v.archiveeLe !== null });
    }
    return listes;
  }

  // Valeur saisie sur un dossier : elle doit exister dans la liste de la
  // société et ne pas être archivée — sauf si c'est la valeur que le dossier
  // porte déjà (une valeur archivée se garde, elle ne se choisit plus).
  // undefined = champ non envoyé, rien à vérifier. null = effacer : refusé,
  // une valeur se corrige mais ne s'efface pas (null sur un dossier qui n'en
  // a pas ne change rien).
  async verifier(
    db: Prisma.TransactionClient | PrismaService,
    societeId: string,
    liste: ListeCrm,
    cle: string | null | undefined,
    actuelle: string | null = null,
  ): Promise<void> {
    if (cle === undefined || cle === actuelle) return;
    if (cle === null) {
      throw new BadRequestException(`Le ${liste} ne s’efface pas : choisis une autre valeur de la liste.`);
    }
    const valeur = await db.valeurListeCrm.findUnique({
      where: { societeId_liste_cle: { societeId, liste, cle } },
      select: { archiveeLe: true },
    });
    if (!valeur || valeur.archiveeLe) {
      throw new BadRequestException(`Valeur de ${liste} inconnue ou archivée : « ${cle} ».`);
    }
  }

  // Réglages › Administration : la liste entière, dans l'ordre voulu, avec un
  // motif. Une transaction : valeurs écrites et lignes du journal des
  // réglages (registre des décisions de Pilotage) ensemble. Sérialisable :
  // deux enregistrements simultanés ne peuvent pas valider chacun sur une
  // lecture que l'autre rend fausse (ex. tout archiver à deux).
  async majListe(
    societeId: string,
    userId: string,
    liste: ListeCrm,
    corps: { motif: string; attendu: ValeurAttendue[]; valeurs: ValeurSaisie[] },
  ): Promise<ListesCrm> {
    const motif = corps.motif.trim();
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const actuelles = (await tx.valeurListeCrm.findMany({ where: { societeId, liste } })).map((v) => ({
            cle: v.cle,
            libelle: v.libelle,
            ordre: v.ordre,
            archivee: v.archiveeLe !== null,
          }));
          verifierAttendu(liste, actuelles, corps.attendu);
          const { valeurs, journal } = planifierListe(liste, actuelles, corps.valeurs);
          const maintenant = new Date();
          const avant = new Map(actuelles.map((v) => [v.cle, v]));
          for (const v of valeurs.filter((x) => x.modifiee)) {
            if (v.nouvelle) {
              await tx.valeurListeCrm.create({
                data: { societeId, liste, cle: v.cle, libelle: v.libelle, ordre: v.ordre },
              });
              continue;
            }
            const archivage = v.archivee !== avant.get(v.cle)!.archivee;
            await tx.valeurListeCrm.update({
              where: { societeId_liste_cle: { societeId, liste, cle: v.cle } },
              data: {
                libelle: v.libelle,
                ordre: v.ordre,
                ...(archivage && { archiveeLe: v.archivee ? maintenant : null }),
              },
            });
          }
          const lot = randomUUID();
          await tx.journalReglage.createMany({
            data: journal.map((j) => ({
              societeId,
              lot,
              section: 'listes_crm',
              cle: j.cle,
              libelle: j.libelle,
              avant: json(j.avant),
              apres: json(j.apres),
              motif,
              parId: userId,
            })),
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (e) {
      if (e instanceof ErreurListe) throw new BadRequestException(e.message);
      if (e instanceof ConflitListe) throw new ConflictException(e.message);
      // Deux enregistrements simultanés de la même liste : clé déjà prise
      // (P2002) ou transaction sérialisable refusée (P2034).
      if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2002' || e.code === 'P2034')) {
        throw new ConflictException('La liste a changé entre-temps : recharge la page.');
      }
      throw e;
    }
    return this.lister(societeId);
  }
}

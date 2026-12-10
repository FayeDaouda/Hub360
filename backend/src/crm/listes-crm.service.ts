import { BadRequestException, Injectable } from '@nestjs/common';
import { ListeCrm, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

// Listes du dossier CRM réglables par société (lot 1 du CRM modulaire,
// 10/12/2026) : standing et gamme. La clé est fixe et c'est elle que le
// dossier enregistre ; libellé et ordre se règlent (écran à venir, lot 1b).
// Une valeur archivée n'est plus proposée mais reste affichée sur les
// dossiers qui la portent.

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
}

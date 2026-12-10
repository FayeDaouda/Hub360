import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ETAPE, hasRight } from '@hub/domain';
import { PrismaService } from '../prisma/prisma.service';
import type { Temps } from '../reglages/gabarit';
import { TS_UNITS, type Actor } from './project-query';

// « Ajouter en TS » (Architecte DPLG) : un élément demandé par le client
// devient une tâche de la carte « par unité » (pièce, vue), avec le temps de
// la carte, ajouté au budget atelier du projet.
@Injectable()
export class TsElementsService {
  constructor(private prisma: PrismaService) {}

  async add(companyId: string, actor: Actor, projectId: string, cardId: string, element: string) {
    // Seuil vérifié en amont (AvenantsTsService) ; ici, le droit de l'étape
    // « Travaux supplémentaires » (Écriture ou Validation).
    if (
      !hasRight(actor.permissions, ETAPE.projetsTs, 'ecriture') &&
      !hasRight(actor.permissions, ETAPE.projetsTs, 'validation')
    ) {
      throw new ForbiddenException('Ajouter en TS demande le droit de l’étape « Travaux supplémentaires ».');
    }
    const card = await this.prisma.carteProjet.findFirst({
      where: { id: cardId, projetId: projectId, projet: { societeId: companyId, ouvertLe: { not: null } } },
      select: {
        id: true,
        debutJ: true,
        finJ: true,
        debutLe: true,
        finLe: true,
        temps: true,
        desactivation: true,
        taches: { select: { ordre: true } },
      },
    });
    if (!card) throw new NotFoundException('Carte introuvable');
    const time = card.temps as Temps | null;
    if (card.desactivation || time?.type !== 'par_unite')
      throw new ConflictException('Cette carte ne reçoit pas d’élément en TS.');

    return this.prisma.$transaction(async (tx) => {
      const rank = (await tx.tacheProjet.count({ where: { projetId: projectId, cle: { startsWith: 'ts_' } } })) + 1;
      const task = await tx.tacheProjet.create({
        data: {
          projetId: projectId,
          carteId: card.id,
          cle: `ts_${rank}`,
          libelle: `TS${rank} · ${TS_UNITS[time.unite]} · ${element.trim()}`,
          ordre: Math.max(-1, ...card.taches.map((t) => t.ordre)) + 1,
          debutJ: card.debutJ,
          finJ: card.finJ,
          debutLe: card.debutLe,
          finLe: card.finLe,
          temps: { type: 'heures', heures: time.heures } satisfies Temps as Prisma.InputJsonValue,
          heures: time.heures,
        },
        select: { id: true, libelle: true },
      });
      await tx.projet.update({ where: { id: projectId }, data: { budgetHeures: { increment: time.heures } } });
      return task;
    });
  }

  // Retrait d'un élément tout juste ajouté dont l'avenant n'a pas pu être
  // écrit (diagnostic du 10/12/2026) : sans lui, la tâche resterait sans
  // avenant, et une nouvelle décision du CTO en créerait une seconde. Seule
  // une tâche TS encore sans avenant est retirée, avec ses heures du budget.
  async cancel(projectId: string, taskId: string) {
    await this.prisma.$transaction(async (tx) => {
      const task = await tx.tacheProjet.findFirst({
        where: { id: taskId, projetId: projectId, devisTsId: null, cle: { startsWith: 'ts_' } },
        select: { heures: true },
      });
      if (!task) return;
      await tx.tacheProjet.delete({ where: { id: taskId } });
      if (task.heures && !task.heures.isZero()) {
        await tx.projet.update({
          where: { id: projectId },
          data: { budgetHeures: { decrement: task.heures.toNumber() } },
        });
      }
    });
  }
}

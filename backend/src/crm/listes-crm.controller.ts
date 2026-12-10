import { Body, Controller, Get, Param, ParseEnumPipe, Put, Req, UseGuards } from '@nestjs/common';
import { ListeCrm } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { HubAdminGuard } from '../commun/hub-admin.guard';
import { MajListeCrmDto } from './listes-crm.dto';
import { ListesCrmService } from './listes-crm.service';

type R = { user: { userId: string; societeId: string } };

// Listes du dossier CRM (standing, gamme) : édition dans Réglages ›
// Administration, réservée au CIO et à l'Administrateur HUB comme la
// matrice des droits (choix du user, 10/12/2026), jeton émis pour la
// société de l'URL. La lecture par les écrans du CRM passe par
// GET /dossiers/listes (droit de lecture du CRM).
@Controller('societes/:slug/listes-crm')
@UseGuards(JwtAuthGuard, HubAdminGuard)
export class ListesCrmController {
  constructor(private listes: ListesCrmService) {}

  @Get()
  lire(@Req() req: R) {
    return this.listes.lister(req.user.societeId);
  }

  @Put(':liste')
  modifier(@Req() req: R, @Param('liste', new ParseEnumPipe(ListeCrm)) liste: ListeCrm, @Body() dto: MajListeCrmDto) {
    return this.listes.majListe(req.user.societeId, req.user.userId, liste, dto);
  }
}

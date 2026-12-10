import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { SocieteAdminOuCioGuard } from '../commun/societe-admin-ou-cio.guard';
import { ReglagesService } from './reglages.service';
import { CongesDto, GabaritDto, MotifDto, ValeursDto } from './reglages.dto';

type R = { user: { userId: string; societeId: string } };

// Réglages du HUB : administration de plateforme (CIO, ou l'admin de la
// société), hors matrice des modules — même garde que les gabarits.
@Controller('societes/:slug/reglages')
@UseGuards(JwtAuthGuard, SocieteAdminOuCioGuard)
export class ReglagesController {
  constructor(private reglages: ReglagesService) {}

  @Get()
  lire(@Req() req: R) {
    return this.reglages.lire(req.user.societeId);
  }

  @Get('journal')
  journal(@Req() req: R) {
    return this.reglages.journal(req.user.societeId);
  }

  @Put('gabarits/:code')
  gabarit(@Req() req: R, @Param('code') code: string, @Body() dto: GabaritDto) {
    return this.reglages.majGabarit(req.user.societeId, req.user.userId, code, dto);
  }

  @Put('regles')
  regles(@Req() req: R, @Body() dto: ValeursDto) {
    return this.reglages.majValeurs(req.user.societeId, req.user.userId, 'regles', dto);
  }

  // Congés payés : nouvelle valeur datée, ou annulation d'une valeur programmée.
  @Put('conges')
  conges(@Req() req: R, @Body() dto: CongesDto) {
    return this.reglages.majConges(req.user.societeId, req.user.userId, dto);
  }

  @Post('conges/versions/:id/annulation')
  annulerConges(@Req() req: R, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MotifDto) {
    return this.reglages.annulerConges(req.user.societeId, req.user.userId, id, dto.motif);
  }

  @Put('objectifs')
  objectifs(@Req() req: R, @Body() dto: ValeursDto) {
    return this.reglages.majValeurs(req.user.societeId, req.user.userId, 'objectifs', dto);
  }
}

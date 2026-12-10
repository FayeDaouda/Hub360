import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { ErrorReporter } from '../monitoring/error-reporter.service';

// Filtre d'exception global : une seule forme de réponse d'erreur, et RIEN qui
// fuite l'implémentation vers le client (stack traces, noms de tables /
// colonnes / contraintes Prisma). Les HttpException métier (gardes, validation,
// 404/409 des services) passent telles quelles — le front lit `message`.

type CorpsErreur = { statusCode: number; error: string; message: unknown };

@Catch()
export class FiltreExceptionsGlobal implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  constructor(private readonly reporter: ErrorReporter) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const { status, corps } = this.resoudre(exception);

    if (status >= 500) {
      // Le détail complet reste côté serveur, et passe au suivi des erreurs.
      // Le modèle de route plutôt que l'adresse : les liens publics portent
      // leur jeton dans l'adresse.
      const route: string = (req.route as { path?: string } | undefined)?.path ?? req.path;
      const pile = exception instanceof Error ? exception.stack : String(exception);
      this.logger.error(`${req.method} ${route} → ${status}`, pile);
      const user = (req as Request & { user?: { userId?: string; societeId?: string } }).user;
      this.reporter.report({
        source: 'api',
        route,
        method: req.method,
        status,
        userId: user?.userId,
        companyId: user?.societeId,
        message: exception instanceof Error ? exception.message : String(exception),
        stack: pile,
      });
    }

    res.status(status).json({ ...corps, timestamp: new Date().toISOString(), path: req.url });
  }

  private resoudre(exception: unknown): { status: number; corps: CorpsErreur } {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const reponse = exception.getResponse();
      if (typeof reponse === 'string') {
        return { status, corps: { statusCode: status, error: nomStatut(status), message: reponse } };
      }
      const o = reponse as Record<string, unknown>;
      return {
        status,
        corps: {
          statusCode: status,
          error: (o.error as string) ?? nomStatut(status),
          message: o.message ?? exception.message, // string OU string[] (validation) — conservé tel quel
        },
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.depuisPrisma(exception);
    }

    if (exception instanceof Prisma.PrismaClientValidationError) {
      return err(HttpStatus.BAD_REQUEST, 'Requête invalide.');
    }

    const statutClient = statutAnalyseurCorps(exception);
    if (statutClient) return err(statutClient, MESSAGES_ANALYSEUR[statutClient] ?? 'Requête invalide.');

    return err(HttpStatus.INTERNAL_SERVER_ERROR, 'Une erreur interne est survenue.');
  }

  // Codes Prisma courants → statut correct, message générique. `e.meta` (cibles
  // des contraintes) n'est JAMAIS relayé.
  private depuisPrisma(e: Prisma.PrismaClientKnownRequestError): {
    status: number;
    corps: CorpsErreur;
  } {
    switch (e.code) {
      case 'P2002':
        return err(HttpStatus.CONFLICT, 'Cette ressource existe déjà.');
      case 'P2003':
        return err(HttpStatus.CONFLICT, 'Référence liée invalide.');
      case 'P2025':
        return err(HttpStatus.NOT_FOUND, 'Ressource introuvable.');
      case 'P2000':
        return err(HttpStatus.BAD_REQUEST, 'Donnée trop longue pour le champ.');
      default:
        return err(HttpStatus.INTERNAL_SERVER_ERROR, 'Une erreur interne est survenue.');
    }
  }
}

// Erreurs des analyseurs de corps d'Express (body-parser) : JSON illisible,
// envoi trop volumineux, encodage inconnu… Elles portent un `type` et un statut
// 4xx : une faute du client, jamais une erreur serveur (elles devenaient des
// 500, avec alerte ; diagnostic du 10/12/2026).
// Reconnues à leur `type` exact : l'erreur d'un prestataire (Google…) qui
// porterait aussi un `type` et un statut 401 ne doit pas en profiter.
const TYPES_ANALYSEUR = new Set([
  'entity.too.large',
  'entity.parse.failed',
  'entity.verify.failed',
  'encoding.unsupported',
  'charset.unsupported',
  'request.aborted',
  'request.size.invalid',
  'parameters.too.many',
  'stream.encoding.set',
  'stream.not.readable',
]);

function statutAnalyseurCorps(e: unknown): number | null {
  if (!(e instanceof Error)) return null;
  const { type, status } = e as Error & { type?: unknown; status?: unknown };
  if (typeof type !== 'string' || !TYPES_ANALYSEUR.has(type) || typeof status !== 'number') return null;
  return status >= 400 && status < 500 ? status : null;
}

const MESSAGES_ANALYSEUR: Partial<Record<number, string>> = {
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'Envoi trop volumineux.',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'Format de la requête non pris en charge.',
};

function err(status: number, message: string): { status: number; corps: CorpsErreur } {
  return { status, corps: { statusCode: status, error: nomStatut(status), message } };
}

function nomStatut(status: number): string {
  const cle = HttpStatus[status] as string | undefined;
  if (!cle) return 'Error';
  return cle
    .toLowerCase()
    .split('_')
    .map((m) => m.charAt(0).toUpperCase() + m.slice(1))
    .join(' ');
}

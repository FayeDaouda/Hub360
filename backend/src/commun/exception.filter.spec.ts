import { ArgumentsHost, BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ErrorReporter } from '../monitoring/error-reporter.service';
import { FiltreExceptionsGlobal } from './exception.filter';

// Le filtre doit : conserver les HttpException métier (statut + message tels
// quels, y compris message[] de validation) ; traduire les codes Prisma sans
// jamais relayer e.meta (noms de tables / colonnes) ; masquer toute erreur
// inattendue derrière un 500 générique tout en la loggant côté serveur.

function faireHost() {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const req = { method: 'POST', url: '/api/test', path: '/api/test' };
  const host = {
    switchToHttp: () => ({ getResponse: () => ({ status }), getRequest: () => req }),
  } as unknown as ArgumentsHost;
  return { host, status, json, corps: () => json.mock.calls[0][0] };
}

describe('FiltreExceptionsGlobal', () => {
  const reporter = { report: jest.fn() };
  const filtre = new FiltreExceptionsGlobal(reporter as unknown as ErrorReporter);
  beforeEach(() => reporter.report.mockClear());

  it('HttpException métier : statut et message conservés', () => {
    const { host, status, corps } = faireHost();
    filtre.catch(new NotFoundException('Projet introuvable'), host);

    expect(status).toHaveBeenCalledWith(404);
    expect(corps()).toMatchObject({
      statusCode: 404,
      message: 'Projet introuvable',
      path: '/api/test',
    });
    expect(corps().timestamp).toEqual(expect.any(String));
  });

  // Erreurs des analyseurs de corps (body-parser) : faute du client, pas 500.
  const erreurAnalyseur = (message: string, type: string, status: number) =>
    Object.assign(new Error(message), { type, status, statusCode: status, expose: true });

  it.each([
    [
      'envoi trop volumineux',
      erreurAnalyseur('request entity too large', 'entity.too.large', 413),
      413,
      'Envoi trop volumineux.',
    ],
    ['JSON illisible', erreurAnalyseur('Unexpected token', 'entity.parse.failed', 400), 400, 'Requête invalide.'],
    [
      'encodage inconnu',
      erreurAnalyseur('unsupported charset', 'charset.unsupported', 415),
      415,
      'Format de la requête non pris en charge.',
    ],
  ])('analyseur de corps, %s : statut du client, message générique, aucune alerte', (_cas, e, attendu, message) => {
    const { host, status, corps } = faireHost();
    filtre.catch(e, host);
    expect(status).toHaveBeenCalledWith(attendu);
    expect(corps()).toMatchObject({ statusCode: attendu, message });
    expect(reporter.report).not.toHaveBeenCalled();
  });

  it('erreur d’un prestataire avec un type et un statut 401 : reste un 500 (pas de déconnexion du front)', () => {
    const { host, status } = faireHost();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    filtre.catch(Object.assign(new Error('invalid_grant'), { type: 'oauth.invalid_grant', status: 401 }), host);
    expect(status).toHaveBeenCalledWith(500);
  });

  it('une erreur ordinaire avec un statut 4xx mais sans type d’analyseur reste un 500', () => {
    const { host, status } = faireHost();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    filtre.catch(Object.assign(new Error('boum'), { status: 404 }), host);
    expect(status).toHaveBeenCalledWith(500);
  });

  it('erreurs de validation : message[] préservé tel quel', () => {
    const { host, corps } = faireHost();
    filtre.catch(
      new BadRequestException({
        statusCode: 400,
        message: ['email invalide', 'nom requis'],
        error: 'Bad Request',
      }),
      host,
    );
    expect(corps().message).toEqual(['email invalide', 'nom requis']);
  });

  it('Prisma P2002 → 409 générique, aucun nom de colonne relayé', () => {
    const { host, status, json } = faireHost();
    const e = new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`email`)', {
      code: 'P2002',
      clientVersion: '5.22.0',
      meta: { target: ['email'] },
    });
    filtre.catch(e, host);

    expect(status).toHaveBeenCalledWith(409);
    const brut = JSON.stringify(json.mock.calls[0][0]);
    expect(brut).toContain('Cette ressource existe déjà.');
    expect(brut).not.toContain('email');
    expect(brut).not.toContain('constraint');
  });

  it('Prisma P2025 → 404 générique', () => {
    const { host, status, corps } = faireHost();
    filtre.catch(
      new Prisma.PrismaClientKnownRequestError('Record to update not found.', {
        code: 'P2025',
        clientVersion: '5.22.0',
      }),
      host,
    );
    expect(status).toHaveBeenCalledWith(404);
    expect(corps().message).toBe('Ressource introuvable.');
  });

  it('erreur inattendue → 500 générique, détail loggé côté serveur seulement', () => {
    const logSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { host, status, corps } = faireHost();

    filtre.catch(new Error('échec connexion table utilisateurs colonne motDePasseHash'), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(corps().message).toBe('Une erreur interne est survenue.');
    expect(JSON.stringify(corps())).not.toContain('motDePasseHash');
    expect(logSpy).toHaveBeenCalled();
    expect(reporter.report).toHaveBeenCalledWith(expect.objectContaining({ source: 'api', status: 500 }));
    logSpy.mockRestore();
  });

  it('5xx suivie avec le modèle de route, jamais l’adresse et son jeton', () => {
    const logSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const json = jest.fn();
    const req = {
      method: 'GET',
      url: '/api/devis-public/jeton-secret',
      path: '/api/devis-public/jeton-secret',
      route: { path: '/api/devis-public/:token' },
      user: { userId: 'u1', societeId: 's1' },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => ({ status: () => ({ json }) }), getRequest: () => req }),
    } as unknown as ArgumentsHost;

    filtre.catch(new Error('panne'), host);

    expect(reporter.report).toHaveBeenCalledWith(
      expect.objectContaining({ route: '/api/devis-public/:token', method: 'GET', userId: 'u1', companyId: 's1' }),
    );
    expect(JSON.stringify(reporter.report.mock.calls)).not.toContain('jeton-secret');
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('jeton-secret');
    logSpy.mockRestore();
  });

  it('erreur métier (4xx) : pas suivie', () => {
    const { host } = faireHost();
    filtre.catch(new NotFoundException('Projet introuvable'), host);
    expect(reporter.report).not.toHaveBeenCalled();
  });
});

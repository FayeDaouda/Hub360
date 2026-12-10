import type { INestApplication } from '@nestjs/common';
import { json, urlencoded } from 'express';

// Taille maximale du corps des requêtes. Les fichiers voyagent en data URI
// (transition avant le stockage objet) : 30 Mo par défaut, le plafond Express
// (100 ko) ne suffisant pas pour un dépôt. Les routes publiques ou de
// connexion qui ne reçoivent jamais de fichier sont bornées plus bas : un
// robot n'y fait plus lire 30 Mo au serveur (diagnostic du 10/12/2026).
// La candidature publique garde 30 Mo (CV et lettres), avec sa limite de 3
// envois par minute. Inverser la règle (petit plafond partout, 30 Mo sur les
// seules routes de dépôt) viendra avec le stockage objet.
export const LIMITE_CORPS_PAR_DEFAUT = '30mb';

export const LIMITES_CORPS: readonly { chemins: readonly string[]; limite: string }[] = [
  {
    // Connexion, double authentification, activation, mot de passe ; réponse
    // d'un client à un devis. Pas « auth/moi » : la photo de profil y passe.
    chemins: [
      'auth/login',
      'auth/double-facteur',
      'auth/activation',
      'auth/mot-de-passe-oublie',
      'auth/reinitialisation',
      'auth/mot-de-passe',
      'devis-public',
    ],
    limite: '1mb',
  },
  // Signature d'un contrat par le client : le tracé PNG va jusqu'à 2 Mo
  // (SignerContratDto).
  { chemins: ['contrats-public'], limite: '3mb' },
];

// À appeler avant tout autre middleware lisant le corps. Express monte un
// chemin par segments (« auth/mot-de-passe » ne couvre pas
// « auth/mot-de-passe-oublie ») ; le premier analyseur qui lit le corps
// l'emporte, les suivants le laissent tel quel.
export function appliquerLimitesCorps(app: INestApplication, prefixe: string) {
  for (const { chemins, limite } of LIMITES_CORPS) {
    for (const chemin of chemins) {
      app.use(`/${prefixe}/${chemin}`, json({ limit: limite }), urlencoded({ extended: true, limit: limite }));
    }
  }
  app.use(json({ limit: LIMITE_CORPS_PAR_DEFAUT }));
  app.use(urlencoded({ extended: true, limit: LIMITE_CORPS_PAR_DEFAUT }));
}

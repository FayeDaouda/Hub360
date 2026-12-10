import { useCallback, useState } from 'react';
import { ApiError } from './client-api';

// Sources facultatives d'un tableau de bord (« À valider », « À décider ») :
// chaque liste vient de sa propre route. Refusée faute de droit, ou absente
// pour ce compte, la source disparaît sans bruit ; en panne (réseau, serveur),
// l'écran doit le dire au lieu d'annoncer « tout est à jour » (diagnostic du
// 10/12/2026).

/** Refus ou absence attendus : la ligne disparaît, ce n'est pas une panne. */
export function estAbsenceNormale(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404);
}

export function useSourcesFacultatives() {
  const [enPanne, setEnPanne] = useState(false);
  // Incrémenté par « Réessayer » : à mettre dans les dépendances des chargements.
  const [essai, setEssai] = useState(0);
  // Chargements en cours, toutes sources confondues : tant qu'il en reste un,
  // l'écran ne peut pas affirmer que rien n'attend.
  const [enCours, setEnCours] = useState(0);
  const [demarre, setDemarre] = useState(false);

  // Gestionnaire d'échec d'une source : la vide toujours, et signale la panne
  // si ce n'est pas un refus attendu.
  const siEchec = useCallback(
    (vider: () => void) => (e: unknown) => {
      vider();
      if (!estAbsenceNormale(e)) setEnPanne(true);
    },
    [],
  );

  // Enveloppe le chargement d'une source (déjà muni de son .catch) pour le compter.
  const suivre = useCallback(function suivre<T>(chargement: Promise<T>): Promise<T> {
    setDemarre(true);
    setEnCours((n) => n + 1);
    return chargement.finally(() => setEnCours((n) => n - 1));
  }, []);

  const reessayer = useCallback(() => {
    setEnPanne(false);
    setEssai((n) => n + 1);
  }, []);

  return { enPanne, essai, siEchec, suivre, reessayer, chargement: !demarre || enCours > 0 };
}

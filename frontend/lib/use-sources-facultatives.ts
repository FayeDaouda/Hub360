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

  // Gestionnaire d'échec d'une source : la vide toujours, et signale la panne
  // si ce n'est pas un refus attendu.
  const siEchec = useCallback(
    (vider: () => void) => (e: unknown) => {
      vider();
      if (!estAbsenceNormale(e)) setEnPanne(true);
    },
    [],
  );

  const reessayer = useCallback(() => {
    setEnPanne(false);
    setEssai((n) => n + 1);
  }, []);

  return { enPanne, essai, siEchec, reessayer };
}

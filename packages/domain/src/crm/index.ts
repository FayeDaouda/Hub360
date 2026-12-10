import { GREY_CONCRETE_CRM } from './grey-concrete';
import type { CrmProfile } from './profile';

export * from './profile';
export * from './dossier-code';
export { GREY_CONCRETE_CRM };

// Une seule société a un CRM : son profil sert à toutes (comportement
// d'avant le lot 0). Le choix par société viendra avec le profil d'une
// deuxième société.
export const DEFAULT_CRM_PROFILE: CrmProfile = GREY_CONCRETE_CRM;

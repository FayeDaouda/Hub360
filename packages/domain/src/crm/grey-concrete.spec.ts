import { describe, expect, it } from 'vitest';
import { GREY_CONCRETE_CRM } from './grey-concrete';
import { CRM_ACTIONS, CRM_STATUSES, isSheetEditable, sheetCompleteness, type CrmSheetFields } from './profile';

const complete: CrmSheetFields = {
  code: 'CM_YOF.26',
  categorie: 'conception',
  localite: 'L1',
  surfaceTerrain: 350,
  nbPlanches: 3,
  client: { id: 'C1' },
  standing: 'moyen',
  gamme: 'milieu',
  programme: 'Villa Yoff',
};

describe('profil CRM Grey Concrete', () => {
  it('fiche complète : 9/9, rien ne manque', () => {
    expect(sheetCompleteness(GREY_CONCRETE_CRM, complete)).toEqual({ done: 9, total: 9, missing: [] });
  });

  it('champs manquants dans l’ordre de la fiche', () => {
    const lead = { ...complete, localite: null, client: null, programme: '  ', surfaceTerrain: 0 };
    expect(sheetCompleteness(GREY_CONCRETE_CRM, lead)).toEqual({
      done: 5,
      total: 9,
      missing: ['localisation', 'surface du terrain', 'client', 'programme'],
    });
  });

  it('fiche modifiable seulement en « nouveau projet »', () => {
    expect(CRM_STATUSES.filter((s) => isSheetEditable(GREY_CONCRETE_CRM, s))).toEqual(['nouveau_projet']);
  });

  it('chaque action part d’au moins un statut et mène à un autre', () => {
    for (const action of CRM_ACTIONS) {
      const rule = GREY_CONCRETE_CRM.actions[action];
      expect(rule.from.length).toBeGreaterThan(0);
      expect(rule.from).not.toContain(rule.to);
    }
  });

  it('onboard et perdu sont définitifs : aucune action n’en part', () => {
    const departs = CRM_ACTIONS.flatMap((a) => GREY_CONCRETE_CRM.actions[a].from);
    expect(departs).not.toContain('onboard');
    expect(departs).not.toContain('perdu');
  });

  it('code dossier CLIENT_LOC.AA', () => {
    expect(
      GREY_CONCRETE_CRM.dossierCode(
        { nom: 'Daouda Faye Sow', type: 'particulier' },
        'ALM',
        new Date('2026-06-15T00:00:00Z'),
      ),
    ).toBe('DFS_ALM.26');
  });
});

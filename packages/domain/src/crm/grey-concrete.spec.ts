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

  // Valeurs figées : le serveur exige exactement ces droits (cycle validé
  // sept. 2026, soumission à part le 31/10/2026). Un changement ici est un
  // changement de droits, à décider, pas un détail.
  it('table des actions : statuts, droit exigé, commentaire', () => {
    expect(GREY_CONCRETE_CRM.actions).toEqual({
      soumettre: {
        from: ['nouveau_projet'],
        to: 'en_validation',
        module: 'crm.soumission',
        level: 'ecriture',
        commentRequired: false,
      },
      valider: {
        from: ['en_validation'],
        to: 'offre_envoyee',
        module: 'finances_devis',
        level: 'validation',
        commentRequired: false,
      },
      renvoyer: {
        from: ['en_validation'],
        to: 'nouveau_projet',
        module: 'finances_devis',
        level: 'validation',
        commentRequired: true,
      },
      onboarder: {
        from: ['offre_envoyee'],
        to: 'onboard',
        module: 'crm.dossiers',
        level: 'ecriture',
        commentRequired: false,
      },
      refaire: {
        from: ['offre_envoyee'],
        to: 'nouveau_projet',
        module: 'crm.dossiers',
        level: 'ecriture',
        commentRequired: false,
      },
      perdre: {
        from: ['nouveau_projet', 'en_validation', 'offre_envoyee'],
        to: 'perdu',
        module: 'crm.dossiers',
        level: 'ecriture',
        commentRequired: true,
      },
    });
    expect(GREY_CONCRETE_CRM.ownerRole).toBe('Dir. GC');
  });

  it('profil gelé : aucune règle ne se modifie en mémoire', () => {
    expect(Object.isFrozen(GREY_CONCRETE_CRM)).toBe(true);
    expect(Object.isFrozen(GREY_CONCRETE_CRM.actions.valider)).toBe(true);
    expect(Object.isFrozen(GREY_CONCRETE_CRM.actions.perdre.from)).toBe(true);
    expect(Object.isFrozen(GREY_CONCRETE_CRM.requiredFields)).toBe(true);
    expect(() => {
      (GREY_CONCRETE_CRM.actions.valider as { level: string }).level = 'lecture';
    }).toThrow(TypeError);
  });

  it('aperçu du code pendant la saisie : « ??? » à la place de ce qui manque', () => {
    const date = new Date('2026-06-15T00:00:00Z');
    expect(GREY_CONCRETE_CRM.dossierCodePreview(null, null, date)).toBe('???_???.26');
    expect(GREY_CONCRETE_CRM.dossierCodePreview({ nom: '', type: 'particulier' }, 'ALM', date)).toBe('???_ALM.26');
    expect(GREY_CONCRETE_CRM.dossierCodePreview({ nom: 'Daouda Faye Sow', type: 'particulier' }, undefined, date)).toBe(
      'DFS_???.26',
    );
    expect(GREY_CONCRETE_CRM.dossierCodePreview({ nom: 'SCI Les Filaos', type: 'sci' }, 'ALM', date)).toBe(
      'FIL_ALM.26',
    );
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

import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsBus } from '../realtime/notifications.bus';
import type { PartsFactures } from '../projets/domaine/config';
import {
  type AjoutLigne,
  appliquer,
  appliquerLignes,
  type Changement,
  type ContenuGabarit,
  decrire,
  ErreurGabarit,
  libelleVersion,
  type RetraitLigne,
} from './gabarit';
import { CONGES, type DefinitionReglage, GABARITS_PAR_SOCIETE, normaliser, OBJECTIFS, REGLES } from './definitions';
import { reglesConges, type ReglesConges, versionAu } from '../rh/regles-conges';
import { formatDate, formatNumber, ROLE_CEO, ROLE_HR, todayIso } from '@hub/domain';

type Section = 'regles' | 'objectifs';
const CLES_REGLES_CONGES = CONGES.map((d) => d.cle);

// Date d'effet déjà atteinte : les soldes de l'année sont recalculés.
const retroactif = (effetLe: string, aujourdhui: string) =>
  effetLe <= aujourdhui ? " (rétroactif : soldes de l'année recalculés)" : '';
const DEFINITIONS: Record<Section, DefinitionReglage[]> = { regles: REGLES, objectifs: OBJECTIFS };

// Rendu lisible d'une valeur pour le journal.
function afficher(def: DefinitionReglage, v: unknown): string {
  if (v === null || v === undefined) return 'à fixer';
  const t = def.valeur;
  if (t.type === 'parts') return t.cles.map((k) => (v as Record<string, number>)[k]).join(' / ') + ' %';
  if (t.type === 'heures') return t.cles.map((k) => `${k} ${(v as Record<string, number>)[k]} h`).join(' · ');
  if (t.type === 'choix') {
    const o = t.options.find((x) => x.valeur === v);
    return o ? (o.enService ?? o.libelle.replace(' (défaut)', '')) : String(v);
  }
  if (t.type === 'dates')
    return (v as string[]).length ? (v as string[]).map((jour) => formatDate(jour)).join(', ') : 'aucun';
  if (t.type === 'zone') return `${(v as { de: number }).de} à ${(v as { a: number }).a} %`;
  if (t.type === 'pourcentage') return `${v} %`;
  if ((t.type === 'entier' || t.type === 'decimal') && t.unite) return `${formatNumber(Number(v))} ${t.unite}`;
  return String(v);
}

// Réglages du HUB (maquette du boss) : gabarit versionné, règles et délais,
// objectifs des indicateurs, journal. Toute modification exige un motif et
// entre au journal (qui alimentera le registre des décisions, Pilotage).
@Injectable()
export class ReglagesService {
  constructor(
    private prisma: PrismaService,
    private bus: NotificationsBus, // signal temps réel des notifications au CEO
  ) {}

  // `disponible` : la société a un gabarit et toutes les règles (Grey
  // Concrete). Sans gabarit, seules les règles RH communes à toutes les
  // sociétés (jours fériés, congés payés) sont réglables (10/12/2026).
  async lire(societeId: string) {
    const gabarits = await this.gabaritsDe(societeId);
    const [valeurs, conges, modifications] = await Promise.all([
      this.valeurs(societeId),
      this.congesEnService(societeId),
      this.prisma.journalReglage.count({ where: { societeId } }),
    ]);
    const vue = (d: DefinitionReglage) => ({
      cle: d.cle,
      libelle: d.libelle,
      valeur: d.valeur,
      aide: d.aide,
      appliquee: d.appliquee,
      propose: d.propose ?? null,
      enService: valeurs.has(d.cle) ? valeurs.get(d.cle) : d.defaut,
    });
    if (!gabarits) {
      return {
        disponible: false as const,
        regles: REGLES.filter((d) => d.toutesSocietes).map(vue),
        conges,
        modifications,
      };
    }
    const versions = await Promise.all(gabarits.map((g) => this.versionEnService(societeId, g.code, g.contenu)));
    return {
      disponible: true as const,
      gabarits: versions.map((v) => ({
        code: v.code,
        numero: v.numero,
        libelle: v.libelle,
        contenu: v.contenu as unknown as ContenuGabarit,
        creeLe: v.createdAt,
        // Aucun projet n'est encore ouvert sur une version : l'instanciation
        // du gabarit dans les projets est l'étape suivante.
        projets: 0,
      })),
      regles: REGLES.map(vue),
      objectifs: OBJECTIFS.map(vue),
      conges,
      modifications,
    };
  }

  // Bloc « Congés payés » : valeur en vigueur aujourd'hui (et depuis quand),
  // valeurs programmées, et toutes les versions actives (`versions`, avec
  // `defaut`) : l'écran en déduit la valeur en vigueur à la date d'effet
  // choisie, comme le serveur à l'enregistrement (majConges).
  private async congesEnService(societeId: string) {
    const versions = await this.prisma.versionReglage.findMany({
      where: { societeId, cle: { in: CLES_REGLES_CONGES }, annuleLe: null },
      // PostgreSQL range les NULL en dernier : « depuis l'origine » d'abord.
      orderBy: { effetLe: { sort: 'asc', nulls: 'first' } },
      select: { id: true, cle: true, valeur: true, effetLe: true, motif: true },
    });
    const aujourdhui = todayIso();
    return CONGES.map((d) => {
      const siennes = versions.filter((v) => v.cle === d.cle);
      const enVigueur = versionAu(siennes, aujourdhui);
      return {
        cle: d.cle,
        libelle: d.libelle,
        valeur: d.valeur,
        aide: d.aide,
        appliquee: d.appliquee,
        source: d.source ?? null,
        alerteSous: d.alerteSous ?? null,
        enService: enVigueur ? enVigueur.valeur : d.defaut,
        // Date d'effet de la valeur en service ; null = depuis l'origine.
        depuisLe: enVigueur?.effetLe ?? null,
        defaut: d.defaut,
        // effetLe null = depuis l'origine ; ordre chronologique.
        versions: siennes.map((v) => ({ id: v.id, valeur: v.valeur, effetLe: v.effetLe })),
        programmees: siennes
          .filter((v) => v.effetLe !== null && v.effetLe > aujourdhui)
          .map((v) => ({ id: v.id, valeur: v.valeur, effetLe: v.effetLe!, motif: v.motif })),
      };
    });
  }

  async journal(societeId: string) {
    const lignes = await this.prisma.journalReglage.findMany({
      where: { societeId },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true,
        lot: true,
        section: true,
        libelle: true,
        motif: true,
        parId: true,
        effetLe: true,
        createdAt: true,
      },
    });
    // parId est un audit sans FK : nom résolu à la lecture (compte supprimé → null).
    const ids = [...new Set(lignes.flatMap((l) => (l.parId ? [l.parId] : [])))];
    const comptes = await this.prisma.utilisateur.findMany({
      where: { id: { in: ids } },
      select: { id: true, prenom: true, nom: true },
    });
    const noms = new Map(comptes.map((c) => [c.id, `${c.prenom} ${c.nom}`.trim()]));
    return lignes.map(({ parId, ...l }) => ({ ...l, par: parId ? (noms.get(parId) ?? null) : null }));
  }

  // Un enregistrement = une nouvelle version (jamais de réécriture).
  async majGabarit(
    societeId: string,
    userId: string,
    code: string,
    corps: {
      depuis: number;
      motif: string;
      changements: Changement[];
      ajouts?: AjoutLigne[];
      retraits?: RetraitLigne[];
    },
  ) {
    const g = (await this.gabaritsDe(societeId))?.find((x) => x.code === code);
    if (!g) throw new NotFoundException('Gabarit inconnu.');
    const actuelle = await this.versionEnService(societeId, code, g.contenu);
    if (corps.depuis !== actuelle.numero) {
      throw new ConflictException(`Le gabarit est passé en ${actuelle.libelle} entre-temps : recharge la page.`);
    }
    // Lignes retirées et ajoutées d'abord (01/11/2026), puis les champs.
    let lignes: ReturnType<typeof appliquerLignes>;
    let resultat: ReturnType<typeof appliquer>;
    try {
      lignes = appliquerLignes(actuelle.contenu as unknown as ContenuGabarit, corps.ajouts ?? [], corps.retraits ?? []);
      resultat = appliquer(lignes.contenu, corps.changements);
    } catch (e) {
      if (e instanceof ErreurGabarit) throw new BadRequestException(e.message);
      throw e;
    }
    if (!resultat.appliques.length && !lignes.appliques.length) {
      throw new BadRequestException('Aucune modification à enregistrer.');
    }

    const numero = actuelle.numero + 1;
    const libelle = libelleVersion(numero);
    const lot = randomUUID();
    const motif = corps.motif.trim();
    try {
      await this.prisma.$transaction([
        this.prisma.gabaritVersion.create({
          data: {
            societeId,
            code,
            numero,
            libelle,
            contenu: resultat.contenu as unknown as Prisma.InputJsonValue,
            motif,
            creeParId: userId,
          },
        }),
        this.prisma.journalReglage.createMany({
          data: [
            ...lignes.appliques.map((l) => ({
              societeId,
              lot,
              section: 'gabarit',
              cle: `${code}:${l.cle}`,
              libelle: `${code} ${libelle} · ${l.libelle}`,
              avant: l.avant ?? Prisma.JsonNull,
              apres: l.apres ?? Prisma.JsonNull,
              motif,
              parId: userId,
            })),
            ...resultat.appliques.map((ch) => ({
              societeId,
              lot,
              section: 'gabarit',
              cle: `${code}:${ch.carte}${ch.tache ? `:${ch.tache}` : ''}:${ch.champ}`,
              libelle: `${code} ${libelle} · ${decrire(ch)}`,
              avant: ch.avant,
              apres: ch.valeur,
              motif,
              parId: userId,
            })),
          ],
        }),
      ]);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Le gabarit a été modifié entre-temps : recharge la page.');
      }
      throw e;
    }
    return this.lire(societeId);
  }

  async majValeurs(
    societeId: string,
    userId: string,
    section: Section,
    corps: { motif: string; valeurs: Record<string, unknown> },
  ) {
    // Sans gabarit, seules les règles communes à toutes les sociétés.
    const complets = !!(await this.gabaritsDe(societeId));
    const defs = DEFINITIONS[section];
    const actuelles = await this.valeurs(societeId);
    const changements: { def: DefinitionReglage; avant: unknown; apres: unknown }[] = [];
    for (const [cle, brute] of Object.entries(corps.valeurs)) {
      const def = defs.find((d) => d.cle === cle);
      if (!def) throw new BadRequestException(`Réglage inconnu : ${cle}.`);
      if (!complets && !def.toutesSocietes) throw new NotFoundException('Réglages non définis pour cette société.');
      let apres: unknown;
      try {
        apres = normaliser(def, brute);
      } catch (e) {
        throw new BadRequestException(e instanceof Error ? e.message : 'Valeur invalide.');
      }
      const avant = actuelles.has(cle) ? actuelles.get(cle) : def.defaut;
      if (JSON.stringify(avant) !== JSON.stringify(apres)) changements.push({ def, avant, apres });
    }
    if (!changements.length) throw new BadRequestException('Aucune modification à enregistrer.');

    const lot = randomUUID();
    const motif = corps.motif.trim();
    const json = (v: unknown) => (v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue));
    await this.prisma.$transaction([
      ...changements.map((c) =>
        this.prisma.reglageSociete.upsert({
          where: { societeId_cle: { societeId, cle: c.def.cle } },
          create: { societeId, cle: c.def.cle, valeur: json(c.apres), majParId: userId },
          update: { valeur: json(c.apres), majParId: userId },
        }),
      ),
      this.prisma.journalReglage.createMany({
        data: changements.map((c) => ({
          societeId,
          lot,
          section,
          cle: c.def.cle,
          libelle: `${c.def.libelle} : ${afficher(c.def, c.avant)} → ${afficher(c.def, c.apres)}`,
          avant: json(c.avant),
          apres: json(c.apres),
          motif,
          parId: userId,
        })),
      }),
    ]);
    // Seuil de gouvernance changé : le CEO est prévenu (le journal garde le
    // détail). Créée ici, sans NotificationsService (qui dépend des Réglages).
    const gouvernance = changements.filter((c) => c.def.gouvernance);
    if (gouvernance.length) {
      const ceo = await this.prisma.utilisateurSocieteRole.findMany({
        where: {
          societeId,
          role: { nom: ROLE_CEO, supprimeLe: null, OR: [{ societeId }, { societeId: null }] },
          utilisateur: { actif: true },
        },
        select: { utilisateurId: true },
      });
      const destinataires = [...new Set(ceo.map((x) => x.utilisateurId))].filter((id) => id !== userId);
      if (destinataires.length) {
        await this.prisma.notification.createMany({
          data: destinataires.flatMap((destinataireId) =>
            gouvernance.map((c) => ({
              societeId,
              destinataireId,
              type: 'reglage_gouvernance_modifie' as const,
              titre: `Seuil modifié dans Réglages · ${c.def.libelle} : ${afficher(c.def, c.avant)} → ${afficher(c.def, c.apres)} · motif : ${motif}`,
              parId: userId,
            })),
          ),
        });
        this.bus.signal(societeId, destinataires);
      }
    }
    return this.lire(societeId);
  }

  // Congés payés (10/12/2026) : chaque valeur enregistrée devient une version
  // datée — jamais de réécriture. Date d'effet : le 1er d'un mois, du 1er
  // janvier de l'année en cours (les années closes sont figées) à la fin de
  // l'année + 2. Une valeur déjà présente à cette date est REMPLACÉE
  // (l'ancienne marquée annulée, tracée) : une erreur se corrige tant que
  // l'année n'est pas close (revues du 10/12/2026).
  async majConges(
    societeId: string,
    userId: string,
    corps: { motif: string; effetLe: string; valeurs: Record<string, unknown> },
  ) {
    const { effetLe } = corps;
    const aujourdhui = todayIso();
    const annee = Number(aujourdhui.slice(0, 4));
    if (!/^\d{4}-\d{2}-01$/.test(effetLe) || Number.isNaN(Date.parse(`${effetLe}T00:00:00Z`))) {
      throw new BadRequestException("Date d'effet : le 1er d'un mois est attendu.");
    }
    if (effetLe < `${annee}-01-01`) {
      throw new BadRequestException(
        `Date d'effet : au plus tôt le 01/01/${annee}. Les années closes ne se réécrivent pas.`,
      );
    }
    if (effetLe > `${annee + 2}-12-01`) {
      throw new BadRequestException(`Date d'effet : au plus tard le 01/12/${annee + 2}.`);
    }
    const versions = await this.prisma.versionReglage.findMany({
      where: { societeId, cle: { in: CLES_REGLES_CONGES }, annuleLe: null },
      select: { id: true, cle: true, valeur: true, effetLe: true },
    });
    const changements: { def: DefinitionReglage; avant: unknown; apres: unknown; remplace: string | null }[] = [];
    for (const [cle, brute] of Object.entries(corps.valeurs)) {
      const def = CONGES.find((d) => d.cle === cle);
      if (!def) throw new BadRequestException(`Réglage inconnu : ${cle}.`);
      let apres: unknown;
      try {
        apres = normaliser(def, brute);
      } catch (e) {
        throw new BadRequestException(e instanceof Error ? e.message : 'Valeur invalide.');
      }
      const siennes = versions.filter((v) => v.cle === cle);
      const avant = versionAu(siennes, effetLe)?.valeur ?? def.defaut;
      if (JSON.stringify(avant) === JSON.stringify(apres)) continue;
      const remplace = siennes.find((v) => v.effetLe === effetLe)?.id ?? null;
      changements.push({ def, avant, apres, remplace });
    }
    if (!changements.length) throw new BadRequestException('Aucune modification à enregistrer.');

    const lot = randomUUID();
    const motif = corps.motif.trim();
    const libelle = (c: (typeof changements)[number]) =>
      `${c.def.libelle} : ${c.remplace ? 'correction, ' : ''}passe de ${afficher(c.def, c.avant)} à ${afficher(c.def, c.apres)} à compter du ${formatDate(effetLe)}${retroactif(effetLe, aujourdhui)}`;
    const remplacees = changements.flatMap((c) => (c.remplace ? [c.remplace] : []));
    try {
      await this.prisma.$transaction([
        // D'abord les valeurs remplacées (l'index unique partiel ne tient
        // compte que des versions non annulées).
        ...remplacees.map((id) =>
          this.prisma.versionReglage.update({
            where: { id, annuleLe: null },
            data: { annuleLe: new Date(), annuleParId: userId },
          }),
        ),
        this.prisma.versionReglage.createMany({
          data: changements.map((c) => ({
            societeId,
            cle: c.def.cle,
            valeur: c.apres as Prisma.InputJsonValue,
            effetLe,
            motif,
            creeParId: userId,
          })),
        }),
        this.prisma.journalReglage.createMany({
          data: changements.map((c) => ({
            societeId,
            lot,
            section: 'conges',
            cle: c.def.cle,
            libelle: libelle(c),
            avant: c.avant as Prisma.InputJsonValue,
            apres: c.apres as Prisma.InputJsonValue,
            effetLe,
            motif,
            parId: userId,
          })),
        }),
      ]);
    } catch (e) {
      // Index unique partiel, ou valeur remplacée annulée entre-temps.
      if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2002' || e.code === 'P2025')) {
        throw new ConflictException('Les congés payés ont été modifiés entre-temps : recharge la page.');
      }
      throw e;
    }
    await this.prevenirConges(societeId, userId, changements.map(libelle), motif);
    return this.lire(societeId);
  }

  // Valeur datée annulée (marquée, jamais effacée), programmée ou déjà en
  // vigueur dans l'année en cours ; la valeur précédente s'applique de
  // nouveau. Ni une année close, ni la valeur « depuis l'origine ».
  async annulerConges(societeId: string, userId: string, id: string, motif: string) {
    const v = await this.prisma.versionReglage.findFirst({
      where: { id, societeId, cle: { in: CLES_REGLES_CONGES }, annuleLe: null },
    });
    if (!v) throw new NotFoundException('Valeur introuvable.');
    const aujourdhui = todayIso();
    if (!v.effetLe || v.effetLe < `${aujourdhui.slice(0, 4)}-01-01`) {
      throw new ConflictException(
        "Cette valeur s'applique à une année close : programme une nouvelle valeur à la place.",
      );
    }
    const def = CONGES.find((d) => d.cle === v.cle)!;
    const texte = `${def.libelle} : ${afficher(def, v.valeur)} à compter du ${formatDate(v.effetLe)}, annulé${retroactif(v.effetLe, aujourdhui)}`;
    try {
      await this.prisma.$transaction([
        this.prisma.versionReglage.update({
          where: { id, annuleLe: null },
          data: { annuleLe: new Date(), annuleParId: userId },
        }),
        this.prisma.journalReglage.create({
          data: {
            societeId,
            lot: randomUUID(),
            section: 'conges',
            cle: v.cle,
            libelle: texte,
            avant: v.valeur as Prisma.InputJsonValue,
            apres: Prisma.JsonNull,
            effetLe: v.effetLe,
            motif: motif.trim(),
            parId: userId,
          },
        }),
      ]);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
        throw new ConflictException('Valeur déjà annulée entre-temps : recharge la page.');
      }
      throw e;
    }
    await this.prevenirConges(societeId, userId, [texte], motif.trim());
    return this.lire(societeId);
  }

  // Règle de congés changée : la RH et le CEO de la société sont prévenus
  // (cadrage du 10/12/2026), pas l'auteur lui-même — une notification par
  // enregistrement, qui liste les changements.
  private async prevenirConges(societeId: string, userId: string, changements: string[], motif: string) {
    const titulaires = await this.prisma.utilisateurSocieteRole.findMany({
      where: {
        societeId,
        role: { nom: { in: [ROLE_HR, ROLE_CEO] }, supprimeLe: null, OR: [{ societeId }, { societeId: null }] },
        utilisateur: { actif: true },
      },
      select: { utilisateurId: true },
    });
    const destinataires = [...new Set(titulaires.map((x) => x.utilisateurId))].filter((id) => id !== userId);
    if (!destinataires.length) return;
    const titre = `Congés payés modifiés dans Réglages · ${changements.join(' ; ')} · motif : ${motif}`;
    await this.prisma.notification.createMany({
      data: destinataires.map((destinataireId) => ({
        societeId,
        destinataireId,
        type: 'reglage_conges_modifie' as const,
        titre,
        parId: userId,
      })),
    });
    this.bus.signal(societeId, destinataires);
  }

  // --- Lecture par les autres modules --------------------------------------------
  // Règles de congés payés par société (versions non annulées).
  async reglesConges(societeIds: string[]): Promise<Map<string, ReglesConges>> {
    const ids = [...new Set(societeIds)];
    const versions = await this.prisma.versionReglage.findMany({
      where: { societeId: { in: ids }, cle: { in: CLES_REGLES_CONGES }, annuleLe: null },
      select: { societeId: true, cle: true, effetLe: true, valeur: true },
    });
    return new Map(ids.map((id) => [id, reglesConges(versions.filter((v) => v.societeId === id))]));
  }

  // Jours fériés en service par société (vide si la société n'en a pas).
  async joursFeries(societeIds: string[]): Promise<Map<string, Set<string>>> {
    const lignes = await this.prisma.reglageSociete.findMany({
      where: { societeId: { in: [...new Set(societeIds)] }, cle: 'jours_feries' },
    });
    const parSociete = new Map(lignes.map((l) => [l.societeId, new Set(l.valeur as string[])]));
    return new Map(societeIds.map((id) => [id, parSociete.get(id) ?? new Set<string>()]));
  }

  // Valeur en service d'une règle ou d'un objectif (réglage, sinon valeur
  // par défaut).
  async regle<T>(societeId: string, cle: string): Promise<T> {
    const def = [...REGLES, ...OBJECTIFS].find((d) => d.cle === cle);
    if (!def) throw new Error(`Règle inconnue : ${cle}`);
    const l = await this.prisma.reglageSociete.findUnique({ where: { societeId_cle: { societeId, cle } } });
    return (l ? l.valeur : def.defaut) as T;
  }

  // Version en service d'un gabarit de la société (ouverture d'un projet) ;
  // null si la société n'a pas ce gabarit.
  async gabaritEnService(societeId: string, code: string) {
    const g = (await this.gabaritsDe(societeId))?.find((x) => x.code === code);
    return g ? this.versionEnService(societeId, code, g.contenu) : null;
  }

  // Parts F1 / F2 / F3 en service.
  partsFactures(societeId: string): Promise<PartsFactures> {
    return this.regle<PartsFactures>(societeId, 'parts_factures');
  }

  // --- internes ---------------------------------------------------------------------
  private async gabaritsDe(societeId: string) {
    const s = await this.prisma.societe.findUnique({ where: { id: societeId }, select: { slug: true } });
    return s ? (GABARITS_PAR_SOCIETE[s.slug] ?? null) : null;
  }

  private async valeurs(societeId: string): Promise<Map<string, unknown>> {
    const lignes = await this.prisma.reglageSociete.findMany({ where: { societeId } });
    return new Map(lignes.map((l) => [l.cle, l.valeur]));
  }

  // Version la plus récente ; bêta 1.0 est créée à la première lecture depuis
  // le gabarit par défaut (course entre deux lectures : contrainte d'unicité).
  private async versionEnService(societeId: string, code: string, defaut: ContenuGabarit) {
    const derniere = () =>
      this.prisma.gabaritVersion.findFirst({ where: { societeId, code }, orderBy: { numero: 'desc' } });
    const v = await derniere();
    if (v) return v;
    try {
      return await this.prisma.gabaritVersion.create({
        data: {
          societeId,
          code,
          numero: 0,
          libelle: libelleVersion(0),
          contenu: defaut as unknown as Prisma.InputJsonValue,
          motif: 'Mise en service',
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return (await derniere())!;
      throw e;
    }
  }
}

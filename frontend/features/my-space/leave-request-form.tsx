'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { deposerAbsence, getSuppleants, LIBELLE_TYPE_ABSENCE, type Suppleant } from '@/lib/demandes';
import { formatDate, formatNumber, todayIso } from '@hub/domain';
import type { SoldeConges, TypeAbsence } from '@/lib/types';
import { Field, FieldError } from '@/components/ui/field';
import { AttachmentBox, errorMessage, maskDayInput, parseDayInput, type Attachment } from './request-parts';

// Demande d'absence ou de congé : envoyée au N+1, puis à la RH.
export function LeaveRequestForm({
  slug,
  balance,
  onDone,
}: {
  slug: string;
  balance: SoldeConges;
  onDone: () => void;
}) {
  const [type, setType] = useState<TypeAbsence>('conge_paye');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [motif, setMotif] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [state, setState] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null });
  // Dir. GC (revue du 21/10/2026) : qui tient sa place pendant l'absence.
  const [deputies, setDeputies] = useState<Suppleant[]>([]);
  const [deputyId, setDeputyId] = useState('');
  useEffect(() => {
    getSuppleants(slug)
      .then(setDeputies)
      .catch(() => setDeputies([]));
  }, [slug]);
  const isoStart = parseDayInput(start);
  const isoEnd = parseDayInput(end);
  const motifRequired = type !== 'conge_paye';
  // Délai de pose (Réglages › Congés payés) : le serveur refuse aussi ; ici,
  // on prévient avant l'envoi. Une maladie ou une permission n'est jamais bloquée.
  const { posable } = balance;
  const sansEntree = posable.raison === 'sans_entree';
  const posableDans = posable.aPartirDu && posable.aPartirDu > todayIso() ? posable.aPartirDu : null;
  const tropTot = type === 'conge_paye' && (sansEntree || (!!posableDans && !!isoStart && isoStart < posableDans));
  const ready = !!isoStart && !!isoEnd && (!motifRequired || !!motif.trim()) && !tropTot;

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!isoStart || !isoEnd) return;
    setState({ sending: true, error: null });
    try {
      await deposerAbsence(slug, {
        type,
        dateDebut: isoStart,
        dateFin: isoEnd,
        commentaire: motif.trim() || undefined,
        justificatif: files[0],
        suppleantId: deputyId || undefined,
      });
      setStart('');
      setEnd('');
      setMotif('');
      setFiles([]);
      setState({ sending: false, error: null });
      onDone();
    } catch (err) {
      setState({ sending: false, error: errorMessage(err, 'Demande non envoyée.') });
    }
  }

  return (
    <form className="panel glass-panel dmd-section" onSubmit={send}>
      <h2 className="dmd-titre">Demander une absence ou un congé</h2>
      <p className="dmd-note">
        Restant : <strong>{formatNumber(balance.disponible)} j</strong>
        {balance.enAttente > 0 && ` (dont ${formatNumber(balance.enAttente)} j en attente de décision, réservés)`}.
        Décompte en {balance.decompte.libelle}, hors jours fériés.
      </p>
      {sansEntree ? (
        <p className="me-consigne">
          Votre date d’entrée n’est pas renseignée : vous ne pouvez pas encore poser de congé payé. Voyez avec la RH.
          Les autres absences restent possibles.
        </p>
      ) : (
        posableDans && (
          <p className="dmd-note">
            Vos congés payés peuvent commencer à partir du <strong>{formatDate(posableDans)}</strong>
            {posable.raison === 'douze_mois' ? ' (12 mois après votre entrée)' : ' (après votre période d’essai)'}. Vous
            pouvez déjà en faire la demande pour des dates à partir de celle-ci ; vous acquérez vos jours dès votre
            entrée.
          </p>
        )
      )}
      <Field label="Type">
        <select className="field-input" value={type} onChange={(e) => setType(e.target.value as TypeAbsence)}>
          {Object.entries(LIBELLE_TYPE_ABSENCE).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </Field>
      <div className="rh-grille">
        <Field label="Du">
          <input
            className="field-input"
            inputMode="numeric"
            placeholder="JJ/MM/AAAA"
            value={start}
            onChange={(e) => setStart(maskDayInput(e.target.value))}
          />
        </Field>
        <Field label="Au (inclus)">
          <input
            className="field-input"
            inputMode="numeric"
            placeholder="JJ/MM/AAAA"
            value={end}
            onChange={(e) => setEnd(maskDayInput(e.target.value))}
          />
        </Field>
      </div>
      <Field label="Motif">
        <textarea
          className="field-input"
          rows={2}
          maxLength={1000}
          placeholder={motifRequired ? 'Obligatoire pour ce type d’absence' : 'Facultatif pour un congé payé'}
          value={motif}
          onChange={(e) => setMotif(e.target.value)}
        />
      </Field>
      <AttachmentBox
        label="Justificatif joint"
        files={files}
        onChange={setFiles}
        onError={(m) => setState({ sending: false, error: m })}
      />
      {deputies.length > 0 && (
        <Field label="Suppléant pendant votre absence">
          <select className="field-input" value={deputyId} onChange={(e) => setDeputyId(e.target.value)}>
            <option value="">Le CTO (par défaut)</option>
            {deputies.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nom} · {s.role.replace(/\s*\(transverse\)$/, '')}
              </option>
            ))}
          </select>
          <span className="cell-sub">
            Remises, prolongations et TS lui reviennent tant que votre absence validée dure ; il est prévenu dès
            l’envoi.
          </span>
        </Field>
      )}
      {/* Seulement une date complète mais invalide (pas avant toute saisie). */}
      {((start.length === 10 && !isoStart) || (end.length === 10 && !isoEnd)) && (
        <p className="me-consigne">Date invalide : JJ/MM/AAAA.</p>
      )}
      {tropTot && !sansEntree && (
        <p className="me-consigne">
          Un congé payé ne peut pas commencer avant le {formatDate(posableDans!)}. Pour une autre absence, choisissez le
          type correspondant.
        </p>
      )}
      {state.error && <FieldError>{state.error}</FieldError>}
      <button type="submit" className="btn-primary me-envoyer" disabled={state.sending || !ready}>
        {state.sending ? 'Envoi…' : 'Envoyer à mon N+1'}
      </button>
      <p className="dmd-note me-pied">
        Circuit : vous → votre N+1 (décision) → RH Holding (validation finale et paie).
      </p>
    </form>
  );
}

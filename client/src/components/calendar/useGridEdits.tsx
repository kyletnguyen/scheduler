import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { ApiError, createAssignment, deleteAssignment, updateAssignment, type AssignmentPatch } from '../../api/schedules';
import { explainAssignError } from '../../utils/assignErrors';
import { formatDayLabel } from '../../utils/availability';
import type { Employee, ScheduleAssignment } from '../../types';

interface UndoEntry { id: number; label: string; run: () => Promise<void> }

export interface NewAssignment { employee_id: number; shift_id: number; date: string; station_id: number | null }

/** Re-create a removed assignment (force: it existed a moment ago), restoring lock/activity. */
async function restore(a: ScheduleAssignment): Promise<void> {
  const created = await createAssignment({ employee_id: a.employee_id, shift_id: a.shift_id, date: a.date, station_id: a.station_id ?? null, force: true });
  const patch: AssignmentPatch = {};
  if (a.locked) patch.locked = true;
  if (a.activity && a.activity !== 'work') patch.activity = a.activity;
  if (Object.keys(patch).length) await updateAssignment(created.id, patch);
}


/**
 * Grid edits with an undo stack (Ctrl+Z, or the toast's Undo button): assign, move, lock,
 * remove, and multi-step fixes. Every change goes through the existing API, so the server
 * still validates it (qualification, CLS-only, leave, blocked days…).
 */
export function useGridEdits(month: string) {
  const qc = useQueryClient();
  const stack = useRef<UndoEntry[]>([]);
  const seq = useRef(0);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['schedule', month] });
    qc.invalidateQueries({ queryKey: ['warnings', month] });
  }, [qc, month]);

  const runUndo = useCallback(async (entry: UndoEntry) => {
    stack.current = stack.current.filter(e => e.id !== entry.id);
    setBusy(true);
    try {
      await entry.run();
      toast.success(`Undone: ${entry.label}`);
    } catch (err) {
      toast.error(`Could not undo: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      refresh();
    }
  }, [refresh]);

  /** Record a change; show a toast with an Undo button. */
  const record = useCallback((label: string, run: () => Promise<void>) => {
    const entry: UndoEntry = { id: ++seq.current, label, run };
    stack.current = [...stack.current.slice(-49), entry];
    toast(t => (
      <span className="flex items-center gap-3 text-sm">
        <span>{label}</span>
        <button
          className="font-semibold hover:underline shrink-0 min-h-[32px] text-[#1f4fd6]"
          onClick={() => { toast.dismiss(t.id); void runUndo(entry); }}
        >
          Undo
        </button>
      </span>
    ), { duration: 6000 });
  }, [runUndo]);

  const undo = useCallback(() => {
    const entry = stack.current[stack.current.length - 1];
    if (!entry) { toast('Nothing to undo'); return; }
    void runUndo(entry);
  }, [runUndo]);

  const guard = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    try { return await fn(); } finally { setBusy(false); refresh(); }
  }, [refresh]);

  const create = useCallback(async (emp: Employee, data: NewAssignment, what: string, force = false): Promise<boolean> => {
    try {
      const created = await guard(() => createAssignment({ ...data, force }));
      if (!created) return false;
      record(`Added ${emp.name} · ${what} · ${formatDayLabel(data.date)}`, () => deleteAssignment(created.id));
      return true;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : undefined;
      const ex = explainAssignError(status, err instanceof Error ? err.message : String(err), { employeeName: emp.name });
      if (ex.overridable) {
        toast(t => (
          <span className="flex items-center gap-3 text-sm">
            <span>{ex.message}</span>
            <button className="font-semibold hover:underline shrink-0 min-h-[32px] text-[#1f4fd6]" onClick={() => { toast.dismiss(t.id); void create(emp, data, what, true); }}>
              Assign anyway
            </button>
          </span>
        ), { duration: 8000 });
      } else toast.error(ex.message);
      return false;
    }
  }, [guard, record]);

  const move = useCallback(async (emp: Employee, a: ScheduleAssignment, stationId: number, label: string): Promise<boolean> => {
    try {
      await guard(() => updateAssignment(a.id, { station_id: stationId }));
      const back = a.station_id ?? null;
      record(label, async () => { await updateAssignment(a.id, { station_id: back }); });
      return true;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : undefined;
      toast.error(explainAssignError(status, err instanceof Error ? err.message : String(err), { employeeName: emp.name }).message);
      return false;
    }
  }, [guard, record]);

  const setLocked = useCallback(async (emp: Employee, a: ScheduleAssignment, locked: boolean) => {
    try {
      await guard(() => updateAssignment(a.id, { locked }));
      record(`${locked ? 'Locked' : 'Unlocked'} ${emp.name} · ${formatDayLabel(a.date)}`, async () => { await updateAssignment(a.id, { locked: !locked }); });
    } catch (err) {
      toast.error(`Could not ${locked ? 'lock' : 'unlock'}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [guard, record]);

  const remove = useCallback(async (emp: Employee, a: ScheduleAssignment, what: string) => {
    try {
      await guard(() => deleteAssignment(a.id));
      record(`Removed ${emp.name} · ${what} · ${formatDayLabel(a.date)}`, () => restore(a));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove');
    }
  }, [guard, record]);

  /**
   * Several moves / call-ins as one change (one undo). Stops at the first failure and
   * rolls back what was done.
   */
  const applySteps = useCallback(async (label: string, steps: { run: () => Promise<() => Promise<void>> }[]) => {
    const undos: (() => Promise<void>)[] = [];
    setBusy(true);
    try {
      for (const s of steps) undos.unshift(await s.run());
      record(label, async () => { for (const u of undos) await u(); });
    } catch (err) {
      for (const u of undos) { try { await u(); } catch { /* best effort */ } }
      const status = err instanceof ApiError ? err.status : undefined;
      toast.error(explainAssignError(status, err instanceof Error ? err.message : String(err)).message);
    } finally {
      setBusy(false);
      refresh();
    }
  }, [record, refresh]);

  return { busy, create, move, setLocked, remove, undo, applySteps };
}

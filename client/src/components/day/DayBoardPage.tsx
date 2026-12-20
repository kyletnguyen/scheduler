import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useEmployees } from '../../hooks/useEmployees';
import { useStations } from '../../hooks/useStations';
import { useShifts } from '../../hooks/useSchedule';
import { useSettings } from '../../hooks/usePolicy';
import { fetchSchedule } from '../../api/schedules';
import { fetchTimeOff } from '../../api/timeOff';
import { HttpError } from '../../api/http';
import { patchAssignment, placeAssignment, removeAssignment } from '../../api/assignments';
import { buildDayBoard, dayStatus, weekOf, type BoardColumn, type BoardPerson, type DayBoard } from '../../utils/dayBoard';
import { stationEligibilityFor, type StationInfo } from '../../utils/availability';
import { explainAssignError } from '../../utils/assignErrors';
import { chipStyle } from '../../utils/stationStyles';
import type { AssignmentWithMeta, Employee, TimeOffWithLeave } from '../../types';
import { LockGlyph } from '../calendar/Chips';
import { ROLE_CHIP, btnPrimary, btnSecondary, critBox, h1, muted, seg, segGroup, warnBox } from '../layout/styles';

const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const validDate = (d: string | undefined) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const dowOf = (date: string) => new Date(date + 'T00:00:00Z').getUTCDay();
function longDate(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${DOW_LONG[dowOf(date)]}, ${MONTH_LONG[m - 1]} ${d}`;
}

/** A selected person: someone already on this shift (move), or someone from a lane (call in). */
type Selection =
  | { kind: 'placed'; person: BoardPerson }
  | { kind: 'lane'; employee: Employee; overridable?: boolean; reasons?: string[] };

/** One step the Undo button can reverse. */
type UndoStep =
  | { kind: 'move'; assignmentId: number; from: number | null; label: string }
  | { kind: 'add'; assignmentId: number; label: string }
  | { kind: 'lock'; assignmentId: number; locked: boolean; label: string }
  | { kind: 'remove'; employeeId: number; shiftId: number; stationId: number | null; label: string };

interface Problem {
  message: string;
  retry?: () => void;
}

function RoleChip({ role }: { role: string }) {
  const r = ROLE_CHIP[role] ?? ROLE_CHIP.cls;
  return <span className="text-xs font-bold px-2 py-0.5 rounded-full shrink-0" style={{ backgroundColor: r.bg, color: r.fg }}>{r.label}</span>;
}

const LOCK_TIP = 'Locked: Auto-Generate never changes this cell';

function PersonCard({ p, selected, onSelect, onToggleLock, busy }: { p: BoardPerson; selected: boolean; onSelect: () => void; onToggleLock: () => void; busy: boolean }) {
  const locked = !!p.assignment.locked;
  return (
    <div
      className={`flex items-stretch rounded-lg border bg-white ${
        selected ? 'border-[#1f4fd6] ring-2 ring-[#1f4fd6]' : 'border-[#e3e6ea] hover:border-[#9aa3ae]'
      } ${p.counts ? '' : 'border-dashed'}`}
    >
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className="flex-1 min-w-0 text-left flex items-center gap-2.5 px-2.5 py-2 min-h-[56px] rounded-l-lg"
      >
        <span aria-hidden className="text-[#4a525d] w-4 text-center">⋮⋮</span>
        <span className="flex-1 min-w-0">
          <span className="flex items-center gap-1.5 font-semibold min-w-0">
            <span className="truncate">{p.employee.name}</span>
            {locked && <span title={LOCK_TIP} className="shrink-0 inline-flex"><LockGlyph size={11} color="#111418" /><span className="sr-only"> (locked)</span></span>}
          </span>
          <span className="block text-xs text-[#4a525d]">{p.sub}</span>
        </span>
        <RoleChip role={p.role} />
      </button>
      <button
        type="button"
        onClick={onToggleLock}
        disabled={busy}
        aria-pressed={locked}
        aria-label={`${locked ? 'Unlock' : 'Lock'} ${p.employee.name}`}
        title={locked ? `${LOCK_TIP}. Click to unlock.` : 'Lock: Auto-Generate will never change this cell'}
        className={`shrink-0 flex flex-col items-center justify-center gap-0.5 min-w-[60px] px-2 border-l border-[#e3e6ea] rounded-r-lg text-xs font-semibold disabled:opacity-50 ${
          locked ? 'bg-[#f1f3f5] text-[#111418]' : 'text-[#3b4450] hover:bg-[#f6f7f9]'
        }`}
      >
        <LockGlyph size={12} color={locked ? '#111418' : '#4a525d'} />
        {locked ? 'Unlock' : 'Lock'}
      </button>
    </div>
  );
}

function LanePill({ name, note, selected, onSelect, tone = 'plain' }: { name: string; note: string; selected: boolean; onSelect: () => void; tone?: 'plain' | 'leave' }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`inline-flex flex-col items-start justify-center min-h-[44px] px-3.5 py-1 rounded-2xl border text-left ${
        selected ? 'border-[#1f4fd6] ring-2 ring-[#1f4fd6] bg-white' : tone === 'leave' ? 'border-[#b9d0f5] bg-[#eef4ff]' : 'border-[#e3e6ea] bg-[#f6f7f9] hover:border-[#9aa3ae]'
      }`}
    >
      <span className="font-semibold leading-tight">{name}</span>
      {note && <span className="text-xs text-[#4a525d] leading-tight">{note}</span>}
    </button>
  );
}

export default function DayBoardPage() {
  const { date: rawDate } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const date = validDate(rawDate) ? rawDate! : new Date().toISOString().slice(0, 10);
  const shiftName = ['AM', 'PM', 'Night'].includes(params.get('shift') ?? '') ? params.get('shift')! : 'AM';
  const month = date.slice(0, 7);

  const { data: employees = [] } = useEmployees();
  const { data: stations = [] } = useStations();
  const { data: shifts = [] } = useShifts();
  const settings = useSettings();
  const mltAloneWeekend = settings.data ? settings.data.mlt_alone_weekend_hema_chem !== 'not_allowed' : true;

  // The week strip and the weekend checks need ±7 days, which can reach into a neighbouring month.
  const week = weekOf(date);
  const months = [...new Set([addDays(week[0], -7), ...week, addDays(week[6], 7)].map(d => d.slice(0, 7)))];
  const scheduleQs = useQueries({ queries: months.map(m => ({ queryKey: ['schedule', m], queryFn: () => fetchSchedule(m) })) });
  const timeOffQs = useQueries({ queries: months.map(m => ({ queryKey: ['timeOff', { month: m }], queryFn: () => fetchTimeOff({ month: m }) })) });
  const loading = scheduleQs.some(q => q.isLoading) || timeOffQs.some(q => q.isLoading);
  const scheduleError = scheduleQs.find(q => q.isError)?.error as Error | undefined;
  const assignments = useMemo(() => scheduleQs.flatMap(q => (q.data ?? []) as AssignmentWithMeta[]), [scheduleQs]);
  const timeOff = useMemo(() => timeOffQs.flatMap(q => (q.data ?? []) as TimeOffWithLeave[]), [timeOffQs]);

  const boardFor = (d: string): DayBoard => buildDayBoard({
    date: d, shift: shiftName, employees, stations, assignments, timeOff, mltAloneWeekend,
  });
  const board = boardFor(date);
  const weekStatus = week.map(d => ({ date: d, status: dayStatus(boardFor(d)) }));

  const [selected, setSelected] = useState<Selection | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [undo, setUndo] = useState<UndoStep[]>([]);
  const [busy, setBusy] = useState(false);
  const shiftId = shifts.find(s => s.name === shiftName)?.id;

  const refresh = () => {
    for (const m of months) {
      qc.invalidateQueries({ queryKey: ['schedule', m] });
      qc.invalidateQueries({ queryKey: ['warnings', m] });
    }
    qc.invalidateQueries({ queryKey: ['rules'] });
  };

  const run = async (op: () => Promise<void>) => {
    setBusy(true);
    try { await op(); } finally { setBusy(false); refresh(); }
  };

  const explain = (err: unknown, employeeName: string, stationName?: string) =>
    explainAssignError(err instanceof HttpError ? err.status : undefined, err instanceof Error ? err.message : String(err), { employeeName, stationName });

  const moveTo = (col: BoardColumn) => {
    if (!selected) return;
    setProblem(null);
    const stationName = col.station.name;
    if (selected.kind === 'placed') {
      const a = selected.person.assignment;
      const name = selected.person.employee.name;
      if (a.station_id === col.station.id) return;
      run(async () => {
        try {
          await patchAssignment(a.id, { station_id: col.station.id });
          setUndo(u => [...u, { kind: 'move', assignmentId: a.id, from: a.station_id ?? null, label: `${name} to ${stationName}` }]);
          toast.success(`${name} moved to ${stationName}`);
          setSelected(null);
        } catch (err) {
          setProblem({ message: explain(err, name, stationName).message });
        }
      });
      return;
    }
    if (!shiftId) return;
    const emp = selected.employee;
    const place = (force: boolean) => run(async () => {
      try {
        const created = await placeAssignment({ employee_id: emp.id, shift_id: shiftId, date, station_id: col.station.id, force });
        setUndo(u => [...u, { kind: 'add', assignmentId: created.id, label: `${emp.name} called in` }]);
        toast.success(`${emp.name} added at ${stationName}`);
        setSelected(null);
        setProblem(null);
      } catch (err) {
        const ex = explain(err, emp.name, stationName);
        setProblem({ message: ex.message, retry: ex.overridable && !force ? () => place(true) : undefined });
      }
    });
    place(false);
  };

  const sendHome = () => {
    if (selected?.kind !== 'placed') return;
    const p = selected.person;
    if (!confirm(`Remove ${p.employee.name}'s ${shiftName} shift on ${longDate(date)}?`)) return;
    run(async () => {
      try {
        await removeAssignment(p.assignment.id);
        setUndo(u => [...u, { kind: 'remove', employeeId: p.employee.id, shiftId: p.assignment.shift_id, stationId: p.assignment.station_id ?? null, label: `${p.employee.name} removed` }]);
        toast.success(`${p.employee.name} is off ${longDate(date)}`);
        setSelected(null);
      } catch (err) {
        setProblem({ message: err instanceof Error ? err.message : String(err) });
      }
    });
  };

  const toggleLock = (p: BoardPerson) => {
    const locked = !p.assignment.locked;
    const name = p.employee.name;
    run(async () => {
      try {
        await patchAssignment(p.assignment.id, { locked });
        setUndo(u => [...u, { kind: 'lock', assignmentId: p.assignment.id, locked: !locked, label: `${locked ? 'lock' : 'unlock'} ${name}` }]);
        toast.success(locked ? `${name} locked: Auto-Generate won't change this day` : `${name} unlocked`);
      } catch (err) {
        setProblem({ message: `Couldn’t ${locked ? 'lock' : 'unlock'} ${name}: ${err instanceof Error ? err.message : String(err)}` });
      }
    });
  };

  const undoLast = () => {
    const step = undo[undo.length - 1];
    if (!step) return;
    run(async () => {
      try {
        if (step.kind === 'move') await patchAssignment(step.assignmentId, { station_id: step.from });
        else if (step.kind === 'lock') await patchAssignment(step.assignmentId, { locked: step.locked });
        else if (step.kind === 'add') await removeAssignment(step.assignmentId);
        else await placeAssignment({ employee_id: step.employeeId, shift_id: step.shiftId, date, station_id: step.stationId, force: true });
        setUndo(u => u.slice(0, -1));
        toast.success(`Undone: ${step.label}`);
      } catch (err) {
        setProblem({ message: `Couldn’t undo “${step.label}”: ${err instanceof Error ? err.message : String(err)}` });
      }
    });
  };

  const selectedName = selected ? (selected.kind === 'placed' ? selected.person.employee.name : selected.employee.name) : '';
  const selectedEmp = selected ? (selected.kind === 'placed' ? selected.person.employee : selected.employee) : null;
  const isSel = (id: number) => !!selected && (selected.kind === 'placed' ? selected.person.employee.id : selected.employee.id) === id;
  const toggleSel = (s: Selection) => {
    setProblem(null);
    const id = s.kind === 'placed' ? s.person.employee.id : s.employee.id;
    setSelected(isSel(id) ? null : s);
  };
  const empById = new Map(employees.map(e => [e.id, e]));

  const go = (d: string) => navigate(`/day/${d}${shiftName !== 'AM' ? `?shift=${shiftName}` : ''}`);

  return (
    <div className="max-w-[1500px] mx-auto flex flex-col gap-4 text-sm text-[#111418]">
      <header className="flex flex-wrap items-center gap-4">
        <Link to={`/?month=${month}`} className="inline-flex items-center min-h-[44px] font-semibold no-underline">← Month</Link>
        <h1 className={h1}>{longDate(date)} · {shiftName}</h1>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Shift" className={segGroup}>
            {['AM', 'PM', 'Night'].map(s => (
              <button key={s} type="button" aria-pressed={s === shiftName} className={seg(s === shiftName)}
                onClick={() => { setSelected(null); setParams(s === 'AM' ? {} : { shift: s }); }}>{s}</button>
            ))}
          </div>
          <button type="button" className={btnSecondary} onClick={() => window.print()}>Print bench sheet</button>
          <button type="button" className={btnSecondary} onClick={undoLast} disabled={!undo.length || busy}
            title={undo.length ? `Undo: ${undo[undo.length - 1].label}` : 'Nothing to undo'}>
            Undo{undo.length ? ` (${undo.length})` : ''}
          </button>
        </div>
      </header>

      <nav aria-label="Week" className="flex gap-2 overflow-x-auto pb-1">
        <button type="button" className={btnSecondary} onClick={() => go(addDays(date, -7))} aria-label="Previous week">‹</button>
        {weekStatus.map(({ date: d, status }) => {
          const current = d === date;
          const wk = [0, 6].includes(dowOf(d));
          const ink = status.tone === 'ok' ? 'text-[#1d6b3a]' : status.tone === 'short' ? 'text-[#7a4a00]' : 'text-[#4a525d]';
          return (
            <Link
              key={d}
              to={`/day/${d}${shiftName !== 'AM' ? `?shift=${shiftName}` : ''}`}
              aria-current={current ? 'date' : undefined}
              className={`shrink-0 flex flex-col items-center justify-center min-w-[88px] min-h-[60px] rounded-xl no-underline text-[#111418] ${
                current ? 'border-2 border-[#1f4fd6] bg-[#eef2fd]' : `border border-[#e3e6ea] ${wk ? 'bg-[#eef0f3]' : 'bg-white'}`
              }`}
            >
              <span className="text-xs text-[#4a525d]">{DOW_SHORT[dowOf(d)]}</span>
              <span className="font-bold">{Number(d.slice(8))}</span>
              <span className={`text-xs font-bold ${ink}`}>{status.tone === 'ok' ? '✓ ' : status.tone === 'short' ? '! ' : ''}{status.label}</span>
            </Link>
          );
        })}
        <button type="button" className={btnSecondary} onClick={() => go(addDays(date, 7))} aria-label="Next week">›</button>
      </nav>

      {scheduleError && <div className={critBox} role="alert">Couldn’t load the schedule: {scheduleError.message}</div>}
      {loading && <p className={muted}>Loading the day…</p>}

      {!loading && (
        <div className="flex flex-wrap gap-x-6 gap-y-2 items-center px-4 py-3 rounded-xl bg-[#f6f7f9]" role="status">
          <span className="font-bold">
            {!board.scheduled ? `Nobody is scheduled on ${shiftName} yet` : board.allMet ? '✓ All stations meet their minimum' : `! ${board.short.length} station${board.short.length === 1 ? '' : 's'} short: ${board.short.join(' · ')}`}
          </span>
          {board.supervisorsIn.length > 0 && <span className={muted}>Supervisors in: {board.supervisorsIn.join(' · ')}</span>}
          {board.weekend && <span className={muted}>Weekend · MLT alone at Hema/Chem: {mltAloneWeekend ? 'allowed' : 'not allowed'}{settings.isError ? ' (default — settings not available)' : ''}</span>}
        </div>
      )}

      {selected && (
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 rounded-xl border-2 border-[#1f4fd6] bg-[#eef2fd]" role="status">
          <span className="font-semibold">
            {selected.kind === 'placed' ? `Moving ${selectedName} — choose a station below.` : `Calling in ${selectedName} — choose a station below.`}
            {selected.kind === 'lane' && selected.reasons?.length ? ` Not available: ${selected.reasons.join(', ')}.` : ''}
          </span>
          {selected.kind === 'placed' && <button type="button" className={btnSecondary} onClick={sendHome} disabled={busy}>Remove from {shiftName} (day off)</button>}
          <Link to={`/employees/${selectedEmp!.id}`} className="min-h-[44px] inline-flex items-center font-semibold">Open profile</Link>
          <button type="button" className={btnSecondary} onClick={() => setSelected(null)}>Cancel</button>
        </div>
      )}

      {problem && (
        <div className={`${critBox} flex flex-wrap items-center gap-3`} role="alert">
          <span className="font-semibold">{problem.message}</span>
          {problem.retry && <button type="button" className={btnPrimary} onClick={problem.retry} disabled={busy}>Assign anyway</button>}
          <button type="button" className={btnSecondary} onClick={() => setProblem(null)}>Dismiss</button>
        </div>
      )}

      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))' }}>
        {board.columns.map(col => {
          const elig = selectedEmp ? stationEligibilityFor(selectedEmp, stations as StationInfo[], col.station.id) : undefined;
          const here = selected?.kind === 'placed' && selected.person.assignment.station_id === col.station.id;
          return (
            <section key={col.station.id} className="border border-[#e3e6ea] rounded-xl overflow-hidden flex flex-col bg-white" aria-labelledby={`st-${col.station.id}`}>
              <div className="px-3.5 py-3" style={chipStyle(col.style)}>
                <div className="flex justify-between items-baseline gap-2">
                  <span id={`st-${col.station.id}`} className="font-bold text-base">{col.isAdmin ? 'Admin desk' : col.station.name}</span>
                  <span className="font-bold">{col.style.code}</span>
                </div>
                <div className="text-xs mt-0.5 font-semibold">
                  {col.requirement}{col.status ? ` · ${col.met ? '✓ ' : '! '}${col.status}` : ''}
                </div>
              </div>
              <div className="p-3 flex flex-col gap-2 flex-1">
                {selected && !here && (
                  elig && !elig.eligible
                    ? <p className="m-0 text-xs font-semibold text-[#4a525d] border border-dashed border-[#c9ced6] rounded-lg px-2.5 py-2">{selectedName} can’t work here: {elig.reasons.join(', ')}</p>
                    : <button type="button" className={`${btnPrimary} w-full`} onClick={() => moveTo(col)} disabled={busy || !shiftId}>
                        {selected.kind === 'placed' ? `Move ${selectedName} here` : `Add ${selectedName} here`}
                      </button>
                )}
                {col.people.map(p => (
                  <PersonCard key={p.assignment.id} p={p} selected={isSel(p.employee.id)} onSelect={() => toggleSel({ kind: 'placed', person: p })} onToggleLock={() => toggleLock(p)} busy={busy} />
                ))}
                {col.people.length === 0 && <p className={`m-0 text-xs ${muted}`}>Nobody here.</p>}
                {col.issues.map(i => <p key={i} className="m-0 text-xs font-semibold text-[#7a4a00]">! {i}</p>)}
              </div>
            </section>
          );
        })}
      </div>

      {board.unplaced.length > 0 && (
        <section className={`${warnBox} flex flex-col gap-2`} aria-label="Scheduled without a station">
          <strong>Scheduled on {shiftName} without a station — select one, then choose a station.</strong>
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
            {board.unplaced.map(p => <PersonCard key={p.assignment.id} p={p} selected={isSel(p.employee.id)} onSelect={() => toggleSel({ kind: 'placed', person: p })} onToggleLock={() => toggleLock(p)} busy={busy} />)}
          </div>
        </section>
      )}

      <div className="grid gap-4 pb-6" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        <section className="border border-dashed border-[#c9ced6] rounded-xl px-3.5 py-3" aria-labelledby="lane-off">
          <h2 id="lane-off" className="m-0 mb-2 text-[15px] font-bold">Off today ({board.off.length})</h2>
          <div className="flex flex-wrap gap-2">
            {board.off.map(o => (
              <LanePill key={o.employee.id} name={o.employee.name} note={o.note} selected={isSel(o.employee.id)}
                onSelect={() => { const e = empById.get(o.employee.id); if (e) toggleSel({ kind: 'lane', employee: e }); }} />
            ))}
            {board.off.length === 0 && <span className={muted}>Nobody.</span>}
          </div>
          <p className={`m-0 mt-2 text-xs ${muted}`}>Select someone, then a station, to call them in.</p>
        </section>
        <section className="border border-dashed border-[#c9ced6] rounded-xl px-3.5 py-3" aria-labelledby="lane-na">
          <h2 id="lane-na" className="m-0 mb-2 text-[15px] font-bold">Not available today ({board.unavailable.length})</h2>
          <div className="flex flex-wrap gap-2">
            {board.unavailable.map(u => (
              <LanePill key={u.employee.id} name={u.employee.name} note={u.note} selected={isSel(u.employee.id)}
                onSelect={() => { const e = empById.get(u.employee.id); if (e) toggleSel({ kind: 'lane', employee: e, overridable: u.overridable, reasons: u.reasons }); }} />
            ))}
            {board.unavailable.length === 0 && <span className={muted}>Nobody.</span>}
          </div>
          <p className={`m-0 mt-2 text-xs ${muted}`}>Their own rules block today. Adding them asks you to “Assign anyway”.</p>
        </section>
        <section className="border border-dashed border-[#c9ced6] rounded-xl px-3.5 py-3" aria-labelledby="lane-leave">
          <h2 id="lane-leave" className="m-0 mb-2 text-[15px] font-bold">PTO and leave ({board.leave.length})</h2>
          <div className="flex flex-wrap gap-2">
            {board.leave.map(l => (
              <span key={l.employee.id} className="inline-flex items-center gap-2 min-h-[44px] px-3.5 rounded-2xl border border-[#e3e6ea] bg-white">
                <span className="text-xs font-bold px-1.5 py-0.5 rounded" style={chipStyle(l.leave.swatch)}>{l.leave.code}</span>
                <span className="font-semibold">{l.employee.name}</span>
              </span>
            ))}
            {board.leave.length === 0 && <span className={muted}>None today.</span>}
          </div>
          <p className={`m-0 mt-2 text-xs ${muted}`}>Remove the leave on their profile before scheduling them.</p>
        </section>
        {board.otherShift.length > 0 && (
          <section className="border border-dashed border-[#c9ced6] rounded-xl px-3.5 py-3" aria-labelledby="lane-other">
            <h2 id="lane-other" className="m-0 mb-2 text-[15px] font-bold">On another shift ({board.otherShift.length})</h2>
            <div className="flex flex-wrap gap-2">
              {board.otherShift.map(o => (
                <span key={o.employee.id} className="inline-flex flex-col justify-center min-h-[44px] px-3.5 rounded-2xl border border-[#e3e6ea] bg-[#f6f7f9]">
                  <span className="font-semibold leading-tight">{o.employee.name}</span>
                  <span className="text-xs text-[#4a525d] leading-tight">{o.note}</span>
                </span>
              ))}
            </div>
          </section>
        )}
      </div>
      {board.hiddenOtherShiftStaff > 0 && <p className={`text-xs ${muted} -mt-4 pb-4`}>{board.hiddenOtherShiftStaff} people who usually work another shift aren’t shown. Switch the shift above to see them.</p>}
    </div>
  );
}


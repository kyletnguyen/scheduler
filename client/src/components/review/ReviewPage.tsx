import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { useAcceptDraft, useDraft, useSchedule, useSettings, useShifts } from '../../hooks/useSchedule';
import { useEmployees } from '../../hooks/useEmployees';
import { useStations } from '../../hooks/useStations';
import type { DraftRequest } from '../../api/schedules';
import type { DraftAssignment, ScheduleAssignment } from '../../types';
import { diffDraft, monthWeeks, type DiffRow } from '../../utils/draftDiff';
import { groupRoster, monthDates, type ShiftFilter, type ShiftKey } from '../../utils/monthView';
import { mixVsTarget } from '../../utils/mix';
import { bucketWarnings } from '../../utils/warnings';
import { buildStationStyleMap, getStationStyle, PALETTE, type StationDisplay } from '../../utils/stationStyles';
import DraftSettingsForm, { type DraftForm } from './DraftSettingsForm';
import DiffGrid, { type CodeView } from './DiffGrid';
import DraftMixPanel, { type MixLine } from './DraftMixPanel';
import DraftIssuesPanel from './DraftIssuesPanel';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const FILTER_STORAGE_KEY = 'schedule-shift-filter';
const SHIFT_NAME: Record<ShiftKey, string> = { am: 'AM', pm: 'PM', night: 'Night' };
const SHIFT_CODE: Record<string, string> = { AM: 'AM', PM: 'PM', Night: 'N' };
const FILTERS: { value: ShiftFilter; label: string }[] = [
  { value: 'am', label: 'AM' }, { value: 'pm', label: 'PM' }, { value: 'night', label: 'Night' }, { value: 'all', label: 'All' },
];

function toRequest(month: string, f: DraftForm): DraftRequest {
  if (f.mode === 'all') return { month, clear: true };
  if (f.mode === 'from') return { month, from: f.from };
  return { month };
}
const sameRequest = (a: DraftRequest | null, b: DraftRequest) => !!a && a.month === b.month && !!a.clear === !!b.clear && (a.from ?? '') === (b.from ?? '');

/**
 * Generate & review: build a draft with the generator (dryRun — nothing is written), compare
 * it with the live month, and accept it (the same request without dryRun) or discard it.
 */
export default function ReviewPage() {
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const qp = sp.get('month');
  const month = qp && MONTH_RE.test(qp) ? qp : format(new Date(), 'yyyy-MM');
  const dates = useMemo(() => monthDates(month), [month]);
  const monthLabel = format(new Date(`${month}-01T00:00:00`), 'MMMM yyyy');
  const today = format(new Date(), 'yyyy-MM-dd');

  const { data: current = [], isFetched: currentLoaded } = useSchedule(month);
  const { data: rawEmployees = [] } = useEmployees();
  const { data: stations = [] } = useStations();
  const { data: shifts = [] } = useShifts();
  const { data: settingsData, isFetched: settingsLoaded } = useSettings();
  const supported = settingsData?.supported ?? false;
  const weekStart = (settingsData?.settings.week_start as string | undefined) === 'mon' ? 1 : 0;

  const [filter, setFilterState] = useState<ShiftFilter>(() => {
    const s = localStorage.getItem(FILTER_STORAGE_KEY);
    return s === 'pm' || s === 'night' || s === 'all' || s === 'am' ? s : 'am';
  });
  const setFilter = (f: ShiftFilter) => { setFilterState(f); localStorage.setItem(FILTER_STORAGE_KEY, f); };
  const shiftRow = filter === 'all' ? undefined : shifts.find(s => s.name.toLowerCase() === filter);
  const shiftLabel = filter === 'all' ? 'all' : SHIFT_NAME[filter];

  const defaultFrom = today.startsWith(month) ? today : dates[0];
  const [form, setForm] = useState<DraftForm>({ mode: 'keep', from: defaultFrom });
  const [applied, setApplied] = useState<DraftRequest>(() => ({ month }));
  const [onlyChanged, setOnlyChanged] = useState(true);
  const pending = toRequest(month, form);
  const dirty = !sameRequest(applied, pending);

  const draft = useDraft(applied.month === month ? applied : { month }, settingsLoaded && supported);
  const accept = useAcceptDraft(month);

  const employees = useMemo(() => rawEmployees.filter(e => e.is_active !== 0), [rawEmployees]);
  const styleMap = useMemo(() => buildStationStyleMap(stations), [stations]);
  const display = useCallback((name: string): StationDisplay => styleMap[name] ?? getStationStyle(name, stations), [styleMap, stations]);
  const stationName = useMemo(() => new Map(stations.map(s => [s.id, s.name])), [stations]);
  const shiftName = useMemo(() => new Map(shifts.map(s => [s.id, s.name])), [shifts]);

  const draftRows: DraftAssignment[] = useMemo(() => draft.data?.assignments ?? [], [draft.data]);
  const diff = useMemo(() => diffDraft<ScheduleAssignment, DraftAssignment>(current, draftRows, { month, shiftId: shiftRow?.id }), [current, draftRows, month, shiftRow]);
  const fullDiff = useMemo(() => diffDraft(current, draftRows, { month }), [current, draftRows, month]);

  const people = useMemo(() => groupRoster(employees, filter).flatMap(b => b.rows.map(r => r.employee)), [employees, filter]);

  const view = useCallback((row?: DiffRow): CodeView => {
    if (!row) return { code: '', swatch: null, label: 'off' };
    const sName = row.station_id != null ? stationName.get(row.station_id) : undefined;
    const sh = shiftName.get(row.shift_id) ?? '';
    if (sName) {
      const sd = display(sName);
      const prefix = sh && sh !== 'AM' && filter === 'all' ? `${SHIFT_CODE[sh] ?? sh} ` : '';
      return { code: `${prefix}${sd.code}`, swatch: { bg: sd.bg, fg: sd.fg }, label: `${sName}${sh !== 'AM' ? ` (${sh})` : ''}` };
    }
    const code = SHIFT_CODE[sh] ?? sh;
    return { code, swatch: sh === 'PM' ? PALETTE.pm : sh === 'Night' ? PALETTE.night : PALETTE.admin, label: `${sh} shift, no station` };
  }, [stationName, shiftName, display, filter]);

  const mixLines: MixLine[] = useMemo(() => {
    const codeOf = (s: { name: string }) => display(s.name).code;
    return people.filter(e => e.role !== 'admin').map(e => ({
      id: e.id,
      name: e.name,
      draft: mixVsTarget(e, draftRows, stations, codeOf),
      current: current.length ? mixVsTarget(e, current, stations, codeOf) : null,
    }));
  }, [people, draftRows, current, stations, display]);

  const buckets = useMemo(() => bucketWarnings(draft.data?.warnings ?? [], stations, filter, employees), [draft.data, stations, filter, employees]);

  const rebuild = () => {
    if (sameRequest(applied, pending)) void draft.refetch();
    else setApplied(pending);
  };
  const doAccept = () => {
    accept.mutate(applied, {
      onSuccess: () => {
        const s = fullDiff.summary;
        toast.success(`Draft accepted: ${s.added} added, ${s.changed} changed, ${s.removed} removed`, { duration: 6000 });
        navigate(`/?month=${month}`);
      },
      onError: err => toast.error(err.message),
    });
  };

  const s = diff.summary;
  const shiftCount = diff.cells.size;
  const pctChange = shiftCount ? Math.round((s.changes / shiftCount) * 100) : 0;
  const busy = draft.isFetching || accept.isPending;
  const appliedText = applied.clear ? 'replacing the whole month' : applied.from ? `replacing from ${format(new Date(`${applied.from}T00:00:00`), 'EEE MMM d')}` : 'keeping the schedule and filling gaps';

  return (
    <div className="max-w-[1400px]">
      <header className="flex flex-wrap items-center gap-4 pb-4 mb-5 border-b border-gray-200">
        <Link to={`/?month=${month}`} className="inline-flex items-center min-h-[44px] font-semibold text-[#1f4fd6] hover:underline">← Schedule</Link>
        <div>
          <h1 className="m-0 text-[28px] font-bold leading-tight text-gray-900">Review draft · {monthLabel}, {shiftLabel === 'all' ? 'all shifts' : shiftLabel}</h1>
          <p className="text-[14px] text-gray-700 m-0 mt-1">Draft built by {appliedText}. Nothing changes on the live schedule until you accept.</p>
        </div>
        <div className="ml-auto flex gap-2 flex-wrap">
          <button type="button" onClick={() => navigate(`/?month=${month}`)} className="min-h-[44px] px-4 rounded-lg border border-gray-300 bg-white font-semibold hover:bg-gray-50">
            Discard draft
          </button>
          <button
            type="button"
            onClick={doAccept}
            disabled={!draft.data || busy || dirty}
            title={dirty ? 'Rebuild first: the settings changed since this draft was built' : undefined}
            className="min-h-[44px] px-5 rounded-lg font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: '#1f4fd6' }}
          >
            {accept.isPending ? 'Accepting…' : 'Accept draft'}
          </button>
        </div>
      </header>

      <div className="flex flex-wrap gap-6 items-start">
        <div className="flex-[1_1_300px] max-w-[340px] flex flex-col gap-4">
          <DraftSettingsForm
            form={form}
            monthStart={dates[0]}
            monthEnd={dates[dates.length - 1]}
            dirty={dirty}
            busy={busy}
            onChange={setForm}
            onRebuild={rebuild}
          />
          <div role="group" aria-label="Shift" className="inline-flex self-start rounded-lg border border-gray-300 bg-white overflow-hidden">
            {FILTERS.map(f => (
              <button
                key={f.value}
                type="button"
                aria-pressed={filter === f.value}
                onClick={() => setFilter(f.value)}
                className={`px-3.5 min-h-[44px] text-sm font-semibold ${filter === f.value ? '' : 'text-gray-700 hover:bg-gray-100'}`}
                style={filter === f.value ? { backgroundColor: '#fbeeb0', color: '#5c4300' } : undefined}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-[999_1_560px] min-w-0 flex flex-col gap-5">
          {settingsLoaded && !supported && (
            <div role="alert" className="rounded-xl border p-4 text-[14px]" style={{ backgroundColor: '#fdecea', borderColor: '#f3b8b2', color: '#8a1f17' }}>
              <strong>This server can't preview drafts.</strong> Update the app so the server supports draft previews (dryRun), then try again. Nothing was changed.
            </div>
          )}
          {draft.isError && (
            <div role="alert" className="rounded-xl border p-4 text-[14px]" style={{ backgroundColor: '#fdecea', borderColor: '#f3b8b2', color: '#8a1f17' }}>
              <strong>Could not build the draft.</strong> {draft.error instanceof Error ? draft.error.message : ''}
            </div>
          )}
          {(draft.isLoading || (draft.isFetching && !draft.data)) && <p className="text-[14px] text-gray-700" aria-live="polite">Building the draft…</p>}

          {draft.data && currentLoaded && (
            <>
              <div className="flex flex-wrap items-center gap-4 rounded-xl border p-4" style={{ backgroundColor: '#fff8d6', borderColor: '#ecd97a' }} aria-live="polite">
                <div className="text-[36px] font-bold leading-none">{s.changes}</div>
                <div className="flex-[1_1_280px]">
                  <div className="font-bold text-[15px]">
                    of {shiftCount} {shiftLabel === 'all' ? '' : `${shiftLabel} `}shifts change in this draft ({pctChange}%)
                  </div>
                  <div className="text-[13px] text-gray-700">
                    {s.added} added · {s.changed} moved · {s.removed} removed · {s.kept} kept as they were (locked, training, or not being replaced){draft.isFetching ? ' · rebuilding…' : ''}
                  </div>
                </div>
                <label className="flex gap-2 items-center min-h-[44px] font-semibold text-[14px] cursor-pointer">
                  <input type="checkbox" checked={onlyChanged} onChange={e => setOnlyChanged(e.target.checked)} className="w-[22px] h-[22px]" />
                  Show only people who change
                </label>
              </div>

              <DiffGrid weeks={monthWeeks(dates, weekStart)} people={people} cells={diff.cells} onlyChanged={onlyChanged} view={view} />

              <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))' }}>
                <DraftMixPanel lines={mixLines} />
                <DraftIssuesPanel buckets={buckets} shiftLabel={shiftLabel === 'all' ? 'all' : shiftLabel} />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

import { Fragment, useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { useCreateStation, useDeleteStation, useUpdateStation } from '../../hooks/useStations';
import { useEmployees } from '../../hooks/useEmployees';
import { useSettings } from '../../hooks/usePolicy';
import { fetchAllStations, setStationActive, type StationRow } from '../../api/stationAdmin';
import { fetchStations } from '../../api/stations';
import { stationNeeds } from '../../utils/stationNeeds';
import { stationCoverage, type CoverageRow } from '../../utils/stationCoverage';
import { chipStyle, getStationStyle, isAdminStation } from '../../utils/stationStyles';
import { CalendarMarkersCard, LeaveCodesCard } from './CodesAndMarkers';
import { HolidaysCard, WeekendStaffingCard } from './LabPolicies';
import { btnPrimary, btnSecondary, h1, input, label, muted } from '../layout/styles';

const ORDER = ['HM', 'CH', 'MC', 'BB'];
const isHemaChem = (s: StationRow) => ['HM', 'CH'].includes((s.abbr ?? '').toUpperCase()) || s.name === 'Hematology/UA' || s.name === 'Chemistry';
const isPoc = (s: StationRow) => (s.abbr ?? '').toUpperCase() === 'POC' || s.name === 'Point of Care' || s.any_role === 1;

function sortStations(list: StationRow[]): StationRow[] {
  return [...list].sort((a, b) => {
    const rank = (s: StationRow) => (isAdminStation(s) ? 200 : s.is_active === 0 ? 100 : (ORDER.indexOf(getStationStyle(s).abbr) + 1 || 50));
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
}

function NumberBox({ value, onCommit, label: aria, min = 0 }: { value: number; onCommit: (n: number) => void; label: string; min?: number }) {
  return (
    <input
      type="number" min={min} max={10} aria-label={aria} defaultValue={value} key={value}
      className="w-16 min-h-[44px] border border-[#c9ced6] rounded-md px-2 text-base text-center"
      onBlur={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= min && n !== value) onCommit(n); }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
    />
  );
}

function Cover({ row }: { row?: CoverageRow }) {
  if (!row) return null;
  const parts = [
    row.cls.length ? `CLS: ${row.cls.join(', ')}` : '',
    row.supervisors.length ? `Supervisor: ${row.supervisors.join(', ')}` : '',
    row.mlt.length ? `MLT: ${row.mlt.join(', ')}` : '',
  ].filter(Boolean);
  const ink = row.supply === 'ok' ? 'text-[#1d6b3a]' : row.supply === 'thin' ? 'text-[#7a4a00]' : 'text-[#b42318]';
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[#3b4450]">{parts.join(' · ') || 'Nobody on AM is qualified.'}</span>
      <span className={`text-xs font-bold ${ink}`}>{row.supply === 'ok' ? '✓ ' : '! '}{row.supplyText}</span>
    </div>
  );
}

export default function StationList() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  // Links such as Help → "Lab choice" open /stations#weekend-staffing: scroll to that card
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const t = setTimeout(() => document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ block: 'start' }), 150);
    return () => clearTimeout(t);
  }, [hash]);
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : format(new Date(), 'yyyy-MM');
  // ?all=1 lists inactive stations too (v2.2); an older server ignores it and lists active ones only.
  const all = useQuery({ queryKey: ['stations', 'all'], queryFn: () => fetchAllStations().catch(() => fetchStations() as Promise<StationRow[]>) });
  const { data: employees = [] } = useEmployees();
  const settings = useSettings();
  const createMutation = useCreateStation();
  const deleteMutation = useDeleteStation();
  const updateMutation = useUpdateStation();
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [toggling, setToggling] = useState(false);

  const list = all.data ?? [];
  // Inactive stations shown: Point of Care (any-role) ones; removed stations stay hidden.
  const shown = sortStations(list.filter(s => s.is_active !== 0 || isPoc(s)));
  const active = shown.filter(s => s.is_active !== 0);
  const coverage = new Map(stationCoverage(shown, employees, 'am').map(r => [r.stationId, r]));
  const pocListed = shown.some(isPoc);
  const mltAlone = settings.data ? settings.data.mlt_alone_weekend_hema_chem !== 'not_allowed' : true;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['stations'] });
  };
  const update = (s: StationRow, patch: Record<string, number | string>) =>
    updateMutation.mutate({ id: s.id, name: s.name, ...patch }, { onSuccess: refresh, onError: e => toast.error(e.message) });

  const toggleActive = async (s: StationRow) => {
    setToggling(true);
    try {
      await setStationActive(s, s.is_active === 0);
      toast.success(`${s.name} is now ${s.is_active === 0 ? 'active — generate the month to staff it' : 'off'}`);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setToggling(false);
    }
  };

  const add = () => {
    if (!newName.trim()) return;
    createMutation.mutate(newName.trim(), {
      onSuccess: () => { setNewName(''); toast.success('Station added'); refresh(); },
      onError: e => toast.error(e.message),
    });
  };

  const pairText = (s: StationRow) => {
    if (isAdminStation(s)) return '—';
    if (s.any_role === 1) return 'No · may work alone';
    if (s.require_cls === 0) return '—';
    if (isHemaChem(s)) return mltAlone ? 'Weekdays · weekends may work alone' : 'Yes, every day';
    return 'Yes';
  };
  const staffedText = (s: StationRow) => {
    if (isAdminStation(s)) return 'Weekends (1 supervisor on site)';
    if (s.is_active === 0) return 'Not active';
    if (isHemaChem(s)) return 'Weekdays · weekends share 1 with the other';
    if (s.any_role === 1) return 'When active';
    return 'Every day';
  };

  return (
    <div className="max-w-[1400px] mx-auto flex flex-col gap-5 text-sm text-[#111418]">
      <header className="flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <h1 className={h1}>Stations and codes</h1>
          <p className={`m-0 mt-1 ${muted}`}>AM requirements, who can cover them, the weekend choices Auto-Generate follows, and the marks printed on the roster.</p>
        </div>
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); add(); }}>
          <label className={label}>New station<input className={input} value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Coagulation" /></label>
          <button type="submit" className={btnSecondary} disabled={!newName.trim() || createMutation.isPending}>Add station</button>
        </form>
      </header>

      {all.isLoading && <p className={muted}>Loading stations…</p>}

      <div className="overflow-x-auto border border-[#e3e6ea] rounded-xl bg-white">
        <table className="w-full min-w-[1150px] border-separate border-spacing-0">
          <thead>
            <tr className="text-left text-xs text-[#4a525d] bg-[#fafbfc]">
              <th scope="col" className="px-4 py-3 border-b border-[#e3e6ea] w-[19%]">Station · print code</th>
              <th scope="col" className="px-2 py-3 border-b border-[#e3e6ea] w-[15%]">AM minimum</th>
              <th scope="col" className="px-2 py-3 border-b border-[#e3e6ea] w-[10%]">MLTs allowed</th>
              <th scope="col" className="px-2 py-3 border-b border-[#e3e6ea] w-[11%]">MLT must pair with CLS</th>
              <th scope="col" className="px-2 py-3 border-b border-[#e3e6ea] w-[10%]">Always staffed</th>
              <th scope="col" className="px-2 py-3 border-b border-[#e3e6ea]">Who can cover (AM)</th>
              <th scope="col" className="px-4 py-3 border-b border-[#e3e6ea] w-[10%]"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map(s => {
              const st = getStationStyle(s);
              const admin = isAdminStation(s);
              const need = stationNeeds(s, 'am');
              const off = s.is_active === 0;
              const cell = 'px-2 py-3 border-b border-[#eef0f3] align-top';
              return (
                <Fragment key={s.id}>
                  <tr className={off ? 'bg-[#fafbfc]' : ''}>
                    <th scope="row" className="px-4 py-3 border-b border-[#eef0f3] text-left font-semibold align-top">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="inline-flex items-center justify-center min-w-[44px] h-6 px-1 rounded text-xs font-bold"
                          style={off ? { background: '#fff', color: '#111418', boxShadow: 'inset 0 0 0 2px #3b4450' } : chipStyle(st)}>{st.sheetCode}</span>
                        {admin ? 'Admin desk' : s.name}
                        {admin && <span className="text-xs font-normal text-[#3b4450]">(AD in the app)</span>}
                        {off && <span className="text-xs font-bold text-[#3b4450] bg-[#eceff3] px-2 py-0.5 rounded-full">Not active</span>}
                      </div>
                    </th>
                    <td className={cell}>
                      {admin ? '1 supervisor on site each weekend day (desk or bench)' : (
                        <div className="flex items-center gap-2 flex-wrap">
                          <NumberBox value={s.min_staff_am} label={`${s.name} AM minimum`} onCommit={n => update(s, { min_staff_am: n })} />
                          <span>{need.anyRole ? `${need.total === 1 ? 'person' : 'people'} (CLS or MLT)` : need.mlt ? `CLS + ${need.mlt} MLT` : 'CLS'}</span>
                        </div>
                      )}
                    </td>
                    <td className={cell}>
                      {admin ? 'Admin-desk MLTs only' : s.any_role === 1 ? 'Yes · either role' : (
                        <button type="button" aria-pressed={s.require_cls === 1}
                          className={`min-h-[44px] px-3 rounded-lg text-sm font-semibold border ${s.require_cls ? 'border-[#b9d8c2] bg-[#e6f4ea] text-[#185c2e]' : 'border-[#d5d9df] bg-white text-[#3b4450]'}`}
                          onClick={() => update(s, { require_cls: s.require_cls ? 0 : 1 })}>
                          {s.require_cls ? 'Yes' : 'No · CLS only'}
                        </button>
                      )}
                    </td>
                    <td className={cell}>{pairText(s)}</td>
                    <td className={`${cell} ${!admin && !isHemaChem(s) && !off && s.any_role !== 1 ? 'font-bold' : ''}`}>{staffedText(s)}</td>
                    <td className={cell}>
                      {admin
                        ? <span className="text-[#3b4450]">{(coverage.get(s.id)?.supervisors ?? []).join(', ') || 'No supervisors'} take weekends in turn. Not counted in anyone’s station mix.</span>
                        : <Cover row={coverage.get(s.id)} />}
                    </td>
                    <td className="px-4 py-3 border-b border-[#eef0f3] align-top text-right whitespace-nowrap">
                      {isPoc(s) ? (
                        <button type="button" className={off ? btnPrimary : btnSecondary} disabled={toggling} onClick={() => toggleActive(s)}>
                          {off ? 'Turn on' : 'Turn off'}
                        </button>
                      ) : (
                        <button type="button" className={btnSecondary} aria-expanded={editing === s.id} onClick={() => setEditing(editing === s.id ? null : s.id)}>
                          {editing === s.id ? 'Close' : 'Edit'}
                        </button>
                      )}
                    </td>
                  </tr>
                  {editing === s.id && (
                    <tr>
                      <td colSpan={7} className="px-4 py-3 border-b border-[#eef0f3] bg-[#fafbfc]">
                        <div className="flex flex-wrap items-end gap-4">
                          <label className={label}>PM minimum<NumberBox value={s.min_staff_pm} label={`${s.name} PM minimum`} onCommit={n => update(s, { min_staff_pm: n })} /></label>
                          <label className={label}>Night minimum<NumberBox value={s.min_staff_night} label={`${s.name} Night minimum`} onCommit={n => update(s, { min_staff_night: n })} /></label>
                          <label className={label}>Colour
                            <input type="color" className="w-16 min-h-[44px] border border-[#c9ced6] rounded-md" defaultValue={st.color}
                              onBlur={e => e.target.value !== st.color && update(s, { color: e.target.value })} />
                          </label>
                          <label className={label}>App code (abbreviation)
                            <input className={`${input} w-24 uppercase`} maxLength={4} defaultValue={s.abbr ?? ''}
                              onBlur={e => { const v = e.target.value.trim().toUpperCase(); if (v && v !== (s.abbr ?? '')) update(s, { abbr: v }); }} />
                          </label>
                          <p className={`m-0 text-[13px] ${muted} basis-full`}>
                            Prints as <strong>{st.sheetCode}</strong> on the roster; shows as <strong>{st.code}</strong> in the app. Needs: AM {stationNeeds(s, 'am').label} · PM {stationNeeds(s, 'pm').label} · Night {stationNeeds(s, 'night').label}.
                          </p>
                          {!admin && (
                            <button type="button" className="min-h-[44px] px-3 rounded-lg text-sm font-semibold text-[#b42318] hover:bg-[#fdecea]"
                              onClick={() => { if (confirm(`Remove station "${s.name}"?`)) deleteMutation.mutate(s.id, { onSuccess: () => { toast.success('Station removed'); refresh(); }, onError: e => toast.error(e.message) }); }}>
                              Remove station
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!pocListed && !all.isLoading && (
              <tr className="bg-[#fafbfc]">
                <th scope="row" className="px-4 py-3 text-left font-semibold">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="inline-flex items-center justify-center min-w-[44px] h-6 rounded text-xs font-bold bg-white" style={{ boxShadow: 'inset 0 0 0 2px #3b4450' }}>POC</span>
                    Point of care
                    <span className="text-xs font-bold text-[#3b4450] bg-[#eceff3] px-2 py-0.5 rounded-full">Not active</span>
                  </div>
                </th>
                <td className="px-2 py-3" colSpan={6}>
                  <span className={muted}>This server doesn’t list Point of Care yet, so it can’t be turned on here. Days on the paper roster are logged as Admin until it is.</span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className={`m-0 text-[13px] ${muted}`}>
        {active.length} active station{active.length === 1 ? '' : 's'}. “Who can cover” lists AM and floater staff the server would let you place there.
        {mltAlone
          ? <> On weekends Hematology/UA and Chemistry share one person; right now that can be an MLT working alone (see <a href="#weekend-staffing" className="font-semibold text-[#1f4fd6] underline">Weekend staffing</a>).</>
          : <> On weekends Hematology/UA and Chemistry share one person, paired with a CLS (see <a href="#weekend-staffing" className="font-semibold text-[#1f4fd6] underline">Weekend staffing</a>).</>}
      </p>

      {/* Two columns: what Auto-Generate follows + leave codes | labels on the sheet + this month's markers.
          One column below 1040px, in the order Weekend staffing, Holidays, Leave codes, Calendar markers. */}
      <div className="grid gap-4 items-start min-[1040px]:grid-cols-2">
        <div className="contents min-[1040px]:flex min-[1040px]:flex-col min-[1040px]:gap-4">
          <WeekendStaffingCard className="order-1 min-[1040px]:order-none" />
          <LeaveCodesCard className="order-3 min-[1040px]:order-none" />
        </div>
        <div className="contents min-[1040px]:flex min-[1040px]:flex-col min-[1040px]:gap-4">
          <HolidaysCard className="order-2 min-[1040px]:order-none" />
          <CalendarMarkersCard className="order-4 min-[1040px]:order-none" month={month} setMonth={m => setParams({ month: m }, { replace: true })} />
        </div>
      </div>
    </div>
  );
}

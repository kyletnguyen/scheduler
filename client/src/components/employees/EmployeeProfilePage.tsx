import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { useEmployees } from '../../hooks/useEmployees';
import { useStations } from '../../hooks/useStations';
import { useSchedule, useShifts } from '../../hooks/useSchedule';
import { useTimeOff } from '../../hooks/useTimeOff';
import { useSettings } from '../../hooks/usePolicy';
import { updateEmployee, saveConstraints } from '../../api/employees';
import { saveEmployeeStations } from '../../api/stations';
import { createTimeOff, deleteTimeOff } from '../../api/timeOff';
import { fetchEmployeeMonth } from '../../api/assignments';
import type { AssignmentActivity, DefaultShift, Employee, Shift, Station, TimeOffWithLeave } from '../../types';
import { isValidEmail, emailForApi } from '../../utils/email';
import { actualMix, mixChangeCount, mixCheck, mixFromQualifications, mixPayload, type MixState } from '../../utils/stationMix';
import { normaliseRules, ruleChangeCount, type RuleRow } from '../../utils/personRules';
import { offPatternOf, supervisorRotation, weekendRuleOf, weekendRuleSentence, weekendStrip } from '../../utils/weekendStrip';
import { buildSheetIndex, datesBetween, personalSummary, resolveSheetCell } from '../../utils/printSheet';
import { leaveInfo, type LeaveKind } from '../../utils/leave';
import { getStationStyle } from '../../utils/stationStyles';
import { monthTitle } from '../../utils/rulesChecklist';
import StationMixSection from './profile/StationMixSection';
import WeekendsSection from './profile/WeekendsSection';
import LeaveSection, { type StagedLeave } from './profile/LeaveSection';
import MonthStrip from './profile/MonthStrip';
import { btnPrimary, btnSecondary, h2, inputFull, label, muted, seg, segGroup, sectionCard, warnBox } from '../layout/styles';

const ROLE_LABEL: Record<Employee['role'], string> = { cls: 'CLS', mlt: 'MLT', admin: 'Supervisor' };
const TYPE_LABEL: Record<Employee['employment_type'], string> = { 'full-time': 'Full-time', 'part-time': 'Part-time', 'per-diem': 'Per diem' };
const SHIFT_LABEL: Record<DefaultShift, string> = { am: 'AM', pm: 'PM', night: 'Night', floater: 'Floater' };

interface Details {
  name: string;
  email: string;
  employment_type: Employee['employment_type'];
  target_hours_week: string;
  default_shift: DefaultShift;
  role: Employee['role'];
}

function detailsOf(e: Employee): Details {
  return {
    name: e.name, email: e.email ?? '', employment_type: e.employment_type,
    target_hours_week: String(e.target_hours_week), default_shift: e.default_shift, role: e.role,
  };
}

function shiftTimes(shift: DefaultShift, shifts: Shift[]): string {
  const s = shifts.find(x => x.name.toLowerCase() === shift);
  return s ? `${s.start_time.replace(':', '')}–${s.end_time.replace(':', '')}` : '';
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

// ─── Editor (keyed so a save resets the drafts to the new saved state) ───

function ProfileEditor({ employee, employees, stations, shifts, month, setMonth, onSaved }: {
  employee: Employee; employees: Employee[]; stations: Station[]; shifts: Shift[];
  month: string; setMonth: (m: string) => void; onSaved: () => Promise<void>;
}) {
  const qc = useQueryClient();
  const settings = useSettings();
  const baseDetails = useMemo(() => detailsOf(employee), [employee]);
  const baseMix = useMemo(() => mixFromQualifications(employee.stations ?? []), [employee]);
  const baseRules = useMemo<RuleRow[]>(() => (employee.constraints ?? []).map(c => ({ rule_type: c.rule_type, rule_value: c.rule_value })), [employee]);

  const [details, setDetails] = useState<Details>(baseDetails);
  const [mix, setMix] = useState<MixState>(baseMix);
  const [rules, setRules] = useState<RuleRow[]>(baseRules);
  const [leave, setLeave] = useState<StagedLeave>({ adds: new Map(), removes: new Set() });
  const [saving, setSaving] = useState(false);

  const monthData = useQuery({ queryKey: ['employee-month', employee.id, month], queryFn: () => fetchEmployeeMonth(employee.id, month) });
  const { data: monthSchedule = [] } = useSchedule(month);
  const { data: savedLeave = [] } = useTimeOff({ employee_id: employee.id, month });
  const savedLeaveRows = savedLeave as TimeOffWithLeave[];

  const detailChanges = (Object.keys(details) as (keyof Details)[]).filter(k => details[k] !== baseDetails[k]).length;
  const changes = detailChanges + mixChangeCount(baseMix, mix) + ruleChangeCount(baseRules, rules) + leave.adds.size + leave.removes.size;

  useEffect(() => {
    if (!changes) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changes]);

  const hours = Number(details.target_hours_week);
  const problems: string[] = [];
  if (!details.name.trim()) problems.push('Enter a name.');
  if (!isValidEmail(details.email)) problems.push('Fix the work email.');
  if (!/^\d+$/.test(details.target_hours_week) || hours > 80) problems.push('Target hours must be a whole number from 0 to 80.');
  const mixState = mixCheck(mix);
  if (!mixState.ok) problems.push(`Station mix: ${mixState.message}.`);

  const discard = () => {
    setDetails(baseDetails); setMix(baseMix); setRules(baseRules); setLeave({ adds: new Map(), removes: new Set() });
  };

  const save = async () => {
    if (problems.length) { toast.error(problems[0]); return; }
    setSaving(true);
    try {
      if (detailChanges) {
        await updateEmployee(employee.id, {
          name: details.name.trim(), employment_type: details.employment_type, target_hours_week: hours,
          default_shift: details.default_shift, role: details.role, email: emailForApi(details.email),
        });
      }
      if (mixChangeCount(baseMix, mix)) await saveEmployeeStations(employee.id, mixPayload(mix));
      if (ruleChangeCount(baseRules, rules)) await saveConstraints(employee.id, normaliseRules(rules));
      const byType = new Map<LeaveKind, string[]>();
      for (const [date, t] of leave.adds) byType.set(t, [...(byType.get(t) ?? []), date]);
      for (const [leave_type, dates] of byType) await createTimeOff({ employee_id: employee.id, dates: dates.sort(), off_type: 'full', leave_type });
      for (const id of leave.removes) await deleteTimeOff(id);
      if (leave.adds.size || leave.removes.size) {
        qc.invalidateQueries({ queryKey: ['timeOff'] });
        qc.invalidateQueries({ queryKey: ['pto-impact'] });
      }
      qc.invalidateQueries({ queryKey: ['warnings'] });
      qc.invalidateQueries({ queryKey: ['employee-month', employee.id] });
      qc.invalidateQueries({ queryKey: ['rules'] });
      qc.invalidateQueries({ queryKey: ['stations'] });
      await onSaved();
      toast.success(`Saved ${changes} change${changes === 1 ? '' : 's'}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  // ── Derived views ──
  const assignments = monthData.data?.assignments ?? [];
  const actual = monthData.isSuccess ? actualMix(assignments) : null;
  const supervisorTurns = settings.data?.supervisor_weekend_rotation !== 'once_per_month';
  const rot = details.role === 'admin' && supervisorTurns
    ? supervisorRotation(employees.map(e => (e.id === employee.id ? { ...e, role: details.role, constraints: rules as Employee['constraints'] } : e)), employee.id)
    : undefined;
  const weekendRule = weekendRuleOf(rules, { supervisorRotation: rot });

  const effectiveLeave = [
    ...savedLeaveRows.filter(t => !leave.removes.has(t.id)),
    ...[...leave.adds.entries()].filter(([d]) => d.startsWith(month)).map(([date, t], i) => ({
      id: -1 - i, employee_id: employee.id, date, off_type: 'full' as const, leave_type: t, start_time: null, end_time: null, reason: null, employee_name: employee.name,
    })),
  ];
  const strip = weekendStrip({
    month, rule: weekendRule, offPattern: offPatternOf(rules),
    workedDates: assignments.map(a => a.date),
    leave: effectiveLeave.filter(t => t.off_type === 'full').map(t => ({ date: t.date, code: leaveInfo(t.leave_type).code })),
    scheduled: monthSchedule.length > 0,
    employmentType: details.employment_type,
  });

  const printRows = assignments.map(a => ({
    id: a.id, employee_id: employee.id, shift_id: a.shift_id, date: a.date, employee_name: employee.name,
    employment_type: details.employment_type, shift_name: a.shift_name, station_id: a.station_id, station_name: a.station_name,
    activity: (a.activity ?? undefined) as AssignmentActivity | undefined,
  }));
  const idx = buildSheetIndex(printRows, effectiveLeave);
  if (monthSchedule.length > 0) idx.scheduledMonths.add(month);
  const [yy, mm] = month.split('-').map(Number);
  const monthDays = datesBetween(`${month}-01`, `${month}-${String(new Date(Date.UTC(yy, mm, 0)).getUTCDate()).padStart(2, '0')}`);
  const stripDays = monthDays.map(date => ({
    date,
    cell: resolveSheetCell({ id: employee.id, employment_type: details.employment_type }, date, idx, n => getStationStyle(n, stations)),
  }));
  const sum = personalSummary({ id: employee.id }, month, printRows, effectiveLeave);
  const summary = [
    `${sum.shifts} shift${sum.shifts === 1 ? '' : 's'}`,
    `${sum.hours} h`,
    sum.weekend.count ? `weekends ${sum.weekend.label}` : 'no weekend days',
    `leave: ${sum.leaveText}`,
  ].join(' · ');

  const noEmail = employees.filter(e => !e.email).length;
  const monthLabel = monthTitle(month);
  const subtitle = [
    ROLE_LABEL[details.role],
    `${TYPE_LABEL[details.employment_type]} ${details.target_hours_week} h`,
    `${SHIFT_LABEL[details.default_shift]} ${shiftTimes(details.default_shift, shifts)}`.trim(),
    weekendRuleSentence(weekendRule),
  ].join(' · ');

  const set = <K extends keyof Details>(k: K, v: Details[K]) => setDetails(d => ({ ...d, [k]: v }));

  return (
    <div className="text-sm text-[#111418] -m-6">
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-[#e3e6ea] flex flex-wrap items-center gap-4 px-8 py-4">
        <Link to="/employees" className="inline-flex items-center min-h-[44px] font-semibold no-underline">← People</Link>
        <div className="min-w-0">
          <h1 className="m-0 text-[36px] leading-[1.05] font-bold tracking-tight">{details.name || employee.name}</h1>
          <div className={`mt-1 ${muted}`}>{subtitle}</div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2" role="region" aria-label="Save changes">
          <span className={`font-semibold ${changes ? 'text-[#7a4a00]' : muted}`} role="status">
            {changes ? `${changes} unsaved change${changes === 1 ? '' : 's'}` : 'All changes saved'}
          </span>
          <button type="button" className={btnSecondary} disabled={!changes || saving} onClick={discard}>Discard</button>
          <button type="button" className={btnPrimary} disabled={!changes || saving || problems.length > 0} onClick={save}
            title={problems[0]}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
        {changes > 0 && problems.length > 0 && <p className="basis-full m-0 text-[13px] text-[#b42318] font-semibold">Can’t save yet: {problems.join(' ')}</p>}
      </header>

      <div className="grid gap-5 px-8 py-6" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))' }}>
        <section className={sectionCard} aria-labelledby="details-heading">
          <h2 id="details-heading" className={h2}>Details</h2>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))' }}>
            <label className={label}>Name<input className={inputFull} value={details.name} onChange={e => set('name', e.target.value)} /></label>
            <label className={label}>Work email
              <input type="email" className={`${inputFull} ${isValidEmail(details.email) ? '' : 'border-[#b42318]'}`} value={details.email} placeholder="name@yourlab.example"
                aria-invalid={!isValidEmail(details.email)} onChange={e => set('email', e.target.value)} />
            </label>
            <label className={label}>Employment
              <select className={inputFull} value={details.employment_type} onChange={e => set('employment_type', e.target.value as Details['employment_type'])}>
                <option value="full-time">Full-time</option><option value="part-time">Part-time</option><option value="per-diem">Per diem</option>
              </select>
            </label>
            <label className={label}>Target hours a week
              <input inputMode="numeric" className={inputFull} value={details.target_hours_week} onChange={e => set('target_hours_week', e.target.value.replace(/\D/g, '').slice(0, 2))} />
            </label>
            <label className={label}>Shift
              <select className={inputFull} value={details.default_shift} onChange={e => set('default_shift', e.target.value as DefaultShift)}>
                <option value="am">AM {shiftTimes('am', shifts)}</option><option value="pm">PM {shiftTimes('pm', shifts)}</option>
                <option value="night">Night {shiftTimes('night', shifts)}</option><option value="floater">Floater (any shift)</option>
              </select>
            </label>
          </div>
          <div className={warnBox}>
            Schedule emails go to this address. Staff without an email get a printed page instead
            {noEmail ? `; ${noEmail} ${noEmail === 1 ? 'person still needs' : 'people still need'} one.` : '.'}
          </div>
          <div>
            <div id="role-label" className="text-xs font-bold text-[#4a525d] mb-2">Role</div>
            <div role="group" aria-labelledby="role-label" className={segGroup}>
              {(['cls', 'mlt', 'admin'] as const).map(r => (
                <button key={r} type="button" aria-pressed={details.role === r} className={seg(details.role === r)} onClick={() => set('role', r)}>{ROLE_LABEL[r]}</button>
              ))}
            </div>
          </div>
        </section>

        <StationMixSection
          employee={employee} role={details.role} stations={stations} employees={employees}
          mix={mix} baseline={baseMix} onChange={setMix} actual={actual} monthLabel={monthLabel}
        />

        <WeekendsSection employee={{ ...employee, role: details.role, employment_type: details.employment_type }} rules={rules} onChange={setRules} rule={weekendRule} strip={strip} />

        <LeaveSection
          month={month} monthLabel={monthLabel} saved={savedLeaveRows} staged={leave} onChange={setLeave}
          onMonth={d => setMonth(shiftMonth(month, d))}
          scheduled={new Set(assignments.map(a => a.date))}
        />
      </div>

      <div className="px-8 pb-8">
        <MonthStrip monthLabel={monthLabel} days={stripDays} summary={summary} hasSchedule={monthSchedule.length > 0} />
        {monthData.isError && <p className={`mt-2 text-[13px] ${muted}`}>Couldn’t load {employee.name}’s month: {(monthData.error as Error).message}</p>}
      </div>
    </div>
  );
}

export default function EmployeeProfilePage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const { data: employees = [], isLoading } = useEmployees();
  const { data: stations = [] } = useStations();
  const { data: shifts = [] } = useShifts();
  const [version, setVersion] = useState(0);
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : format(new Date(), 'yyyy-MM');
  const employee = employees.find(e => String(e.id) === id);

  if (isLoading) return <p className={muted}>Loading…</p>;
  if (!employee) {
    return (
      <div className="flex flex-col gap-3">
        <Link to="/employees" className="inline-flex items-center min-h-[44px] font-semibold">← People</Link>
        <p className={warnBox}>No active employee with id {id}.</p>
      </div>
    );
  }
  return (
    <ProfileEditor
      key={`${employee.id}:${version}`}
      employee={employee} employees={employees} stations={stations} shifts={shifts}
      month={month}
      setMonth={m => setParams({ month: m }, { replace: true })}
      onSaved={async () => {
        await qc.refetchQueries({ queryKey: ['employees'] });
        await qc.refetchQueries({ queryKey: ['timeOff'] });
        setVersion(v => v + 1);
      }}
    />
  );
}

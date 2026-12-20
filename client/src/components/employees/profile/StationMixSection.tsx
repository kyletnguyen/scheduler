import type { Employee, Station } from '../../../types';
import { chipStyle, getStationStyle, isAdminStation } from '../../../utils/stationStyles';
import {
  evenSplit, formatMix, mixCheck, mixGapPoints, parsePercent, setBenchPercent, setDesk, toggleBenchStation,
  type ActualMix, type MixState,
} from '../../../utils/stationMix';
import { btnSecondary, critBox, h2, infoBox, muted, okText, sectionCard, warnText } from '../../layout/styles';

interface Props {
  employee: Employee;
  role: Employee['role'];
  stations: Station[];
  employees: Employee[];
  mix: MixState;
  baseline: MixState;
  onChange: (m: MixState) => void;
  actual: ActualMix | null;
  monthLabel: string;
}

export default function StationMixSection({ employee, role, stations, employees, mix, baseline, onChange, actual, monthLabel }: Props) {
  const bench = stations.filter(s => !isAdminStation(s));
  const desk = stations.find(s => isAdminStation(s));
  const order = bench.map(s => s.id);
  const check = mixCheck(mix);
  const changed = JSON.stringify(mix.bench) !== JSON.stringify(baseline.bench);
  const was = baseline.bench.map(e => e.pct).join(' / ');
  const pct = (id: number) => mix.bench.find(e => e.stationId === id)?.pct;
  const gap = actual ? mixGapPoints(mix, actual) : 0;

  // Who else covers the stations in this mix (same role + usual shift)
  const peers = mix.bench.map(e => {
    const s = stations.find(x => x.id === e.stationId);
    const names = employees
      .filter(p => p.id !== employee.id && p.role === role && p.default_shift === employee.default_shift && (p.stations ?? []).some(q => q.id === e.stationId))
      .map(p => p.name);
    return { name: s?.name ?? '', names };
  }).filter(p => p.name);
  const roleWord = role === 'admin' ? 'supervisors' : role.toUpperCase();

  return (
    <section className={sectionCard} aria-labelledby="mix-heading">
      <div className="flex flex-wrap justify-between items-baseline gap-3">
        <h2 id="mix-heading" className={h2}>Station mix</h2>
        <span className={`font-bold ${check.ok ? okText : warnText}`} role="status">
          {check.message}
          {changed && was && <span className={warnText}> · unsaved, was {was}</span>}
        </span>
      </div>
      <p className={`m-0 text-[13px] ${muted}`}>Share of bench days at each station. Must add up to 100%. The Admin desk is not part of the mix.</p>

      {mix.bench.length > 0 && (
        <div className="flex h-10 rounded-lg overflow-hidden font-bold text-sm border border-[#e3e6ea]" aria-hidden>
          {mix.bench.filter(e => e.pct > 0).map(e => {
            const s = stations.find(x => x.id === e.stationId);
            if (!s) return null;
            const st = getStationStyle(s);
            return (
              <div key={e.stationId} style={{ width: `${(e.pct / Math.max(100, check.total)) * 100}%`, ...chipStyle(st) }} className="flex items-center px-3 whitespace-nowrap overflow-hidden">
                {e.pct >= 18 ? `${s.name.replace('/UA', '')} ${e.pct}%` : `${st.code} ${e.pct}%`}
              </div>
            );
          })}
          {check.total < 100 && <div style={{ width: `${100 - check.total}%` }} className="bg-[repeating-linear-gradient(45deg,#fff,#fff_6px,#f1f3f5_6px,#f1f3f5_12px)]" />}
        </div>
      )}

      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        {bench.map(s => {
          const st = getStationStyle(s);
          const value = pct(s.id);
          const on = value !== undefined;
          const mltBlocked = role === 'mlt' && s.require_cls === 0;
          return (
            <div key={s.id} className={`flex items-center gap-2.5 min-w-0 box-border border border-[#e3e6ea] rounded-lg px-2.5 py-2 ${on ? 'bg-white' : 'bg-[#f6f7f9]'}`}>
              <span className="shrink-0 inline-flex items-center justify-center min-w-[32px] h-6 rounded text-xs font-bold" style={chipStyle(st)}>{st.code}</span>
              <span className={`flex-auto min-w-0 [overflow-wrap:anywhere] font-semibold ${on ? '' : 'text-[#5b6470]'}`}>
                {s.name}
                {!on && <span className="block text-xs font-normal">{mltBlocked ? 'CLS only' : 'not qualified'}</span>}
              </span>
              {on ? (
                <>
                  <input
                    aria-label={`${s.name} percent`}
                    inputMode="numeric"
                    className="flex-[0_0_64px] w-16 box-border min-h-[44px] text-right px-2 border border-[#c9ced6] rounded-md text-base bg-white"
                    value={String(value)}
                    onChange={e => { const n = parsePercent(e.target.value); if (n !== null) onChange(setBenchPercent(mix, s.id, n)); }}
                  />
                  <span className={`shrink-0 ${muted}`}>%</span>
                  <button type="button" className="shrink-0 min-h-[44px] min-w-[44px] rounded-md text-[#4a525d] hover:text-[#b42318]" aria-label={`Remove ${s.name}`}
                    onClick={() => onChange(toggleBenchStation(mix, s.id, order))}>✕</button>
                </>
              ) : (
                <button type="button" className={`shrink-0 ${btnSecondary}`} disabled={mltBlocked} onClick={() => onChange(toggleBenchStation(mix, s.id, order))}>Add</button>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        {mix.bench.length > 1 && <button type="button" className={btnSecondary} onClick={() => onChange(evenSplit(mix))}>Split evenly</button>}
        {desk && (role === 'admin' || mix.desk) && (
          <div className="flex flex-wrap items-center gap-2.5 min-w-0 max-w-full box-border border border-[#e3e6ea] rounded-lg px-2.5 py-1.5 bg-white">
            <span className="shrink-0 inline-flex items-center justify-center min-w-[32px] h-6 rounded text-xs font-bold" style={chipStyle(getStationStyle(desk))}>{getStationStyle(desk).code}</span>
            <span className="font-semibold">Admin desk</span>
            {mix.desk ? (
              <>
                <label className="flex items-center gap-1.5 text-[13px]">
                  Weight
                  <input inputMode="numeric" className="flex-[0_0_64px] w-16 box-border min-h-[44px] text-right px-2 border border-[#c9ced6] rounded-md text-base"
                    value={String(mix.desk.weight)}
                    onChange={e => { const n = parsePercent(e.target.value); if (n !== null) onChange(setDesk(mix, { stationId: desk.id, weight: n })); }} />
                </label>
                <span className={`text-xs ${muted}`}>separate from the 100%</span>
                <button type="button" className="shrink-0 min-h-[44px] min-w-[44px] rounded-md text-[#4a525d] hover:text-[#b42318]" aria-label="Remove Admin desk" onClick={() => onChange(setDesk(mix, null))}>✕</button>
              </>
            ) : (
              <button type="button" className={btnSecondary} onClick={() => onChange(setDesk(mix, { stationId: desk.id, weight: 50 }))}>Add desk days</button>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-3 text-[13px]" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        {actual && actual.benchDays > 0 ? (
          <div className={gap >= 10 ? critBox : infoBox}>
            <strong>{monthLabel} actual: {formatMix(actual.entries)}.</strong>
            {actual.deskDays > 0 && ` Plus ${actual.deskDays} desk day${actual.deskDays === 1 ? '' : 's'}.`}
            {gap >= 10 ? ` That is ${gap} points off this mix.` : ' Close to this mix.'}
          </div>
        ) : (
          <div className={infoBox}>{monthLabel}: no bench days scheduled yet.</div>
        )}
        {peers.length > 0 && (
          <div className={infoBox}>
            {peers.map(p => (
              <div key={p.name}>{p.names.length} other {roleWord} on {employee.default_shift.toUpperCase()} cover {p.name}{p.names.length ? `: ${p.names.join(', ')}` : ''}.</div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

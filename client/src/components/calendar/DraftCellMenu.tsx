import { useEffect, useRef } from 'react';
import type { Employee } from '../../types';
import type { StationEligibility } from '../../utils/availability';
import type { DraftCellOptions } from '../../utils/draftMode';
import { chipStyle, type StationDisplay } from '../../utils/stationStyles';
import { LockGlyph, PinGlyph } from './Chips';

interface Props {
  employee: Employee;
  dayLabel: string;
  options: DraftCellOptions;
  /** "Hematology/UA" / "day off" */
  draftText: string;
  /** "Chemistry" / "off" */
  savedText: string;
  /** The draft's station that day (null when off or no station). */
  draftStationId: number | null;
  /** Every active station with whether this person can work it (and why not). */
  eligibility: StationEligibility[];
  /** Why they aren't usually available that day ("blocked Tuesdays") — can still be assigned. */
  availabilityNote: string | null;
  /** "Kept by you at C" when the cell already has an edit. */
  overrideText: string | null;
  getStationDisplay: (name: string) => StationDisplay;
  onKeepCurrent: () => void;
  onPin: (stationId: number) => void;
  onOff: () => void;
  onRemovePin: () => void;
  onClose: () => void;
}

/**
 * The cell menu in draft mode. Every choice becomes a pin (keep this person at this station
 * that day) or a day off, and the draft is re-planned around it.
 */
export default function DraftCellMenu(p: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const { onClose } = p;
  useEffect(() => { panel.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus(); }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);

  const o = p.options;
  const listing = o.move || o.assign;
  const stations = p.eligibility.filter(e => e.station.id !== p.draftStationId);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={p.onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="draft-cell-title"
        className="bg-white rounded-xl shadow-2xl border border-gray-200 w-[400px] max-w-[95vw] max-h-[85vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 pt-4 pb-3 border-b border-gray-100">
          <div className="text-[12px] font-bold uppercase tracking-wide text-[#163aa3]">Draft</div>
          <h3 id="draft-cell-title" className="m-0 text-[16px] font-bold text-gray-900">{p.employee.name} · {p.dayLabel}</h3>
          <p className="m-0 mt-1 text-[13px] text-gray-700">
            In the draft: <strong>{p.draftText}</strong> · Now: <strong>{p.savedText}</strong>
          </p>
          {p.overrideText && (
            <p className="m-0 mt-1 flex items-center gap-1.5 text-[13px] font-semibold text-[#163aa3]"><PinGlyph size={11} color="#1f4fd6" /> {p.overrideText}</p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-2">
          {o.blocked === 'locked' && (
            <p className="m-0 flex items-start gap-2 text-[14px] text-gray-800">
              <span className="mt-1"><LockGlyph size={11} color="#111418" /></span>
              Locked: Auto-Generate never changes this cell. To change it, discard the draft and unlock the cell first.
            </p>
          )}
          {o.blocked === 'leave' && (
            <p className="m-0 text-[14px] text-gray-800">{p.employee.name} is on leave this day, so the draft can't schedule them. Remove the leave on their profile first.</p>
          )}

          {o.keepCurrent && (
            <button type="button" onClick={p.onKeepCurrent} className="w-full text-left px-3 py-2.5 min-h-[44px] rounded-lg border border-[#1f4fd6] bg-[#eef2fd] hover:bg-[#e1e8fc]">
              <div className="text-[14px] font-semibold text-gray-900">{o.keepCurrent.label}</div>
              <div className="text-[12px] text-gray-700">Keep what's on the schedule now; the rest of the day is re-planned around it.</div>
            </button>
          )}

          {listing && (
            <div>
              <div className="text-[12px] font-bold text-gray-700 mt-1 mb-1">{o.move ? 'Move to …' : 'Assign to …'}</div>
              {o.assign && p.availabilityNote && (
                <p className="m-0 mb-1.5 text-[12px] text-[#7a4a00]">Not usually available: {p.availabilityNote}. You can still assign them.</p>
              )}
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {stations.map(e => {
                  const sd = p.getStationDisplay(e.station.name);
                  return (
                    <li key={e.station.id}>
                      <button
                        type="button"
                        disabled={!e.eligible}
                        onClick={() => p.onPin(e.station.id)}
                        className="w-full text-left flex items-center gap-2.5 px-2.5 min-h-[44px] rounded-lg hover:bg-gray-100 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                      >
                        <span className="inline-flex items-center justify-center min-w-[30px] h-6 px-1 rounded text-[12px] font-bold" style={chipStyle({ bg: sd.bg, fg: sd.fg })}>{sd.code}</span>
                        <span className={`flex-1 text-[14px] ${e.eligible ? 'text-gray-900' : 'text-gray-600'}`}>{e.station.name}</span>
                        {!e.eligible && <span className="text-[12px] text-gray-700">can't: {e.reasons.join(', ')}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {o.dayOff && (
            <button type="button" onClick={p.onOff} className="w-full text-left px-3 py-2.5 min-h-[44px] rounded-lg border border-gray-200 hover:bg-gray-50">
              <div className="text-[14px] font-semibold text-gray-900">Day off</div>
              <div className="text-[12px] text-gray-700">{p.employee.name} stays off this day; someone else covers.</div>
            </button>
          )}

          {o.removePin && (
            <button type="button" onClick={p.onRemovePin} className="w-full text-left px-3 py-2.5 min-h-[44px] rounded-lg border border-gray-200 hover:bg-gray-50">
              <div className="text-[14px] font-semibold text-gray-900">Remove pin</div>
              <div className="text-[12px] text-gray-700">Let Auto-Generate decide this cell again.</div>
            </button>
          )}
        </div>

        <div className="px-4 py-2 border-t border-gray-100 bg-gray-50 flex justify-end">
          <button type="button" onClick={p.onClose} className="min-h-[44px] px-3 text-[14px] font-semibold text-gray-700 hover:text-gray-900">Close</button>
        </div>
      </div>
    </div>
  );
}

import React, { useState, useMemo, useCallback, useRef } from 'react';
import { useStations, useSaveEmployeeStations } from '../../hooks/useStations';
import type { Employee } from '../../types';
import { buildStationStyleMap, benchShares, isAdminStation } from '../../utils/stationStyles';
import toast from 'react-hot-toast';

interface Props {
  employee: Employee;
  onClose: () => void;
}

/** Individual slider row — owns its value while dragging so siblings don't re-render. */
const StationSlider = React.memo(function StationSlider({
  stationId,
  stationName,
  bg,
  fg,
  code,
  committedWeight,
  share,
  sum,
  isDesk,
  onCommit,
}: {
  stationId: number;
  stationName: string;
  bg: string;
  fg: string;
  code: string | undefined;
  committedWeight: number;
  /** Bench share 0-100, or null for the Admin desk (not part of the mix). */
  share: number | null;
  /** Sum of bench weights the share is computed from. */
  sum: number;
  isDesk: boolean;
  onCommit: (id: number, value: number) => void;
}) {
  // Value while dragging (null = show the committed value from the parent)
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [inputText, setInputText] = useState('');
  const dragging = useRef(false);

  const display = dragValue ?? committedWeight;

  const commitInput = () => {
    const parsed = parseInt(inputText, 10);
    if (!isNaN(parsed)) {
      const clamped = Math.max(0, Math.min(100, parsed));
      onCommit(stationId, clamped);
    }
    setEditing(false);
  };

  return (
    <div className={`rounded-lg border px-3 py-2 ${isDesk ? 'bg-gray-50 border-dashed border-gray-300' : 'bg-white border-gray-200'}`}>
      <div className="flex items-center justify-between mb-1.5 gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {code && (
            <span
              className="px-1.5 h-5 rounded text-xs font-bold flex items-center justify-center shrink-0"
              style={{ backgroundColor: bg, color: fg }}
            >
              {code}
            </span>
          )}
          <span className="text-sm font-medium text-gray-800">{stationName}</span>
          {isDesk && <span className="text-xs text-gray-500">Desk weight (not part of station mix)</span>}
        </div>
        <div className="flex items-center gap-3 text-xs tabular-nums shrink-0">
          {editing ? (
            <div className="flex items-center gap-0.5">
              <span className="text-gray-500">wt</span>
              <input
                type="number"
                min={0}
                max={100}
                autoFocus
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onBlur={commitInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitInput();
                  if (e.key === 'Escape') setEditing(false);
                }}
                className="w-[48px] text-right text-xs font-semibold text-gray-800 border border-gray-300 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-green-400"
              />
            </div>
          ) : (
            <button
              onClick={() => { setInputText(String(display)); setEditing(true); }}
              className="text-gray-600 hover:text-green-700 cursor-text"
              title="Click to type a value"
            >
              wt <span className="font-semibold text-gray-900">{display}</span>
            </button>
          )}
          {share !== null ? (
            <span className="text-gray-600" title={`${display} of ${sum} total bench weight`}>
              ÷ {sum} =
              <span className="ml-1 font-bold px-1.5 py-0.5 rounded min-w-[42px] inline-block text-center" style={{ backgroundColor: bg, color: fg }}>
                {share}%
              </span>
            </span>
          ) : (
            <span className="text-gray-500 italic">not in bench %</span>
          )}
        </div>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        value={display}
        aria-label={`${stationName} weight`}
        onPointerDown={() => { dragging.current = true; }}
        onPointerUp={(e) => {
          dragging.current = false;
          setDragValue(null);
          onCommit(stationId, Number(e.currentTarget.value));
        }}
        onLostPointerCapture={(e) => {
          if (dragging.current) {
            dragging.current = false;
            setDragValue(null);
            onCommit(stationId, Number(e.currentTarget.value));
          }
        }}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (dragging.current) setDragValue(v);
          else onCommit(stationId, v);
        }}
        className="station-slider"
        style={{
          '--track-color': fg,
          '--fill-pct': `${display}%`,
        } as React.CSSProperties}
      />
    </div>
  );
});

export default function StationsEditor({ employee, onClose }: Props) {
  const { data: allStations = [] } = useStations();
  const saveMutation = useSaveEmployeeStations();

  const stationStyleMap = useMemo(() => buildStationStyleMap(allStations), [allStations]);

  // Weight per station_id (0-100). Excluded stations are absent from the map.
  const [weights, setWeights] = useState<Map<number, number>>(() => {
    const m = new Map<number, number>();
    for (const s of employee.stations ?? []) {
      m.set(s.id, s.weight ?? 50);
    }
    return m;
  });

  const toggleStation = (id: number) => {
    const next = new Map(weights);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.set(id, 50);
    }
    setWeights(next);
  };

  const commitWeight = useCallback((id: number, value: number) => {
    setWeights(prev => {
      const next = new Map(prev);
      next.set(id, value);
      return next;
    });
  }, []);

  // Bench share excludes Admin (desk), matching the schedule engine's target.
  const bench = useMemo(() => benchShares(
    allStations
      .filter(s => weights.has(s.id))
      .map(s => ({ stationId: s.id, name: s.name, abbr: s.abbr, weight: weights.get(s.id) ?? 50 })),
  ), [allStations, weights]);

  const selected = [
    ...allStations.filter(s => weights.has(s.id) && !isAdminStation(s)),
    ...allStations.filter(s => weights.has(s.id) && isAdminStation(s)),
  ];

  const handleSave = () => {
    const payload = [...weights.entries()].map(([station_id, weight]) => ({ station_id, weight }));
    saveMutation.mutate(
      { employeeId: employee.id, stations: payload },
      {
        onSuccess: () => { toast.success('Stations saved'); onClose(); },
        onError: (err) => toast.error(err.message),
      }
    );
  };

  return (
    <td colSpan={5} className="px-0 py-0">
      <div className="bg-green-50 border-t border-b border-green-200 px-4 py-3">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm font-semibold text-gray-700">Station Preferences — {employee.name}</span>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-700 text-sm" aria-label="Close">&times;</button>
        </div>

        <p className="text-xs text-gray-600 mb-3">
          Click a station to add it, then drag the slider to set preference strength (0 = last resort, 100 = strongly preferred).
          The bench % is each station's weight divided by the total bench weight — Admin (desk) is not part of the mix.
        </p>

        {/* Station toggle pills */}
        <div className="flex flex-wrap gap-2 mb-3">
          {allStations.map((station) => {
            const isSelected = weights.has(station.id);
            const style = stationStyleMap[station.name];
            return (
              <button
                key={station.id}
                onClick={() => toggleStation(station.id)}
                className={`px-3 py-1.5 rounded text-xs font-medium transition-all border ${
                  isSelected
                    ? 'border-transparent shadow-sm'
                    : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-100'
                }`}
                style={isSelected && style ? { backgroundColor: style.bg, color: style.fg } : undefined}
              >
                {isSelected && style ? `${style.code} · ` : ''}{station.name}
              </button>
            );
          })}
          {allStations.length === 0 && (
            <span className="text-xs text-gray-500">No stations configured. Add them on the Stations page.</span>
          )}
        </div>

        {selected.length > 0 && (
          <div className="space-y-1.5 mb-3">
            {bench.shares.size > 0 && (
              <div className="text-xs text-gray-600">
                Bench total weight: <span className="font-semibold text-gray-900">{bench.sum}</span>
              </div>
            )}
            {selected.map((station) => {
              const style = stationStyleMap[station.name];
              const isDesk = isAdminStation(station);
              const frac = bench.shares.get(station.id);
              return (
                <StationSlider
                  key={station.id}
                  stationId={station.id}
                  stationName={station.name}
                  bg={style?.bg ?? '#e4e8ee'}
                  fg={style?.fg ?? '#263241'}
                  code={style?.code}
                  committedWeight={weights.get(station.id) ?? 50}
                  share={isDesk || frac === undefined ? null : Math.round(frac * 100)}
                  sum={bench.sum}
                  isDesk={isDesk}
                  onCommit={commitWeight}
                />
              );
            })}
          </div>
        )}

        <div className="flex gap-2">
          <button
            onClick={handleSave}
            disabled={saveMutation.isPending}
            className="px-3 py-1.5 bg-green-600 text-white rounded text-xs hover:bg-green-700 disabled:opacity-50"
          >
            {saveMutation.isPending ? 'Saving...' : 'Save Preferences'}
          </button>
          <button onClick={onClose} className="px-3 py-1.5 bg-gray-200 rounded text-xs hover:bg-gray-300">
            Cancel
          </button>
        </div>
      </div>
    </td>
  );
}

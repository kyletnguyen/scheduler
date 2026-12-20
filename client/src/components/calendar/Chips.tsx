import type React from 'react';
import { chipStyle, UI_COLORS, type Swatch } from '../../utils/stationStyles';

/** Small fixed-size code chip (legend, modals, summary). */
export function Chip({ swatch, label, title }: { swatch: Swatch; label: React.ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center justify-center h-[22px] min-w-[26px] px-0.5 rounded text-[12px] font-bold leading-none tracking-tighter whitespace-nowrap"
      style={chipStyle(swatch)}
    >
      {label}
    </span>
  );
}

/** Leave but still assigned: red outline + red text, so it reads as a conflict, not as plain leave. */
export function ConflictChip({ label }: { label: React.ReactNode }) {
  return (
    <span
      className="inline-flex items-center justify-center h-[22px] min-w-[26px] px-0.5 rounded text-[12px] font-extrabold leading-none tracking-tighter whitespace-nowrap"
      style={{ backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg, boxShadow: `inset 0 0 0 2px ${UI_COLORS.critical.fg}` }}
    >
      {label}
    </span>
  );
}

/** Lock glyph for locked cells (decorative; the cell's label says "locked"). */
export function LockGlyph({ size = 9, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 12" aria-hidden="true" focusable="false">
      <path d="M2.5 5V3.5a2.5 2.5 0 0 1 5 0V5" fill="none" stroke={color} strokeWidth="1.4" />
      <rect x="1" y="5" width="8" height="6.5" rx="1.2" fill={color} />
    </svg>
  );
}

/** Pin glyph for draft cells the manager decided (kept / moved / day off). Decorative. */
export function PinGlyph({ size = 10, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <circle cx="6" cy="4" r="3.2" fill={color} stroke="#ffffff" strokeWidth="1" />
      <path d="M6 7.2 L6 11.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Corner tick for hand-edited cells (decorative; the cell's label says "edited by hand"). */
export function ManualTick({ color = '#1f4fd6' }: { color?: string }) {
  return (
    <span
      aria-hidden="true"
      className="absolute top-0 right-0 w-0 h-0"
      style={{ borderTop: `7px solid ${color}`, borderLeft: '7px solid transparent' }}
    />
  );
}

import type { Station } from '../types';

/**
 * Shared schedule palette: tinted fill + dark text (every pair >= 4.5:1).
 * Used by the month grid, the employee screens and the PDF exports so that
 * screen and paper read the same — and still read in grayscale, because
 * every coloured cell also carries a text code.
 */
export interface Swatch {
  bg: string;
  fg: string;
  border?: string;
}

export const PALETTE = {
  chemistry:   { bg: '#fbeeb0', fg: '#5c4300' },
  hematology:  { bg: '#e9e1fb', fg: '#44277f' },
  micro:       { bg: '#d6f0d9', fg: '#18502a' },
  bloodBank:   { bg: '#fbdde1', fg: '#7f1d2c' },
  admin:       { bg: '#e4e8ee', fg: '#263241' },
  pto:         { bg: '#cfe2ff', fg: '#12397a' },
  pm:          { bg: '#fed7aa', fg: '#7c2d12' },
  night:       { bg: '#1e3a8a', fg: '#ffffff' },
  off:         { bg: '#ffffff', fg: '#6b7280', border: '#d5d9df' },
} satisfies Record<string, Swatch>;

export const UI_COLORS = {
  weekend: '#eef0f3',
  weekendRule: '#b8bec8',
  critical: { bg: '#fdecea', fg: '#b42318' },
  warning: { bg: '#fff7e6', fg: '#7a4a00' },
  primary: '#1f4fd6',
  sectionBar: '#f7e7a1',
};

export interface StationDisplay {
  /** Abbreviation configured in the DB (e.g. "HM"). */
  abbr: string;
  /** Short text code shown in cells (C / H / M / BB / AD, or the abbr for other stations). */
  code: string;
  /** Code used on the posted paper sheet for AM shifts (AM C, AM H, M, BB, ADM). */
  sheetCode: string;
  /** Configured accent color (what the station style editor edits). */
  color: string;
  /** Tinted fill. */
  bg: string;
  /** Dark text color on the fill. */
  fg: string;
  /** bg as RGB (for jsPDF). */
  rgb: [number, number, number];
  /** fg as RGB (for jsPDF). */
  fgRgb: [number, number, number];
  isAdmin: boolean;
}

interface KnownStation {
  swatch: Swatch;
  code: string;
  sheetCode: string;
  defaultColor: string;
  isAdmin?: boolean;
}

/**
 * The single source of truth for station codes.
 * code      = what the app grid shows (AD for the admin desk)
 * sheetCode = what the posted paper sheet prints for AM shifts (ADM for the admin desk)
 */
const KNOWN_BY_ABBR: Record<string, KnownStation> = {
  CH: { swatch: PALETTE.chemistry,  code: 'C',  sheetCode: 'AM C', defaultColor: '#d97706' },
  HM: { swatch: PALETTE.hematology, code: 'H',  sheetCode: 'AM H', defaultColor: '#8b5cf6' },
  MC: { swatch: PALETTE.micro,      code: 'M',  sheetCode: 'M',    defaultColor: '#059669' },
  BB: { swatch: PALETTE.bloodBank,  code: 'BB', sheetCode: 'BB',   defaultColor: '#dc2626' },
  AD: { swatch: PALETTE.admin,      code: 'AD', sheetCode: 'ADM',  defaultColor: '#0ea5e9', isAdmin: true },
};

const KNOWN_BY_NAME: Record<string, string> = {
  'Chemistry': 'CH',
  'Hematology/UA': 'HM',
  'Hematology': 'HM',
  'Microbiology': 'MC',
  'Blood Bank': 'BB',
  'Admin': 'AD',
};

const FALLBACK_COLOR = '#9ca3af';

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = (i: number) => {
    const v = parseInt(h.substring(i, i + 2), 16);
    return Number.isFinite(v) ? v : 0;
  };
  return [n(0), n(2), n(4)];
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function mix(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function luminance([r, g, b]: [number, number, number]): number {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(hexToRgb(a));
  const lb = luminance(hexToRgb(b));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Light tint + dark text derived from any accent color, guaranteed >= 4.5:1. */
export function tintFromColor(color: string): Swatch {
  const base = hexToRgb(color);
  const white: [number, number, number] = [255, 255, 255];
  const black: [number, number, number] = [0, 0, 0];
  const bg = rgbToHex(mix(base, white, 0.8));
  let t = 0.5;
  let fg = rgbToHex(mix(base, black, t));
  while (contrastRatio(fg, bg) < 4.5 && t < 0.95) {
    t += 0.05;
    fg = rgbToHex(mix(base, black, t));
  }
  return { bg, fg };
}

/** True for the Admin (supervisor desk) station, which is not part of the bench mix. */
export function isAdminStation(s: { name: string; abbr?: string | null }): boolean {
  return s.name === 'Admin' || (s.abbr ?? '').toUpperCase() === 'AD';
}

export function getStationStyle(station: Station): StationDisplay;
export function getStationStyle(name: string, stations: Station[]): StationDisplay;
export function getStationStyle(nameOrStation: string | Station, stations?: Station[]): StationDisplay {
  let name: string;
  let color: string | undefined;
  let abbr: string | undefined;

  if (typeof nameOrStation === 'object') {
    name = nameOrStation.name;
    color = nameOrStation.color;
    abbr = nameOrStation.abbr;
  } else {
    name = nameOrStation;
    const found = stations?.find(s => s.name === name);
    color = found?.color;
    abbr = found?.abbr;
  }

  const resolvedAbbr = (abbr && abbr !== '')
    ? abbr.toUpperCase()
    : (KNOWN_BY_NAME[name] ?? name.substring(0, 2).toUpperCase());
  const known = KNOWN_BY_ABBR[resolvedAbbr] ?? KNOWN_BY_ABBR[KNOWN_BY_NAME[name] ?? ''];
  const resolvedColor = (color && color !== '') ? color : (known?.defaultColor ?? FALLBACK_COLOR);
  const swatch = known ? known.swatch : tintFromColor(resolvedColor);

  return {
    abbr: resolvedAbbr,
    code: known?.code ?? resolvedAbbr,
    sheetCode: known?.sheetCode ?? resolvedAbbr,
    color: resolvedColor,
    bg: swatch.bg,
    fg: swatch.fg,
    rgb: hexToRgb(swatch.bg),
    fgRgb: hexToRgb(swatch.fg),
    isAdmin: known?.isAdmin ?? isAdminStation({ name, abbr: resolvedAbbr }),
  };
}

export function buildStationStyleMap(stations: Station[]): Record<string, StationDisplay> {
  const map: Record<string, StationDisplay> = {};
  for (const s of stations) {
    map[s.name] = getStationStyle(s);
  }
  return map;
}

/** Inline style for a code chip. */
export function chipStyle(s: Swatch): { backgroundColor: string; color: string; boxShadow?: string } {
  return s.border
    ? { backgroundColor: s.bg, color: s.fg, boxShadow: `inset 0 0 0 1px ${s.border}` }
    : { backgroundColor: s.bg, color: s.fg };
}

/**
 * Bench share math used by the station-preference editors and the summary:
 * Admin (desk) is excluded, matching the schedule engine's target.
 */
export function benchShares(entries: { stationId: number; name: string; abbr?: string; weight: number }[]): {
  sum: number;
  shares: Map<number, number>; // stationId -> fraction 0..1 (bench stations only)
} {
  const bench = entries.filter(e => !isAdminStation({ name: e.name, abbr: e.abbr }));
  const sum = bench.reduce((a, e) => a + e.weight, 0);
  const shares = new Map<number, number>();
  for (const e of bench) {
    shares.set(e.stationId, sum > 0 ? e.weight / sum : bench.length > 0 ? 1 / bench.length : 0);
  }
  return { sum, shares };
}

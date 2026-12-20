/**
 * Lab policy settings (table `settings`, JSON values). Every known key has a default, so
 * an empty table behaves exactly like v2.1.
 *
 *   mlt_alone_weekend_hema_chem   'allowed' | 'not_allowed'
 *   supervisor_weekend_rotation   'every_nth' | 'once_per_month'
 *   attest_pattern                'every_other_first_full' | 'none'
 *   holidays                      ('MM-DD' | 'memorial' | 'labor' | 'thanksgiving')[]
 *   week_start                    'sun'
 */
import { z } from 'zod';
import type { Database } from 'better-sqlite3';

const mmdd = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'holiday must be MM-DD or memorial/labor/thanksgiving');
export const HOLIDAY_TOKENS = ['memorial', 'labor', 'thanksgiving'] as const;

export const SETTING_SCHEMAS = {
  mlt_alone_weekend_hema_chem: z.enum(['allowed', 'not_allowed']),
  supervisor_weekend_rotation: z.enum(['every_nth', 'once_per_month']),
  attest_pattern: z.enum(['every_other_first_full', 'none']),
  holidays: z.array(z.union([z.enum(HOLIDAY_TOKENS), mmdd])).max(60).transform(a => [...new Set(a)]),
  week_start: z.enum(['sun']),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type Settings = { [K in SettingKey]: z.output<(typeof SETTING_SCHEMAS)[K]> };

export const SETTING_DEFAULTS: Settings = {
  mlt_alone_weekend_hema_chem: 'allowed',
  supervisor_weekend_rotation: 'every_nth',
  attest_pattern: 'every_other_first_full',
  holidays: ['01-01', '07-04', '12-25', 'memorial', 'labor', 'thanksgiving'],
  week_start: 'sun',
};

export const SETTING_KEYS = Object.keys(SETTING_SCHEMAS) as SettingKey[];
export const isSettingKey = (k: unknown): k is SettingKey => typeof k === 'string' && k in SETTING_SCHEMAS;

function hasTable(db: Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get();
}

/** All settings: stored values where valid, defaults for the rest. */
export function getSettings(db: Database): Settings {
  const out: Record<string, unknown> = { ...SETTING_DEFAULTS, holidays: [...SETTING_DEFAULTS.holidays] };
  if (!hasTable(db)) return out as Settings;
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  for (const { key, value } of rows) {
    if (!isSettingKey(key)) continue;
    try {
      const parsed = SETTING_SCHEMAS[key].safeParse(JSON.parse(value));
      if (parsed.success) out[key] = parsed.data;
    } catch { /* malformed JSON → default */ }
  }
  return out as Settings;
}

/** Validate and store one setting. Returns the error message when the value is invalid. */
export function setSetting(db: Database, key: SettingKey, value: unknown): { ok: true } | { ok: false; error: unknown } {
  const parsed = SETTING_SCHEMAS[key].safeParse(value);
  if (!parsed.success) return { ok: false, error: parsed.error.flatten() };
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(parsed.data));
  return { ok: true };
}

// ─── Calendar helpers for markers ───

function utc(y: number, m: number, d: number) { return new Date(Date.UTC(y, m - 1, d)); }
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** n-th weekday (0=Sun) of a month; n = -1 for the last one. */
function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = utc(year, month, 1).getUTCDay();
    return iso(utc(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7));
  }
  const lastDay = utc(year, month + 1, 0);
  return iso(utc(year, month, lastDay.getUTCDate() - ((lastDay.getUTCDay() - weekday + 7) % 7)));
}

const HOLIDAY_NAMES: Record<string, string> = {
  '01-01': "New Year's Day", '07-04': 'Independence Day', '12-25': 'Christmas',
  memorial: 'Memorial Day', labor: 'Labor Day', thanksgiving: 'Thanksgiving',
};

/** Resolve the holiday list to concrete dates in `year`. */
export function holidayDates(holidays: string[], year: number): { date: string; label: string }[] {
  const out: { date: string; label: string }[] = [];
  for (const h of holidays) {
    let date: string;
    if (h === 'memorial') date = nthWeekday(year, 5, 1, -1);
    else if (h === 'labor') date = nthWeekday(year, 9, 1, 1);
    else if (h === 'thanksgiving') date = nthWeekday(year, 11, 4, 4);
    else {
      date = `${year}-${h}`;
      const [, m, d] = date.split('-').map(Number);
      if (utc(year, m, d).getUTCMonth() !== m - 1) continue; // e.g. 02-30
    }
    out.push({ date, label: HOLIDAY_NAMES[h] ?? 'Holiday' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** ATTEST Saturdays: every other full Sat–Sun weekend of the month, starting with the first. */
export function attestSaturdays(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const n = utc(y, m + 1, 0).getUTCDate();
  const sats: string[] = [];
  for (let d = 1; d < n; d++) if (utc(y, m, d).getUTCDay() === 6) sats.push(iso(utc(y, m, d)));
  return sats.filter((_, i) => i % 2 === 0);
}

export interface MarkerOut { id: number | null; date: string; kind: 'attest' | 'flag' | 'holiday'; label: string | null; synthesized: boolean }

/**
 * Markers for a month. Stored markers win: if the month has any, they are returned as-is.
 * Otherwise ATTEST (per `attest_pattern`) and holiday (per `holidays`) markers are
 * synthesized from the settings, with id null and synthesized: true.
 */
export function effectiveMarkers(db: Database, month: string): MarkerOut[] {
  const stored = db.prepare('SELECT id, date, kind, label FROM day_markers WHERE substr(date, 1, 7) = ? ORDER BY date, kind')
    .all(month) as Omit<MarkerOut, 'synthesized'>[];
  if (stored.length > 0) return stored.map(m => ({ ...m, synthesized: false }));
  const s = getSettings(db);
  const out: MarkerOut[] = [];
  if (s.attest_pattern === 'every_other_first_full') {
    for (const date of attestSaturdays(month)) out.push({ id: null, date, kind: 'attest', label: 'ATTEST', synthesized: true });
  }
  for (const h of holidayDates(s.holidays, Number(month.slice(0, 4)))) {
    if (h.date.startsWith(month)) out.push({ id: null, date: h.date, kind: 'holiday', label: h.label, synthesized: true });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
}

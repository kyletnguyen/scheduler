/**
 * Turn POST /api/schedule errors (server/src/routes/schedules.ts) into plain language
 * for the Assign Shift dialog, and say whether "Assign anyway" (force: true) can help.
 *
 *   409 blocked weekday   "Employee does not work Thursdays (blocked day) — pass force: true to override"
 *   409 custom block      "Employee is blocked 2026-12-20 to 2027-01-03 — pass force: true to override"
 *   409 adjacent weekend  "Would violate consecutive weekend rule — employee worked an adjacent weekend"
 *   409 PTO               "Employee is on full-day PTO this date"                  (force doesn't help)
 *   409 duplicate         "Employee already assigned on this date"                 (force doesn't help)
 *   400 qualification     "<Name> is not qualified for <Station>"                  (hard rule)
 *   400 role              "<Station> is CLS-only — an MLT can't be assigned there" (hard rule)
 *
 * The server test suite (server/test/client-availability.test.ts) sends real requests and
 * checks every one of these is recognised, so a change to the server's wording fails a test.
 * Pure: no React / DOM imports.
 */

export type AssignErrorKind =
  | 'blocked_day' | 'custom_block' | 'adjacent_weekend'
  | 'pto' | 'duplicate'
  | 'not_qualified' | 'cls_only'
  | 'unknown';

export interface AssignErrorExplanation {
  kind: AssignErrorKind;
  /** Plain-language sentence for the manager. */
  message: string;
  /** true → offer "Assign anyway", which resends with force: true. */
  overridable: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function monthDay(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return m >= 1 && m <= 12 && d ? `${MONTHS[m - 1]} ${d}` : iso;
}

export function explainAssignError(
  status: number | undefined,
  serverMessage: string,
  ctx: { employeeName?: string; stationName?: string } = {},
): AssignErrorExplanation {
  const who = ctx.employeeName || 'This person';
  const msg = serverMessage ?? '';
  let m: RegExpMatchArray | null;

  if (status === 409) {
    if ((m = msg.match(/does not work (\w+?)s \(blocked day\)/))) {
      return { kind: 'blocked_day', message: `${who} doesn't work ${m[1]}s.`, overridable: true };
    }
    if ((m = msg.match(/is blocked (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/))) {
      const span = m[1] === m[2] ? monthDay(m[1]) : `${monthDay(m[1])}–${monthDay(m[2])}`;
      return { kind: 'custom_block', message: `${who} is blocked off ${span}.`, overridable: true };
    }
    if (/consecutive weekend/i.test(msg)) {
      return {
        kind: 'adjacent_weekend',
        message: `${who} already works the weekend before or after — this would be back-to-back weekends.`,
        overridable: true,
      };
    }
    if (/full-day PTO/i.test(msg)) {
      return { kind: 'pto', message: `${who} is on PTO that day. Remove the time off first.`, overridable: false };
    }
    if (/already assigned/i.test(msg)) {
      return { kind: 'duplicate', message: `${who} is already scheduled that day. Remove that shift first.`, overridable: false };
    }
  }

  if (status === 400) {
    if ((m = msg.match(/^(.+) is CLS-only/))) {
      return { kind: 'cls_only', message: `${m[1]} is CLS only — ${who} is an MLT and can't work there.`, overridable: false };
    }
    if ((m = msg.match(/^(.+) is not qualified for (.+)$/))) {
      return { kind: 'not_qualified', message: `${ctx.employeeName || m[1]} isn't qualified for ${m[2]}.`, overridable: false };
    }
  }

  return { kind: 'unknown', message: msg || 'Could not add the assignment.', overridable: false };
}

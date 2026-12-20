/**
 * The rules registry: the single source of truth for every scheduling rule the app enforces.
 *
 * Each rule says, in plain language, what it guarantees, which part of the app enforces it
 * (the generator, the manual-edit checks in the API, the warnings), which lab policy setting
 * changes it, and which tests in server/test prove it (exact test names; rules.integration
 * checks that they exist). Rules with a `check` are evaluated against a month's SAVED
 * schedule by GET /api/rules.
 */
import { checks, stationMinimumsText, type RuleCheckCtx, type RuleViolation, type Ctx } from './checks.js';
import type { SettingKey } from '../services/settings.js';

export type RuleCategory = 'Coverage' | 'Pairing' | 'Weekends' | 'Supervisors' | 'Time off' | 'Hours' | 'Preferences' | 'Manual edits' | 'Security';
export type EnforcedBy = 'generator' | 'manual-edit check' | 'warning';

export interface Rule {
  id: string;
  category: RuleCategory;
  /** Plain language. A function when it is written from data (e.g. station minimums). */
  title: string | ((t: RuleTextCtx) => string);
  description: string;
  enforcedBy: EnforcedBy[];
  policyKey?: SettingKey;
  /** Exact test names (it(...) titles) in server/test that prove the rule */
  tests: string[];
  check?: (r: RuleCheckCtx) => RuleViolation[];
}

/** Context the titles are written from (station minimums come from the stations table). */
export interface RuleTextCtx { ctx: Ctx }

/** The title as shown, generated from data where needed. */
export const ruleTitle = (rule: Rule, t: RuleTextCtx): string => (typeof rule.title === 'function' ? rule.title(t) : rule.title);

export const RULES: Rule[] = [
    // ─── Coverage ───
    {
      id: 'station-minimums',
      category: 'Coverage',
      title: ({ ctx }) => `Every AM station has its minimum: ${stationMinimumsText(ctx.stations, ctx.adminStationId) || '(no active stations)'}`,
      description: 'Minimums come from the Stations page (AM staff + MLT slot). On weekends one MLT floats between Hema and Chem, so those two have no per-station minimum then. People on full-day leave and training/orientation shifts do not count toward a station.',
      enforcedBy: ['generator', 'warning'],
      tests: [
        'Micro has at least one person every weekday AM',
        'a person on full-day PTO does not count toward station coverage',
        'training does not count toward station coverage but does count toward hours',
      ],
      check: checks.stationMinimums,
    },
    {
      id: 'every-day-am',
      category: 'Coverage',
      title: 'Every day has staff on the AM shift',
      description: 'No calendar day is left without anyone on AM, including the 1st of a month that starts on a Sunday.',
      enforcedBy: ['generator', 'warning'],
      tests: ['every day has AM coverage', 'a month that starts on Sunday has staff on the 1st'],
      check: checks.everyDayAM,
    },
    {
      id: 'micro-daily',
      category: 'Coverage',
      title: 'Microbiology is staffed every day, weekdays and weekends',
      description: 'At least one person works Micro on every AM shift of the month.',
      enforcedBy: ['generator', 'warning'],
      tests: ['Micro has at least one person every weekday AM', 'Micro has at least one person every weekend AM'],
      check: checks.microDaily,
    },
    {
      id: 'qualification-required',
      category: 'Coverage',
      title: 'People only work stations they are qualified for',
      description: 'A person works only the stations on their Station Preferences list (someone with no list counts as qualified for every bench station; supervisors also for the Admin desk). Training and orientation shifts are exempt — that is how people get qualified.',
      enforcedBy: ['generator', 'manual-edit check'],
      tests: [
        'admins are only placed at Admin or at a bench station they are qualified for',
        'refuses a station the person is not qualified for',
        'PATCH (move to another station) enforces role and qualification',
      ],
      check: checks.qualificationRequired,
    },
    {
      id: 'one-assignment-per-day',
      category: 'Coverage',
      title: 'Nobody is scheduled twice on the same day',
      description: 'One shift per person per day.',
      enforcedBy: ['generator', 'manual-edit check'],
      tests: ['refuses to double-book a person on one day'],
      check: checks.oneAssignmentPerDay,
    },
    {
      id: 'training-not-coverage',
      category: 'Coverage',
      title: 'Training and orientation shifts count toward hours but not toward station coverage',
      description: 'An assignment marked training or orientation is kept by Generate (even with "clear"), counts toward the person\'s week, and is ignored when checking whether a station has its minimum.',
      enforcedBy: ['generator', 'warning'],
      tests: ['training does not count toward station coverage but does count toward hours', 'generate keeps training rows and staffs around them'],
    },

    // ─── Pairing ───
    {
      id: 'mlt-allowed-stations',
      category: 'Pairing',
      title: 'MLTs only work stations that allow MLTs (never Blood Bank)',
      description: 'A station marked "CLS only" on the Stations page never gets an MLT.',
      enforcedBy: ['generator', 'manual-edit check'],
      tests: ['MLTs only work stations that allow MLTs (never Blood Bank)', 'refuses to put an MLT on Blood Bank (CLS-only)'],
      check: checks.mltAllowedStations,
    },
    {
      id: 'one-mlt-per-station',
      category: 'Pairing',
      title: 'At most one MLT per bench station per shift',
      description: 'Two MLTs are never placed at the same station on the same shift.',
      enforcedBy: ['generator'],
      tests: ['at most one MLT per bench station per shift'],
      check: checks.oneMLTPerStation,
    },
    {
      id: 'mlt-paired-weekday',
      category: 'Pairing',
      title: 'On weekdays an MLT always has a CLS or supervisor at the same station',
      description: 'Weekday AM: an MLT is never alone at a bench. One-person "CLS or MLT" stations (e.g. Point of Care) are exempt.',
      enforcedBy: ['generator', 'warning'],
      tests: [
        'weekdays: an MLT is never alone at a bench; a CLS or supervisor is at the same station',
        'warnings flag an MLT with no CLS or supervisor at a weekday AM bench',
      ],
      check: checks.mltPaired(false),
    },
    {
      id: 'mlt-paired-weekend',
      category: 'Pairing',
      title: 'On weekends an MLT has a CLS or supervisor at the same station (at Hema and Chem only when the lab policy requires it)',
      description: 'Weekend AM: at Micro an MLT always works with a CLS. At Hema and Chem the MLT may float alone when the policy "MLT alone at weekend Hema/Chem" is allowed; when it is not allowed, the generator places a CLS or supervisor with them whenever possible and warnings flag a lone MLT as CRITICAL.',
      enforcedBy: ['generator', 'warning'],
      policyKey: 'mlt_alone_weekend_hema_chem',
      tests: [
        'weekends: an MLT is never alone at a bench (policy: not allowed)',
        'mlt_alone_weekend_hema_chem=not_allowed: no lone MLT at weekend Hema/Chem, or a CRITICAL warning',
      ],
      check: checks.mltPaired(true),
    },

    // ─── Weekends ───
    {
      id: 'alternate-weekends',
      category: 'Weekends',
      title: 'Every other weekend: alternating staff never work two weekends in a row, across month boundaries too',
      description: 'Staff are in weekend group A or B, anchored to a fixed reference Saturday, so the pattern continues seamlessly from one month to the next. A manual edit that breaks it needs an explicit override.',
      enforcedBy: ['generator', 'manual-edit check', 'warning'],
      tests: [
        'alternating staff work every other weekend within a month',
        'no back-to-back weekends across a month boundary',
        'refuses back-to-back weekends unless forced',
      ],
      check: checks.alternateWeekends,
    },
    {
      id: 'weekend-pair',
      category: 'Weekends',
      title: 'Saturday and Sunday are worked as a pair',
      description: 'Full- and part-time staff who work a weekend work both days (unless one of them is leave).',
      enforcedBy: ['generator'],
      tests: ['full- and part-time staff work Saturday and Sunday as a pair'],
      check: checks.weekendPair,
    },
    {
      id: 'swing-days-off',
      category: 'Weekends',
      title: 'Swing days off around a worked weekend: Thu + Mon or Fri + Tue',
      description: 'Someone who works a weekend is off one day before it (Thursday or Friday) and one day after it (Monday or Tuesday), alternating between the two patterns. People with two or more blocked weekdays, "every weekend" staff, supervisors and per-diems don\'t use swing days.',
      enforcedBy: ['generator'],
      tests: ['full- and part-time staff take a swing day off before and after each worked weekend'],
      check: checks.swingDaysOff,
    },
    {
      id: 'weekend-none',
      category: 'Weekends',
      title: 'People marked "no weekends" never work a weekend',
      description: 'Weekend availability "none" is a hard rule.',
      enforcedBy: ['generator'],
      tests: ['rule check: nobody marked "no weekends" works one in a generated month'],
      check: checks.weekendNone,
    },

    // ─── Supervisors ───
    {
      id: 'supervisor-each-weekend-day',
      category: 'Supervisors',
      title: 'Exactly one supervisor works each weekend day',
      description: 'The weekend supervisor rotation puts one supervisor on every Saturday and Sunday; if that person is off, another supervisor fills in. With the "once a month" policy a weekend can be left without one, which warnings flag.',
      enforcedBy: ['generator', 'warning'],
      tests: ['exactly one supervisor works each weekend day'],
      check: checks.oneSupervisorPerWeekendDay,
    },
    {
      id: 'supervisor-rotation',
      category: 'Supervisors',
      title: 'Supervisors rotate weekends (every N-th weekend, or at most once a month — per lab policy)',
      description: 'every_nth: with N supervisors available for weekends, each works every N-th weekend, continuing across months. once_per_month: each works at most one weekend in a calendar month.',
      enforcedBy: ['generator'],
      policyKey: 'supervisor_weekend_rotation',
      tests: [
        'supervisors rotate weekends evenly: never two weekends less than N weeks apart',
        'supervisor_weekend_rotation=once_per_month: no supervisor works two weekends in a month',
      ],
      check: checks.supervisorRotation,
    },
    {
      id: 'supervisor-at-desk',
      category: 'Supervisors',
      title: 'Supervisors work the Admin desk unless a bench station needs them',
      description: 'A supervisor is moved to a bench only to cover a station that would otherwise be short (or to pair an MLT), and goes back to the desk when someone else can cover.',
      enforcedBy: ['generator'],
      tests: ['admins are only placed at Admin or at a bench station they are qualified for', 'rule check: supervisors are at the desk unless a bench needs them'],
      check: checks.supervisorsAtDesk,
    },

    // ─── Time off ───
    {
      id: 'leave-never-scheduled',
      category: 'Time off',
      title: 'Nobody is scheduled on a day of full-day leave (PTO, sick, LOA or jury duty)',
      description: 'The generator never schedules full-day leave, a manual assignment on one is refused, and leave added after a schedule exists is flagged as CRITICAL until resolved. Partial-day PTO still works part of the shift.',
      enforcedBy: ['generator', 'manual-edit check', 'warning'],
      tests: [
        'refuses to schedule someone on full-day PTO',
        'PTO added after a schedule exists is flagged by warnings',
        'leave types: sick, LOA and jury duty are full-day absences',
      ],
      check: checks.fullDayLeaveNeverScheduled,
    },
    {
      id: 'leave-counts-toward-week',
      category: 'Time off',
      title: 'PTO, sick and jury-duty days count toward the 40-hour week; LOA does not',
      description: 'A full-timer with one PTO day works four other days that week. LOA days add no hours.',
      enforcedBy: ['generator', 'warning'],
      tests: [
        'full-time staff work 5 days in every full Sun–Sat week, counting PTO as a day',
        'LOA does not count toward weekly hours; PTO does',
      ],
      check: checks.weeklyDays(false),
    },
    {
      id: 'blocked-days',
      category: 'Time off',
      title: 'Blocked weekdays and blocked date ranges are never scheduled (a manual edit needs an override)',
      description: 'An employee\'s blocked weekdays (e.g. a weekend-only per-diem) and custom blocked periods are respected by the generator; a manual assignment there needs "assign anyway".',
      enforcedBy: ['generator', 'manual-edit check'],
      tests: ['blocked weekdays are respected (per-diem re-placement ignores them)', 'refuses a blocked weekday'],
      check: checks.blockedDays,
    },

    // ─── Hours ───
    {
      id: 'max-consecutive-days',
      category: 'Hours',
      title: 'Nobody works more days in a row than their limit',
      description: 'An employee\'s "max consecutive days" constraint is never exceeded.',
      enforcedBy: ['generator'],
      tests: ['max_consecutive_days is enforced'],
      check: checks.maxConsecutive,
    },
    {
      id: 'weekly-hours-target',
      category: 'Hours',
      title: 'Each week adds up to the person\'s target hours (full-time 40 h = 5 days, leave included)',
      description: 'Full- and part-time staff get target ÷ 8 days in every full Sun–Sat week, counting PTO/sick/jury days (LOA days are excused). Warnings flag a week far over or under target.',
      enforcedBy: ['generator', 'warning'],
      tests: ['full-time staff work 5 days in every full Sun–Sat week, counting PTO as a day'],
      check: checks.weeklyDays(true),
    },
    {
      id: 'per-diem-days',
      category: 'Hours',
      title: 'Per-diem staff only work their available days, up to their weekly target',
      description: 'Per-diems are scheduled only on days they are available (blocked weekdays respected) and never more days a week than target hours ÷ 8.',
      enforcedBy: ['generator'],
      tests: ['blocked weekdays are respected (per-diem re-placement ignores them)'],
      check: checks.perDiemDays,
    },

    // ─── Preferences ───
    {
      id: 'station-preferences',
      category: 'Preferences',
      title: 'Station % preferences: each person\'s mix of bench stations follows their sliders',
      description: 'Target share for a station = its weight ÷ the sum of the person\'s bench-station weights (the Admin desk is excluded). Coverage comes first, so the mix is a target, not a guarantee.',
      enforcedBy: ['generator'],
      tests: [
        'the % shown in Station Preferences equals what the engine targets',
        '60/40 and 70/30 splits land within 10 points over three months (AM full-timers)',
      ],
    },

    // ─── Manual edits ───
    {
      id: 'deterministic',
      category: 'Manual edits',
      title: 'Same inputs give the same schedule, so a draft preview is exactly what gets saved',
      description: 'The generator is seeded by the month, so generating twice with the same staff, leave and settings gives identical results, and "preview" (dry run) matches the real run.',
      enforcedBy: ['generator'],
      tests: ['same inputs produce the same schedule', 'dryRun writes nothing and equals the real run that follows'],
    },
    {
      id: 'manual-edits-validated',
      category: 'Manual edits',
      title: 'Manual edits are checked: role, qualification and leave are hard; blocked days and back-to-back weekends need an override',
      description: 'Adding, moving or swapping an assignment by hand is refused if the person is an MLT at a CLS-only station, isn\'t qualified, is on full-day leave or is already scheduled that day; a blocked weekday, blocked period or adjacent weekend needs "assign anyway".',
      enforcedBy: ['manual-edit check'],
      tests: [
        'refuses to put an MLT on Blood Bank (CLS-only)',
        'refuses a station the person is not qualified for',
        'refuses a blocked weekday',
        'swap enforces role and qualification for both people',
      ],
    },
    {
      id: 'locked-kept',
      category: 'Manual edits',
      title: 'Locked assignments are never moved or removed by Generate',
      description: 'A locked assignment survives "Generate" even with "clear" or "regenerate from a date", and the rest of the schedule is planned around it.',
      enforcedBy: ['generator'],
      tests: ['locked assignments survive generate with clear'],
    },

    // ─── Security ───
    {
      id: 'local-only',
      category: 'Security',
      title: 'The app is reachable only from this PC',
      description: 'The server listens on the loopback interface only, and every API request — including every manual edit — that comes from another website is refused.',
      enforcedBy: ['manual-edit check'],
      tests: ['server only listens on the loopback interface', 'other websites cannot call the API (CORS)'],
    },
];

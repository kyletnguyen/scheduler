export interface Shift {
  id: number;
  name: string;
  start_time: string;
  end_time: string;
  crosses_midnight: number;
}

export type DefaultShift = 'am' | 'pm' | 'night' | 'floater';
export type RuleType = 'weekend_availability' | 'weekend_group' | 'weekend_off_pattern' | 'blocked_day' | 'shift_restriction' | 'max_consecutive_days' | 'custom_block' | 'required_shift';

export interface EmployeeConstraint {
  id: number;
  employee_id: number;
  rule_type: RuleType;
  rule_value: string;
  created_at: string;
}

export interface Station {
  id: number;
  name: string;
  min_staff: number;
  max_staff: number;
  min_staff_am: number;
  min_staff_pm: number;
  min_staff_night: number;
  require_cls: number;
  priority?: number;
  is_active?: number;
  color?: string;
  abbr?: string;
  weight?: number;
}

export interface Employee {
  id: number;
  name: string;
  employment_type: 'full-time' | 'part-time' | 'per-diem';
  target_hours_week: number;
  default_shift: DefaultShift;
  role: 'cls' | 'mlt' | 'admin';
  /** Optional; used to email personal schedules. */
  email?: string | null;
  is_active: number;
  created_at: string;
  constraints: EmployeeConstraint[];
  stations: Station[];
}

export interface ScheduleAssignment {
  id: number;
  employee_id: number;
  shift_id: number;
  date: string;
  employee_name: string;
  employment_type: string;
  shift_name: string;
  start_time?: string;
  end_time?: string;
  station_id?: number | null;
  station_name?: string | null;
}

export type OffType = 'full' | 'custom';

export interface TimeOffEntry {
  id: number;
  employee_id: number;
  date: string;
  off_type: OffType;
  start_time: string | null;
  end_time: string | null;
  reason: string | null;
  employee_name: string;
}

// ─── Post & send (v2.1) ───

export type SendKind = 'full' | 'changes';
export type MarkerKind = 'attest' | 'flag' | 'holiday';

export interface SchedulePost {
  id: number;
  month: string;
  version: number;
  posted_at: string;
  initials: string;
  notes: string | null;
}

export interface CreatedPost extends SchedulePost {
  changedEmployeeIds: number[];
}

export interface PostStatus {
  latest: SchedulePost | null;
  nextVersion: number;
  changedSinceLatest: number[];
}

export interface PostRecipient {
  id: number;
  name: string;
  email: string | null;
  hasEmail: boolean;
  changed: boolean;
  shifts: number;
  lastSent: { at: string; channel: 'eml' | 'print'; kind: SendKind; version: number; path: string | null } | null;
}

export interface PostPreview {
  subject: string;
  html: string;
  text: string;
  to: string | null;
  changes: number;
}

export interface DraftsResult {
  outDir: string;
  written: { employeeId: number; name: string; path: string }[];
  skippedNoEmail: { employeeId: number; name: string }[];
  skippedUnchanged: { employeeId: number; name: string }[];
}

export interface DayMarker {
  id?: number;
  date: string;
  kind: MarkerKind;
  label: string | null;
}

// ─── Month view + Generate & review (v2.2) ───

export type AssignmentActivity = 'work' | 'training' | 'orientation';
export type AssignmentSource = 'generated' | 'manual';
export type LeaveType = 'pto' | 'sick' | 'loa' | 'jury';

/** v2.2 fields on GET /api/schedule rows (optional: older servers don't send them). */
export interface ScheduleAssignment {
  locked?: 0 | 1;
  source?: AssignmentSource;
  activity?: AssignmentActivity;
}

/** v2.2 field on GET /api/time-off rows (optional: older servers don't send it). */
export interface TimeOffEntry {
  leave_type?: LeaveType;
}

/** GET /api/settings — lab policies (defaults filled in by the server). */
export interface ScheduleSettings {
  mlt_alone_weekend_hema_chem: 'allowed' | 'not_allowed';
  supervisor_weekend_rotation: 'every_nth' | 'once_per_month';
  attest_pattern: 'every_other_first_full' | 'none';
  /** 'MM-DD' or 'memorial' | 'labor' | 'thanksgiving' */
  holidays: string[];
  week_start: 'sun';
}

/** v2.2 field on stations: 1 = the minimum counts people of either role (no MLT slot). */
export interface Station {
  any_role?: number;
}

/** v2.2: markers the server fills in from settings come back with id null. */
export interface DayMarker {
  synthesized?: boolean;
}

export interface GenerateRequest {
  month: string;
  clear?: boolean;
  /** Replace from this date (yyyy-MM-dd) on; earlier days are kept. */
  from?: string;
  dryRun?: boolean;
}

export interface DraftAssignment {
  employee_id: number;
  shift_id: number;
  date: string;
  station_id: number | null;
  /** An existing assignment the generator kept as it was (locked, manual, or before `from`). */
  kept: boolean;
}

export interface DraftSummary {
  total: number;
  kept: number;
  added: number;
  changed: number;
  removed: number;
}

export interface DraftResult {
  dryRun: true;
  assignments: DraftAssignment[];
  warnings: string[];
  summary: DraftSummary;
}

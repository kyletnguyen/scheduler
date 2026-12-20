-- v2.2: lab policy settings, assignment lock/source/activity, leave types and the
-- (inactive) Point of Care station.

-- Lab policies. Values are JSON; unknown keys are rejected by PUT /api/settings and
-- missing keys fall back to the defaults in services/settings.ts.
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- locked: Generate never removes or moves the row (not even with "clear").
-- source: 'generated' by the generator, 'manual' for anything a person placed or moved.
-- activity: 'training' / 'orientation' rows are kept by Generate and count toward hours,
--           but do not count toward station coverage.
ALTER TABLE schedule_assignments ADD COLUMN locked   INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1));
ALTER TABLE schedule_assignments ADD COLUMN source   TEXT    NOT NULL DEFAULT 'generated' CHECK (source IN ('generated', 'manual'));
ALTER TABLE schedule_assignments ADD COLUMN activity TEXT    NOT NULL DEFAULT 'work' CHECK (activity IN ('work', 'training', 'orientation'));

-- Every leave type is a full-day absence for scheduling. PTO, sick and jury duty count
-- toward the weekly hours target; LOA does not.
ALTER TABLE time_off ADD COLUMN leave_type TEXT NOT NULL DEFAULT 'pto' CHECK (leave_type IN ('pto', 'sick', 'loa', 'jury'));

-- any_role = 1: the station's minimum (min_staff_am/pm/night) counts people of either role,
-- so "1" means one person, CLS or MLT, and an MLT working it alone is fine. MLT slots are 0.
ALTER TABLE stations ADD COLUMN any_role INTEGER NOT NULL DEFAULT 0 CHECK (any_role IN (0, 1));

-- Point of Care: one person on AM, CLS or MLT (require_cls = 1 means "MLTs allowed").
-- Inactive until a manager turns it on, so existing schedules don't change.
INSERT OR IGNORE INTO stations
    (name, abbr, color, is_active, require_cls, any_role, min_staff, min_cls, min_mlt, max_staff, min_staff_am, min_staff_pm, min_staff_night)
VALUES
    ('Point of Care', 'POC', '#ffffff', 0, 1, 1, 1, 0, 0, 1, 1, 0, 0);

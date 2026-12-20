import { Router, type IRouter } from 'express';
import db from '../db/connection.js';
import { RULES, ruleTitle } from '../rules/registry.js';
import { loadCtx, monthDates, addDays, type Assignment, type RuleCheckCtx } from '../rules/checks.js';
import { getSettings } from '../services/settings.js';

const router: IRouter = Router();

/**
 * GET /api/rules?month=YYYY-MM — every rule in the registry, with its status for the month's
 * SAVED schedule: 'holds' / 'violated' (with violations) for rules that have a check,
 * 'not-checked' for rules that can't be read off a saved schedule.
 */
router.get('/', (req, res) => {
  const month = req.query.month as string;
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ error: 'month query param required (YYYY-MM)' });
  }
  const ctx = loadCtx(db);
  const settings = getSettings(db);
  const cols = 'sa.id, sa.employee_id, sa.shift_id, sa.date, sa.station_id, sa.locked, sa.source, sa.activity';
  // Active employees only, like the generator and the warnings
  const assignments = db.prepare(`
    SELECT ${cols} FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
    WHERE e.is_active = 1 AND sa.date LIKE ? || '%' ORDER BY sa.date, sa.employee_id
  `).all(month) as Assignment[];
  const dates = monthDates(month);
  const adjacent = db.prepare(`
    SELECT ${cols} FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
    WHERE e.is_active = 1 AND ((sa.date >= ? AND sa.date < ?) OR (sa.date > ? AND sa.date <= ?))
  `).all(addDays(dates[0], -8), dates[0], dates[dates.length - 1], addDays(dates[dates.length - 1], 8)) as Assignment[];

  const checkCtx: RuleCheckCtx = { month, ctx, assignments, adjacent, settings };
  const scheduled = assignments.length > 0;

  const rules = RULES.map(rule => {
    let status: 'holds' | 'violated' | 'not-checked' = 'not-checked';
    let violations: { date?: string; employee?: string; detail: string }[] = [];
    if (rule.check && scheduled) {
      violations = rule.check(checkCtx);
      status = violations.length ? 'violated' : 'holds';
    }
    return {
      id: rule.id,
      category: rule.category,
      title: ruleTitle(rule, { ctx }),
      description: rule.description,
      enforcedBy: rule.enforcedBy,
      ...(rule.policyKey ? { policyKey: rule.policyKey, policyValue: settings[rule.policyKey] } : {}),
      tests: rule.tests,
      status,
      violations,
    };
  });

  res.json({ month, rules });
});

export default router;

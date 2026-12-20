import { Router, type IRouter } from 'express';
import { z } from 'zod';
import db from '../db/connection.js';

const router: IRouter = Router();

const timeOffSchema = z.object({
  employee_id: z.number().int().positive(),
  dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1),
  off_type: z.enum(['full', 'custom']).default('full'),
  // pto (default) | sick | loa | jury. Every leave type is a full-day absence for
  // scheduling (only PTO can be partial); PTO, sick and jury count toward weekly hours, LOA not.
  leave_type: z.enum(['pto', 'sick', 'loa', 'jury']).default('pto'),
  start_time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  end_time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  reason: z.string().optional(),
});

// List time-off entries (filterable by employee and/or month)
router.get('/', (req, res) => {
  let sql = 'SELECT t.*, e.name as employee_name FROM time_off t JOIN employees e ON t.employee_id = e.id WHERE 1=1';
  const params: (string | number)[] = [];

  if (req.query.employee_id) {
    sql += ' AND t.employee_id = ?';
    params.push(Number(req.query.employee_id));
  }
  if (req.query.month) {
    sql += " AND t.date LIKE ? || '%'";
    params.push(req.query.month as string);
  }

  sql += ' ORDER BY t.date';
  const entries = db.prepare(sql).all(...params);
  res.json(entries);
});

// Add time-off (batch of dates)
router.post('/', (req, res) => {
  const parsed = timeOffSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const { employee_id, dates, start_time, end_time, reason, leave_type } = parsed.data;
  if (leave_type !== 'pto' && parsed.data.off_type === 'custom') {
    return res.status(400).json({ error: `${leave_type} is a full-day absence — only PTO can be a partial day` });
  }
  const off_type = parsed.data.off_type;

  const insert = db.prepare(
    'INSERT OR REPLACE INTO time_off (employee_id, date, off_type, start_time, end_time, reason, leave_type) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  const insertMany = db.transaction((dates: string[]) => {
    for (const date of dates) {
      insert.run(employee_id, date, off_type, start_time ?? null, end_time ?? null, reason ?? null, leave_type);
    }
  });

  insertMany(dates);

  const entries = db.prepare(
    `SELECT t.*, e.name as employee_name FROM time_off t JOIN employees e ON t.employee_id = e.id
     WHERE t.employee_id = ? AND t.date IN (${dates.map(() => '?').join(',')})
     ORDER BY t.date`
  ).all(employee_id, ...dates);

  // Existing assignments on these dates. They are kept (the manager decides what to do);
  // GET /api/schedule/warnings flags each one as a CRITICAL until it is resolved.
  // Partial-day PTO still works part of the shift, so only full days are conflicts.
  const conflicts = off_type === 'full'
    ? db.prepare(
      `SELECT sa.id, sa.employee_id, sa.date, sa.shift_id, s.name AS shift_name,
              sa.station_id, st.name AS station_name, st.abbr AS station_abbr
       FROM schedule_assignments sa
       JOIN shifts s ON s.id = sa.shift_id
       LEFT JOIN stations st ON st.id = sa.station_id
       WHERE sa.employee_id = ? AND sa.date IN (${dates.map(() => '?').join(',')})
       ORDER BY sa.date`
    ).all(employee_id, ...dates)
    : [];

  res.status(201).json({ entries, conflicts });
});

// Clear all time-off for an employee in a month
router.delete('/clear/:employeeId/:month', (req, res) => {
  const result = db.prepare("DELETE FROM time_off WHERE employee_id = ? AND date LIKE ? || '%'")
    .run(req.params.employeeId, req.params.month);
  res.json({ deleted: result.changes });
});

// Delete time-off entry
router.delete('/:id', (req, res) => {
  const result = db.prepare('DELETE FROM time_off WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    return res.status(404).json({ error: 'Time-off entry not found' });
  }
  res.status(204).end();
});

export default router;

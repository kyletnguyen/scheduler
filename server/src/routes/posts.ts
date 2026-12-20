/**
 * Post & send: freeze a month's schedule as a numbered version, preview each
 * person's e-mail, write Outlook .eml drafts (with .ics) and print pages.
 *
 *   /api/posts    → default export (postsRouter)
 *   /api/markers  → markersRouter (ATTEST / flag / holiday markers above dates)
 */
import { Router, type IRouter, type Response } from 'express';
import { z } from 'zod';
import fs from 'fs';
import os from 'os';
import path from 'path';
import db from '../db/connection.js';
import { effectiveMarkers } from '../services/settings.js';
import {
  snapshotMonth, diffSnapshots, composeMessage, composeEml, renderPersonCard, employeeMonthFromSnapshot,
  isValidEmail, safeFileStem, escapeHtml, monthLabel, monthDates,
  type MonthSnapshot, type PostInfo, type Person, type SendKind,
} from '../services/scheduleExport.js';

const router: IRouter = Router();
export const markersRouter: IRouter = Router();

const monthRe = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthSchema = z.string().regex(monthRe, 'month must be YYYY-MM');
const kindSchema = z.enum(['full', 'changes']);
const idParam = z.coerce.number().int().positive();

interface PostRow extends PostInfo { snapshot: string }
interface EmpRow { id: number; name: string; email: string | null; is_active: number }

// ─── Helpers ───

function hasEmailColumn(): boolean {
  return (db.prepare('PRAGMA table_info(employees)').all() as { name: string }[]).some(c => c.name === 'email');
}
/** Employees with email (null when the column doesn't exist yet or the value is not a valid address). */
function employees(activeOnly = true): EmpRow[] {
  const cols = hasEmailColumn() ? 'id, name, email, is_active' : 'id, name, NULL AS email, is_active';
  const rows = db.prepare(`SELECT ${cols} FROM employees ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY name COLLATE NOCASE`).all() as EmpRow[];
  return rows.map(r => ({ ...r, email: isValidEmail(r.email) ? r.email.trim() : null }));
}
function employee(id: number): EmpRow | undefined {
  return employees(false).find(e => e.id === id);
}
function getPost(id: number): (PostInfo & { snap: MonthSnapshot }) | undefined {
  const r = db.prepare('SELECT * FROM schedule_posts WHERE id = ?').get(id) as PostRow | undefined;
  if (!r) return undefined;
  const { snapshot, ...info } = r;
  return { ...info, snap: JSON.parse(snapshot) as MonthSnapshot };
}
function previousSnapshot(post: PostInfo): MonthSnapshot | null {
  const r = db.prepare('SELECT snapshot FROM schedule_posts WHERE month = ? AND version < ? ORDER BY version DESC LIMIT 1')
    .get(post.month, post.version) as { snapshot: string } | undefined;
  return r ? (JSON.parse(r.snapshot) as MonthSnapshot) : null;
}
function info(p: PostInfo): PostInfo {
  return { id: p.id, month: p.month, version: p.version, posted_at: p.posted_at, initials: p.initials, notes: p.notes };
}
/** Active employees whose days differ between prev and snap; every active employee when there is no prev. */
function changedIds(prev: MonthSnapshot | null, snap: MonthSnapshot): number[] {
  const active = employees().map(e => e.id);
  if (!prev) return active.sort((a, b) => a - b);
  const diff = diffSnapshots(prev, snap);
  return active.filter(id => diff[id]).sort((a, b) => a - b);
}
function bad(res: Response, error: unknown, status = 400) {
  return res.status(status).json({ error });
}
function draftFrom() {
  const email = process.env.SCHEDULER_DRAFT_FROM;
  return email ? { email, name: process.env.SCHEDULER_DRAFT_FROM_NAME } : null;
}
function defaultOutDir(post: PostInfo): string {
  return path.join(os.homedir(), 'Documents', 'Lab Scheduler', 'Drafts', `${post.month}-v${post.version}`);
}
/** Validate a caller-supplied output folder: absolute, no '..' segments, no NUL, no device namespace. */
function checkOutDir(input: string): string | null {
  if (input.includes('\0')) return null;
  if (!path.isAbsolute(input)) return null;
  if (input.split(/[\\/]+/).some(seg => seg === '..')) return null;
  if (/^[\\/]{2}[?.][\\/]/.test(input)) return null;
  return path.resolve(input);
}

// ─── Posts ───

router.get('/', (req, res) => {
  const month = req.query.month;
  if (month !== undefined && !monthSchema.safeParse(month).success) return bad(res, 'month must be YYYY-MM');
  const rows = month
    ? db.prepare('SELECT id, month, version, posted_at, initials, notes FROM schedule_posts WHERE month = ? ORDER BY version DESC').all(month)
    : db.prepare('SELECT id, month, version, posted_at, initials, notes FROM schedule_posts ORDER BY month DESC, version DESC').all();
  res.json(rows);
});

/** Latest post for a month plus who changed in the live schedule since then. */
router.get('/status', (req, res) => {
  const m = monthSchema.safeParse(req.query.month);
  if (!m.success) return bad(res, 'month must be YYYY-MM');
  const r = db.prepare('SELECT id FROM schedule_posts WHERE month = ? ORDER BY version DESC LIMIT 1').get(m.data) as { id: number } | undefined;
  const latest = r ? getPost(r.id)! : null;
  res.json({
    latest: latest ? info(latest) : null,
    nextVersion: (latest?.version ?? 0) + 1,
    changedSinceLatest: latest ? changedIds(latest.snap, snapshotMonth(db, m.data)) : [],
  });
});

const postSchema = z.object({
  month: monthSchema,
  initials: z.string().trim().regex(/^[A-Za-z]{1,4}$/, 'initials must be 1–4 letters').transform(s => s.toUpperCase()),
  notes: z.string().max(2000).optional().nullable(),
});

router.post('/', (req, res) => {
  const parsed = postSchema.safeParse(req.body);
  if (!parsed.success) return bad(res, parsed.error.flatten());
  const { month, initials } = parsed.data;
  const notes = parsed.data.notes?.trim() || null;
  const result = db.transaction(() => {
    const prevRow = db.prepare('SELECT snapshot, version FROM schedule_posts WHERE month = ? ORDER BY version DESC LIMIT 1')
      .get(month) as { snapshot: string; version: number } | undefined;
    const prev = prevRow ? (JSON.parse(prevRow.snapshot) as MonthSnapshot) : null;
    const snap = snapshotMonth(db, month);
    const version = (prevRow?.version ?? 0) + 1;
    const posted_at = new Date().toISOString();
    const ins = db.prepare('INSERT INTO schedule_posts (month, version, posted_at, initials, notes, snapshot) VALUES (?, ?, ?, ?, ?, ?)')
      .run(month, version, posted_at, initials, notes, JSON.stringify(snap));
    return { id: Number(ins.lastInsertRowid), month, version, posted_at, initials, notes, changedEmployeeIds: changedIds(prev, snap) };
  })();
  res.status(201).json(result);
});

router.get('/:id/preview/:employeeId', (req, res) => {
  const id = idParam.safeParse(req.params.id);
  const empId = idParam.safeParse(req.params.employeeId);
  const kind = kindSchema.safeParse(req.query.kind ?? 'full');
  if (!id.success || !empId.success || !kind.success) return bad(res, 'invalid id, employeeId or kind');
  const post = getPost(id.data);
  if (!post) return bad(res, 'Post not found', 404);
  const emp = employee(empId.data);
  if (!emp) return bad(res, 'Employee not found', 404);
  const msg = composeMessage(emp, info(post), post.snap, previousSnapshot(post), kind.data);
  res.json({ subject: msg.subject, html: msg.html, text: msg.text, to: emp.email, changes: msg.changes.length });
});

router.get('/:id/recipients', (req, res) => {
  const id = idParam.safeParse(req.params.id);
  if (!id.success) return bad(res, 'invalid id');
  const post = getPost(id.data);
  if (!post) return bad(res, 'Post not found', 404);
  const changed = new Set(changedIds(previousSnapshot(post), post.snap));
  const last = db.prepare(`
    SELECT l.channel, l.kind, l.status, l.path, l.created_at, p.version
    FROM send_log l JOIN schedule_posts p ON p.id = l.post_id
    WHERE l.employee_id = ? AND p.month = ? AND l.status IN ('written', 'printed')
    ORDER BY l.id DESC LIMIT 1`);
  res.json(employees().map(e => {
    const l = last.get(e.id, post.month) as { channel: string; kind: string; status: string; path: string | null; created_at: string; version: number } | undefined;
    return {
      id: e.id, name: e.name, email: e.email, hasEmail: !!e.email, changed: changed.has(e.id),
      shifts: employeeMonthFromSnapshot(post.snap, e.id).totals.shifts,
      lastSent: l ? { at: l.created_at, channel: l.channel, kind: l.kind, version: l.version, path: l.path } : null,
    };
  }));
});

const draftsSchema = z.object({
  employeeIds: z.array(z.number().int().positive()).max(1000).optional(),
  kind: kindSchema,
  outDir: z.string().min(1).max(500).optional(),
});

router.post('/:id/drafts', (req, res) => {
  const id = idParam.safeParse(req.params.id);
  if (!id.success) return bad(res, 'invalid id');
  const parsed = draftsSchema.safeParse(req.body);
  if (!parsed.success) return bad(res, parsed.error.flatten());
  const post = getPost(id.data);
  if (!post) return bad(res, 'Post not found', 404);
  const { kind, employeeIds } = parsed.data;

  let outDir = defaultOutDir(post);
  if (parsed.data.outDir !== undefined) {
    const checked = checkOutDir(parsed.data.outDir);
    if (!checked) return bad(res, 'outDir must be an absolute folder path without ".." segments');
    outDir = checked;
  }

  const prev = previousSnapshot(post);
  const changed = new Set(changedIds(prev, post.snap));
  let targets = employees();
  if (employeeIds) {
    const want = new Set(employeeIds);
    targets = targets.filter(e => want.has(e.id));
  } else if (kind === 'changes') {
    targets = targets.filter(e => changed.has(e.id));
  }

  const written: { employeeId: number; name: string; path: string }[] = [];
  const skippedNoEmail: { employeeId: number; name: string }[] = [];
  const skippedUnchanged: { employeeId: number; name: string }[] = [];
  const log = db.prepare('INSERT INTO send_log (post_id, employee_id, channel, kind, status, path, detail) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const from = draftFrom();

  fs.mkdirSync(outDir, { recursive: true });
  for (const e of targets) {
    if (kind === 'changes' && !changed.has(e.id)) { skippedUnchanged.push({ employeeId: e.id, name: e.name }); continue; }
    if (!e.email) { skippedNoEmail.push({ employeeId: e.id, name: e.name }); continue; }
    const file = `${safeFileStem(e.name)} - ${post.month} v${post.version}${kind === 'changes' ? ' changes' : ''} (${e.id}).eml`;
    const full = path.resolve(outDir, file);
    if (path.dirname(full) !== outDir) throw new Error('Refusing to write outside the output folder'); // defense in depth
    const msg = composeMessage(e as Person, info(post), post.snap, prev, kind as SendKind);
    try {
      fs.writeFileSync(full, composeEml({ ...e, email: e.email }, msg, from));
      log.run(post.id, e.id, 'eml', kind, 'written', full, msg.subject);
      written.push({ employeeId: e.id, name: e.name, path: full });
    } catch (err: any) {
      log.run(post.id, e.id, 'eml', kind, 'error', full, String(err?.message ?? err));
      throw err;
    }
  }
  res.json({ outDir, written, skippedNoEmail, skippedUnchanged });
});

router.get('/:id/ics/:employeeId', (req, res) => {
  const id = idParam.safeParse(req.params.id);
  const empId = idParam.safeParse(req.params.employeeId);
  const kind = kindSchema.safeParse(req.query.kind ?? 'full');
  if (!id.success || !empId.success || !kind.success) return bad(res, 'invalid id, employeeId or kind');
  const post = getPost(id.data);
  if (!post) return bad(res, 'Post not found', 404);
  const emp = employee(empId.data);
  if (!emp) return bad(res, 'Employee not found', 404);
  const msg = composeMessage(emp, info(post), post.snap, previousSnapshot(post), kind.data);
  const fname = `${safeFileStem(emp.name)} ${msg.icsFilename}`.replace(/[^A-Za-z0-9 ._()-]/g, '_');
  res.setHeader('Content-Type', 'text/calendar; method=PUBLISH; charset=UTF-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
  res.send(msg.ics);
});

/** Printable per-person pages (one page each) for people without e-mail. No side effects. */
router.get('/:id/print', (req, res) => {
  const id = idParam.safeParse(req.params.id);
  if (!id.success) return bad(res, 'invalid id');
  const post = getPost(id.data);
  if (!post) return bad(res, 'Post not found', 404);
  const raw = typeof req.query.employeeIds === 'string' ? req.query.employeeIds : '';
  const ids = raw.split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);
  const want = new Set(ids);
  const people = employees().filter(e => !ids.length || want.has(e.id));
  const pages = people.map(e =>
    `<div class="page">${renderPersonCard(e, employeeMonthFromSnapshot(post.snap, e.id), info(post))}</div>`).join('\n');
  res.type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<title>${escapeHtml(monthLabel(post.month))} schedule v${post.version} — print</title>
<style>
  body { margin: 0; background: #f3f4f6; }
  .page { padding: 16px 0; display: flex; justify-content: center; page-break-after: always; break-after: page; }
  .bar { position: sticky; top: 0; background: #1f4fd6; color: #fff; padding: 8px 16px; font: 14px 'Segoe UI', Arial, sans-serif; display: flex; gap: 12px; align-items: center; }
  .bar button { min-height: 44px; padding: 0 16px; font-size: 14px; border: 0; border-radius: 6px; background: #fff; color: #1f4fd6; font-weight: 600; cursor: pointer; }
  @media print { .bar { display: none; } body { background: #fff; } .page { padding: 0; } }
</style></head><body>
<div class="bar"><button type="button" onclick="window.print()">Print ${people.length} page${people.length === 1 ? '' : 's'}</button><span>One page per person. Each page shows only that person's schedule.</span></div>
${pages}
</body></html>`);
});

const printLogSchema = z.object({ employeeIds: z.array(z.number().int().positive()).min(1).max(1000), kind: kindSchema.default('full') });
router.post('/:id/print-log', (req, res) => {
  const id = idParam.safeParse(req.params.id);
  const parsed = printLogSchema.safeParse(req.body);
  if (!id.success) return bad(res, 'invalid id');
  if (!parsed.success) return bad(res, parsed.error.flatten());
  if (!getPost(id.data)) return bad(res, 'Post not found', 404);
  const log = db.prepare("INSERT INTO send_log (post_id, employee_id, channel, kind, status) VALUES (?, ?, 'print', ?, 'printed')");
  db.transaction(() => { for (const e of parsed.data.employeeIds) log.run(id.data, e, parsed.data.kind); })();
  res.json({ logged: parsed.data.employeeIds.length });
});

// ─── Day markers ───

// Stored markers win; a month with none gets ATTEST/holiday markers synthesized from the
// settings (attest_pattern, holidays), returned with id null and synthesized: true.
markersRouter.get('/', (req, res) => {
  const m = monthSchema.safeParse(req.query.month);
  if (!m.success) return bad(res, 'month must be YYYY-MM');
  res.json(effectiveMarkers(db, m.data));
});

const markersSchema = z.object({
  month: monthSchema,
  markers: z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    kind: z.enum(['attest', 'flag', 'holiday']),
    label: z.string().trim().max(60).optional().nullable(),
  })).max(200),
});

/** Replace all markers in a month. */
markersRouter.put('/', (req, res) => {
  const parsed = markersSchema.safeParse(req.body);
  if (!parsed.success) return bad(res, parsed.error.flatten());
  const { month, markers } = parsed.data;
  const valid = new Set(monthDates(month));
  const seen = new Set<string>();
  for (const mk of markers) {
    if (!valid.has(mk.date)) return bad(res, `${mk.date} is not a date in ${month}`);
    const k = `${mk.date}|${mk.kind}`;
    if (seen.has(k)) return bad(res, `duplicate ${mk.kind} marker on ${mk.date}`);
    seen.add(k);
  }
  db.transaction(() => {
    db.prepare('DELETE FROM day_markers WHERE substr(date, 1, 7) = ?').run(month);
    const ins = db.prepare('INSERT INTO day_markers (date, kind, label) VALUES (?, ?, ?)');
    for (const mk of markers) ins.run(mk.date, mk.kind, mk.label || null);
  })();
  res.json(effectiveMarkers(db, month));
});

export default router;

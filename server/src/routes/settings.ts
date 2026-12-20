import { Router, type IRouter } from 'express';
import { z } from 'zod';
import db from '../db/connection.js';
import { getSettings, setSetting, isSettingKey, SETTING_KEYS } from '../services/settings.js';

const router: IRouter = Router();

/** Every known setting, with defaults filled in. */
router.get('/', (_req, res) => {
  res.json(getSettings(db));
});

const putSchema = z.object({ key: z.string(), value: z.unknown() });

/** Set one setting: body { key, value }. Returns the full settings map. */
router.put('/', (req, res) => {
  const parsed = putSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { key, value } = parsed.data;
  if (!isSettingKey(key)) {
    return res.status(400).json({ error: `Unknown setting "${key}". Known settings: ${SETTING_KEYS.join(', ')}` });
  }
  if (value === undefined) return res.status(400).json({ error: 'value is required' });
  const r = setSetting(db, key, value);
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json(getSettings(db));
});

export default router;

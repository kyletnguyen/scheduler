/** Data the PDF exports add on top of the schedule: the latest post and the month's markers. */
import type { DayMarker, SchedulePost } from '../types';
import { getJson } from './http';
import { latestPost, type PrintExtras } from '../utils/printSheet';

/**
 * Latest post + markers for the months shown. Each part fails soft: a missing post prints
 * an empty Posted box, and markers that can't be loaded fall back to the built-in defaults.
 */
export async function loadPrintExtras(months: string[]): Promise<PrintExtras> {
  const [first] = months;
  const [posts, markers] = await Promise.all([
    getJson<SchedulePost[]>(`/api/posts?month=${first}`, 'posts').catch(() => null),
    Promise.all(months.map(m => getJson<DayMarker[]>(`/api/markers?month=${m}`, 'markers')))
      .then(list => list.flat())
      .catch(() => null),
  ]);
  return { post: posts ? latestPost(posts) : null, markers };
}

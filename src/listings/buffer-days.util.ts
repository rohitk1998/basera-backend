import { clampBuffer, MAX_BUFFER_DAYS, type DateRange } from './availability.util';
import { calendarDayNumber, calendarDayToISO } from '../common/calendar-date.util';

type Queryable = { query: (sql: string, params?: any[]) => Promise<any> };

/** Host turnover buffer from listings.buffer_days; 0 when the listing is missing or the query fails. */
export async function loadBufferDays(db: Queryable | undefined, listingId: string): Promise<number> {
  if (!db || typeof db.query !== 'function') return 0;
  try {
    const [row] = (await db.query(`select buffer_days from listings where id = $1`, [listingId])) ?? [];
    return clampBuffer(row?.buffer_days);
  } catch {
    return 0;
  }
}

/** The stay widened by the max buffer: a superset query window for candidate occupied rows. */
export function widenedWindow(moveIn: string, moveOut: string): DateRange {
  return {
    start: calendarDayToISO(calendarDayNumber(moveIn) - MAX_BUFFER_DAYS),
    end: calendarDayToISO(calendarDayNumber(moveOut) + MAX_BUFFER_DAYS),
  };
}

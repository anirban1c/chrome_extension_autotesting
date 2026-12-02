// Pure scheduling logic; no Chrome APIs.
export const LATE_MS = 10 * 60 * 1000;

export function validSchedule(s) {
  return Boolean(s) && Array.isArray(s.days) && s.days.length > 0
    && s.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.time);
}

/** First local-time occurrence strictly after `now`. */
export function nextRun(schedule, now) {
  const [hours, minutes] = schedule.time.split(':').map(Number);
  const today = new Date(now);
  // Two weeks, because a DST gap can move one occurrence.
  for (let i = 0; i <= 14; i += 1) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes).getTime();
    if (schedule.days.includes(day.getDay()) && at > now) return at;
  }
  return null;
}

export const isLate = (at, now) => now - at > LATE_MS;

export const scheduleKey = (s) => JSON.stringify([[...s.days].sort(), s.time]);

/** Given saved tests and the stored due times, returns new due times and what
 *  must fire now. Several missed occurrences of a test fire once. */
export function reconcile(tests, due, now) {
  const next = {};
  const fire = [];
  for (const { id, schedule } of tests) {
    if (!schedule?.enabled || !validSchedule(schedule)) continue;
    const key = scheduleKey(schedule);
    const old = due[id];
    let from = now;
    // Alarms may arrive slightly early; never claim the same time twice.
    if (old?.key === key && old.at <= now + 500) {
      fire.push({ id, at: old.at, key });
      from = Math.max(now, old.at);
    }
    next[id] = { at: nextRun(schedule, from), key };
  }
  return { due: next, fire };
}

export const timeZone = 'America/New_York';
export const bookingHours = Array.from({ length: 8 }, (_, index) => index + 9);

const localClock = new Intl.DateTimeFormat('en-CA', {
  timeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});

export function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function slotKey(date, hour) {
  return `${date}#${String(hour).padStart(2, '0')}`;
}

export function slotHasStarted(date, hour, now = new Date()) {
  const parts = Object.fromEntries(localClock.formatToParts(now).map(part => [part.type, part.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  return date < today || (date === today && hour <= Number(parts.hour));
}

export function slotHasEnded(date, hour, now = new Date()) {
  return slotHasStarted(date, hour + 1, now);
}

export function parseSlot(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}#\d{2}$/.test(value)) return null;
  const [date, hourText] = value.split('#');
  const hour = Number(hourText);
  return isValidDate(date) && bookingHours.includes(hour) ? { date, hour } : null;
}

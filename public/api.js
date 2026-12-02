export async function fetchJson(path, signal = AbortSignal.timeout(15000), options = {}) {
  const response = await fetch(path, { ...options, cache: 'no-store', signal });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'The request could not be completed.'), { code: result.code, status: response.status });
  return result;
}

export function sendJson(path, method, body) {
  return fetchJson(path, undefined, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

export function localUsageTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function usageTimeISO(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Enter a valid date and time.');
  const target = Date.parse(value + ':00Z');
  let result = target;
  for (let index = 0; index < 3; index++) {
    result += target - Date.parse(localUsageTime(new Date(result)) + ':00Z');
  }
  if (localUsageTime(new Date(result)) !== value) throw new Error('This time does not exist in New York. Choose another time.');
  return new Date(result).toISOString();
}

export function showInstrumentStatus(element, status) {
  const available = status === 'available';
  element.textContent = available ? 'Available' : 'Unavailable';
  element.classList.toggle('unavailable', !available);
}

export function todayInNewYork() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

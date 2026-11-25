export async function fetchJson(path, signal = AbortSignal.timeout(15000)) {
  const response = await fetch(path, { cache: 'no-store', signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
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

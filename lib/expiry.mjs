// Traffic-light logic. Backend and frontend use the same rules.
export const DEFAULT_THRESHOLDS = { orange: 7, yellow: 30 };

export function parseExpiry(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') return startOfDay(new Date(raw));
  const s = String(raw).trim();
  let m;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s))) return new Date(+m[1], m[2] - 1, +m[3]);
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s))) return new Date(+m[3], m[2] - 1, +m[1]);
  return null;
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// Zones: red, orange, yellow, green, unclear (value or metadata not readable), empty (field empty), noschema (schema missing)
// A failed metadata lookup (rate limit, network) is "unclear": it says nothing about the schema.
export function classify(raw, today = new Date(), t = DEFAULT_THRESHOLDS, hasSchema = true, metadataError = null) {
  if (metadataError) return { zone: 'unclear', days: null, date: null };
  if (!hasSchema) return { zone: 'noschema', days: null, date: null };
  const d = parseExpiry(raw);
  if (!d) return { zone: raw == null || raw === '' ? 'empty' : 'unclear', days: null, date: null };
  const days = Math.round((d - startOfDay(today)) / 864e5);
  const zone = days < 0 ? 'red' : days <= t.orange ? 'orange' : days <= t.yellow ? 'yellow' : 'green';
  return { zone, days, date: d };
}

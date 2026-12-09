// The site's money day is the Eastern calendar day (America/New_York), DST included.
const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

export function easternDay(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) throw new TypeError('easternDay needs a valid date');
  return format.format(d); // en-CA formats as YYYY-MM-DD
}

// Live building rests from this Eastern day on (plan 6.6).
export const REST_FROM_DAY = '2026-12-29';
export const isRestDate = (date) => easternDay(date) >= REST_FROM_DAY;

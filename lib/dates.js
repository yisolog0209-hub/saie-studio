// 날짜 유틸 — 스냅샷 키는 "내 컴퓨터 기준 날짜", 쿼터는 YouTube 기준(태평양 시간 자정 리셋)
const fmt = (tz) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });

export function dayKey(d = new Date()) {
  return fmt(undefined).format(d); // YYYY-MM-DD, 로컬 시간대
}

export function ptDayKey(d = new Date()) {
  return fmt('America/Los_Angeles').format(d);
}

export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  const p = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((p(b) - p(a)) / 86400000);
}

export function ageText(iso, now = Date.now()) {
  const h = (now - new Date(iso).getTime()) / 3600000;
  if (h < 1) return '방금';
  if (h < 24) return `${Math.floor(h)}시간 전`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}일 전`;
  if (d < 365) return `${Math.floor(d / 30)}개월 전`;
  return `${Math.floor(d / 365)}년 전`;
}

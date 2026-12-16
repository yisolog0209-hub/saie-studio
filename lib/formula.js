// 계산 공식 모음. 화면/백그라운드 어디서든 이 파일 하나만 보면 된다.
import { dayKey, addDays, daysBetween } from './dates.js';

// 구독자 구간
export const TIERS = [
  { key: 't0', label: '1천 미만', min: 0, max: 1e3 },
  { key: 't1', label: '1천~1만', min: 1e3, max: 1e4 },
  { key: 't2', label: '1만~10만', min: 1e4, max: 1e5 },
  { key: 't3', label: '10만~100만', min: 1e5, max: 1e6 },
  { key: 't4', label: '100만+', min: 1e6, max: Infinity },
];
export const tierOf = (subs) => (subs == null ? null : TIERS.find((t) => subs >= t.min && subs < t.max));

export const SHORTS_MAX_SEC = 180;
export const isShort = (v) => v.sec > 0 && v.sec <= SHORTS_MAX_SEC;

export function median(xs) {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// 타율 표본: 최신순으로 '민감도'(5/10/15)개.
// 라이브 예정/진행 중, (설정 시) 쇼츠, 올린 지 minAgeHours 안 된 영상은 뺀다 — 아직 조회수가 덜 쌓였으니까.
export function sampleVideos(videos = [], s, now = Date.now()) {
  return videos
    .filter((v) => !v.live)
    .filter((v) => !(s.excludeShorts && isShort(v)))
    .filter((v) => now - new Date(v.publishedAt).getTime() >= s.minAgeHours * 3600000)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, s.sensitivity);
}

// ✏️ 타율 = 구독자 대비 조회수 효율 — "우리 공식"은 여기 한 곳만 바꾸면 전체에 반영된다.
// 지금 공식: 최근 N개 영상 조회수의 중앙값 ÷ 구독자 수 × 100 (%)
//   · 평균 대신 중앙값: 한 편 터진 영상이 타율을 부풀리지 않게
//   · 100% = 평소 영상이 구독자 수만큼 조회됨
export function battingAverage(sample, subs) {
  if (!subs || sample.length < 3) return null; // 구독자 비공개이거나 표본이 너무 적으면 계산 안 함
  return (median(sample.map((v) => v.views)) / subs) * 100;
}

// 평소 조회수(기준선) = 표본 중앙값. 영상별 배수 = 영상 조회수 ÷ 기준선
export const baselineOf = (sample) => median(sample.map((v) => v.views));
export const multiplierOf = (video, baseline) => (baseline > 0 ? video.views / baseline : null);

// ---- 하루 한 번 저장한 채널 통계로 계산하는 것들 ----
// snaps = { 'YYYY-MM-DD': [구독자, 총조회수, 영상수] }

// 주간 증가량: 가장 최근 스냅샷 − 7일 전 스냅샷(정확히 없으면 7~10일 전 중 가장 가까운 날을 7일로 환산)
export function weeklyGrowth(snaps = {}) {
  const keys = Object.keys(snaps).sort();
  if (keys.length < 2) return null;
  const last = keys[keys.length - 1];
  let base = null;
  for (let back = 7; back <= 10 && !base; back++) if (snaps[addDays(last, -back)]) base = addDays(last, -back);
  let scale = 1;
  if (!base) {
    // 아직 7일이 안 쌓였으면 있는 만큼으로 7일치를 추정
    base = keys[0];
    if (base === last) return null;
  }
  const span = daysBetween(base, last);
  scale = 7 / span;
  const [s0, v0] = snaps[base], [s1, v1] = snaps[last];
  return {
    subs: s1 != null && s0 != null ? Math.round((s1 - s0) * scale) : null,
    views: Math.round((v1 - v0) * scale),
    estimated: span !== 7,
    span,
  };
}

// 일간 조회수: 이어지는 두 스냅샷의 총조회수 차이. 하루 이상 비었으면 나눠서 '추정' 표시.
export function dailyViews(snaps = {}, days = 30) {
  const keys = Object.keys(snaps).sort();
  const out = [];
  for (let i = 1; i < keys.length; i++) {
    const gap = daysBetween(keys[i - 1], keys[i]);
    const per = (snaps[keys[i]][1] - snaps[keys[i - 1]][1]) / gap;
    for (let g = gap - 1; g >= 0; g--) {
      out.push({ day: addDays(keys[i], -g), views: Math.max(0, Math.round(per)), estimated: gap > 1 });
    }
  }
  const from = addDays(dayKey(), -days);
  return out.filter((d) => d.day > from);
}

export function subsSeries(snaps = {}, days = 90) {
  const from = addDays(dayKey(), -days);
  return Object.keys(snaps).sort().filter((k) => k > from && snaps[k][0] != null).map((k) => ({ day: k, subs: snaps[k][0] }));
}

// 채널 하나에 대한 계산 결과 묶음
export function channelMetrics(ch, snaps, s, now = Date.now()) {
  const sample = sampleVideos(ch.videos, s, now);
  const baseline = baselineOf(sample);
  const tier = tierOf(ch.subs);
  return {
    sample,
    sampleSize: sample.length,
    baseline,
    bat: battingAverage(sample, ch.subs),
    tier,
    week: weeklyGrowth(snaps),
    lastUpload: (ch.videos || []).reduce((m, v) => (v.publishedAt > m ? v.publishedAt : m), ''),
  };
}

// YouTube Data API v3 — 유닛을 아끼는 호출만 쓴다.
//   channels.list / playlistItems.list / videos.list = 1유닛 (한 번에 최대 50개)
//   search.list = 100유닛 → '검색으로 수집'에서만, 확인 후 사용
import { get, update, getSettings } from './store.js';
import { ptDayKey } from './dates.js';

const BASE = 'https://www.googleapis.com/youtube/v3/';
export const DAILY_FREE_QUOTA = 10000;

export class QuotaError extends Error {}
export class ApiError extends Error {}

export async function getQuota() {
  const q = await get('quota', { day: '', used: 0 });
  return q.day === ptDayKey() ? q : { day: ptDayKey(), used: 0 };
}

// 호출 전에 유닛을 예약한다. 상한을 넘으면 호출하지 않는다.
async function reserve(cost) {
  const { dailyBudget } = await getSettings();
  const budget = Math.min(dailyBudget, DAILY_FREE_QUOTA);
  await update('quota', { day: '', used: 0 }, (q) => {
    const today = ptDayKey();
    if (q.day !== today) { q.day = today; q.used = 0; }
    if (q.used + cost > budget) {
      throw new QuotaError(`오늘 쓸 수 있는 유닛을 넘어요 (사용 ${q.used} + 이번 ${cost} > 상한 ${budget}). 태평양 시간 자정(한국 오후 4~5시)에 초기화돼요.`);
    }
    q.used += cost;
  });
}

export async function remainingUnits() {
  const { dailyBudget } = await getSettings();
  const q = await getQuota();
  return Math.max(0, Math.min(dailyBudget, DAILY_FREE_QUOTA) - q.used);
}

async function call(endpoint, params, cost = 1) {
  const { apiKey } = await getSettings();
  if (!apiKey) throw new ApiError('먼저 설정에서 YouTube Data API 키를 넣어 주세요.');
  await reserve(cost);
  const url = new URL(BASE + endpoint);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
  url.searchParams.set('key', apiKey);
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = body?.error?.errors?.[0]?.reason || '';
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
      await update('quota', { day: '', used: 0 }, (q) => { q.day = ptDayKey(); q.used = DAILY_FREE_QUOTA; });
      throw new QuotaError('Google 쪽 하루 한도가 다 찼어요. 태평양 시간 자정에 초기화돼요.');
    }
    const e = new ApiError(body?.error?.message || `HTTP ${res.status}`);
    e.reason = reason; e.status = res.status;
    throw e;
  }
  return body;
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// ---- 채널 ----
function parseChannel(it) {
  const s = it.statistics || {};
  return {
    id: it.id,
    title: it.snippet?.title || it.id,
    handle: it.snippet?.customUrl || '',
    thumb: it.snippet?.thumbnails?.default?.url || '',
    uploads: it.contentDetails?.relatedPlaylists?.uploads || 'UU' + it.id.slice(2),
    subs: s.hiddenSubscriberCount ? null : Number(s.subscriberCount || 0),
    views: Number(s.viewCount || 0),
    videoCount: Number(s.videoCount || 0),
  };
}

export async function channelsByIds(ids, parts = 'snippet,statistics,contentDetails') {
  const out = [];
  for (const group of chunk([...new Set(ids)], 50)) {
    const r = await call('channels', { part: parts, id: group.join(','), maxResults: 50 });
    out.push(...(r.items || []).map(parseChannel));
  }
  return out;
}

export async function channelIdByHandle(handle) {
  const r = await call('channels', { part: 'id', forHandle: handle.startsWith('@') ? handle : '@' + handle });
  return r.items?.[0]?.id || null;
}

export async function channelIdByUsername(name) {
  const r = await call('channels', { part: 'id', forUsername: name });
  return r.items?.[0]?.id || null;
}

// ---- 영상 ----
export function parseDuration(iso = '') {
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso) || [];
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

// 업로드 재생목록 최신 50개 id (1유닛)
export async function latestUploadIds(playlistId, max = 50) {
  try {
    const r = await call('playlistItems', { part: 'contentDetails', playlistId, maxResults: Math.min(50, max) });
    return (r.items || []).map((it) => it.contentDetails?.videoId).filter(Boolean);
  } catch (e) {
    if (e.status === 404) return []; // 영상이 없는 채널
    throw e;
  }
}

export async function videosByIds(ids) {
  const out = [];
  for (const group of chunk(ids, 50)) {
    const r = await call('videos', { part: 'snippet,statistics,contentDetails', id: group.join(','), maxResults: 50 });
    for (const v of r.items || []) {
      out.push({
        id: v.id,
        channelId: v.snippet.channelId,
        title: v.snippet.title,
        publishedAt: v.snippet.publishedAt,
        views: Number(v.statistics?.viewCount || 0),
        likes: v.statistics?.likeCount == null ? null : Number(v.statistics.likeCount),
        comments: v.statistics?.commentCount == null ? null : Number(v.statistics.commentCount),
        sec: parseDuration(v.contentDetails?.duration),
        live: v.snippet.liveBroadcastContent !== 'none' ? v.snippet.liveBroadcastContent : '',
      });
    }
  }
  return out;
}

// ---- 분야 수집 ----
// 인기 급상승 차트(분야별) → 채널 id. 페이지당 1유닛, 영상 50개.
export async function chartChannelIds({ regionCode = 'KR', videoCategoryId, pages = 1 }) {
  const ids = new Set();
  let pageToken;
  for (let i = 0; i < pages; i++) {
    const r = await call('videos', { part: 'snippet', chart: 'mostPopular', regionCode, videoCategoryId, maxResults: 50, pageToken });
    (r.items || []).forEach((v) => ids.add(v.snippet.channelId));
    pageToken = r.nextPageToken;
    if (!pageToken) break;
  }
  return [...ids];
}

// 키워드로 채널 검색 — 100유닛/50개. 비싸다.
export async function searchChannelIds(q, regionCode = 'KR') {
  const r = await call('search', { part: 'snippet', type: 'channel', q, regionCode, relevanceLanguage: 'ko', maxResults: 50 }, 100);
  return (r.items || []).map((it) => it.snippet.channelId || it.id.channelId);
}

export const YT_CATEGORIES = {
  1: '영화/애니', 2: '자동차', 10: '음악', 15: '동물', 17: '스포츠', 19: '여행/이벤트', 20: '게임',
  22: '인물/블로그', 23: '코미디', 24: '엔터테인먼트', 25: '뉴스/정치', 26: '노하우/스타일', 27: '교육', 28: '과학기술',
};

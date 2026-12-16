// API 호출 → 저장까지. 백그라운드(하루 한 번)와 스튜디오 화면이 함께 쓴다.
import { get, update, getSettings } from './store.js';
import { dayKey, addDays } from './dates.js';
import * as yt from './yt-api.js';

export const DEFAULT_CATEGORIES = [
  { id: 'travel', name: '여행', ytCat: 19 },
  { id: 'food', name: '요리·먹방', ytCat: 26 },
  { id: 'money', name: '재테크·경제', ytCat: 25 },
  { id: 'edu', name: '교육·자기계발', ytCat: 27 },
  { id: 'tech', name: 'IT·테크', ytCat: 28 },
  { id: 'vlog', name: '브이로그', ytCat: 22 },
  { id: 'beauty', name: '뷰티·패션', ytCat: 26 },
  { id: 'game', name: '게임', ytCat: 20 },
];

const SNAP_KEEP_DAYS = 400;
const VIDEO_KEEP = 50;

export const getChannels = () => get('channels', {});
export const getSnapshots = () => get('snapshots', {});
export async function getCategories() {
  const c = await get('categories', null);
  return c || DEFAULT_CATEGORIES;
}

// ---- 입력 해석: @핸들, 채널 URL, UC… id, 영상 URL, 예전 /user/ 주소 ----
export function parseInput(raw) {
  const s = raw.trim();
  if (!s) return null;
  let m;
  if ((m = /(UC[\w-]{22})/.exec(s))) return { type: 'id', v: m[1] };
  if ((m = /youtube\.com\/(@[^/?#\s]+)/.exec(s)) || (m = /^(@[^/?#\s]+)$/.exec(s))) return { type: 'handle', v: decodeURIComponent(m[1]) };
  if ((m = /(?:v=|youtu\.be\/|\/shorts\/|\/live\/)([\w-]{11})/.exec(s))) return { type: 'video', v: m[1] };
  if ((m = /youtube\.com\/(?:user|c)\/([^/?#\s]+)/.exec(s))) return { type: 'user', v: decodeURIComponent(m[1]) };
  if (/^[\w.\-가-힣]+$/.test(s)) return { type: 'handle', v: '@' + s };
  return null;
}

async function resolveIds(lines, log) {
  const ids = [];
  for (const line of lines) {
    const p = parseInput(line);
    if (!p) { log(`✗ 알아볼 수 없는 주소: ${line}`); continue; }
    try {
      let id = null;
      if (p.type === 'id') id = p.v;
      else if (p.type === 'handle') id = await yt.channelIdByHandle(p.v);
      else if (p.type === 'user') id = (await yt.channelIdByUsername(p.v)) || (await yt.channelIdByHandle('@' + p.v));
      else if (p.type === 'video') id = (await yt.videosByIds([p.v]))[0]?.channelId;
      if (id) ids.push(id); else log(`✗ 채널을 못 찾았어요: ${line}`);
    } catch (e) {
      if (e instanceof yt.QuotaError) throw e;
      log(`✗ ${line}: ${e.message}`);
    }
  }
  return [...new Set(ids)];
}

// 오늘 스냅샷 기록 (하루 1개, 같은 날 다시 찍으면 덮어씀 → 가장 늦은 값 유지)
async function recordSnapshots(list) {
  const today = dayKey();
  const cutoff = addDays(today, -SNAP_KEEP_DAYS);
  await update('snapshots', {}, (all) => {
    for (const c of list) {
      const s = (all[c.id] ||= {});
      s[today] = [c.subs, c.views, c.videoCount];
      for (const k of Object.keys(s)) if (k < cutoff) delete s[k];
    }
  });
}


// 채널 등록
export async function addChannels(lines, cats = [], { source = 'manual', withVideos = true, log = () => {} } = {}) {
  const ids = await resolveIds(lines, log);
  return addChannelIds(ids, cats, { source, withVideos, log });
}

export async function addChannelIds(ids, cats = [], { source = 'manual', withVideos = true, log = () => {} } = {}) {
  if (!ids.length) return [];
  const list = await yt.channelsByIds(ids);
  const now = new Date().toISOString();
  await update('channels', {}, (all) => {
    for (const c of list) {
      const prev = all[c.id] || { cats: [], videos: [], addedAt: now, source };
      all[c.id] = { ...prev, ...c, cats: [...new Set([...prev.cats, ...cats])], statsAt: now };
    }
  });
  await recordSnapshots(list);
  list.forEach((c) => log(`✓ ${c.title} (${c.subs == null ? '구독자 비공개' : c.subs.toLocaleString() + '명'})`));
  if (withVideos) await refreshVideos(list.map((c) => c.id), { log });
  return list;
}

// 영상 갱신: 채널당 2유닛 (업로드 목록 1 + 영상 통계 1)
export async function refreshVideos(ids, { log = () => {}, stopAtRemaining = 0 } = {}) {
  const chans = await getChannels();
  let done = 0;
  for (const id of ids) {
    const ch = chans[id];
    if (!ch) continue;
    if ((await yt.remainingUnits()) < 2 + stopAtRemaining) { log('… 오늘 남은 유닛이 부족해서 영상 갱신을 멈췄어요.'); break; }
    try {
      const vids = await yt.videosByIds(await yt.latestUploadIds(ch.uploads, VIDEO_KEEP));
      const now = new Date().toISOString();
      await update('channels', {}, (all) => {
        if (!all[id]) return;
        all[id].videos = vids.map(({ channelId, ...v }) => v);
        all[id].videosAt = now;
      });
      done++;
    } catch (e) {
      if (e instanceof yt.QuotaError) { log('… ' + e.message); break; }
      log(`✗ ${ch.title}: ${e.message}`);
    }
  }
  return done;
}

// 채널 통계 스냅샷만: 50채널당 1유닛
export async function snapshotAll({ log = () => {} } = {}) {
  const ids = Object.keys(await getChannels());
  if (!ids.length) return 0;
  const list = await yt.channelsByIds(ids, 'statistics');
  // statistics 만 받았으니 제목·썸네일 등은 덮지 않는다
  const now = new Date().toISOString();
  await update('channels', {}, (all) => {
    for (const c of list) {
      if (!all[c.id]) continue;
      Object.assign(all[c.id], { subs: c.subs, views: c.views, videoCount: c.videoCount, statsAt: now });
    }
  });
  await recordSnapshots(list);
  log(`✓ 채널 ${list.length}개 통계 저장 (${Math.ceil(ids.length / 50)}유닛)`);
  return list.length;
}

export function estimateDaily(n, withVideos = true) {
  return Math.ceil(n / 50) + (withVideos ? 2 * n : 0);
}

// 하루 한 번: 스냅샷 → (설정 시) 오래된 순으로 영상 갱신
export async function dailyJob({ force = false, log = () => {} } = {}) {
  const s = await getSettings();
  if (!s.apiKey) return { skipped: 'no-key' };
  const meta = await get('meta', {});
  const today = dayKey();
  if (!force && meta.lastDaily === today) return { skipped: 'done' };
  const result = { snap: 0, videos: 0 };
  try {
    result.snap = await snapshotAll({ log });
    if (s.autoRefreshVideos) {
      const chans = Object.values(await getChannels());
      const stale = chans
        .filter((c) => !c.videosAt || Date.now() - new Date(c.videosAt).getTime() > 20 * 3600000)
        .sort((a, b) => (a.videosAt || '').localeCompare(b.videosAt || ''))
        .map((c) => c.id);
      // 화면에서 직접 쓸 몫으로 300유닛은 남겨 둔다
      result.videos = await refreshVideos(stale, { log, stopAtRemaining: 300 });
      if (result.videos) log(`✓ 채널 ${result.videos}개 영상 조회수 갱신 (${result.videos * 2}유닛)`);
    }
    await update('meta', {}, (m) => { m.lastDaily = today; m.lastDailyAt = new Date().toISOString(); m.lastDailyError = ''; });
  } catch (e) {
    await update('meta', {}, (m) => { m.lastDailyError = e.message; });
    log('✗ ' + e.message);
    result.error = e.message;
  }
  return result;
}

// ---- 분야 수집 ----
// 인기 차트: 1유닛/페이지 → 새 채널 등록 1유닛/50채널 → 영상 2유닛/채널
export async function collectFromChart(cat, { pages = 1, regionCode = 'KR', withVideos = true, log = () => {} } = {}) {
  const ids = await yt.chartChannelIds({ regionCode, videoCategoryId: cat.ytCat, pages });
  const known = await getChannels();
  const fresh = ids.filter((id) => !known[id]);
  log(`인기 차트에서 채널 ${ids.length}개 발견, 새 채널 ${fresh.length}개`);
  // 이미 등록된 채널엔 분야만 붙인다
  await update('channels', {}, (all) => { for (const id of ids) if (all[id] && !all[id].cats.includes(cat.id)) all[id].cats.push(cat.id); });
  return addChannelIds(fresh, [cat.id], { source: 'chart', withVideos, log });
}

export async function collectFromSearch(cat, q, { withVideos = true, log = () => {} } = {}) {
  const ids = await yt.searchChannelIds(q);
  const known = await getChannels();
  const fresh = ids.filter((id) => !known[id]);
  log(`'${q}' 검색에서 채널 ${ids.length}개, 새 채널 ${fresh.length}개`);
  await update('channels', {}, (all) => { for (const id of ids) if (all[id] && !all[id].cats.includes(cat.id)) all[id].cats.push(cat.id); });
  return addChannelIds(fresh, [cat.id], { source: 'search', withVideos, log });
}

export async function removeChannels(ids) {
  await update('channels', {}, (all) => { ids.forEach((id) => delete all[id]); });
  await update('snapshots', {}, (all) => { ids.forEach((id) => delete all[id]); });
}

export async function setChannelCats(id, cats) {
  await update('channels', {}, (all) => { if (all[id]) all[id].cats = cats; });
}

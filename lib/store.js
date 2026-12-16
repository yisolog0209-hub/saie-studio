// 저장소 — 웨일/크롬 확장에선 chrome.storage.local, 일반 브라우저(개발용)에선 localStorage.
// 백그라운드와 스튜디오 화면이 동시에 쓰지 않도록 Web Locks 로 직렬화한다.
const ext = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
const PREFIX = 'yi.';

export const DEFAULT_SETTINGS = {
  apiKey: '',
  sensitivity: 10,        // 타율 계산에 쓰는 최근 영상 수 (5/10/15)
  excludeShorts: true,    // 쇼츠(3분 이하) 제외
  minAgeHours: 48,        // 올린 지 이 시간이 안 된 영상은 타율 표본에서 제외
  dailyBudget: 9000,      // 하루 1만 유닛 중 이 확장이 쓸 상한 (여유분 1천)
  autoRefreshVideos: true // 하루 한 번 영상 조회수도 갱신
};

async function rawGet(key) {
  if (ext) return (await chrome.storage.local.get(PREFIX + key))[PREFIX + key];
  const v = localStorage.getItem(PREFIX + key);
  return v == null ? undefined : JSON.parse(v);
}
async function rawSet(key, val) {
  if (ext) return chrome.storage.local.set({ [PREFIX + key]: val });
  localStorage.setItem(PREFIX + key, JSON.stringify(val));
}

export async function get(key, def) {
  const v = await rawGet(key);
  return v === undefined ? structuredClone(def) : v;
}

// 키마다 잠금을 따로 둔다 (서로 다른 키를 중첩해서 고쳐도 교착되지 않게)
export function withLock(name, fn) {
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request('yi-store:' + name, fn);
  return fn();
}

// 읽고-고치고-쓰기를 잠금 안에서. fn 은 값을 직접 고치거나 새 값을 돌려준다.
export function update(key, def, fn) {
  return withLock(key, async () => {
    const cur = await get(key, def);
    const next = (await fn(cur)) ?? cur;
    await rawSet(key, next);
    return next;
  });
}

export async function set(key, val) {
  return withLock(key, () => rawSet(key, val));
}

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await get('settings', {})) };
}

export function onChange(cb) {
  if (ext) chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    const keys = Object.keys(ch).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length));
    if (keys.length) cb(keys);
  });
  else window.addEventListener('storage', (e) => e.key?.startsWith(PREFIX) && cb([e.key.slice(PREFIX.length)]));
}

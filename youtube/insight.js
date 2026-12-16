// YouTube 탭 › 인사이트 — 채널 등록, 타율, 구독자 구간별 순위, 영상 배수, 최근 30일 영상, 분야 수집
import { get, set, update, getSettings, onChange } from '../lib/store.js';
import { dayKey, ageText } from '../lib/dates.js';
import { TIERS, channelMetrics, multiplierOf, isShort, dailyViews, subsSeries, weeklyGrowth } from '../lib/formula.js';
import * as sync from '../lib/sync.js';
import { getQuota, DAILY_FREE_QUOTA, YT_CATEGORIES } from '../lib/yt-api.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function num(n) {
  if (n == null || Number.isNaN(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1e8) return (n / 1e8).toFixed(a >= 1e9 ? 0 : 1).replace(/\.0$/, '') + '억';
  if (a >= 1e4) return (n / 1e4).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '') + '만';
  if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + '천';
  return Math.round(n).toLocaleString();
}
const signed = (n) => (n == null ? '–' : (n > 0 ? '+' : '') + num(n));
const pct = (x) => (x == null ? '–' : x >= 100 ? Math.round(x) + '%' : x.toFixed(1) + '%');
const mult = (x) => (x == null ? '–' : x >= 10 ? Math.round(x) + '배' : x.toFixed(1) + '배');
const multClass = (x) => (x == null ? '' : x >= 3 ? 'hot' : x >= 1.5 ? 'up' : x < 0.5 ? 'down' : '');
const thumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

const S = {
  settings: null, channels: {}, snapshots: {}, categories: [], quota: { used: 0 }, meta: {},
  view: 'rank', cat: 'all', tier: 'all', sort: 'bat', vsort: 'mult', vshorts: false, busy: false,
};

let root;

export async function mount(el) {
  root = el;
  root.innerHTML = shell();
  bind();
  await load();
  onChange(debounce(load, 250));
  // 백그라운드가 못 돌았던 날(브라우저 꺼짐 등) 대비: 화면을 열면 오늘 스냅샷이 있는지 확인
  if (S.settings.apiKey) runTask('오늘 스냅샷 확인', (log) => sync.dailyJob({ log }), { quiet: true });
}

async function load() {
  [S.settings, S.channels, S.snapshots, S.categories, S.quota, S.meta] = await Promise.all([
    getSettings(), sync.getChannels(), sync.getSnapshots(), sync.getCategories(), getQuota(), get('meta', {}),
  ]);
  render();
}

function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

// ---------- 뼈대 ----------
function shell() {
  return `
  <div class="yi">
    <header class="yi-bar" data-part="bar"></header>
    <section class="yi-card yi-add">
      <div class="yi-add-row">
        <textarea data-ref="addInput" rows="2" placeholder="채널 주소 · @핸들 · 영상 주소를 한 줄에 하나씩 (여러 개 한 번에 가능)"></textarea>
        <div class="yi-add-side">
          <select data-ref="addCat" aria-label="등록할 분야"></select>
          <button class="yi-btn primary" data-act="add">채널 등록</button>
        </div>
      </div>
      <p class="yi-hint">채널 1개 등록 ≈ 3유닛 (핸들 확인 1 + 업로드 목록 1 + 영상 통계 1)</p>
      <pre class="yi-log" data-ref="log" hidden></pre>
    </section>
    <nav class="yi-tabs" role="tablist">
      <button data-view="rank" role="tab">구간별 순위</button>
      <button data-view="recent" role="tab">최근 30일 영상</button>
      <button data-view="collect" role="tab">분야 수집</button>
    </nav>
    <div class="yi-filters" data-part="filters"></div>
    <main data-part="body"></main>
    <dialog class="yi-dialog yi-detail" data-ref="detail"></dialog>
    <dialog class="yi-dialog" data-ref="settings"></dialog>
    <div class="yi-tip" data-ref="tip" hidden></div>
  </div>`;
}

const $ = (ref) => root.querySelector(`[data-ref="${ref}"]`);
const part = (p) => root.querySelector(`[data-part="${p}"]`);

function render() {
  part('bar').innerHTML = barHTML();
  $('addCat').innerHTML = `<option value="">분야 없음</option>` + S.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  root.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-selected', b.dataset.view === S.view));
  part('filters').innerHTML = S.view === 'collect' ? '' : filtersHTML();
  part('body').innerHTML = !S.settings.apiKey ? onboardingHTML() : S.view === 'rank' ? rankHTML() : S.view === 'recent' ? recentHTML() : collectHTML();
  const open = $('detail').dataset.id;
  if (open && $('detail').open) openDetail(open);
}

// ---------- 상단 바 ----------
function barHTML() {
  const budget = Math.min(S.settings.dailyBudget, DAILY_FREE_QUOTA);
  const used = S.quota.used || 0;
  const n = Object.keys(S.channels).length;
  const last = S.meta.lastDailyAt ? new Date(S.meta.lastDailyAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '아직 없음';
  const snapDone = S.meta.lastDaily === dayKey();
  return `
    <div class="yi-bar-left">
      <span class="yi-chip">채널 ${n.toLocaleString()}개</span>
      <span class="yi-chip ${snapDone ? 'ok' : 'warn'}" title="하루 한 번 채널 통계를 저장해 전날과 비교해요">${snapDone ? '✓ 오늘 스냅샷' : '오늘 스냅샷 전'} · ${esc(last)}</span>
      ${S.meta.lastDailyError ? `<span class="yi-chip bad" title="${esc(S.meta.lastDailyError)}">⚠ 마지막 자동 갱신 실패</span>` : ''}
    </div>
    <div class="yi-bar-right">
      <div class="yi-seg" role="group" aria-label="민감도: 타율 계산에 쓸 최근 영상 수">
        <span class="yi-seg-label">민감도</span>
        ${[5, 10, 15].map((k) => `<button data-sens="${k}" aria-pressed="${S.settings.sensitivity === k}">${k}</button>`).join('')}
      </div>
      <div class="yi-quota" title="YouTube Data API 하루 무료 한도 1만 유닛 · 태평양 시간 자정 초기화">
        <div class="yi-quota-track"><div style="width:${Math.min(100, (used / budget) * 100)}%"></div></div>
        <span>${used.toLocaleString()} / ${budget.toLocaleString()} 유닛</span>
      </div>
      <button class="yi-btn" data-act="snapshot" ${S.busy ? 'disabled' : ''} title="모든 채널 통계를 지금 저장 (${Math.ceil(n / 50) || 0}유닛)">스냅샷</button>
      <button class="yi-btn" data-act="settings" aria-label="설정">⚙ 설정</button>
    </div>`;
}

function onboardingHTML() {
  return `<section class="yi-card yi-onboard">
    <h3>YouTube Data API 키가 필요해요</h3>
    <ol>
      <li>Google Cloud 콘솔에서 프로젝트를 만들고 <b>YouTube Data API v3</b>를 사용 설정</li>
      <li>사용자 인증 정보 → <b>API 키</b> 만들기 (애플리케이션 제한은 '없음', API 제한은 YouTube Data API v3)</li>
      <li>아래 버튼으로 설정을 열어 키를 붙여 넣기</li>
    </ol>
    <p class="yi-hint">무료 한도는 하루 10,000유닛. 이 탭은 기본으로 9,000유닛까지만 써요.</p>
    <button class="yi-btn primary" data-act="settings">설정 열기</button>
  </section>`;
}

// ---------- 필터 ----------
function filtersHTML() {
  const catOpts = [['all', '전체 분야'], ...S.categories.map((c) => [c.id, c.name]), ['none', '분야 없음']];
  const tierOpts = [['all', '구간별로 보기'], ...TIERS.slice().reverse().map((t) => [t.key, t.label])];
  const sortOpts = S.view === 'rank'
    ? [['bat', '타율'], ['weekSubs', '주간 구독자 증가'], ['weekViews', '주간 조회수 증가'], ['subs', '구독자']]
    : [['mult', '평소 대비 배수'], ['views', '조회수'], ['new', '최신순']];
  const sel = (name, opts, cur) => `<select data-filter="${name}">${opts.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  return `${sel('cat', catOpts, S.cat)} ${sel('tier', tierOpts, S.tier)} ${sel(S.view === 'rank' ? 'sort' : 'vsort', sortOpts, S.view === 'rank' ? S.sort : S.vsort)}
    ${S.view === 'recent' ? `<label class="yi-check"><input type="checkbox" data-filter="vshorts" ${S.vshorts ? 'checked' : ''}> 쇼츠 포함</label>` : ''}
    <span class="yi-hint">타율 = 최근 ${S.settings.sensitivity}개 영상 조회수 중앙값 ÷ 구독자${S.settings.excludeShorts ? ' · 쇼츠 제외' : ''} · 올린 지 ${S.settings.minAgeHours}시간 안 된 영상 제외</span>`;
}

function filteredChannels() {
  return Object.values(S.channels)
    .filter((c) => S.cat === 'all' || (S.cat === 'none' ? !c.cats?.length : c.cats?.includes(S.cat)))
    .map((c) => ({ c, m: channelMetrics(c, S.snapshots[c.id], S.settings) }))
    .filter(({ m }) => S.tier === 'all' || m.tier?.key === S.tier);
}

// ---------- 구간별 순위 ----------
const SORTS = {
  bat: ({ m }) => m.bat,
  weekSubs: ({ m }) => m.week?.subs,
  weekViews: ({ m }) => m.week?.views,
  subs: ({ c }) => c.subs,
};

function rankHTML() {
  const rows = filteredChannels();
  if (!rows.length) return emptyHTML('조건에 맞는 채널이 없어요. 위에서 채널을 등록하거나 "분야 수집" 탭에서 모아 보세요.');
  const key = SORTS[S.sort];
  const sortRows = (rs) => rs.slice().sort((a, b) => (key(b) ?? -Infinity) - (key(a) ?? -Infinity));
  const groups = S.tier === 'all'
    ? [...TIERS].reverse().map((t) => ({ t, rows: rows.filter((r) => r.m.tier?.key === t.key) })).concat([{ t: { label: '구독자 비공개' }, rows: rows.filter((r) => !r.m.tier) }])
    : [{ t: TIERS.find((t) => t.key === S.tier), rows }];
  return groups.filter((g) => g.rows.length).map((g) => `
    <section class="yi-card yi-group">
      <h3>${esc(g.t.label)} <span class="yi-muted">${g.rows.length}개 채널</span></h3>
      <div class="yi-table-wrap"><table class="yi-table">
        <thead><tr><th>#</th><th>채널</th><th class="r">구독자</th><th class="r">타율</th><th class="r">평소 조회수</th><th class="r">주간 구독자</th><th class="r">주간 조회수</th><th class="r">최근 업로드</th></tr></thead>
        <tbody>${sortRows(g.rows).map((r, i) => rankRow(r, i)).join('')}</tbody>
      </table></div>
    </section>`).join('');
}

function rankRow({ c, m }, i) {
  const w = m.week;
  const est = w?.estimated ? ` <span class="yi-est" title="스냅샷 ${w.span}일치로 7일을 추정">추정</span>` : '';
  return `<tr data-open="${esc(c.id)}" tabindex="0">
    <td class="rank">${i + 1}</td>
    <td class="ch"><img src="${esc(c.thumb)}" alt="" loading="lazy"><span><b>${esc(c.title)}</b><small>${esc(catNames(c))}</small></span></td>
    <td class="r">${c.subs == null ? '비공개' : num(c.subs)}</td>
    <td class="r bat">${m.bat == null ? `<span class="yi-muted" title="표본 영상 ${m.sampleSize}개">–</span>` : pct(m.bat)}</td>
    <td class="r">${m.sampleSize ? num(m.baseline) : '–'}</td>
    <td class="r ${w?.subs > 0 ? 'pos' : ''}">${w ? signed(w.subs) + est : '<span class="yi-muted">쌓는 중</span>'}</td>
    <td class="r ${w?.views > 0 ? 'pos' : ''}">${w ? signed(w.views) + est : '<span class="yi-muted">쌓는 중</span>'}</td>
    <td class="r yi-muted">${m.lastUpload ? ageText(m.lastUpload) : '–'}</td>
  </tr>`;
}

const catNames = (c) => (c.cats || []).map((id) => S.categories.find((k) => k.id === id)?.name).filter(Boolean).join(' · ') || (c.handle || '');

// ---------- 최근 30일 영상 ----------
function recentHTML() {
  const since = Date.now() - 30 * 86400000;
  const vids = [];
  for (const { c, m } of filteredChannels()) {
    for (const v of c.videos || []) {
      if (new Date(v.publishedAt).getTime() < since || v.live) continue;
      if (!S.vshorts && isShort(v)) continue;
      vids.push({ v, c, x: multiplierOf(v, m.baseline) });
    }
  }
  if (!vids.length) return emptyHTML('최근 30일 안에 올라온 영상이 없어요.');
  const key = { mult: (a) => a.x ?? -1, views: (a) => a.v.views, new: (a) => new Date(a.v.publishedAt).getTime() }[S.vsort];
  vids.sort((a, b) => key(b) - key(a));
  const shown = vids.slice(0, 240);
  return `<p class="yi-hint">영상 ${vids.length}개${vids.length > shown.length ? ` 중 ${shown.length}개 표시` : ''} · 배수 = 영상 조회수 ÷ 그 채널 평소 조회수(최근 ${S.settings.sensitivity}개 중앙값)</p>
    <div class="yi-grid">${shown.map(videoCard).join('')}</div>`;
}

function videoCard({ v, c, x }) {
  return `<article class="yi-vcard">
    <a href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener" class="yi-thumb">
      <img src="${thumb(v.id)}" alt="" loading="lazy">
      <span class="yi-mult ${multClass(x)}">${mult(x)}</span>
      ${isShort(v) ? '<span class="yi-tag">쇼츠</span>' : ''}
    </a>
    <div class="yi-vmeta">
      <a href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener" class="yi-vtitle">${esc(v.title)}</a>
      <button class="yi-link" data-open="${esc(c.id)}">${esc(c.title)}</button>
      <small>조회수 ${num(v.views)} · ${ageText(v.publishedAt)}</small>
    </div>
  </article>`;
}

// ---------- 분야 수집 ----------
function collectHTML() {
  const n = Object.keys(S.channels).length;
  const budget = Math.min(S.settings.dailyBudget, DAILY_FREE_QUOTA);
  const daily = sync.estimateDaily(n, S.settings.autoRefreshVideos);
  const maxCh = Math.floor((budget - 300) / 2.02);
  const count = (id) => Object.values(S.channels).filter((c) => c.cats?.includes(id)).length;
  return `
  <section class="yi-card yi-budget">
    <div><b>${(budget - (S.quota.used || 0)).toLocaleString()}</b><span>오늘 남은 유닛</span></div>
    <div><b>${daily.toLocaleString()}</b><span>매일 자동 갱신 예상 (채널 ${n}개)</span></div>
    <div><b>~${maxCh.toLocaleString()}</b><span>하루 안에 매일 갱신할 수 있는 채널 수</span></div>
    <p class="yi-hint">스냅샷은 50채널당 1유닛, 영상 조회수 갱신은 채널당 2유닛. 인기 차트 수집은 1페이지(영상 50개)당 1유닛 + 새 채널 등록 비용, 키워드 검색은 1회 100유닛이에요.</p>
  </section>
  <section class="yi-card">
    <h3>분야</h3>
    <div class="yi-table-wrap"><table class="yi-table yi-cats">
      <thead><tr><th>분야</th><th>YouTube 카테고리 (인기 차트)</th><th class="r">채널</th><th>인기 차트에서 모으기</th><th>키워드로 모으기 (100유닛)</th><th></th></tr></thead>
      <tbody>${S.categories.map((k) => `
        <tr data-cat="${esc(k.id)}">
          <td><input class="yi-in" data-catname value="${esc(k.name)}" aria-label="분야 이름"></td>
          <td><select data-catyt><option value="">없음</option>${Object.entries(YT_CATEGORIES).map(([id, l]) => `<option value="${id}" ${+id === +k.ytCat ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>
          <td class="r"><button class="yi-link" data-gocat="${esc(k.id)}">${count(k.id)}</button></td>
          <td class="nowrap"><select data-pages aria-label="페이지 수">${[1, 2, 3, 4].map((p) => `<option value="${p}">${p * 50}개 영상</option>`).join('')}</select>
            <button class="yi-btn sm" data-act="chart" ${k.ytCat ? '' : 'disabled'} title="최대 약 ${102}유닛/페이지 (새 채널이 많을수록 큼)">모으기</button></td>
          <td class="nowrap"><input class="yi-in" data-q placeholder="${esc(k.name)} 키워드"> <button class="yi-btn sm" data-act="search">검색</button></td>
          <td><button class="yi-btn sm ghost" data-act="delcat" aria-label="분야 삭제">삭제</button></td>
        </tr>`).join('')}</tbody>
    </table></div>
    <div class="yi-row"><input class="yi-in" data-ref="newCat" placeholder="새 분야 이름"><button class="yi-btn" data-act="addcat">분야 추가</button></div>
    <p class="yi-hint">인기 차트는 지금 한국에서 뜨는 영상 위주라 큰 채널이 많이 잡혀요. 작은 채널은 위의 채널 등록 칸에 여러 줄로 붙여 넣는 게 가장 싸요(채널당 ~3유닛). 인기 차트를 지원하지 않는 카테고리도 있어요.</p>
  </section>`;
}

const emptyHTML = (msg) => `<section class="yi-card yi-empty">${esc(msg)}</section>`;

// ---------- 채널 상세 ----------
function openDetail(id) {
  const c = S.channels[id];
  const dlg = $('detail');
  if (!c) { dlg.close(); return; }
  const snaps = S.snapshots[id] || {};
  const m = channelMetrics(c, snaps, S.settings);
  const sampleIds = new Set(m.sample.map((v) => v.id));
  const dv = dailyViews(snaps, 30);
  const ss = subsSeries(snaps, 90);
  const w = weeklyGrowth(snaps);
  const nSnap = Object.keys(snaps).length;
  const vids = (c.videos || []).slice().sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const maxX = Math.max(1, ...vids.map((v) => multiplierOf(v, m.baseline) || 0));
  dlg.dataset.id = id;
  dlg.innerHTML = `
    <header class="yi-dhead">
      <img src="${esc(c.thumb)}" alt="">
      <div><h3><a href="https://www.youtube.com/channel/${esc(c.id)}" target="_blank" rel="noopener">${esc(c.title)}</a></h3>
        <small>${esc(c.handle)} · 영상 ${num(c.videoCount)}개 · ${m.tier ? esc(m.tier.label) + ' 구간' : '구독자 비공개'}</small></div>
      <button class="yi-btn ghost" data-act="close" aria-label="닫기">✕</button>
    </header>
    <div class="yi-stats">
      <div><span>구독자</span><b>${c.subs == null ? '비공개' : num(c.subs)}</b></div>
      <div><span>총 조회수</span><b>${num(c.views)}</b></div>
      <div><span>타율</span><b>${pct(m.bat)}</b><small>최근 ${m.sampleSize}개 기준</small></div>
      <div><span>평소 조회수</span><b>${m.sampleSize ? num(m.baseline) : '–'}</b><small>중앙값</small></div>
      <div><span>주간 구독자</span><b>${w ? signed(w.subs) : '–'}</b><small>${w ? (w.estimated ? `${w.span}일치로 추정` : '지난 7일') : `스냅샷 ${nSnap}일째`}</small></div>
      <div><span>주간 조회수</span><b>${w ? signed(w.views) : '–'}</b><small>${w ? (w.estimated ? `${w.span}일치로 추정` : '지난 7일') : '내일부터 계산'}</small></div>
    </div>
    <div class="yi-charts">
      <figure><figcaption>일간 조회수 <span class="yi-muted">최근 30일 · 전날 총조회수와 비교</span></figcaption>${barChart(dv)}</figure>
      <figure><figcaption>구독자 <span class="yi-muted">최근 90일</span></figcaption>${lineChart(ss)}</figure>
    </div>
    <details class="yi-snaptable"><summary>스냅샷 표로 보기 (${nSnap}일)</summary>
      <table class="yi-table"><thead><tr><th>날짜</th><th class="r">구독자</th><th class="r">총 조회수</th><th class="r">일간 조회수</th></tr></thead><tbody>
      ${Object.keys(snaps).sort().reverse().map((k) => { const d = dv.find((x) => x.day === k); return `<tr><td>${k}</td><td class="r">${snaps[k][0]?.toLocaleString() ?? '비공개'}</td><td class="r">${snaps[k][1].toLocaleString()}</td><td class="r">${d ? d.views.toLocaleString() + (d.estimated ? ' (추정)' : '') : '–'}</td></tr>`; }).join('')}
      </tbody></table></details>
    <h4>영상별 평소 대비 배수 <span class="yi-muted">● 타율 표본</span></h4>
    <ul class="yi-vlist">${vids.map((v) => { const x = multiplierOf(v, m.baseline); return `
      <li class="${sampleIds.has(v.id) ? 'in' : ''}">
        <a href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener"><img src="${thumb(v.id)}" alt="" loading="lazy"></a>
        <div class="yi-vl-main"><a href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener">${sampleIds.has(v.id) ? '● ' : ''}${esc(v.title)}</a>
          <small>${num(v.views)}회 · ${ageText(v.publishedAt)}${isShort(v) ? ' · 쇼츠' : ''}${v.live ? ' · 라이브' : ''}</small>
          <div class="yi-mbar"><i style="width:${x == null ? 0 : Math.max(2, (x / maxX) * 100)}%"></i></div></div>
        <span class="yi-mult inline ${multClass(x)}">${mult(x)}</span>
      </li>`; }).join('') || '<li class="yi-muted">영상 정보가 아직 없어요.</li>'}</ul>
    <footer class="yi-dfoot">
      <label>분야 ${S.categories.map((k) => `<label class="yi-check"><input type="checkbox" data-chcat="${esc(k.id)}" ${c.cats?.includes(k.id) ? 'checked' : ''}> ${esc(k.name)}</label>`).join('')}</label>
      <span class="yi-muted">영상 갱신 ${c.videosAt ? ageText(c.videosAt) : '안 함'}</span>
      <button class="yi-btn" data-act="refresh1" ${S.busy ? 'disabled' : ''}>영상 새로고침 (2유닛)</button>
      <button class="yi-btn ghost danger" data-act="remove1">채널 삭제</button>
    </footer>`;
  if (!dlg.open) dlg.showModal();
}

// ---------- 차트 (단일 계열 → 범례 없음, 마우스 올리면 값) ----------
const W = 520, H = 160, P = { l: 44, r: 8, t: 10, b: 22 };
function niceMax(v) { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p) * p; }
function axis(max) {
  return [0, 0.5, 1].map((f) => { const y = P.t + (H - P.t - P.b) * (1 - f); return `<line x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}" class="grid"/><text x="${P.l - 6}" y="${y + 4}" class="tick" text-anchor="end">${num(max * f)}</text>`; }).join('');
}
function emptyChart(msg) { return `<div class="yi-chart-empty">${esc(msg)}</div>`; }

function barChart(data) {
  if (data.length < 1) return emptyChart('스냅샷이 이틀 이상 쌓이면 그려져요.');
  const max = niceMax(Math.max(...data.map((d) => d.views)));
  const iw = (W - P.l - P.r) / data.length, bw = Math.max(2, iw - 2);
  const ih = H - P.t - P.b;
  const bars = data.map((d, i) => {
    const h = (d.views / max) * ih, x = P.l + i * iw + (iw - bw) / 2, y = P.t + ih - h;
    const tip = `${d.day}\n일간 조회수 ${d.views.toLocaleString()}${d.estimated ? ' (빈 날을 나눠 추정)' : ''}`;
    return `<g class="hit" data-tip="${esc(tip)}"><rect x="${P.l + i * iw}" y="${P.t}" width="${iw}" height="${ih}" fill="transparent"/>
      <path d="${roundTop(x, y, bw, h)}" class="bar ${d.estimated ? 'est' : ''}"/></g>`;
  }).join('');
  const lbl = [0, data.length - 1].map((i) => `<text x="${P.l + i * iw + iw / 2}" y="${H - 6}" class="tick" text-anchor="${i ? 'end' : 'start'}">${data[i].day.slice(5)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="yi-chart" role="img" aria-label="일간 조회수 막대 그래프">${axis(max)}${bars}${lbl}</svg>`;
}
function roundTop(x, y, w, h) {
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function lineChart(data) {
  if (data.length < 2) return emptyChart('스냅샷이 이틀 이상 쌓이면 그려져요.');
  const vals = data.map((d) => d.subs);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo = Math.max(0, lo - 1); hi += 1; }
  const pad = (hi - lo) * 0.1; lo = Math.max(0, lo - pad); hi += pad;
  const ih = H - P.t - P.b, iw = W - P.l - P.r;
  const X = (i) => P.l + (i / (data.length - 1)) * iw, Y = (v) => P.t + ih * (1 - (v - lo) / (hi - lo));
  const pts = data.map((d, i) => `${X(i).toFixed(1)},${Y(d.subs).toFixed(1)}`).join(' ');
  const grid = [0, 0.5, 1].map((f) => { const v = lo + (hi - lo) * f, y = Y(v); return `<line x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}" class="grid"/><text x="${P.l - 6}" y="${y + 4}" class="tick" text-anchor="end">${num(v)}</text>`; }).join('');
  const hits = data.map((d, i) => { const x0 = i ? (X(i - 1) + X(i)) / 2 : P.l, x1 = i < data.length - 1 ? (X(i) + X(i + 1)) / 2 : W - P.r;
    return `<g class="hit" data-tip="${esc(`${d.day}\n구독자 ${d.subs.toLocaleString()}`)}"><rect x="${x0}" y="${P.t}" width="${x1 - x0}" height="${ih}" fill="transparent"/><line x1="${X(i)}" x2="${X(i)}" y1="${P.t}" y2="${P.t + ih}" class="cross"/><circle cx="${X(i)}" cy="${Y(d.subs)}" r="4" class="dot"/></g>`; }).join('');
  const lbl = `<text x="${P.l}" y="${H - 6}" class="tick">${data[0].day.slice(5)}</text><text x="${W - P.r}" y="${H - 6}" class="tick" text-anchor="end">${data.at(-1).day.slice(5)}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" class="yi-chart" role="img" aria-label="구독자 추이 선 그래프">${grid}<polyline points="${pts}" class="line"/>${hits}${lbl}</svg>`;
}

// ---------- 작업 실행 + 로그 ----------
async function runTask(title, fn, { quiet = false } = {}) {
  if (S.busy) return;
  S.busy = true; render();
  const logEl = $('log');
  const log = (line) => { if (quiet && !line.startsWith('✗')) return; logEl.hidden = false; logEl.textContent += line + '\n'; logEl.scrollTop = logEl.scrollHeight; };
  if (!quiet) { logEl.hidden = false; logEl.textContent = `▶ ${title}\n`; }
  try { await fn(log); if (!quiet) log('끝.'); }
  catch (e) { log('✗ ' + e.message); }
  finally { S.busy = false; await load(); }
}

// ---------- 이벤트 ----------
function bind() {
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act],[data-view],[data-sens],[data-open],[data-gocat]');
    if (!t) return;
    if (t.dataset.view) { S.view = t.dataset.view; return render(); }
    if (t.dataset.sens) { await update('settings', {}, (s) => { s.sensitivity = +t.dataset.sens; }); return load(); }
    if (t.dataset.open) return openDetail(t.dataset.open);
    if (t.dataset.gocat) { S.view = 'rank'; S.cat = t.dataset.gocat; return render(); }
    const row = t.closest('[data-cat]');
    const cat = row && S.categories.find((k) => k.id === row.dataset.cat);
    switch (t.dataset.act) {
      case 'add': {
        const lines = $('addInput').value.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
        if (!lines.length) return;
        const cats = $('addCat').value ? [$('addCat').value] : [];
        await runTask(`채널 ${lines.length}개 등록`, (log) => sync.addChannels(lines, cats, { log }));
        $('addInput').value = '';
        break;
      }
      case 'snapshot': return runTask('스냅샷 저장', (log) => sync.snapshotAll({ log }));
      case 'settings': return openSettings();
      case 'close': return $('detail').close();
      case 'refresh1': { const id = $('detail').dataset.id; return runTask('영상 새로고침', (log) => sync.refreshVideos([id], { log })); }
      case 'remove1': {
        const id = $('detail').dataset.id;
        if (!confirm(`'${S.channels[id]?.title}' 채널과 쌓인 스냅샷을 지울까요?`)) return;
        $('detail').close(); await sync.removeChannels([id]); return load();
      }
      case 'chart': {
        const pages = +row.querySelector('[data-pages]').value;
        if (!confirm(`'${cat.name}' 인기 차트 영상 ${pages * 50}개에서 채널을 모아요.\n최대 약 ${pages * 102}유닛 (새 채널 1개당 ~2유닛). 진행할까요?`)) return;
        return runTask(`${cat.name} 인기 차트 수집`, (log) => sync.collectFromChart(cat, { pages, log }));
      }
      case 'search': {
        const q = row.querySelector('[data-q]').value.trim();
        if (!q) return row.querySelector('[data-q]').focus();
        if (!confirm(`'${q}' 검색으로 채널 최대 50개를 모아요.\n검색 100유닛 + 새 채널 1개당 ~2유닛 (최대 약 201유닛). 진행할까요?`)) return;
        return runTask(`'${q}' 검색 수집`, (log) => sync.collectFromSearch(cat, q, { log }));
      }
      case 'addcat': {
        const name = $('newCat').value.trim();
        if (!name) return;
        await saveCats([...S.categories, { id: 'c' + Date.now().toString(36), name, ytCat: null }]);
        return;
      }
      case 'delcat':
        if (!confirm(`'${cat.name}' 분야를 지울까요? (채널은 남아요)`)) return;
        return saveCats(S.categories.filter((k) => k !== cat));
      case 'savesettings': return saveSettings();
      case 'closesettings': return $('settings').close();
      case 'daily': $('settings').close(); return runTask('자동 갱신 지금 실행', (log) => sync.dailyJob({ force: true, log }));
    }
  });

  root.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.filter) { S[t.dataset.filter] = t.type === 'checkbox' ? t.checked : t.value; return render(); }
    if (t.dataset.chcat) {
      const id = $('detail').dataset.id;
      const cats = [...$('detail').querySelectorAll('[data-chcat]:checked')].map((x) => x.dataset.chcat);
      return sync.setChannelCats(id, cats).then(load);
    }
    const row = t.closest('[data-cat]');
    if (row && (t.matches('[data-catname]') || t.matches('[data-catyt]'))) {
      const cats = S.categories.map((k) => k.id !== row.dataset.cat ? k : { ...k, name: row.querySelector('[data-catname]').value.trim() || k.name, ytCat: +row.querySelector('[data-catyt]').value || null });
      return saveCats(cats);
    }
  });

  root.addEventListener('submit', (e) => e.preventDefault());
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('tr[data-open]')) openDetail(e.target.dataset.open);
  });

  // 차트 툴팁
  const tip = $('tip');
  root.addEventListener('pointermove', (e) => {
    const g = e.target.closest?.('.hit');
    if (!g) { tip.hidden = true; return; }
    // 모달(dialog)은 최상위 레이어라 툴팁도 그 안에 있어야 보인다
    const host = g.closest('dialog') || root.firstElementChild;
    if (tip.parentElement !== host) host.appendChild(tip);
    tip.textContent = g.dataset.tip; tip.hidden = false;
    tip.style.left = Math.min(window.innerWidth - 220, e.clientX + 12) + 'px'; tip.style.top = e.clientY + 12 + 'px';
  });
  root.addEventListener('pointerleave', () => { tip.hidden = true; });
}

async function saveCats(cats) {
  await set('categories', cats);
  await load();
}

function openSettings() {
  const s = S.settings;
  const dlg = $('settings');
  dlg.innerHTML = `
    <header class="yi-dhead"><h3>인사이트 설정</h3><button class="yi-btn ghost" data-act="closesettings" aria-label="닫기">✕</button></header>
    <form class="yi-form">
      <label>YouTube Data API 키<input class="yi-in" name="apiKey" type="password" value="${esc(s.apiKey)}" autocomplete="off" placeholder="AIza..."></label>
      <label>하루 사용 상한 (유닛)<input class="yi-in" name="dailyBudget" type="number" min="100" max="10000" step="100" value="${s.dailyBudget}"><small>무료 한도 10,000 중 이 탭이 쓸 최대치. 다른 도구와 키를 같이 쓰면 낮추세요.</small></label>
      <label>타율 표본에서 뺄 새 영상 (시간)<input class="yi-in" name="minAgeHours" type="number" min="0" max="720" value="${s.minAgeHours}"></label>
      <label class="yi-check"><input type="checkbox" name="excludeShorts" ${s.excludeShorts ? 'checked' : ''}> 타율 계산에서 쇼츠(3분 이하) 빼기</label>
      <label class="yi-check"><input type="checkbox" name="autoRefreshVideos" ${s.autoRefreshVideos ? 'checked' : ''}> 하루 한 번 영상 조회수도 갱신 (채널당 2유닛)</label>
      <div class="yi-row"><button type="button" class="yi-btn primary" data-act="savesettings">저장</button><button type="button" class="yi-btn" data-act="daily" ${s.apiKey ? '' : 'disabled'}>자동 갱신 지금 실행</button></div>
    </form>`;
  dlg.showModal();
}

async function saveSettings() {
  const f = $('settings').querySelector('form');
  const v = {
    apiKey: f.apiKey.value.trim(),
    dailyBudget: Math.max(100, Math.min(10000, +f.dailyBudget.value || 9000)),
    minAgeHours: Math.max(0, +f.minAgeHours.value || 0),
    excludeShorts: f.excludeShorts.checked,
    autoRefreshVideos: f.autoRefreshVideos.checked,
  };
  await update('settings', {}, (s) => Object.assign(s, v));
  $('settings').close();
  await load();
}

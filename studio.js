// 스튜디오 탭 전환. 탭은 처음 열 때 한 번만 불러온다.
const loaders = {
  insight: async (el) => (await import('./youtube/insight.js')).mount(el),
};
const loaded = new Set();

function showSub(name) {
  document.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-selected', b.dataset.sub === name));
  document.querySelectorAll('[data-subpanel]').forEach((p) => { p.hidden = p.dataset.subpanel !== name; });
  const el = document.querySelector(`[data-subpanel="${name}"]`);
  if (!loaded.has(name) && loaders[name]) { loaded.add(name); loaders[name](el); }
}

function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === name));
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== name; });
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab],[data-sub]');
  if (!t) return;
  if (t.dataset.tab) showTab(t.dataset.tab);
  if (t.dataset.sub) showSub(t.dataset.sub);
});

showTab('youtube');
showSub('insight');

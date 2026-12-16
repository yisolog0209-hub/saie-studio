// 하루 한 번 채널 통계를 저장한다.
// 브라우저가 꺼져 있던 날을 놓치지 않도록 1시간마다 깨어나 "오늘 이미 했는지"만 확인한다.
import { dailyJob } from './lib/sync.js';

const ALARM = 'yi-daily';

function ensureAlarm() {
  chrome.alarms.get(ALARM, (a) => { if (!a) chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 60 }); });
}

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); dailyJob(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) dailyJob(); });

chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('studio.html') }));

// 디버그용: 확장 관리 → 서비스 워커 콘솔에서 yiDaily({ force: true }) 로 바로 실행
self.yiDaily = dailyJob;

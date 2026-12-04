// Smart Alarm 종단 간(E2E) 테스트 — 실제 브라우저(Chromium)에서 UI를 조작하며 검증합니다.
// 준비: node server.js 실행 후   →   node tests/e2e.js
// Playwright의 가짜 시계(clock API)로 시간을 빠르게 감아 알람·타이머를 확인합니다.
'use strict';
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:8080/';
const SHOTS = process.env.SHOTS || null;
const KST = s => new Date(s + '+09:00');

let pass = 0, fail = 0;
const errors = [];
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log('  ✅ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  ' + extra : '')); }
}

// 설치 권유 팝업이 다른 테스트의 클릭을 가리지 않도록 '설치된 앱으로 실행 중' 상태를 흉내 냅니다.
const ASSUME_INSTALLED = () => {
  const mm = window.matchMedia.bind(window);
  window.matchMedia = q => (/display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : mm(q));
};
async function fresh(browser, time, opts = {}) {
  const promo = opts.promo; delete opts.promo;
  const ctx = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/New_York', locale: 'ko-KR' }, opts));
  if (!promo) await ctx.addInitScript(ASSUME_INSTALLED);
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
  if (time) await page.clock.install({ time });
  await page.goto(BASE);
  await page.waitForFunction(() => window.SmartAlarm);
  await page.mouse.click(5, 5); // 사용자 상호작용 → 오디오 활성화
  return { ctx, page };
}
const S = (page, fn, arg) => page.evaluate(fn, arg);
async function addAlarm(page, { h, m, name, repeat = 'once', mission, diff, snoozeMax }) {
  await page.click('#btnAddAlarm');
  await page.selectOption('#edHour', String(h));
  await page.selectOption('#edMinute', String(m));
  if (name) await page.fill('#edName', name);
  await page.check(`input[name="repeat"][value="${repeat}"]`, { force: true });
  await page.evaluate(() => document.querySelectorAll('details.ed-section').forEach(d => { d.open = true; }));
  if (mission) {
    await page.selectOption('#edMission', mission);
    if (diff) await page.selectOption('#edMissionDiff', diff);
  }
  if (snoozeMax) { await page.fill('#edSnoozeMax', String(snoozeMax)); }
  await page.click('#edSave');
  await page.waitForSelector('#editorModal', { state: 'hidden' });
}
const ringVisible = page => page.isVisible('#ringOverlay');

async function solveMath(page) {
  for (let i = 0; i < 6; i++) {
    if (!(await ringVisible(page))) return;
    const q = (await page.textContent('.m-problem')).replace('= ?', '').replace(/×/g, '*').replace(/−/g, '-');
    // eslint-disable-next-line no-eval
    const ans = Function('return ' + q)();
    await page.fill('.m-answer input', String(ans));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);
  }
}

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

  console.log('\n[1·3] 알람 시각 계산 · 반복 알람');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T06:58:00')); // 월요일
    await addAlarm(page, { h: 7, m: 0, name: '평일 기상', repeat: 'weekdays' });
    const next = await S(page, () => Object.values(SmartAlarm.state.next)[0]);
    ok(next === KST('2026-12-07T07:00:00').getTime(), '평일 07:00 → 오늘 07:00 KST로 계산 (브라우저 시간대 New York과 무관)', new Date(next).toISOString());
    await page.clock.pauseAt(KST('2026-12-07T06:59:58'));
    await page.clock.runFor(1500);
    ok(!(await ringVisible(page)), '06:59:59.5 — 아직 울리지 않음');
    await page.clock.runFor(1500);
    ok(await ringVisible(page), '07:00:01 — 알람 울림');
    const lag = await S(page, () => SmartAlarm.Ring.current.ringStartedAt - SmartAlarm.Ring.current.scheduledAt);
    ok(lag >= 0 && lag <= 1000, '예정 시각 대비 지연 1초 이내', lag + 'ms');
    await page.clock.resume();
    await page.waitForTimeout(500);
    const mode = await S(page, () => SmartAlarm.Ring.audio && SmartAlarm.Ring.audio.mode);
    ok(mode === 'webaudio', '오디오 재생 중 (Web Audio)', String(mode));
    if (SHOTS) await page.screenshot({ path: SHOTS + '/ringing.png' });

    console.log('\n[4] 중지 버튼 → 즉시 소리 종료');
    await page.click('#ringDismiss');
    const after = await S(page, () => ({ audio: SmartAlarm.Ring.audio, cur: SmartAlarm.Ring.current }));
    ok(!(await ringVisible(page)) && after.audio === null && after.cur === null, '알람 창 닫힘 + 오디오 핸들 해제');
    const next2 = await S(page, () => Object.values(SmartAlarm.state.next)[0]);
    ok(next2 === KST('2026-12-08T07:00:00').getTime(), '다음 울림이 화요일 07:00으로 이동');
    // 금요일 → 다음 월요일
    const fri = await S(page, ([f]) => SmartAlarm.nextTrigger(SmartAlarm.alarms[0], f), [KST('2026-12-11T07:30:00').getTime()]);
    ok(fri === KST('2026-12-14T07:00:00').getTime(), '평일 알람: 금요일 이후 → 다음 주 월요일');
    const wk = await S(page, ([f]) => SmartAlarm.nextTrigger({ ...SmartAlarm.alarms[0], repeat: { type: 'weekends', days: [] } }, f), [KST('2026-12-07T08:00:00').getTime()]);
    ok(wk === KST('2026-12-12T07:00:00').getTime(), '주말 알람: 월요일 → 토요일');
    const cus = await S(page, ([f]) => SmartAlarm.nextTrigger({ ...SmartAlarm.alarms[0], repeat: { type: 'custom', days: [3, 5] } }, f), [KST('2026-12-07T08:00:00').getTime()]);
    ok(cus === KST('2026-12-09T07:00:00').getTime(), '요일 선택(수·금): 월요일 → 수요일');
    await ctx.close();
  }

  console.log('\n[2] 여러 알람 동시 작동 (대기열)');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T21:59:50'));
    await addAlarm(page, { h: 22, m: 0, name: '알람A' });
    await addAlarm(page, { h: 22, m: 0, name: '알람B' });
    await addAlarm(page, { h: 22, m: 1, name: '알람C' });
    await page.clock.fastForward(11000);
    await page.waitForTimeout(300);
    const q = await S(page, () => ({ cur: SmartAlarm.Ring.current && SmartAlarm.Ring.current.name, q: SmartAlarm.Ring.queue.length }));
    ok(q.cur === '알람A' && q.q === 1, '같은 시각 2개: 하나 울리고 하나 대기', JSON.stringify(q));
    ok((await page.textContent('#ringSub')).includes('대기 중인 알람 1개'), '대기 개수 표시');
    await page.click('#ringDismiss');
    ok((await page.textContent('#ringName')) === '알람B', '첫 알람 끄면 두 번째 알람 울림');
    await page.click('#ringDismiss');
    ok(!(await ringVisible(page)), '모두 끄면 창 닫힘');
    await page.clock.fastForward(60000);
    await page.waitForTimeout(300);
    ok((await page.textContent('#ringName')) === '알람C', '1분 뒤 세 번째 알람 정상 울림');
    await page.click('#ringDismiss');
    const onceOff = await S(page, () => SmartAlarm.alarms.every(a => !a.enabled));
    ok(onceOff, '"한 번" 알람은 울린 뒤 자동 비활성화');
    await ctx.close();
  }

  console.log('\n[5] 스누즈');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T06:59:58'));
    await addAlarm(page, { h: 7, m: 0, name: '스누즈 테스트', snoozeMax: 2 });
    await page.clock.fastForward(3000); await page.waitForTimeout(300);
    ok(await ringVisible(page), '알람 울림');
    ok((await page.textContent('#ringSnooze')).includes('5분 스누즈 (2회 남음)'), '스누즈 버튼 표시 (5분, 2회 남음)');
    await page.click('#ringSnooze');
    ok(!(await ringVisible(page)), '스누즈 → 소리·창 종료');
    const snz = await S(page, () => SmartAlarm.state.snoozes[0]);
    const now = await S(page, () => Date.now());
    ok(snz && Math.abs(snz.at - now - 5 * 60000) < 1500, '5분 뒤 재울림 예약됨');
    await page.clock.fastForward('04:55'); await page.waitForTimeout(200);
    ok(!(await ringVisible(page)), '4분 55초 뒤 — 아직 조용함');
    await page.clock.fastForward(6000); await page.waitForTimeout(300);
    ok(await ringVisible(page), '5분 뒤 다시 울림');
    ok((await page.textContent('#ringKind')).includes('스누즈 1회째'), '스누즈 횟수 표시');
    await page.click('#ringSnooze');
    await page.clock.fastForward('05:01'); await page.waitForTimeout(300);
    ok(await page.isHidden('#ringSnooze'), '최대 횟수(2회) 도달 → 스누즈 버튼 숨김');
    await page.click('#ringDismiss');
    await page.click('.tab[data-view="history"]'); await page.waitForTimeout(400);
    const row = await page.textContent('#historyTable tbody tr');
    ok(row.includes('2회') && row.includes('정상 종료'), '기록에 스누즈 2회 저장', row.replace(/\s+/g, ' ').trim());
    await ctx.close();
  }

  console.log('\n[6] 미션형 알람');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T06:59:58'));
    await addAlarm(page, { h: 7, m: 0, name: '수학', mission: 'math', diff: 'hard' });
    await page.clock.fastForward(3000); await page.waitForTimeout(300);
    ok((await page.textContent('#ringDismiss')) === '미션 풀고 끄기', '미션 알람은 바로 꺼지지 않음');
    await page.keyboard.press('Escape');
    ok(await ringVisible(page), 'Esc로도 미션 알람은 꺼지지 않음');
    await page.click('#ringDismiss');
    ok(await page.isVisible('#missionPanel'), '미션 화면 표시');
    await page.fill('.m-answer input', '1');
    await page.keyboard.press('Enter');
    ok(await ringVisible(page) && (await page.textContent('.m-feedback')).includes('틀렸'), '오답 → 알람 유지');
    await solveMath(page);
    ok(!(await ringVisible(page)), '수학 3문제(어려움) 정답 → 알람 종료');
    if (SHOTS) { /* 미션 화면 캡처는 아래 tap 미션에서 */ }

    // 버튼 여러 번 누르기
    await addAlarm(page, { h: 7, m: 2, name: '탭', mission: 'tap', diff: 'easy' });
    await page.clock.fastForward('02:00'); await page.waitForTimeout(300);
    await page.click('#ringDismiss');
    for (let i = 0; i < 20; i++) await page.click('.m-tap');
    ok(!(await ringVisible(page)), '버튼 20번 누르기 → 알람 종료');

    // 순서대로 누르기 (불 켜지는 순서를 관찰해 그대로 입력)
    await addAlarm(page, { h: 7, m: 4, name: '순서', mission: 'sequence', diff: 'easy' });
    await page.clock.fastForward('02:00'); await page.waitForTimeout(300);
    await page.click('#ringDismiss');
    await S(page, () => {
      window.__seq = [];
      new MutationObserver(ms => ms.forEach(m => { if (m.target.classList.contains('lit')) window.__seq.push(Number(m.target.dataset.i)); }))
        .observe(document.querySelector('.m-grid'), { attributes: true, subtree: true, attributeFilter: ['class'] });
    });
    if (SHOTS) { await page.waitForTimeout(900); await page.screenshot({ path: SHOTS + '/mission.png' }); }
    await page.waitForFunction(() => window.__seq.length >= 4 && !document.querySelector('.m-cell').disabled, null, { timeout: 15000 });
    const seq = await S(page, () => window.__seq.slice(0, 4));
    for (const i of seq) { await page.click(`.m-cell[data-i="${i}"]`); }
    await page.waitForTimeout(500);
    ok(!(await ringVisible(page)), '표시된 순서대로 4개 누르기 → 알람 종료', JSON.stringify(seq));

    // 길게 누르기 (쉬움 5초)
    await addAlarm(page, { h: 7, m: 6, name: '홀드', mission: 'hold', diff: 'easy' });
    await page.clock.fastForward('02:00'); await page.waitForTimeout(300);
    await page.click('#ringDismiss');
    const box = await page.locator('.m-hold').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(5600);
    await page.mouse.up();
    await page.waitForTimeout(200);
    ok(!(await ringVisible(page)), '5초간 누르고 있기 → 알람 종료');

    // 비상 강제 중지
    await addAlarm(page, { h: 7, m: 8, name: '강제', mission: 'math', diff: 'normal' });
    await page.clock.fastForward('02:00'); await page.waitForTimeout(300);
    const fb = await page.locator('#ringForce').boundingBox();
    await page.mouse.move(fb.x + 20, fb.y + 10);
    await page.mouse.down(); await page.waitForTimeout(1200); await page.mouse.up();
    ok(await ringVisible(page), '강제 중지를 1.2초만 누르면 취소됨');
    await page.mouse.down(); await page.waitForTimeout(3300); await page.mouse.up();
    ok(!(await ringVisible(page)), '3초 길게 누르면 강제 중지');
    await page.click('.tab[data-view="history"]'); await page.waitForTimeout(400);
    const txt = await page.textContent('#historyTable tbody');
    ok(txt.includes('강제 중지') && txt.includes('✅'), '기록: 미션 완료(✅)·강제 중지 구분 저장');
    await ctx.close();
  }

  console.log('\n[7·8] 파워냅 정확도 · 일시정지/재개');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T14:00:00'));
    await page.click('.tab[data-view="nap"]');
    await page.click('[data-nap-preset="5"]');
    await page.selectOption('#napPrep', '1');
    ok((await page.textContent('#napSummary')).includes('전체 6분'), '휴식 5분 + 준비 1분 = 전체 6분');
    await page.click('#napStart');
    await page.clock.fastForward(30000); await page.waitForTimeout(300);
    ok((await page.textContent('#napPhase')) === '잠들 준비 중', '준비 시간 단계 표시');
    await page.clock.fastForward(60000); await page.waitForTimeout(300);
    ok((await page.textContent('#napTime')) === '04:30', '90초 경과 → 남은 4:30', await page.textContent('#napTime'));
    await page.keyboard.press('Space'); // 일시정지
    ok(await S(page, () => SmartAlarm.Nap.st.status) === 'paused', 'Space → 일시정지');
    await page.clock.fastForward('10:00'); await page.waitForTimeout(300);
    ok((await page.textContent('#napTime')) === '04:30', '일시정지 10분 동안 시간 그대로 (04:30)');
    await page.keyboard.press('Space'); // 재개
    await page.clock.fastForward('04:20'); await page.waitForTimeout(300);
    ok((await page.textContent('#napTime')) === '00:10', '재개 후 4분 20초 → 남은 0:10', await page.textContent('#napTime'));
    ok(await page.evaluate(() => document.getElementById('napRing').classList.contains('final')), '종료 직전 시각 효과(final)');
    if (SHOTS) await page.screenshot({ path: SHOTS + '/nap-ending.png' });
    await page.clock.fastForward(11000); await page.waitForTimeout(400);
    ok(await ringVisible(page) && (await page.textContent('#ringKind')).includes('파워냅'), '정확히 종료 시 파워냅 알람 울림');
    const mode = await S(page, () => SmartAlarm.Ring.audio && SmartAlarm.Ring.audio.mode);
    ok(mode === 'webaudio', '파워냅 전용 소리 재생', String(mode));
    await page.click('#ringDismiss');
    ok((await page.textContent('#napPhase')) === '완료', '알람 끄면 완료 상태');
    // 원터치 파워냅
    await page.click('.tab[data-view="alarms"]');
    await page.click('[data-quick-nap="15"]');
    ok(await S(page, () => SmartAlarm.Nap.st.status === 'running' && SmartAlarm.Nap.st.restMs === 15 * 60000), '메인 화면 원터치 15분 파워냅 시작');
    // 사용자 지정 30분 제한
    await page.click('#napStop');
    await page.fill('#napMin', '45'); await page.press('#napMin', 'Tab');
    ok(await S(page, () => SmartAlarm.Nap.st.restMs) === 30 * 60000, '사용자 지정 45분 입력 → 최대 30분으로 제한');
    await page.click('.tab[data-view="history"]'); await page.waitForTimeout(400);
    const stats = await page.textContent('#statGrid');
    ok(/파워냅 사용\s*2회/.test(stats), '통계: 파워냅 사용 2회(완료 1 + 중간 종료 1)', stats.replace(/\s+/g, ' '));
    if (SHOTS) await page.screenshot({ path: SHOTS + '/history.png', fullPage: true });
    await ctx.close();
  }

  console.log('\n[9] 새로고침 후 설정·알람·타이머 복원');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T10:00:00'));
    await addAlarm(page, { h: 9, m: 30, name: '복원 테스트', repeat: 'daily' });
    await page.click('#btnTheme');
    await page.click('#btnFormat');
    await page.click('.tab[data-view="nap"]');
    await page.click('[data-nap-preset="10"]');
    await page.click('#napStart');
    await page.clock.fastForward(60000);
    await page.reload();
    await page.waitForFunction(() => window.SmartAlarm);
    await page.waitForTimeout(300);
    const st = await S(page, () => ({ theme: document.documentElement.dataset.theme, h12: SmartAlarm.settings.hour12, n: SmartAlarm.alarms.length, name: SmartAlarm.alarms[0].name, nap: SmartAlarm.Nap.st.status }));
    ok(st.theme === 'light' && st.h12 === true, '테마(라이트)·12시간제 복원');
    ok(st.n === 1 && st.name === '복원 테스트', '알람 목록 복원');
    ok((await page.textContent('.ac-time')).includes('오전') , '12시간제로 "오전 9:30" 표시');
    ok(st.nap === 'running' && (await page.textContent('#napTime')) === '09:00', '진행 중이던 파워냅 남은 시간 복원 (09:00)', await page.textContent('#napTime'));
    if (SHOTS) { await page.click('.tab[data-view="alarms"]'); await page.screenshot({ path: SHOTS + '/light.png' }); }
    await ctx.close();
  }

  console.log('\n[10] 사용자 음원 업로드 (IndexedDB)');
  {
    const { ctx, page } = await fresh(browser);
    await page.click('.tab[data-view="settings"]');
    // 0.5초 440Hz WAV 생성
    const sr = 8000, n = 4000, buf = Buffer.alloc(44 + n * 2);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / sr) * 12000), 44 + i * 2);
    await page.fill('#soundUploadName', '내 기상곡');
    await page.setInputFiles('#soundUpload', { name: 'wake.wav', mimeType: 'audio/wav', buffer: buf });
    await page.waitForSelector('#customSoundList [data-sid]');
    ok((await page.textContent('#customSoundList')).includes('내 기상곡'), '업로드 → 목록에 표시');
    await page.setInputFiles('#soundUpload', { name: 'bad.wav', mimeType: 'audio/wav', buffer: Buffer.from('not audio') });
    await page.waitForTimeout(500);
    ok((await page.locator('#customSoundList [data-sid]').count()) === 1, '손상된 파일은 거부');
    await page.reload(); await page.waitForFunction(() => window.SmartAlarm);
    await page.click('.tab[data-view="settings"]'); await page.waitForTimeout(400);
    ok((await page.textContent('#customSoundList')).includes('내 기상곡'), '새로고침 후에도 음원 유지');
    const opt = await page.locator('#setDefaultSound option', { hasText: '내 기상곡' }).count();
    ok(opt === 1, '알람 소리 선택 목록에 표시');
    await page.mouse.click(5, 5);
    await page.click('#customSoundList [data-sact="preview"]');
    await page.waitForTimeout(400);
    const pv = await S(page, () => SmartAlarm.AudioEngine.preview && SmartAlarm.AudioEngine.preview.handle && SmartAlarm.AudioEngine.preview.handle.mode);
    ok(pv === 'webaudio', '업로드 음원 미리 듣기 재생', String(pv));
    await page.click('#customSoundList [data-sact="preview"]');
    ok(await S(page, () => SmartAlarm.AudioEngine.preview === null), '다시 누르면 미리 듣기 즉시 정지');
    await ctx.close();
  }

  console.log('\n[11] 화면 꺼짐 방지 (Wake Lock)');
  {
    const { ctx, page } = await fresh(browser);
    const supported = await S(page, () => 'wakeLock' in navigator);
    await page.click('.tab[data-view="nap"]');
    await page.click('[data-nap-preset="5"]');
    await page.click('#napStart');
    await page.waitForTimeout(500);
    const wl = await S(page, () => ({ reasons: [...SmartAlarm.WakeLock.reasons], active: !!SmartAlarm.WakeLock.sentinel, err: SmartAlarm.WakeLock.error }));
    ok(wl.reasons.includes('nap'), '파워냅 시작 → 화면 유지 요청', JSON.stringify(wl) + ' supported=' + supported);
    await page.click('#napStop'); await page.waitForTimeout(300);
    const wl2 = await S(page, () => ({ reasons: [...SmartAlarm.WakeLock.reasons], active: !!SmartAlarm.WakeLock.sentinel }));
    ok(!wl2.reasons.includes('nap') && !wl2.active, '타이머 종료 → 화면 유지 해제');
    await page.click('.tab[data-view="settings"]');
    ok((await page.textContent('#wakeStatus')).length > 3, '상태 안내 표시: ' + (await page.textContent('#wakeStatus')));
    // 미지원 브라우저 시뮬레이션
    const ctx2 = await browser.newContext();
    await ctx2.addInitScript(ASSUME_INSTALLED);
    const p2 = await ctx2.newPage();
    await p2.addInitScript(() => { delete Navigator.prototype.wakeLock; });
    p2.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
    await p2.goto(BASE); await p2.waitForFunction(() => window.SmartAlarm);
    await p2.click('#btnSleep'); await p2.waitForTimeout(300);
    ok((await p2.textContent('#toasts')).includes('지원하지 않습니다'), '미지원 브라우저 → 대체 안내 표시');
    await ctx2.close();
    await ctx.close();
  }

  console.log('\n[12] 알림 권한 거부/허용');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T06:59:58'));
    ok(await S(page, () => Notification.permission) !== 'granted', '권한 미허용 상태: ' + await S(page, () => Notification.permission));
    await addAlarm(page, { h: 7, m: 0, name: '권한 없음' });
    await page.clock.fastForward(3000); await page.waitForTimeout(300);
    ok(await ringVisible(page), '알림 권한 없이도 알람 정상 작동');
    await page.click('#ringDismiss');
    await ctx.close();
    // 헤드리스 Chromium은 알림 권한이 항상 'denied'로 보고되므로, 권한을 'granted'로 흉내 내고 표시 호출을 기록합니다.
    const g = await browser.newContext({ timezoneId: 'America/New_York' });
    await g.addInitScript(ASSUME_INSTALLED);
    await g.addInitScript(() => {
      window.__notes = [];
      Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
      ServiceWorkerRegistration.prototype.showNotification = function (title, o) { window.__notes.push({ title, tag: o && o.tag, actions: (o && o.actions || []).map(a => a.action) }); return Promise.resolve(); };
      Document.prototype.hasFocus = () => false; // 다른 창을 보고 있는 상황
    });
    const gp = await g.newPage();
    gp.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
    await gp.clock.install({ time: KST('2026-12-07T06:59:58') });
    await gp.goto(BASE); await gp.waitForFunction(() => window.SmartAlarm);
    await gp.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return r && r.active; }, null, { timeout: 10000 });
    await gp.click('.tab[data-view="settings"]');
    ok((await gp.textContent('#notifStatus')).includes('허용됨'), '권한 허용 시 상태 표시');
    await gp.click('#btnNotifTest'); await gp.waitForTimeout(300);
    ok((await gp.textContent('#toasts')).includes('테스트 알림을 보냈습니다'), '테스트 알림 표시 성공');
    await gp.click('.tab[data-view="alarms"]');
    await addAlarm(gp, { h: 7, m: 0, name: '알림 테스트' });
    const due = await gp.evaluate(() => Object.values(SmartAlarm.state.next)[0]);
    await gp.clock.setSystemTime(new Date(due + 300));
    await gp.evaluate(() => SmartAlarm.tick()); await gp.waitForTimeout(400);
    const notes = await gp.evaluate(() => window.__notes);
    const rn = notes.find(n => n.title.includes('알림 테스트'));
    ok(rn && rn.actions.includes('snooze'), '창에 포커스가 없을 때 알람 알림 + 스누즈 버튼', JSON.stringify(rn));
    const g_ = { ctx: g };
    await g_.ctx.close();
  }

  console.log('\n[13] 백그라운드/절전 복귀 후 시간 오차');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T06:50:00'));
    await addAlarm(page, { h: 7, m: 0, name: '절전 복귀', repeat: 'daily' });
    await addAlarm(page, { h: 6, m: 55, name: '오래 지남', repeat: 'daily' });
    // 타이머가 전혀 돌지 않은 채(절전) 시간이 흐른 상황: setSystemTime은 타이머를 실행하지 않고 시계만 옮깁니다.
    await page.clock.setSystemTime(KST('2026-12-07T07:12:00'));
    await page.evaluate(() => SmartAlarm.tick());
    await page.waitForTimeout(300);
    ok(await ringVisible(page) && (await page.textContent('#ringName')) === '절전 복귀', '12분 늦게 깨어남 → 즉시 울림 (유예 15분 이내)');
    const hist = await S(page, async () => { const r = indexedDB.open('smart-alarm'); return await new Promise(res => { r.onsuccess = () => { const q = r.result.transaction('history').objectStore('history').getAll(); q.onsuccess = () => res(q.result); }; }); });
    ok(hist.some(h => h.name === '오래 지남' && h.result === 'missed'), '17분 지난 알람 → "놓친 알람"으로 기록');
    await page.click('#ringDismiss');
    const nx = await S(page, () => SmartAlarm.state.next);
    ok(Object.values(nx).every(t => t > Date.now()), '복귀 후 다음 울림 시각이 모두 미래로 재계산');
    // 파워냅 + 탭 숨김 상태에서 시계 점프
    await page.click('.tab[data-view="nap"]');
    await page.click('[data-nap-preset="10"]');
    await page.click('#napStart');
    const started = await S(page, () => SmartAlarm.Nap.st.startedAt);
    await page.clock.setSystemTime(new Date(started + 3 * 60000)); // 타이머 실행 없이 3분 경과
    await page.evaluate(() => SmartAlarm.tick());
    ok((await page.textContent('#napTime')) === '07:00', '타이머가 멈춰 있던 3분도 정확히 반영 (10:00 → 07:00): ' + await page.textContent('#napTime'));
    await ctx.close();
  }

  console.log('\n[기타] 취침 모드 · 단축키 · 내보내기/가져오기 · 모바일');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T23:10:00'));
    await addAlarm(page, { h: 7, m: 0, name: '내일 기상', repeat: 'daily' });
    await page.keyboard.press('b');
    ok(await page.isVisible('#sleepMode'), 'B 키 → 취침 모드');
    ok((await page.textContent('#sleepNext')).includes('내일 기상') && (await page.textContent('#sleepRemain')).includes('7시간 50분'), '취침 모드: 다음 알람·남은 시간 표시', await page.textContent('#sleepRemain'));
    if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: SHOTS + '/sleep.png' }); }
    await page.keyboard.press('Escape');
    ok(await page.isHidden('#sleepMode'), 'Esc → 취침 모드 해제');
    await page.keyboard.press('n');
    ok(await page.isVisible('#editorModal'), 'N → 새 알람');
    await page.focus('#edName');
    await page.keyboard.type(' n2 ');
    ok((await page.inputValue('#edName')) === ' n2 ', '입력창에서는 단축키가 동작하지 않음');
    await page.keyboard.press('Escape');
    ok(await page.isHidden('#editorModal'), 'Esc → 편집 창 닫기');
    await page.keyboard.press('2');
    ok(await S(page, () => document.body.dataset.view) === 'nap', '2 → 파워냅 화면');
    const [dl] = await Promise.all([page.waitForEvent('download'), (async () => { await page.click('.tab[data-view="settings"]'); await page.click('#btnExport'); })()]);
    const json = JSON.parse(require('fs').readFileSync(await dl.path(), 'utf8'));
    ok(json.app === 'smart-alarm' && json.alarms.length === 1, '알람 설정 내보내기 (JSON)');
    json.alarms.push({ ...json.alarms[0], id: 'x2', name: '가져온 알람', hour: 8 });
    await page.setInputFiles('#importFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.click('#confirmOk');
    await page.waitForTimeout(300);
    ok(await S(page, () => SmartAlarm.alarms.length) === 2, '가져오기 → 알람 2개');
    await ctx.close();

    const m = await fresh(browser, KST('2026-12-07T06:30:00'), { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await addAlarm(m.page, { h: 7, m: 0, name: '모바일', repeat: 'weekdays' });
    const navBottom = await m.page.evaluate(() => getComputedStyle(document.querySelector('.tabs')).position);
    ok(navBottom === 'fixed', '모바일: 하단 탭 바');
    if (SHOTS) {
      await m.page.screenshot({ path: SHOTS + '/mobile-home.png' });
      await m.page.click('.tab[data-view="nap"]'); await m.page.waitForTimeout(300);
      await m.page.screenshot({ path: SHOTS + '/mobile-nap.png' });
    }
    const overflow = await m.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflow, '모바일: 가로 스크롤 넘침 없음');
    await m.ctx.close();
  }

  console.log('\n[설치 권유 팝업]');
  {
    const { ctx, page } = await fresh(browser, KST('2026-12-07T06:59:50'), { promo: true });
    await page.waitForSelector('#installPromo', { state: 'visible', timeout: 5000 });
    ok(true, '앱을 열면 설치 권유 팝업 표시');
    ok((await page.textContent('#promoSub')).includes('바탕화면'), '열 때 문구: ' + await page.textContent('#promoSub'));
    ok(await page.isVisible('#promoManual') && (await page.locator('#promoSteps li').count()) >= 2, '설치 버튼 이벤트가 없을 때 → 브라우저별 설치 방법 안내');
    if (SHOTS) await page.screenshot({ path: SHOTS + '/promo.png' });
    await page.keyboard.press('Space');
    ok(await S(page, () => SmartAlarm.Nap.st.status) === 'idle', '팝업이 떠 있을 때 Space 단축키가 뒤 화면을 건드리지 않음');
    if (await page.isHidden('#installPromo')) await S(page, () => SmartAlarm.InstallPromo.show('open')); // Space가 포커스된 '나중에' 버튼을 눌렀다면 다시 띄움
    await page.click('#installPromo .promo-later');
    ok(await page.isHidden('#installPromo'), '"나중에" → 닫힘');
    // 알람이 끝나면 다시 표시
    await addAlarm(page, { h: 7, m: 0, name: '팝업 테스트', snoozeMax: 2 });
    const due = await S(page, () => Object.values(SmartAlarm.state.next)[0]);
    await page.clock.setSystemTime(new Date(due + 300)); await S(page, () => SmartAlarm.tick()); await page.waitForTimeout(300);
    ok(await ringVisible(page) && await page.isHidden('#installPromo'), '알람이 울리는 동안에는 팝업이 뜨지 않음');
    await page.click('#ringSnooze'); await page.waitForTimeout(1300);
    ok(await page.isHidden('#installPromo'), '스누즈 후에는 팝업 없음 (아직 알람이 끝나지 않음)');
    await page.clock.fastForward('05:01'); await page.waitForTimeout(300);
    await page.click('#ringDismiss'); await page.waitForTimeout(300);
    ok(await page.isVisible('#installPromo') && (await page.textContent('#promoSub')).includes('좋은 아침'), '알람을 끄면 설치 권유 팝업 표시');
    await page.keyboard.press('Escape');
    ok(await page.isHidden('#installPromo'), 'Esc → 닫힘');
    // 크롬의 설치 이벤트(beforeinstallprompt)를 흉내 내어 '지금 설치하기' 동작 확인
    await S(page, () => {
      const ev = new Event('beforeinstallprompt', { cancelable: true });
      ev.prompt = () => { window.__prompted = true; return Promise.resolve(); };
      ev.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(ev);
      SmartAlarm.InstallPromo.request('open');
    });
    await page.waitForSelector('#promoInstall', { state: 'visible' });
    ok(await page.isHidden('#promoManual'), '설치 가능한 브라우저 → "지금 설치하기" 버튼 표시');
    await page.click('#promoInstall'); await page.waitForTimeout(300);
    ok(await S(page, () => window.__prompted === true), '버튼 → 브라우저 설치 창 호출');
    ok(await page.isHidden('#installPromo'), '설치 수락 → 팝업 닫힘');
    await page.reload(); await page.waitForFunction(() => window.SmartAlarm); await page.waitForTimeout(2200);
    ok(await page.isHidden('#installPromo'), '설치한 기기에서는 다음에 열어도 팝업 없음');
    await ctx.close();
    // 설치된 앱(standalone)으로 실행 중이면 표시하지 않음
    const st = await fresh(browser, null, {});
    await st.page.waitForTimeout(2200);
    ok(await st.page.isHidden('#installPromo'), '설치된 앱으로 실행 중이면 팝업 없음');
    await st.ctx.close();
    // 모바일: 아래에서 올라오는 시트
    const mb = await fresh(browser, null, { promo: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' });
    await mb.page.waitForSelector('#installPromo', { state: 'visible', timeout: 5000 });
    ok((await mb.page.textContent('#promoSteps')).includes('전송, 저장, 공유'), '크롬북 → 크롬북용 설치 방법 안내');
    if (SHOTS) { await mb.page.waitForTimeout(600); await mb.page.screenshot({ path: SHOTS + '/promo-mobile.png' }); }
    await mb.ctx.close();
  }

  console.log('\n[PWA] Service Worker · 오프라인');
  {
    const ctx = await browser.newContext();
    await ctx.addInitScript(ASSUME_INSTALLED);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
    await page.goto(BASE);
    await page.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return r && r.active; }, null, { timeout: 10000 });
    ok(true, 'Service Worker 활성화');
    const manifest = await (await page.request.get(BASE + 'manifest.json')).json();
    ok(manifest.icons.some(i => i.sizes === '512x512') && manifest.display === 'standalone', 'manifest: 512px 아이콘·standalone');
    await page.reload(); // SW가 페이지를 제어하도록
    await ctx.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => window.SmartAlarm, null, { timeout: 5000 });
    ok(await page.isVisible('#clockMain'), '오프라인에서도 기본 화면 표시');
    const snd = await page.evaluate(async () => (await fetch('sounds/bell.wav')).ok);
    ok(snd, '오프라인에서 알람 음원 사용 가능');
    await ctx.close();
  }

  console.log('\n[14] 콘솔 오류');
  ok(errors.length === 0, '치명적 콘솔 오류 없음', errors.length ? JSON.stringify(errors.slice(0, 5)) : '');

  await browser.close();
  console.log(`\n결과: ${pass}개 통과 / ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

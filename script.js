/* =========================================================
   Smart Alarm — 개인용 알람 및 파워냅 관리
   ---------------------------------------------------------
   핵심 원칙: 모든 시간 계산은 setInterval의 "실행 횟수"가 아니라
   Date.now()와 실제 목표 시각(epoch ms)의 비교로 이루어집니다.
   그래서 탭이 백그라운드로 가거나 타이머가 지연되어도
   다음 검사 순간에 정확한 남은 시간을 다시 계산합니다.
   ========================================================= */
'use strict';
(function () {

  /* ---------------------------------------------------------
     0. 상수
     --------------------------------------------------------- */
  const APP_VERSION = '1.1.0';
  const GRACE_MS = 15 * 60 * 1000;          // 이 시간 안에 늦은 알람은 바로 울림, 이후는 '놓친 알람'
  const NAP_MAX_MS = 30 * 60 * 1000;
  const NAP_MIN_MS = 10 * 1000;
  const KEYS = {
    alarms: 'smartAlarm.alarms.v1',
    settings: 'smartAlarm.settings.v1',
    state: 'smartAlarm.state.v1',
    nap: 'smartAlarm.nap.v1',
    installed: 'smartAlarm.installed.v1',
  };
  const VIEWS = ['alarms', 'nap', 'history', 'settings'];
  const WD_KO = ['일', '월', '화', '수', '목', '금', '토'];
  const WD_EN = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

  const BUILTIN_SOUNDS = [
    { id: 'builtin:classic', name: 'Classic Alarm', file: 'sounds/classic.wav' },
    { id: 'builtin:digital', name: 'Digital Alarm', file: 'sounds/digital.wav' },
    { id: 'builtin:bell', name: 'Bell Alarm', file: 'sounds/bell.wav' },
    { id: 'builtin:emergency', name: 'Emergency Alarm', file: 'sounds/emergency.wav' },
    { id: 'builtin:gentle', name: 'Gentle Alarm', file: 'sounds/gentle.wav' },
    { id: 'builtin:chime', name: 'Soft Chime', file: 'sounds/chime.wav' },
    { id: 'builtin:pulse', name: 'Pulse', file: 'sounds/pulse.wav' },
  ];
  const MISSIONS = {
    none: '미션 없음',
    math: '수학 문제 풀기',
    calc: '간단한 계산 문제',
    tap: '버튼 여러 번 누르기',
    sequence: '순서대로 버튼 누르기',
    hold: '길게 누르고 있기',
  };
  const DIFF_KO = { easy: '쉬움', normal: '보통', hard: '어려움' };
  const GRADUAL_OPTIONS = [10, 20, 30, 45, 60, 90, 120];

  const DEFAULT_SETTINGS = {
    theme: 'dark',
    hour12: false,
    showSeconds: true,
    timezone: 'Asia/Seoul',
    defaultSound: 'builtin:classic',
    napSound: 'builtin:chime',
    napVolume: 80,
    masterVolume: 100,
    maxVolume: 100,
    loop: true,
    gradualEnabled: true,
    gradualDuration: 30,
    snoozeEnabled: true,
    snoozeMinutes: 5,
    snoozeMax: 3,
    maxRingMinutes: 10,
    missionType: 'none',
    missionDifficulty: 'normal',
    keepAwake: false,
    napWakeLock: true,
    sleepWakeLock: true,
    sleepDim: 40,
    napRestMs: 20 * 60 * 1000,
    napPrepMinutes: 0,
    alarmSort: 'time',
    noticeDismissed: false,
  };

  /* ---------------------------------------------------------
     1. 유틸리티
     --------------------------------------------------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const uid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

  function loadJSON(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { toast('브라우저 저장 공간에 기록하지 못했습니다. 저장 공간을 확인하세요.', 'err'); return false; }
  }

  function toast(msg, type = '', ms = 3200) {
    const box = $('#toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = 'toast ' + type;
    t.textContent = msg;
    box.appendChild(t);
    while (box.children.length > 4) box.firstElementChild.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
  }

  const Confirm = {
    resolver: null,
    open(title, msg, okText = '확인', danger = false) {
      return new Promise(resolve => {
        if (this.resolver) this.resolver(false);
        $('#confirmTitle').textContent = title;
        $('#confirmMsg').textContent = msg;
        const ok = $('#confirmOk');
        ok.textContent = okText;
        ok.classList.toggle('btn-primary', !danger);
        ok.classList.toggle('btn-ghost', danger);
        ok.classList.toggle('btn-danger-text', danger);
        this.opener = document.activeElement;
        $('#confirmModal').hidden = false;
        this.resolver = resolve;
        setTimeout(() => ok.focus(), 30);
      });
    },
    close(v) {
      if ($('#confirmModal').contains(document.activeElement)) document.activeElement.blur();
      $('#confirmModal').hidden = true;
      if (this.opener && document.contains(this.opener) && this.opener.offsetParent !== null) this.opener.focus();
      this.opener = null;
      const r = this.resolver; this.resolver = null;
      if (r) r(v);
    },
    get isOpen() { return !$('#confirmModal').hidden; },
  };

  /* ---------------------------------------------------------
     2. 상태 로드 (LocalStorage)
     --------------------------------------------------------- */
  let settings = sanitizeSettings(loadJSON(KEYS.settings, {}));
  function sanitizeSettings(raw) {
    const out = Object.assign({}, DEFAULT_SETTINGS);
    if (raw && typeof raw === 'object') {
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (k in raw && typeof raw[k] === typeof DEFAULT_SETTINGS[k]) out[k] = raw[k];
      }
    }
    if (!isValidZone(out.timezone)) out.timezone = 'Asia/Seoul';
    if (!['dark', 'light'].includes(out.theme)) out.theme = 'dark';
    out.masterVolume = clamp(out.masterVolume, 0, 100);
    out.maxVolume = clamp(out.maxVolume, 10, 100);
    out.napVolume = clamp(out.napVolume, 5, 100);
    out.snoozeMinutes = clamp(Math.round(out.snoozeMinutes), 1, 60);
    out.snoozeMax = clamp(Math.round(out.snoozeMax), 1, 10);
    out.napRestMs = clamp(out.napRestMs, NAP_MIN_MS, NAP_MAX_MS);
    out.napPrepMinutes = clamp(Math.round(out.napPrepMinutes), 0, 15);
    out.sleepDim = clamp(out.sleepDim, 10, 100);
    if (!MISSIONS[out.missionType]) out.missionType = 'none';
    if (!DIFF_KO[out.missionDifficulty]) out.missionDifficulty = 'normal';
    return out;
  }
  function saveSettings() { saveJSON(KEYS.settings, settings); }

  function isValidZone(z) {
    if (z === 'local') return true;
    try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch (e) { return false; }
  }

  function normalizeAlarm(a) {
    a = a || {};
    const repeatType = ['once', 'daily', 'weekdays', 'weekends', 'custom'].includes(a.repeat && a.repeat.type) ? a.repeat.type : 'once';
    const days = Array.isArray(a.repeat && a.repeat.days) ? [...new Set(a.repeat.days.map(Number).filter(n => n >= 0 && n <= 6))].sort() : [];
    return {
      id: typeof a.id === 'string' && a.id ? a.id : uid(),
      name: String(a.name || '').slice(0, 40),
      hour: clamp(parseInt(a.hour, 10) || 0, 0, 23),
      minute: clamp(parseInt(a.minute, 10) || 0, 0, 59),
      enabled: a.enabled !== false,
      repeat: { type: repeatType, days },
      date: /^\d{4}-\d{2}-\d{2}$/.test(a.date || '') ? a.date : null,
      sound: typeof a.sound === 'string' && a.sound ? a.sound : settings.defaultSound,
      volume: clamp(num(a.volume, 80), 5, 100),
      gradual: {
        enabled: a.gradual && typeof a.gradual.enabled === 'boolean' ? a.gradual.enabled : settings.gradualEnabled,
        duration: clamp(num(a.gradual && a.gradual.duration, settings.gradualDuration), 5, 300),
      },
      snooze: {
        enabled: a.snooze && typeof a.snooze.enabled === 'boolean' ? a.snooze.enabled : settings.snoozeEnabled,
        minutes: clamp(Math.round(num(a.snooze && a.snooze.minutes, settings.snoozeMinutes)), 1, 60),
        maxCount: clamp(Math.round(num(a.snooze && a.snooze.maxCount, settings.snoozeMax)), 1, 10),
      },
      mission: {
        type: MISSIONS[a.mission && a.mission.type] ? a.mission.type : 'none',
        difficulty: DIFF_KO[a.mission && a.mission.difficulty] ? a.mission.difficulty : 'normal',
      },
      createdAt: num(a.createdAt, Date.now()),
    };
  }

  let alarms = (() => { const raw = loadJSON(KEYS.alarms, []); return Array.isArray(raw) ? raw.map(normalizeAlarm) : []; })();
  // state.next: { alarmId: 다음 울림 epoch }, state.snoozes: 대기 중인 스누즈, state.ringing: 울리는 중이던 세션
  let state = loadState();
  function loadState() {
    const s = loadJSON(KEYS.state, {}) || {};
    return {
      next: s.next && typeof s.next === 'object' ? s.next : {},
      snoozes: Array.isArray(s.snoozes) ? s.snoozes : [],
      ringing: Array.isArray(s.ringing) ? s.ringing : [],
    };
  }
  function saveAlarms() { saveJSON(KEYS.alarms, alarms); }
  function saveState() { saveJSON(KEYS.state, state); }

  /* ---------------------------------------------------------
     3. 시간대 계산 (기본: Asia/Seoul)
     브라우저가 어느 나라에 있든 설정된 시간대의 '벽시계 시각'을
     정확한 epoch(ms)로 바꿔 줍니다.
     --------------------------------------------------------- */
  const TZ = {
    cache: new Map(),
    zone() { return settings.timezone === 'local' ? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC') : settings.timezone; },
    fmt(zone) {
      let f = this.cache.get(zone);
      if (!f) {
        f = new Intl.DateTimeFormat('en-US', {
          timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
        });
        this.cache.set(zone, f);
      }
      return f;
    },
    parts(ms, zone = this.zone()) {
      const o = {};
      for (const p of this.fmt(zone).formatToParts(new Date(ms))) o[p.type] = p.value;
      return { y: +o.year, mo: +o.month, d: +o.day, h: (+o.hour) % 24, mi: +o.minute, s: +o.second, wd: WD_EN[o.weekday] };
    },
    offset(ms, zone = this.zone()) {
      const p = this.parts(ms, zone);
      return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
    },
    toEpoch(y, mo, d, h, mi, s = 0, zone = this.zone()) {
      const guess = Date.UTC(y, mo - 1, d, h, mi, s);
      let t = guess - this.offset(guess, zone);
      t = guess - this.offset(t, zone); // 서머타임 경계 보정
      return t;
    },
    addDays(y, mo, d, n) {
      const dt = new Date(Date.UTC(y, mo - 1, d + n));
      return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() };
    },
    dateKey(ms) { const p = this.parts(ms); return `${p.y}-${pad(p.mo)}-${pad(p.d)}`; },
    offsetLabel() {
      const off = Math.round(this.offset(Date.now()) / 60000);
      const sign = off >= 0 ? '+' : '−';
      const a = Math.abs(off);
      return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? ':' + pad(a % 60) : ''}`;
    },
  };

  /* ---------------------------------------------------------
     4. 표시 형식
     --------------------------------------------------------- */
  function fmtHM(h, m) {
    if (settings.hour12) return { ampm: h < 12 ? '오전' : '오후', text: `${h % 12 || 12}:${pad(m)}` };
    return { ampm: '', text: `${pad(h)}:${pad(m)}` };
  }
  function fmtHMStr(h, m) { const r = fmtHM(h, m); return r.ampm ? `${r.ampm} ${r.text}` : r.text; }
  function fmtTime(ms, withSec = false) {
    const p = TZ.parts(ms);
    const r = fmtHM(p.h, p.mi);
    const t = withSec ? `${r.text}:${pad(p.s)}` : r.text;
    return r.ampm ? `${r.ampm} ${t}` : t;
  }
  function fmtDateTime(ms, alwaysDate = false) {
    if (!ms) return '—';
    const p = TZ.parts(ms);
    const today = TZ.parts(Date.now());
    const same = p.y === today.y && p.mo === today.mo && p.d === today.d;
    return (same && !alwaysDate ? '' : `${p.mo}/${p.d}(${WD_KO[p.wd]}) `) + fmtHMStr(p.h, p.mi);
  }
  function fmtUntil(ms) {
    if (ms <= 0) return '지금';
    if (ms < 60000) return '1분 이내';
    const total = Math.ceil(ms / 60000);
    const d = Math.floor(total / 1440), h = Math.floor((total % 1440) / 60), m = total % 60;
    if (d) return `${d}일 ${h}시간`;
    if (h) return m ? `${h}시간 ${m}분` : `${h}시간`;
    return `${m}분`;
  }
  function fmtDur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return `${h}시간 ${m}분`;
    if (m) return sec ? `${m}분 ${sec}초` : `${m}분`;
    return `${sec}초`;
  }
  function fmtTimer(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  }
  function fmtSecOpt(s) { return s < 60 ? `${s}초` : (s % 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s / 60}분`); }

  function repeatLabel(a) {
    switch (a.repeat.type) {
      case 'daily': return '매일';
      case 'weekdays': return '평일';
      case 'weekends': return '주말';
      case 'custom': {
        const order = [1, 2, 3, 4, 5, 6, 0];
        return order.filter(d => a.repeat.days.includes(d)).map(d => WD_KO[d]).join(' ') || '요일 미선택';
      }
      default: {
        if (!a.date) return '한 번';
        const [y, mo, d] = a.date.split('-').map(Number);
        const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
        return `${mo}월 ${d}일(${WD_KO[wd]}) 한 번`;
      }
    }
  }

  /* ---------------------------------------------------------
     5. 저장소 (IndexedDB) — 업로드 음원, 실행 기록
     IndexedDB를 쓸 수 없으면 메모리에 임시 저장합니다.
     --------------------------------------------------------- */
  const DB = {
    db: null, ok: false,
    mem: { sounds: new Map(), history: new Map(), seq: 1 },
    open() {
      return new Promise(resolve => {
        if (!window.indexedDB) return resolve(false);
        let req;
        try { req = indexedDB.open('smart-alarm', 1); } catch (e) { return resolve(false); }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('sounds')) db.createObjectStore('sounds', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('history')) {
            const s = db.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
            s.createIndex('startedAt', 'startedAt');
          }
        };
        req.onsuccess = () => {
          this.db = req.result; this.ok = true;
          this.db.onversionchange = () => this.db.close();
          resolve(true);
        };
        req.onerror = () => resolve(false);
        req.onblocked = () => resolve(false);
      });
    },
    req(store, mode, fn) {
      return new Promise((resolve, reject) => {
        let tx;
        try { tx = this.db.transaction(store, mode); } catch (e) { return reject(e); }
        const r = fn(tx.objectStore(store));
        let result;
        if (r) r.onsuccess = () => { result = r.result; };
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
      });
    },
    async put(store, value) {
      if (!this.ok) {
        const m = this.mem[store];
        if (store === 'history' && value.id == null) value.id = this.mem.seq++;
        m.set(value.id, value);
        return value.id;
      }
      return this.req(store, 'readwrite', s => s.put(value));
    },
    async get(store, key) {
      if (!this.ok) return this.mem[store].get(key);
      return this.req(store, 'readonly', s => s.get(key));
    },
    async getAll(store) {
      if (!this.ok) return Array.from(this.mem[store].values());
      return (await this.req(store, 'readonly', s => s.getAll())) || [];
    },
    async del(store, key) {
      if (!this.ok) { this.mem[store].delete(key); return; }
      return this.req(store, 'readwrite', s => s.delete(key));
    },
    async clear(store) {
      if (!this.ok) { this.mem[store].clear(); return; }
      return this.req(store, 'readwrite', s => s.clear());
    },
  };

  /* ---------------------------------------------------------
     6. 사운드 목록
     --------------------------------------------------------- */
  let customSounds = []; // { id, name, size, type, createdAt } (데이터 본문은 IndexedDB에만)
  const isCustom = id => typeof id === 'string' && id.startsWith('custom:');
  function soundExists(id) {
    if (BUILTIN_SOUNDS.some(s => s.id === id)) return true;
    return isCustom(id) && customSounds.some(s => 'custom:' + s.id === id);
  }
  function resolveSoundId(id, fallback = settings.defaultSound) {
    if (soundExists(id)) return id;
    if (soundExists(fallback)) return fallback;
    return 'builtin:classic';
  }
  function soundName(id) {
    const b = BUILTIN_SOUNDS.find(s => s.id === id);
    if (b) return b.name;
    const c = isCustom(id) && customSounds.find(s => 'custom:' + s.id === id);
    return c ? c.name : '기본 소리(대체)';
  }
  async function loadCustomSounds() {
    try {
      const all = await DB.getAll('sounds');
      customSounds = all.map(r => ({ id: r.id, name: r.name, size: r.size, type: r.type, createdAt: r.createdAt }))
        .sort((a, b) => a.createdAt - b.createdAt);
    } catch (e) { console.warn('음원 목록을 불러오지 못했습니다', e); customSounds = []; }
  }
  function fillSoundSelects() {
    const builtin = BUILTIN_SOUNDS.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    const custom = customSounds.map(s => `<option value="custom:${esc(s.id)}">${esc(s.name)}</option>`).join('');
    const html = `<optgroup label="기본 소리">${builtin}</optgroup>` + (custom ? `<optgroup label="내 음원">${custom}</optgroup>` : '');
    $$('[data-sound-select]').forEach(sel => {
      const v = sel.value;
      sel.innerHTML = html;
      const key = sel.dataset.setting;
      const want = key ? settings[key] : v;
      sel.value = soundExists(want) ? want : resolveSoundId(want);
    });
  }

  /* ---------------------------------------------------------
     7. 오디오 엔진 (Web Audio API + HTML Audio 대체 경로)
     비유: AudioContext는 '앰프', AudioBuffer는 '미리 읽어 둔 테이프',
     GainNode는 '볼륨 손잡이'입니다. 앰프는 브라우저 정책상
     사용자가 한 번 클릭해야 전원이 켜집니다.
     --------------------------------------------------------- */
  const AudioEngine = {
    ctx: null, master: null,
    buffers: new Map(), urls: new Map(),
    preview: null,
    ensure() {
      if (this.ctx) return this.ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = settings.masterVolume / 100;
        this.master.connect(this.ctx.destination);
        this.ctx.onstatechange = () => this.updateBanner();
      } catch (e) { this.ctx = null; }
      return this.ctx;
    },
    isReady() { return !!(this.ctx && this.ctx.state === 'running'); },
    async unlock() {
      const ctx = this.ensure();
      if (!ctx) { this.updateBanner(); return false; }
      if (ctx.state !== 'running') {
        try { await Promise.race([ctx.resume(), sleep(600)]); } catch (e) { /* 무시 */ }
      }
      try { // 무음 1샘플 재생: iOS 사파리 잠금 해제용
        const b = ctx.createBuffer(1, 1, 22050);
        const s = ctx.createBufferSource();
        s.buffer = b; s.connect(ctx.destination); s.start(0);
      } catch (e) { /* 무시 */ }
      this.updateBanner();
      if (this.isReady()) this.preload();
      return this.isReady();
    },
    updateBanner() {
      const supported = !!(window.AudioContext || window.webkitAudioContext);
      $('#audioBanner').hidden = !supported || this.isReady();
    },
    setMaster() {
      if (this.master) this.master.gain.setTargetAtTime(settings.masterVolume / 100, this.ctx.currentTime, 0.03);
    },
    async loadArrayBuffer(id) {
      const b = BUILTIN_SOUNDS.find(s => s.id === id);
      if (b) {
        const r = await fetch(b.file);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      }
      if (isCustom(id)) {
        const rec = await DB.get('sounds', id.slice(7));
        if (!rec || !rec.data) throw new Error('음원을 찾을 수 없습니다');
        return rec.data.slice(0);
      }
      throw new Error('알 수 없는 사운드: ' + id);
    },
    decode(ab) {
      const ctx = this.ensure();
      if (!ctx) return Promise.reject(new Error('Web Audio 미지원'));
      return new Promise((resolve, reject) => {
        const p = ctx.decodeAudioData(ab, resolve, reject);
        if (p && typeof p.then === 'function') p.then(resolve, reject);
      });
    },
    async getBuffer(id) {
      if (this.buffers.has(id)) return this.buffers.get(id);
      const buf = await this.decode(await this.loadArrayBuffer(id));
      this.buffers.set(id, buf);
      return buf;
    },
    async getUrl(id) {
      const b = BUILTIN_SOUNDS.find(s => s.id === id);
      if (b) return b.file;
      if (this.urls.has(id)) return this.urls.get(id);
      const rec = await DB.get('sounds', id.slice(7));
      if (!rec) throw new Error('음원을 찾을 수 없습니다');
      const url = URL.createObjectURL(new Blob([rec.data], { type: rec.type || 'audio/mpeg' }));
      this.urls.set(id, url);
      return url;
    },
    forget(id) {
      this.buffers.delete(id);
      const u = this.urls.get(id);
      if (u) { URL.revokeObjectURL(u); this.urls.delete(id); }
    },
    prefetch(id) {
      id = resolveSoundId(id);
      if (location.protocol === 'file:' && !isCustom(id)) return;
      this.getBuffer(id).catch(() => {});
    },
    preload() {
      const ids = new Set([settings.defaultSound, settings.napSound, ...alarms.filter(a => a.enabled).map(a => a.sound)]);
      ids.forEach(id => {
        id = resolveSoundId(id);
        if (location.protocol === 'file:' && !isCustom(id)) return;
        this.getBuffer(id).catch(() => {});
      });
    },
    synthBuffer() { // 음원 파일을 전혀 읽지 못할 때 쓰는 비상용 비프음
      const ctx = this.ctx, sr = ctx.sampleRate, len = Math.floor(sr * 1.2);
      const buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const t = i / sr, on = (t % 0.3) < 0.15 && t < 0.9;
        d[i] = on ? 0.5 * Math.sign(Math.sin(2 * Math.PI * 1000 * t)) : 0;
      }
      return buf;
    },
    /**
     * 재생. 반환되는 handle.stop()은 즉시 소리를 끊습니다.
     * opts: { soundId, volume(0~1), gradual:{enabled,duration}, loop, maxDuration, onEnded }
     */
    async play(opts) {
      const handle = { stopped: false, failed: false, mode: null, _stop: null, _duck: null };
      handle.stop = () => { handle.stopped = true; if (handle._stop) { const f = handle._stop; handle._stop = null; f(); } };
      handle.duck = f => { if (handle._duck) handle._duck(f); };
      const id = resolveSoundId(opts.soundId);
      const vol = clamp(opts.volume, 0, 1);
      const ctx = this.ensure();
      if (ctx && ctx.state !== 'running') {
        try { await Promise.race([ctx.resume(), sleep(400)]); } catch (e) { /* 무시 */ }
        this.updateBanner();
      }
      if (handle.stopped) return handle;
      // file://로 열면 fetch가 막히므로 기본 음원은 HTML Audio로 바로 재생합니다.
      const preferElement = location.protocol === 'file:' && !isCustom(id);
      if (ctx && ctx.state === 'running' && !preferElement) {
        let buf = null;
        try { buf = await this.getBuffer(id); }
        catch (e) { console.warn('음원 로드 실패:', e && e.message); }
        if (handle.stopped) return handle;
        if (buf) {
          try { this.playBuffer(handle, buf, vol, opts); handle.mode = 'webaudio'; return handle; }
          catch (e) { console.warn('Web Audio 재생 실패', e); }
        }
      }
      try { await this.playElement(handle, id, vol, opts); handle.mode = 'html'; return handle; }
      catch (e) { console.warn('HTML Audio 재생 실패:', e && e.name); }
      if (handle.stopped) return handle;
      // 최후 수단: 기본 소리 → 합성 비프음
      if (ctx && ctx.state === 'running') {
        let buf;
        try { buf = preferElement ? this.synthBuffer() : await this.getBuffer('builtin:classic'); } catch (e) { buf = this.synthBuffer(); }
        if (handle.stopped) return handle;
        try { this.playBuffer(handle, buf, vol, opts); handle.mode = 'webaudio-fallback'; return handle; }
        catch (e) { console.warn('비상 비프음 재생 실패', e); }
      }
      handle.failed = true;
      return handle;
    },
    playBuffer(handle, buf, vol, o) {
      const ctx = this.ctx, now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = o.loop !== false;
      const g = ctx.createGain();      // 점진적 볼륨
      const duck = ctx.createGain();   // 미션 중 볼륨 낮추기
      src.connect(g); g.connect(duck); duck.connect(this.master);
      if (o.gradual && o.gradual.enabled && o.gradual.duration > 0) {
        g.gain.setValueAtTime(Math.max(0.0001, vol * 0.04), now);
        g.gain.linearRampToValueAtTime(vol, now + o.gradual.duration);
      } else {
        g.gain.setValueAtTime(vol, now);
      }
      src.onended = () => { handle.ended = true; if (o.onEnded) o.onEnded(); };
      src.start(now);
      if (o.maxDuration) src.stop(now + o.maxDuration);
      handle._stop = () => {
        try { g.gain.cancelScheduledValues(0); g.gain.setValueAtTime(0, ctx.currentTime); } catch (e) { /* 무시 */ }
        try { src.onended = null; src.stop(); } catch (e) { /* 이미 정지됨 */ }
        try { src.disconnect(); g.disconnect(); duck.disconnect(); } catch (e) { /* 무시 */ }
      };
      handle._duck = f => { try { duck.gain.setTargetAtTime(f, ctx.currentTime, 0.08); } catch (e) { /* 무시 */ } };
    },
    async playElement(handle, id, vol, o) {
      const url = await this.getUrl(id);
      const a = new Audio();
      a.src = url;
      a.loop = o.loop !== false;
      a.preload = 'auto';
      let duckF = 1;
      const t0 = performance.now();
      const dur = o.gradual && o.gradual.enabled ? o.gradual.duration * 1000 : 0;
      const apply = () => {
        const k = dur ? Math.min(1, 0.04 + ((performance.now() - t0) / dur) * 0.96) : 1;
        a.volume = clamp(vol * k * (settings.masterVolume / 100) * duckF, 0, 1);
      };
      apply();
      await a.play();
      const iv = setInterval(apply, 200);
      const to = o.maxDuration ? setTimeout(() => { handle.stop(); if (o.onEnded) o.onEnded(); }, o.maxDuration * 1000) : null;
      a.onended = () => { handle.ended = true; if (o.onEnded) o.onEnded(); };
      handle._stop = () => {
        clearInterval(iv); clearTimeout(to);
        a.onended = null;
        try { a.pause(); a.currentTime = 0; } catch (e) { /* 무시 */ }
      };
      handle._duck = f => { duckF = f; apply(); };
      if (handle.stopped) handle._stop();
    },
    async togglePreview(soundId, volume, btn) {
      const same = this.preview && this.preview.btn === btn;
      this.stopPreview();
      if (same) return;
      const entry = { btn, handle: null };
      this.preview = entry;
      btn.dataset.label = btn.dataset.label || btn.textContent;
      btn.textContent = '■ 정지';
      const h = await this.play({ soundId, volume, loop: true, maxDuration: 6, onEnded: () => { if (this.preview === entry) this.stopPreview(); } });
      if (this.preview !== entry) { h.stop(); return; }
      entry.handle = h;
      if (h.failed) { this.stopPreview(); toast('소리를 재생할 수 없습니다. 화면을 한 번 클릭한 뒤 다시 시도하세요.', 'err'); }
    },
    stopPreview() {
      const p = this.preview;
      if (!p) return;
      this.preview = null;
      if (p.handle) p.handle.stop();
      if (p.btn) p.btn.textContent = p.btn.dataset.label || '미리 듣기';
    },
  };
  const effectiveVolume = v => Math.min(v, settings.maxVolume) / 100;

  /* ---------------------------------------------------------
     8. 화면 꺼짐 방지 (Screen Wake Lock API)
     비유: 화면에 '사용 중' 팻말을 걸어 두는 것. 팻말이 필요한
     이유(파워냅, 취침 모드 등)가 하나라도 남아 있으면 유지합니다.
     --------------------------------------------------------- */
  const REASON_KO = { nap: '파워냅', sleep: '취침 모드', manual: '수동 설정', ring: '알람 울림' };
  const WakeLock = {
    reasons: new Set(), sentinel: null, pending: false, again: false, error: null, warned: false,
    get supported() { return 'wakeLock' in navigator; },
    add(reason) {
      this.reasons.add(reason);
      if (!this.supported && !this.warned && reason !== 'ring') {
        this.warned = true;
        toast('이 브라우저는 화면 꺼짐 방지(Wake Lock)를 지원하지 않습니다. 기기 설정에서 화면 자동 꺼짐 시간을 늘려 주세요.', 'err', 6500);
      }
      this.sync();
    },
    remove(reason) { this.reasons.delete(reason); this.sync(); },
    async sync() {
      if (this.pending) { this.again = true; return; }
      this.pending = true;
      try {
        const want = this.reasons.size > 0;
        if (want && !this.sentinel && this.supported && document.visibilityState === 'visible') {
          try {
            const s = await navigator.wakeLock.request('screen');
            this.sentinel = s; this.error = null;
            s.addEventListener('release', () => { if (this.sentinel === s) this.sentinel = null; this.renderStatus(); });
          } catch (e) { this.error = (e && e.message) || String(e); }
        } else if (!want && this.sentinel) {
          const s = this.sentinel; this.sentinel = null;
          try { await s.release(); } catch (e) { /* 무시 */ }
        }
      } finally {
        this.pending = false;
        this.renderStatus();
        if (this.again) { this.again = false; this.sync(); }
      }
    },
    renderStatus() {
      const el = $('#wakeStatus');
      const ind = $('#wakeIndicator');
      const active = !!this.sentinel;
      if (ind) ind.hidden = !active;
      if (!el) return;
      const reasons = [...this.reasons].map(r => REASON_KO[r] || r).join(', ');
      if (!this.supported) el.textContent = '⚠️ 이 브라우저는 Wake Lock을 지원하지 않습니다. 기기의 화면 자동 꺼짐 시간을 늘려 사용하세요. (Chrome·Edge·Safari 16.4+ 지원)';
      else if (active) el.textContent = `🟢 화면 유지 작동 중 (${reasons})`;
      else if (this.reasons.size && document.visibilityState !== 'visible') el.textContent = '⏸ 페이지가 숨겨져 있어 대기 중입니다. 다시 보이면 자동으로 재요청합니다.';
      else if (this.reasons.size && this.error) el.textContent = `⚠️ 화면 유지 요청이 거부되었습니다: ${this.error}`;
      else el.textContent = '⚪ 화면 유지 꺼짐';
    },
  };

  /* ---------------------------------------------------------
     9. 브라우저 알림 (Notification API)
     --------------------------------------------------------- */
  const Notify = {
    local: new Map(),
    get supported() { return 'Notification' in window; },
    get perm() { return this.supported ? Notification.permission : 'unsupported'; },
    async request() {
      if (!this.supported) { toast('이 브라우저는 알림을 지원하지 않습니다.', 'err'); return; }
      try {
        const r = await Notification.requestPermission();
        if (r === 'granted') toast('알림이 허용되었습니다.', 'ok');
        else if (r === 'denied') toast('알림이 거부되었습니다. 알람은 화면과 소리로 계속 작동합니다.');
      } catch (e) { toast('알림 권한을 요청하지 못했습니다.', 'err'); }
      renderNotifStatus();
    },
    async registration() {
      if (!('serviceWorker' in navigator)) return null;
      try { return await navigator.serviceWorker.getRegistration(); } catch (e) { return null; }
    },
    async show(title, body, opt = {}) {
      if (this.perm !== 'granted') return false;
      const o = {
        body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', lang: 'ko',
        requireInteraction: !!opt.requireInteraction, data: opt.data || {},
      };
      if (opt.tag) { o.tag = opt.tag; o.renotify = true; }
      const reg = await this.registration();
      if (reg && reg.active) {
        try {
          await reg.showNotification(title, Object.assign({}, o, opt.actions ? { actions: opt.actions } : {}));
          return true;
        } catch (e) { /* 아래 대체 경로 */ }
      }
      try {
        const n = new Notification(title, o);
        n.onclick = () => { window.focus(); n.close(); };
        if (opt.tag) this.local.set(opt.tag, n);
        return true;
      } catch (e) { return false; }
    },
    async close(tag) {
      const reg = await this.registration();
      if (reg && reg.getNotifications) {
        try { (await reg.getNotifications({ tag })).forEach(n => n.close()); } catch (e) { /* 무시 */ }
      }
      const n = this.local.get(tag);
      if (n) { n.close(); this.local.delete(tag); }
    },
  };
  function renderNotifStatus() {
    const el = $('#notifStatus');
    const p = Notify.perm;
    el.textContent = {
      granted: '🟢 알림 허용됨 — 다른 창을 보고 있어도 알람 알림이 표시됩니다.',
      denied: '🔴 알림 거부됨 — 알람은 화면과 소리로만 표시됩니다.',
      default: '⚪ 아직 알림 권한을 요청하지 않았습니다.',
      unsupported: '⚠️ 이 브라우저는 알림을 지원하지 않습니다.',
    }[p];
    $('#btnNotifRequest').hidden = p !== 'default';
    $('#btnNotifTest').disabled = p !== 'granted';
  }

  /* ---------------------------------------------------------
     10. 알람 스케줄 계산
     --------------------------------------------------------- */
  function repeatDays(a) {
    switch (a.repeat.type) {
      case 'daily': return [0, 1, 2, 3, 4, 5, 6];
      case 'weekdays': return [1, 2, 3, 4, 5];
      case 'weekends': return [0, 6];
      case 'custom': return a.repeat.days;
      default: return null;
    }
  }
  /** fromMs 이후(초과) 처음 울릴 시각(epoch ms). 없으면 null */
  function nextTrigger(a, fromMs) {
    if (a.repeat.type === 'once') {
      if (!a.date) return null;
      const [y, mo, d] = a.date.split('-').map(Number);
      const t = TZ.toEpoch(y, mo, d, a.hour, a.minute, 0);
      return t > fromMs ? t : null;
    }
    const days = repeatDays(a);
    if (!days || !days.length) return null;
    const p = TZ.parts(fromMs);
    for (let k = 0; k <= 8; k++) {
      const dd = TZ.addDays(p.y, p.mo, p.d, k);
      if (!days.includes(dd.wd)) continue;
      const t = TZ.toEpoch(dd.y, dd.mo, dd.d, a.hour, a.minute, 0);
      if (t > fromMs) return t;
    }
    return null;
  }
  /** 한 번 울리는 알람의 날짜가 비어 있을 때: 가장 가까운 해당 시각의 날짜 */
  function nearestDateFor(hour, minute, from = Date.now()) {
    const p = TZ.parts(from);
    for (let k = 0; k <= 1; k++) {
      const dd = TZ.addDays(p.y, p.mo, p.d, k);
      if (TZ.toEpoch(dd.y, dd.mo, dd.d, hour, minute, 0) > from) return `${dd.y}-${pad(dd.mo)}-${pad(dd.d)}`;
    }
    const dd = TZ.addDays(p.y, p.mo, p.d, 1);
    return `${dd.y}-${pad(dd.mo)}-${pad(dd.d)}`;
  }

  const Scheduler = {
    reschedule(a, from = Date.now()) {
      if (!a.enabled) { delete state.next[a.id]; return null; }
      const t = nextTrigger(a, from);
      if (t == null) {
        delete state.next[a.id];
        if (a.repeat.type === 'once') a.enabled = false; // 지난 1회 알람은 자동 비활성화
      } else state.next[a.id] = t;
      return t;
    },
    rescheduleAll() {
      const ids = new Set(alarms.map(a => a.id));
      for (const k of Object.keys(state.next)) if (!ids.has(k)) delete state.next[k];
      alarms.forEach(a => this.reschedule(a));
      saveAlarms(); saveState();
    },
    init() {
      // 저장된 다음 울림 시각은 그대로 유지합니다. (브라우저가 닫혀 있던 동안 지난 알람을 감지하기 위함)
      const ids = new Set(alarms.map(a => a.id));
      for (const k of Object.keys(state.next)) if (!ids.has(k)) delete state.next[k];
      alarms.forEach(a => {
        if (!a.enabled) delete state.next[a.id];
        else if (typeof state.next[a.id] !== 'number') this.reschedule(a);
      });
      state.snoozes = state.snoozes.filter(s => s && typeof s.at === 'number' && s.alarm);
      saveAlarms(); saveState();
    },
    /** 매 틱마다 호출 — 시간 비교만 하므로 몇 번 호출되어도 안전합니다. */
    check(now) {
      let changed = false;
      for (const a of alarms) {
        const t = state.next[a.id];
        if (!a.enabled || typeof t !== 'number' || now < t) continue;
        const late = now - t;
        if (late <= GRACE_MS) {
          Ring.trigger({
            kind: 'alarm', alarmId: a.id, alarm: JSON.parse(JSON.stringify(a)),
            name: a.name || '알람', scheduledAt: t, snoozeCount: 0, firstStartedAt: null,
          });
        } else {
          History.add({
            type: 'alarm', name: a.name || '알람', alarmId: a.id, scheduledAt: t, startedAt: null, endedAt: null,
            snoozeCount: 0, missionType: a.mission.type, missionCompleted: null, result: 'missed',
          });
          Notify.show('놓친 알람', `${fmtDateTime(t, true)} ${a.name || '알람'} — 기기가 꺼져 있거나 브라우저가 정지되어 있었습니다.`, { tag: 'missed-' + a.id });
          toast(`놓친 알람: ${fmtDateTime(t, true)} ${a.name || ''}`, 'err', 6000);
        }
        if (a.repeat.type === 'once') { a.enabled = false; delete state.next[a.id]; }
        else {
          const n = nextTrigger(a, Math.max(now, t));
          if (n == null) delete state.next[a.id]; else state.next[a.id] = n;
        }
        changed = true;
      }
      for (const s of state.snoozes.slice()) {
        if (now < s.at) continue;
        state.snoozes = state.snoozes.filter(x => x !== s);
        changed = true;
        if (now - s.at <= GRACE_MS) {
          Ring.trigger({
            kind: 'alarm', alarmId: s.alarmId, alarm: s.alarm, name: s.alarm.name || '알람',
            scheduledAt: s.scheduledAt, snoozeCount: s.count, firstStartedAt: s.firstStartedAt,
          });
        } else {
          History.add({
            type: 'alarm', name: s.alarm.name || '알람', alarmId: s.alarmId, scheduledAt: s.scheduledAt,
            startedAt: s.firstStartedAt, endedAt: null, snoozeCount: s.count, missionType: s.alarm.mission.type,
            missionCompleted: null, result: 'missed',
          });
        }
      }
      if (changed) { saveAlarms(); saveState(); renderAlarms(); renderNextSummary(); }
    },
  };

  function nextUpcoming() {
    let best = null;
    for (const a of alarms) {
      const t = state.next[a.id];
      if (a.enabled && typeof t === 'number' && (!best || t < best.at)) best = { at: t, name: a.name || '알람', snooze: false };
    }
    for (const s of state.snoozes) if (!best || s.at < best.at) best = { at: s.at, name: (s.alarm.name || '알람'), snooze: true };
    return best;
  }

  /* ---------------------------------------------------------
     11. 기록 (IndexedDB)
     --------------------------------------------------------- */
  const History = {
    async add(rec) {
      rec.createdAt = Date.now();
      try { await DB.put('history', rec); } catch (e) { console.warn('기록 저장 실패', e); }
      if (document.body.dataset.view === 'history') renderHistory();
    },
    async all() {
      try { return await DB.getAll('history'); } catch (e) { return []; }
    },
  };

  /* ---------------------------------------------------------
     12. 미션
     --------------------------------------------------------- */
  function createMission(type, diff, ui, hooks) {
    const { body, title, progress } = ui;
    const done = () => { cleanup(); hooks.onDone(); };
    const activity = () => hooks.onActivity();
    let timers = [];
    let cleanup = () => { timers.forEach(clearInterval); timers.forEach(clearTimeout); timers = []; };
    body.innerHTML = '';
    title.textContent = MISSIONS[type];

    // --- 수학 / 계산 ---
    if (type === 'math' || type === 'calc') {
      const genMath = () => {
        if (diff === 'easy') { const a = rand(2, 9), b = rand(2, 9), c = rand(10, 50); return { q: `${a} × ${b} + ${c}`, a: a * b + c }; }
        if (diff === 'normal') { const a = rand(6, 15), b = rand(6, 15), c = rand(11, 99); return { q: `${a} × ${b} + ${c}`, a: a * b + c }; }
        const a = rand(12, 25), b = rand(12, 25), c = rand(3, 12), d = rand(3, 12);
        return { q: `${a} × ${b} − ${c} × ${d}`, a: a * b - c * d };
      };
      const genCalc = () => {
        if (diff === 'easy') { const a = rand(10, 50), b = rand(10, 50); return { q: `${a} + ${b}`, a: a + b }; }
        if (diff === 'normal') {
          const a = rand(20, 99), b = rand(11, 89);
          return Math.random() < 0.5 ? { q: `${a} + ${b}`, a: a + b } : { q: `${Math.max(a, b)} − ${Math.min(a, b)}`, a: Math.abs(a - b) };
        }
        const a = rand(40, 99), b = rand(20, 99), c = rand(10, 60);
        return { q: `${a} + ${b} − ${c}`, a: a + b - c };
      };
      const total = type === 'math' ? { easy: 1, normal: 2, hard: 3 }[diff] : { easy: 3, normal: 4, hard: 5 }[diff];
      let solved = 0, wrong = 0, cur = null;
      body.innerHTML = `
        <div class="m-problem" aria-live="polite"></div>
        <form class="m-answer">
          <input type="text" inputmode="numeric" autocomplete="off" pattern="-?[0-9]*" aria-label="정답 입력" enterkeyhint="done">
          <button type="submit" class="btn btn-primary">제출</button>
        </form>
        <div class="m-feedback"></div>`;
      const prob = $('.m-problem', body), form = $('.m-answer', body), input = $('input', form), fb = $('.m-feedback', body);
      const next = () => {
        cur = type === 'math' ? genMath() : genCalc();
        prob.textContent = `${cur.q} = ?`;
        progress.textContent = `${solved + 1} / ${total}`;
        input.value = ''; wrong = 0;
        setTimeout(() => input.focus(), 30);
      };
      const submit = () => {
        activity();
        const v = input.value.trim().replace('−', '-');
        if (!v) { input.focus(); return; }
        if (Number(v) === cur.a) {
          solved++; fb.textContent = '';
          if (solved >= total) { done(); return; }
          next();
        } else {
          wrong++;
          fb.textContent = wrong >= 2 ? '틀렸습니다. 새 문제로 바꿨어요.' : '틀렸습니다. 다시 풀어보세요.';
          prob.classList.remove('shake'); void prob.offsetWidth; prob.classList.add('shake');
          if (wrong >= 2) { const s = solved; next(); solved = s; } else { input.value = ''; input.focus(); }
        }
      };
      form.addEventListener('submit', e => { e.preventDefault(); submit(); });
      input.addEventListener('input', activity);
      next();
      return { submit, destroy: cleanup };
    }

    // --- 버튼 여러 번 누르기 ---
    if (type === 'tap') {
      const total = { easy: 20, normal: 40, hard: 70 }[diff];
      const jumpEvery = { easy: 0, normal: 10, hard: 5 }[diff];
      let count = 0;
      body.innerHTML = `<div class="m-tap-area"><button type="button" class="m-tap" aria-label="누르기"></button></div><div class="m-note">버튼을 ${total}번 누르세요${jumpEvery ? ' · 버튼이 자리를 옮깁니다' : ''}</div>`;
      const area = $('.m-tap-area', body), btn = $('.m-tap', body);
      const place = (random) => {
        const w = area.clientWidth || 300, h = area.clientHeight || 220;
        const x = random ? rand(0, Math.max(0, w - 120)) : (w - 120) / 2;
        const y = random ? rand(0, Math.max(0, h - 120)) : (h - 120) / 2;
        btn.style.left = x + 'px'; btn.style.top = y + 'px';
      };
      const render = () => { btn.textContent = String(total - count); progress.textContent = `${count} / ${total}`; };
      btn.addEventListener('click', () => {
        activity();
        count++;
        if (count >= total) { done(); return; }
        if (jumpEvery && count % jumpEvery === 0) place(true);
        render();
      });
      requestAnimationFrame(() => place(false));
      render();
      return { submit() {}, destroy: cleanup };
    }

    // --- 화면에 나타나는 순서대로 누르기 ---
    if (type === 'sequence') {
      const len = { easy: 4, normal: 6, hard: 8 }[diff];
      const speed = { easy: 700, normal: 550, hard: 420 }[diff];
      let seq = [], pos = 0, showing = false, token = 0;
      body.innerHTML = `<div class="m-note" aria-live="polite"></div><div class="m-grid">${Array.from({ length: 9 }, (_, i) => `<button type="button" class="m-cell" data-i="${i}" aria-label="${i + 1}번 칸"></button>`).join('')}</div>`;
      const note = $('.m-note', body), cells = $$('.m-cell', body);
      const setDisabled = v => cells.forEach(c => { c.disabled = v; });
      const show = async () => {
        const my = ++token;
        showing = true; setDisabled(true); pos = 0;
        progress.textContent = `0 / ${len}`;
        note.textContent = '불이 켜지는 순서를 기억하세요';
        await sleep(700);
        for (const i of seq) {
          if (my !== token) return;
          cells[i].classList.add('lit'); await sleep(speed * 0.62);
          cells[i].classList.remove('lit'); await sleep(speed * 0.38);
        }
        if (my !== token) return;
        showing = false; setDisabled(false);
        note.textContent = '같은 순서대로 누르세요';
      };
      const newSeq = () => {
        seq = [];
        for (let i = 0; i < len; i++) { let v; do { v = rand(0, 8); } while (i && v === seq[i - 1]); seq.push(v); }
        show();
      };
      const flash = (c, cls) => { c.classList.add(cls); setTimeout(() => c.classList.remove(cls), 220); };
      cells.forEach(c => c.addEventListener('click', () => {
        if (showing) return;
        activity();
        const i = Number(c.dataset.i);
        if (i === seq[pos]) {
          flash(c, 'good'); pos++;
          progress.textContent = `${pos} / ${len}`;
          if (pos >= seq.length) { token++; note.textContent = '성공!'; setTimeout(done, 250); }
        } else {
          flash(c, 'bad');
          note.textContent = '틀렸습니다. 새로운 순서를 보여드릴게요';
          showing = true; setDisabled(true);
          setTimeout(newSeq, 900);
        }
      }));
      const baseCleanup = cleanup;
      cleanup = () => { token++; baseCleanup(); };
      newSeq();
      return { submit() {}, destroy: () => cleanup() };
    }

    // --- 일정 시간 동안 누르고 있기 ---
    if (type === 'hold') {
      const need = { easy: 5, normal: 10, hard: 15 }[diff] * 1000;
      const decay = diff === 'easy'; // 쉬움: 손을 떼면 천천히 줄어듦 / 그 외: 처음부터 다시
      let acc = 0, holding = false, last = Date.now(), finished = false;
      body.innerHTML = `<button type="button" class="m-hold" aria-label="길게 누르기"><span>누르고 있기</span></button><div class="m-note">${need / 1000}초 동안 손을 떼지 말고 누르세요${decay ? '' : ' · 떼면 처음부터'}</div>`;
      const pad_ = $('.m-hold', body), label = $('span', pad_);
      const render = () => {
        const p = clamp((acc / need) * 100, 0, 100);
        pad_.style.setProperty('--p', p.toFixed(1));
        label.textContent = holding ? `${Math.max(0, Math.ceil((need - acc) / 1000))}초` : (acc > 0 && decay ? '계속 누르세요' : '누르고 있기');
        progress.textContent = `${Math.floor(acc / 1000)} / ${need / 1000}초`;
      };
      const start = e => { if (e) { e.preventDefault(); try { pad_.setPointerCapture(e.pointerId); } catch (x) { /* 무시 */ } } holding = true; pad_.classList.add('active'); activity(); };
      const end = () => { if (!holding) return; holding = false; pad_.classList.remove('active'); if (!decay) acc = 0; render(); };
      pad_.addEventListener('pointerdown', start);
      pad_.addEventListener('pointerup', end);
      pad_.addEventListener('pointercancel', end);
      pad_.addEventListener('lostpointercapture', end);
      pad_.addEventListener('contextmenu', e => e.preventDefault());
      pad_.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); start(); } });
      pad_.addEventListener('keyup', e => { if (e.key === 'Enter' || e.key === ' ') end(); });
      const iv = setInterval(() => {
        const now = Date.now(), dt = now - last; last = now;
        if (finished) return;
        if (holding) { acc += dt; activity(); }
        else if (decay && acc > 0) acc = Math.max(0, acc - dt * 0.5);
        if (acc >= need) { finished = true; done(); return; }
        render();
      }, 50);
      timers.push(iv);
      render();
      return { submit() {}, destroy: cleanup };
    }

    return { submit: done, destroy: cleanup };
  }

  /* ---------------------------------------------------------
     13. 알람 울림 관리 (여러 알람 대기열 + 스누즈 + 미션)
     --------------------------------------------------------- */
  const Ring = {
    current: null, queue: [], audio: null, mission: null, idleTimer: null, vibeTimer: null, titleFlip: false,
    trigger(s, opt = {}) {
      s.id = s.id || uid();
      if (this.current) { this.queue.push(s); this.renderInfo(); this.persist(); }
      else this.start(s);
      if (!opt.silent && !s.test) {
        const canSnooze = this.canSnooze(s);
        if (document.hidden || !document.hasFocus()) {
          Notify.show(s.kind === 'nap' ? '⏰ 파워냅 종료' : `⏰ ${s.name}`,
            s.kind === 'nap' ? '일어날 시간입니다. 알람을 끄려면 앱을 여세요.' : `${fmtTime(s.scheduledAt)} 알람이 울리고 있습니다.`,
            { tag: 'ring-' + s.id, requireInteraction: true, actions: canSnooze ? [{ action: 'snooze', title: '스누즈' }, { action: 'open', title: '열기' }] : [{ action: 'open', title: '열기' }] });
        }
      }
    },
    start(s) {
      this.current = s;
      s.ringStartedAt = Date.now();
      if (!s.firstStartedAt) s.firstStartedAt = s.ringStartedAt;
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      AudioEngine.stopPreview();
      const ov = $('#ringOverlay');
      ov.hidden = false;
      ov.classList.toggle('nap', s.kind === 'nap');
      this.closeMission(true);
      this.renderInfo();
      this.renderTime(Date.now());
      this.playAudio();
      WakeLock.add('ring');
      this.startVibration();
      this.persist();
      renderAlarms();
      setTimeout(() => { const b = $('#ringDismiss'); if (b && !ov.hidden) b.focus(); }, 60);
    },
    canSnooze(s) {
      return !!(s && s.kind === 'alarm' && !s.test && s.alarm.snooze.enabled && s.snoozeCount < s.alarm.snooze.maxCount);
    },
    async playAudio() {
      this.stopAudio();
      const s = this.current;
      if (!s || s.test) return;
      const opts = s.kind === 'nap'
        ? { soundId: settings.napSound, volume: effectiveVolume(settings.napVolume), gradual: { enabled: settings.gradualEnabled, duration: settings.gradualDuration } }
        : { soundId: s.alarm.sound, volume: effectiveVolume(s.alarm.volume), gradual: s.alarm.gradual };
      opts.loop = settings.loop;
      const h = await AudioEngine.play(opts);
      if (this.current !== s) { h.stop(); return; }
      this.stopAudio();
      this.audio = h;
      $('#ringAudioWarn').hidden = !h.failed;
      if (this.mission) h.duck(0.3);
    },
    stopAudio() { if (this.audio) { this.audio.stop(); this.audio = null; } },
    startVibration() {
      this.stopVibration();
      if (!navigator.vibrate) return;
      const vib = () => { try { navigator.vibrate([700, 300, 700, 300]); } catch (e) { /* 무시 */ } };
      vib();
      this.vibeTimer = setInterval(vib, 2000);
    },
    stopVibration() {
      clearInterval(this.vibeTimer); this.vibeTimer = null;
      try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) { /* 무시 */ }
    },
    renderTime(now) {
      if (!this.current) return;
      const p = TZ.parts(now);
      $('#ringTime').textContent = fmtHM(p.h, p.mi).text;
    },
    renderInfo() {
      const s = this.current;
      if (!s) return;
      const p = TZ.parts(Date.now());
      const ampm = fmtHM(p.h, p.mi).ampm;
      $('#ringKind').textContent = (s.kind === 'nap' ? '파워냅 종료' : (s.test ? '미션 체험' : '알람')) + (ampm ? ` · ${ampm}` : '') + (s.snoozeCount ? ` · 스누즈 ${s.snoozeCount}회째` : '');
      $('#ringName').textContent = s.kind === 'nap' ? '일어날 시간이에요' : s.name;
      const sub = [];
      if (s.kind === 'alarm' && !s.test) sub.push(`예정 시각 ${fmtTime(s.scheduledAt)}`);
      if (s.kind === 'nap') sub.push(s.name);
      if (this.queue.length) sub.push(`대기 중인 알람 ${this.queue.length}개`);
      $('#ringSub').textContent = sub.join(' · ');
      const snz = $('#ringSnooze');
      const can = this.canSnooze(s);
      snz.hidden = !can;
      if (can) snz.textContent = `${s.alarm.snooze.minutes}분 스누즈 (${s.alarm.snooze.maxCount - s.snoozeCount}회 남음)`;
      const hasMission = s.kind === 'alarm' && s.alarm.mission.type !== 'none';
      $('#ringDismiss').textContent = hasMission ? '미션 풀고 끄기' : (s.kind === 'nap' ? '타이머 끄기' : '알람 끄기');
      $('#ringForce').hidden = !hasMission;
    },
    onDismissClick() {
      const s = this.current;
      if (!s) return;
      if (s.kind === 'alarm' && s.alarm.mission.type !== 'none') this.openMission();
      else this.dismiss('dismissed');
    },
    openMission() {
      const s = this.current;
      if (!s || this.mission) return;
      $('#ringActions').hidden = true;
      $('#missionPanel').hidden = false;
      if (this.audio) this.audio.duck(0.3);
      const ui = { body: $('#missionBody'), title: $('#missionTitle'), progress: $('#missionProgress') };
      this.mission = createMission(s.alarm.mission.type, s.alarm.mission.difficulty, ui, {
        onDone: () => { s.missionCompleted = true; toast('미션 완료! 좋은 하루 보내세요.', 'ok'); this.dismiss('dismissed'); },
        onActivity: () => this.bumpIdle(),
      });
      this.bumpIdle();
    },
    bumpIdle() {
      clearTimeout(this.idleTimer);
      if (this.audio) this.audio.duck(0.3);
      // 20초 동안 아무 입력이 없으면 다시 원래 볼륨으로 (미션 화면을 띄워 놓고 다시 잠드는 것 방지)
      this.idleTimer = setTimeout(() => { if (this.audio) this.audio.duck(1); }, 20000);
    },
    closeMission(silent) {
      clearTimeout(this.idleTimer);
      if (this.mission) { this.mission.destroy(); this.mission = null; }
      $('#missionPanel').hidden = true;
      $('#missionBody').innerHTML = '';
      $('#ringActions').hidden = false;
      if (this.audio) this.audio.duck(1);
      if (!silent) setTimeout(() => $('#ringDismiss').focus(), 30);
    },
    snooze(auto = false) {
      const s = this.current;
      if (!this.canSnooze(s)) return;
      const at = Date.now() + s.alarm.snooze.minutes * 60000;
      state.snoozes.push({
        id: uid(), at, alarmId: s.alarmId, alarm: s.alarm, count: s.snoozeCount + 1,
        scheduledAt: s.scheduledAt, firstStartedAt: s.firstStartedAt,
      });
      saveState();
      toast(`${auto ? '응답이 없어 자동 스누즈 · ' : ''}${fmtTime(at)}에 다시 울립니다.`, 'ok', 4000);
      this.finish();
    },
    dismiss(result) {
      const s = this.current;
      if (!s) return;
      if (s.test) { this.finish(); return; }
      if (s.kind === 'alarm') {
        const hasMission = s.alarm.mission.type !== 'none';
        History.add({
          type: 'alarm', name: s.name, alarmId: s.alarmId, scheduledAt: s.scheduledAt,
          startedAt: s.firstStartedAt, endedAt: Date.now(), snoozeCount: s.snoozeCount,
          missionType: s.alarm.mission.type, missionDifficulty: s.alarm.mission.difficulty,
          missionCompleted: hasMission ? !!s.missionCompleted : null, result,
        });
        if (result === 'forced') toast('비상 강제 중지로 알람을 껐습니다.', '', 3500);
      } else if (s.kind === 'nap') {
        Nap.onRingDismissed(s, result);
      }
      this.finish(s.kind);
    },
    finish(promoReason) {
      const s = this.current;
      this.stopAudio();
      this.closeMission(true);
      this.stopVibration();
      Force.cancel();
      if (s) Notify.close('ring-' + s.id);
      this.current = null;
      if (this.queue.length) { this.start(this.queue.shift()); return; }
      $('#ringOverlay').hidden = true;
      WakeLock.remove('ring');
      this.persist();
      if (promoReason) InstallPromo.request(promoReason);
      renderAlarms(); renderNextSummary();
      updateTitle(Date.now());
    },
    checkTimeout(now) {
      const s = this.current;
      if (!s || s.test || !s.ringStartedAt) return;
      if (now - s.ringStartedAt < settings.maxRingMinutes * 60000) return;
      if (this.canSnooze(s)) this.snooze(true);
      else this.dismiss('timeout');
    },
    persist() {
      state.ringing = [this.current, ...this.queue].filter(s => s && !s.test).map(s => {
        const c = Object.assign({}, s); delete c.ringStartedAt; return c;
      });
      saveState();
    },
    restore() {
      const list = state.ringing.slice();
      state.ringing = [];
      const now = Date.now();
      for (const s of list) {
        const ref = s.firstStartedAt || s.scheduledAt || now;
        if (now - ref <= GRACE_MS * 2) this.trigger(s, { silent: true });
        else if (s.kind === 'alarm') {
          History.add({
            type: 'alarm', name: s.name, alarmId: s.alarmId, scheduledAt: s.scheduledAt, startedAt: s.firstStartedAt,
            endedAt: null, snoozeCount: s.snoozeCount, missionType: s.alarm.mission.type, missionCompleted: null, result: 'timeout',
          });
        } else if (s.kind === 'nap') Nap.onRingDismissed(s, 'timeout');
      }
      saveState();
    },
    test() {
      if (this.current) return;
      this.trigger({
        kind: 'alarm', test: true, name: '미션 체험', scheduledAt: Date.now(), snoozeCount: 0,
        alarm: { snooze: { enabled: false, minutes: 5, maxCount: 0 }, mission: { type: settings.missionType === 'none' ? 'math' : settings.missionType, difficulty: settings.missionDifficulty } },
      });
    },
  };

  // 비상 강제 중지: 3초 동안 길게 눌러야 작동 (무의식적으로 끄는 것 방지)
  const Force = {
    timer: null,
    start(e) {
      if (e) e.preventDefault();
      if (this.timer) return;
      const b = $('#ringForce');
      b.classList.add('holding');
      this.timer = setTimeout(() => { this.timer = null; b.classList.remove('holding'); Ring.dismiss('forced'); }, 3000);
    },
    cancel() {
      clearTimeout(this.timer); this.timer = null;
      $('#ringForce').classList.remove('holding');
    },
  };

  /* ---------------------------------------------------------
     14. 파워냅 타이머
     endAt(종료 예정 epoch)만 저장하고, 남은 시간은 매번
     endAt − Date.now()로 계산합니다. 일시정지 시에는 남은 ms를 보관했다가
     재개할 때 새로운 endAt을 만듭니다.
     --------------------------------------------------------- */
  const NAP_C = 2 * Math.PI * 140;
  const Nap = {
    st: null,
    load() {
      const raw = loadJSON(KEYS.nap, {}) || {};
      this.st = {
        status: ['idle', 'running', 'paused', 'ringing', 'done'].includes(raw.status) ? raw.status : 'idle',
        restMs: clamp(num(raw.restMs, settings.napRestMs), NAP_MIN_MS, NAP_MAX_MS),
        prepMs: clamp(num(raw.prepMs, settings.napPrepMinutes * 60000), 0, 15 * 60000),
        totalMs: num(raw.totalMs, 0), endAt: num(raw.endAt, 0), remainingMs: num(raw.remainingMs, 0),
        startedAt: num(raw.startedAt, 0), pausedAt: num(raw.pausedAt, 0), pausedTotal: num(raw.pausedTotal, 0),
      };
    },
    save() { saveJSON(KEYS.nap, this.st); },
    get active() { return this.st.status === 'running' || this.st.status === 'paused'; },
    setRest(ms) {
      if (this.active) { toast('타이머가 진행 중입니다. 초기화한 뒤 시간을 바꿔 주세요.'); return false; }
      this.st.restMs = clamp(Math.round(ms), NAP_MIN_MS, NAP_MAX_MS);
      if (this.st.status === 'done') this.st.status = 'idle';
      settings.napRestMs = this.st.restMs; saveSettings();
      this.save(); this.render();
      return true;
    },
    setPrep(min) {
      if (this.active) { toast('타이머가 진행 중입니다. 초기화한 뒤 바꿔 주세요.'); $('#napPrep').value = String(this.st.prepMs / 60000); return; }
      this.st.prepMs = clamp(min, 0, 15) * 60000;
      settings.napPrepMinutes = clamp(min, 0, 15); saveSettings();
      this.save(); this.render();
    },
    start(restMs) {
      if (restMs != null) {
        if (this.active) this.abandon(true);
        if (!this.setRest(restMs)) return;
      }
      if (this.st.status === 'running') return;
      if (this.st.status === 'paused') { this.resume(); return; }
      AudioEngine.unlock();
      const now = Date.now();
      Object.assign(this.st, { status: 'running', totalMs: this.st.restMs + this.st.prepMs, startedAt: now, endAt: now + this.st.restMs + this.st.prepMs, pausedTotal: 0, pausedAt: 0, remainingMs: 0 });
      this.save();
      if (settings.napWakeLock) WakeLock.add('nap');
      toast(`파워냅 시작 · ${fmtTime(this.st.endAt)}에 깨워 드릴게요`, 'ok');
      this.render();
    },
    pause() {
      if (this.st.status !== 'running') return;
      const now = Date.now();
      this.st.remainingMs = Math.max(0, this.st.endAt - now);
      this.st.pausedAt = now;
      this.st.status = 'paused';
      this.save(); this.render();
    },
    resume() {
      if (this.st.status !== 'paused') return;
      const now = Date.now();
      this.st.endAt = now + this.st.remainingMs;
      this.st.pausedTotal += now - this.st.pausedAt;
      this.st.status = 'running';
      if (settings.napWakeLock) WakeLock.add('nap');
      this.save(); this.render();
    },
    toggle() {
      const s = this.st.status;
      if (s === 'running') this.pause();
      else if (s === 'paused') this.resume();
      else if (s === 'idle' || s === 'done') this.start();
    },
    elapsedActive(now) {
      if (this.st.status === 'running') return this.st.totalMs - Math.max(0, this.st.endAt - now);
      if (this.st.status === 'paused') return this.st.totalMs - this.st.remainingMs;
      return 0;
    },
    remaining(now) {
      switch (this.st.status) {
        case 'running': return Math.max(0, this.st.endAt - now);
        case 'paused': return this.st.remainingMs;
        case 'ringing': case 'done': return 0;
        default: return this.st.restMs + this.st.prepMs;
      }
    },
    abandon(record) {
      if (!this.active) return;
      const now = Date.now();
      const actual = this.elapsedActive(now);
      if (record) {
        History.add({
          type: 'nap', name: `파워냅 ${fmtDur(this.st.restMs)}`, plannedMs: this.st.totalMs, restMs: this.st.restMs, prepMs: this.st.prepMs,
          startedAt: this.st.startedAt, endedAt: now, actualMs: actual, completed: false, result: 'stopped',
        });
      }
      this.st.status = 'idle';
      WakeLock.remove('nap');
      this.save();
    },
    reset() {
      if (this.active && this.elapsedActive(Date.now()) >= 60000) this.abandon(true);
      else this.abandon(false);
      this.st.status = 'idle';
      WakeLock.remove('nap');
      this.save(); this.render();
    },
    stop() {
      if (!this.active) { this.reset(); return; }
      this.abandon(true);
      toast('파워냅을 종료했습니다.');
      this.render();
    },
    check(now) {
      if (this.st.status !== 'running' || now < this.st.endAt) return;
      const late = now - this.st.endAt;
      if (late <= GRACE_MS) {
        this.st.status = 'ringing';
        this.save();
        Ring.trigger({ kind: 'nap', name: `휴식 ${fmtDur(this.st.restMs)}${this.st.prepMs ? ` + 준비 ${fmtDur(this.st.prepMs)}` : ''}`, scheduledAt: this.st.endAt, snoozeCount: 0 });
      } else {
        History.add({
          type: 'nap', name: `파워냅 ${fmtDur(this.st.restMs)}`, plannedMs: this.st.totalMs, restMs: this.st.restMs, prepMs: this.st.prepMs,
          startedAt: this.st.startedAt, endedAt: this.st.endAt, actualMs: this.st.totalMs, completed: true, result: 'missedRing',
        });
        this.st.status = 'done';
        WakeLock.remove('nap');
        this.save();
        toast('브라우저가 정지된 동안 파워냅 시간이 끝났습니다.', 'err', 6000);
      }
      this.render();
    },
    onRingDismissed(s, result) {
      History.add({
        type: 'nap', name: `파워냅 ${fmtDur(this.st.restMs)}`, plannedMs: this.st.totalMs, restMs: this.st.restMs, prepMs: this.st.prepMs,
        startedAt: this.st.startedAt, endedAt: this.st.endAt, actualMs: this.st.totalMs, completed: true, result: result === 'timeout' ? 'timeout' : 'completed',
      });
      this.st.status = 'done';
      WakeLock.remove('nap');
      this.save(); this.render();
    },
    render(now = Date.now()) {
      const st = this.st;
      const total = (st.status === 'idle' || st.status === 'done') ? st.restMs + st.prepMs : st.totalMs;
      const rem = this.remaining(now);
      const elapsed = st.status === 'done' || st.status === 'ringing' ? total : total - rem;
      const frac = total ? clamp(elapsed / total, 0, 1) : 0;

      // 원형 진행률
      const prog = $('#napProgress');
      prog.style.strokeDasharray = `${NAP_C}`;
      prog.style.strokeDashoffset = `${NAP_C * frac}`;
      const prepFrac = total ? st.prepMs / total : 0;
      const prepArc = $('#napPrepArc');
      prepArc.style.strokeDasharray = `${NAP_C * prepFrac} ${NAP_C}`;
      prepArc.style.display = prepFrac > 0 && st.status !== 'done' ? '' : 'none';
      const ang = (1 - frac) * 2 * Math.PI;
      const tip = $('#napTip');
      tip.setAttribute('cx', (160 + 140 * Math.cos(ang)).toFixed(2));
      tip.setAttribute('cy', (160 + 140 * Math.sin(ang)).toFixed(2));
      tip.style.opacity = frac >= 1 ? 0 : 1;

      const ring = $('#napRing');
      ring.classList.toggle('running', st.status === 'running');
      ring.classList.toggle('paused', st.status === 'paused');
      ring.classList.toggle('ending', st.status === 'running' && rem <= 60000);
      ring.classList.toggle('final', st.status === 'running' && rem <= 10000);
      ring.classList.toggle('done', st.status === 'done' || st.status === 'ringing');
      ring.style.setProperty('--breath', (4 + 6 * frac).toFixed(1) + 's'); // 시간이 지날수록 호흡이 느려짐

      $('#napTime').textContent = fmtTimer(rem);
      let phase = '준비됨', sub = `${fmtDur(total)} 후 알람`;
      if (st.status === 'running') {
        if (elapsed < st.prepMs) { phase = '잠들 준비 중'; sub = `휴식 시작까지 ${fmtTimer(st.prepMs - elapsed)}`; }
        else { phase = '휴식 중'; sub = `종료 예정 ${fmtTime(st.endAt)}`; }
        if (rem <= 60000) phase = '곧 일어날 시간';
      } else if (st.status === 'paused') { phase = '일시정지'; sub = 'Space 또는 재개 버튼으로 계속'; }
      else if (st.status === 'ringing') { phase = '기상 시간!'; sub = '알람을 꺼 주세요'; }
      else if (st.status === 'done') { phase = '완료'; sub = '개운한 시간 되세요 · 다시 시작하려면 시작'; }
      $('#napPhase').textContent = phase;
      $('#napSub').textContent = sub;

      $('#napStart').hidden = !(st.status === 'idle' || st.status === 'done');
      $('#napPause').hidden = st.status !== 'running';
      $('#napResume').hidden = st.status !== 'paused';
      $('#napStart').disabled = st.status === 'ringing';
      $('#napReset').disabled = st.status === 'idle';
      $('#napStop').disabled = !this.active;

      const restMin = st.restMs / 60000;
      $$('[data-nap-preset]').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.napPreset) === restMin);
        b.disabled = this.active;
      });
      const mi = $('#napMin'), se = $('#napSec');
      if (document.activeElement !== mi && document.activeElement !== se) {
        mi.value = Math.floor(st.restMs / 60000); se.value = Math.round((st.restMs % 60000) / 1000);
      }
      mi.disabled = se.disabled = $('#napCustomStart').disabled = this.active;
      $('#napPrep').value = String(Math.round(st.prepMs / 60000));
      $('#napPrep').disabled = this.active;
      $('#napSummary').textContent = `휴식 ${fmtDur(st.restMs)} + 준비 ${fmtDur(st.prepMs)} = 전체 ${fmtDur(st.restMs + st.prepMs)}`;

      const qs = $('#quickNapStatus');
      if (this.active) { qs.hidden = false; qs.textContent = `${st.status === 'paused' ? '⏸' : '⏳'} 파워냅 ${fmtTimer(rem)}`; }
      else qs.hidden = true;
    },
  };

  /* ---------------------------------------------------------
     15. 취침 모드
     --------------------------------------------------------- */
  const Sleep = {
    active: false, uiTimer: null, shiftAt: 0, wentFull: false,
    enter() {
      if (this.active) return;
      this.active = true;
      $('#sleepMode').hidden = false;
      document.documentElement.style.setProperty('--sleep-dim', settings.sleepDim);
      if (settings.sleepWakeLock) WakeLock.add('sleep');
      const el = document.documentElement;
      if (el.requestFullscreen && !document.fullscreenElement && window.matchMedia('(max-width: 900px)').matches) {
        el.requestFullscreen().then(() => { this.wentFull = true; }).catch(() => {});
      }
      this.showUI();
      this.render(Date.now());
      AudioEngine.unlock();
    },
    exit() {
      if (!this.active) return;
      this.active = false;
      $('#sleepMode').hidden = true;
      WakeLock.remove('sleep');
      if (this.wentFull && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      this.wentFull = false;
    },
    showUI() {
      const m = $('#sleepMode');
      m.classList.add('show-ui');
      clearTimeout(this.uiTimer);
      this.uiTimer = setTimeout(() => m.classList.remove('show-ui'), 3500);
    },
    render(now) {
      if (!this.active) return;
      const p = TZ.parts(now);
      const r = fmtHM(p.h, p.mi);
      $('#sleepClock').textContent = (r.ampm ? r.ampm + ' ' : '') + r.text;
      $('#sleepDate').textContent = `${p.mo}월 ${p.d}일 ${WD_KO[p.wd]}요일`;
      const n = nextUpcoming();
      $('#sleepNext').textContent = n ? `${n.snooze ? '💤 스누즈' : '⏰ 다음 알람'} ${fmtDateTime(n.at)} · ${n.name}` : '예정된 알람이 없습니다';
      $('#sleepRemain').textContent = n ? `${fmtUntil(n.at - now)} 남음` : '';
      if (now - this.shiftAt > 60000) { // 화면 잔상(번인) 방지용 미세 이동
        this.shiftAt = now;
        $('#sleepInner').style.transform = `translate(${rand(-14, 14)}px, ${rand(-10, 10)}px)`;
      }
    },
  };

  /* ---------------------------------------------------------
     16. 렌더링 — 시계, 알람 목록
     --------------------------------------------------------- */
  function renderClock(now) {
    const p = TZ.parts(now);
    const r = fmtHM(p.h, p.mi);
    $('#clockAmPm').textContent = r.ampm;
    $('#clockMain').textContent = r.text;
    const sec = $('#clockSec');
    sec.hidden = !settings.showSeconds;
    sec.textContent = ':' + pad(p.s);
    $('#clockDate').textContent = `${p.y}년 ${p.mo}월 ${p.d}일 ${WD_KO[p.wd]}요일`;
  }
  function renderTzLabel() {
    $('#tzLabel').textContent = `${TZ.zone()} · ${TZ.offsetLabel()}`;
    $('#btnFormat').textContent = settings.hour12 ? '12H' : '24H';
  }
  function renderNextSummary() {
    const n = nextUpcoming();
    const el = $('#nextAlarmSummary');
    if (!n) { el.textContent = '다음 알람 없음'; return; }
    el.innerHTML = `${n.snooze ? '💤 스누즈' : '다음 알람'} <b>${esc(fmtDateTime(n.at))}</b> · ${esc(n.name)} · <span data-until="${n.at}">${esc(fmtUntil(n.at - Date.now()))} 후</span>`;
  }

  function sortedAlarms() {
    const list = alarms.slice();
    const key = settings.alarmSort;
    if (key === 'name') list.sort((a, b) => (a.name || '알람').localeCompare(b.name || '알람', 'ko'));
    else if (key === 'created') list.sort((a, b) => a.createdAt - b.createdAt);
    else if (key === 'next') {
      list.sort((a, b) => {
        const ta = a.enabled ? state.next[a.id] : null, tb = b.enabled ? state.next[b.id] : null;
        if (ta == null && tb == null) return a.hour * 60 + a.minute - (b.hour * 60 + b.minute);
        if (ta == null) return 1; if (tb == null) return -1; return ta - tb;
      });
    } else list.sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute) || a.createdAt - b.createdAt);
    return list;
  }
  function alarmNextText(a, now) {
    const snz = state.snoozes.filter(s => s.alarmId === a.id).sort((x, y) => x.at - y.at)[0];
    if (snz) return `💤 스누즈 · ${fmtTime(snz.at)} (${fmtUntil(snz.at - now)} 후)`;
    if (!a.enabled) return a.repeat.type === 'once' && a.date && nextTrigger(a, now) == null ? '지난 알람 · 꺼짐' : '꺼짐';
    const t = state.next[a.id];
    return t ? `${fmtUntil(t - now)} 후 울림` : '예정 없음';
  }
  function renderAlarms() {
    const list = $('#alarmList');
    const now = Date.now();
    $('#alarmEmpty').hidden = alarms.length > 0;
    const ringingId = Ring.current && Ring.current.alarmId;
    list.innerHTML = sortedAlarms().map(a => {
      const r = fmtHM(a.hour, a.minute);
      const days = a.repeat.type !== 'once' ? `<span class="ac-days" aria-hidden="true">${[1, 2, 3, 4, 5, 6, 0].map(d => `<i class="${repeatDays(a).includes(d) ? 'on' : ''}">${WD_KO[d]}</i>`).join('')}</span>` : '';
      const hasSnooze = state.snoozes.some(s => s.alarmId === a.id);
      return `<li class="alarm-card ${a.enabled ? '' : 'off'} ${ringingId === a.id ? 'ringing' : ''}" data-id="${esc(a.id)}">
        <div>
          <div class="ac-time">${r.ampm ? `<span class="ac-ampm">${r.ampm}</span>` : ''}${r.text}</div>
          <div class="ac-name">${esc(a.name || '알람')}</div>
          <div class="ac-meta">
            <span>${esc(repeatLabel(a))}</span>${days}
          </div>
          <div class="ac-meta">
            <span>🔔 ${esc(soundName(resolveSoundId(a.sound)))} · ${a.volume}%</span>
            ${a.gradual.enabled ? `<span>↗ ${fmtSecOpt(a.gradual.duration)}</span>` : ''}
            ${a.snooze.enabled ? `<span>💤 ${a.snooze.minutes}분×${a.snooze.maxCount}</span>` : ''}
            ${a.mission.type !== 'none' ? `<span>🧩 ${esc(MISSIONS[a.mission.type])}(${DIFF_KO[a.mission.difficulty]})</span>` : ''}
          </div>
          <div class="ac-next" data-next-for="${esc(a.id)}">${esc(alarmNextText(a, now))}</div>
        </div>
        <input type="checkbox" class="switch" data-act="toggle" ${a.enabled ? 'checked' : ''} aria-label="${esc(a.name || '알람')} ${r.ampm} ${r.text} 켜기/끄기">
        <div class="ac-actions">
          ${hasSnooze ? '<button class="btn btn-ghost" data-act="cancel-snooze">스누즈 취소</button>' : ''}
          <button class="btn btn-ghost" data-act="edit">편집</button>
          <button class="btn btn-ghost btn-danger-text" data-act="delete">삭제</button>
        </div>
      </li>`;
    }).join('');
  }
  function updateCountdowns(now) {
    $$('[data-next-for]').forEach(el => {
      const a = alarms.find(x => x.id === el.dataset.nextFor);
      if (a) el.textContent = alarmNextText(a, now);
    });
    $$('[data-until]').forEach(el => { el.textContent = fmtUntil(Number(el.dataset.until) - now) + ' 후'; });
  }

  async function toggleAlarm(a, on) {
    a.enabled = on;
    if (on && a.repeat.type === 'once' && (!a.date || nextTrigger(a, Date.now()) == null)) a.date = nearestDateFor(a.hour, a.minute);
    if (!on) state.snoozes = state.snoozes.filter(s => s.alarmId !== a.id);
    const t = Scheduler.reschedule(a);
    saveAlarms(); saveState();
    renderAlarms(); renderNextSummary();
    if (on && t) toast(`${fmtUntil(t - Date.now())} 후에 울립니다.`, 'ok');
    if (on) AudioEngine.unlock();
  }
  async function deleteAlarm(a) {
    const ok = await Confirm.open('알람 삭제', `"${a.name || '알람'}" (${fmtHMStr(a.hour, a.minute)}) 알람을 삭제할까요?`, '삭제', true);
    if (!ok) return false;
    alarms = alarms.filter(x => x.id !== a.id);
    delete state.next[a.id];
    state.snoozes = state.snoozes.filter(s => s.alarmId !== a.id);
    saveAlarms(); saveState();
    renderAlarms(); renderNextSummary();
    toast('알람을 삭제했습니다.');
    return true;
  }

  /* ---------------------------------------------------------
     17. 알람 편집기
     --------------------------------------------------------- */
  const Editor = {
    editingId: null,
    get isOpen() { return !$('#editorModal').hidden; },
    fillTimeOptions() {
      $('#edHour').innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${settings.hour12 ? `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}` : pad(h)}</option>`).join('');
      $('#edMinute').innerHTML = Array.from({ length: 60 }, (_, m) => `<option value="${m}">${pad(m)}</option>`).join('');
    },
    open(a) {
      AudioEngine.unlock();
      this.opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      this.editingId = a ? a.id : null;
      this.fillTimeOptions();
      fillSoundSelects();
      const now = Date.now();
      let d;
      if (a) d = a;
      else {
        const p = TZ.parts(now + 5 * 60000);
        const m = Math.ceil(p.mi / 5) * 5;
        d = normalizeAlarm({
          hour: (p.h + (m >= 60 ? 1 : 0)) % 24, minute: m % 60, repeat: { type: 'once' },
          mission: { type: settings.missionType, difficulty: settings.missionDifficulty },
        });
      }
      $('#edTitle').textContent = a ? '알람 편집' : '새 알람';
      $('#edHour').value = String(d.hour);
      $('#edMinute').value = String(d.minute);
      $('#edName').value = d.name;
      $$('input[name="repeat"]').forEach(r => { r.checked = r.value === d.repeat.type; });
      $$('input[name="day"]').forEach(c => { c.checked = d.repeat.days.includes(Number(c.value)); });
      $('#edDate').value = d.repeat.type === 'once' && d.date && (!a || nextTrigger(d, now) != null) ? d.date : '';
      $('#edSound').value = resolveSoundId(d.sound);
      $('#edVolume').value = d.volume;
      $('#edGradual').checked = d.gradual.enabled;
      $('#edGradualDur').value = String(GRADUAL_OPTIONS.includes(d.gradual.duration) ? d.gradual.duration : 30);
      $('#edSnooze').checked = d.snooze.enabled;
      const preset = [5, 10, 15].includes(d.snooze.minutes) ? String(d.snooze.minutes) : 'custom';
      $$('input[name="snoozeMin"]').forEach(r => { r.checked = r.value === preset; });
      $('#edSnoozeCustom').value = d.snooze.minutes;
      $('#edSnoozeMax').value = d.snooze.maxCount;
      $('#edMission').value = d.mission.type;
      $('#edMissionDiff').value = d.mission.difficulty;
      $('#edDelete').hidden = !a;
      $('#edError').hidden = true;
      $('#editorModal').hidden = false;
      this.sync();
      setTimeout(() => $('#edHour').focus(), 50);
    },
    close() {
      AudioEngine.stopPreview();
      const modal = $('#editorModal');
      if (modal.contains(document.activeElement)) document.activeElement.blur();
      modal.hidden = true;
      this.editingId = null;
      // 숨겨진 입력창에 포커스가 남아 단축키가 막히지 않도록, 편집기를 연 버튼으로 포커스를 돌려줍니다.
      if (this.opener && document.contains(this.opener) && this.opener.offsetParent !== null) this.opener.focus();
      this.opener = null;
    },
    sync() {
      const rep = ($('input[name="repeat"]:checked') || {}).value || 'once';
      $('#edDays').hidden = rep !== 'custom';
      $('#edDateRow').hidden = rep !== 'once';
      $('#edVolumeVal').textContent = $('#edVolume').value + '%';
      $('#edGradualRow').hidden = !$('#edGradual').checked;
      $('#edSnoozeOpts').hidden = !$('#edSnooze').checked;
      $('#edSnoozeCustomRow').hidden = (($('input[name="snoozeMin"]:checked') || {}).value) !== 'custom';
      $('#edMissionDiffRow').hidden = $('#edMission').value === 'none';
      this.updateCountdown();
    },
    collect() {
      const rep = ($('input[name="repeat"]:checked') || {}).value || 'once';
      const snzSel = ($('input[name="snoozeMin"]:checked') || {}).value || '5';
      const base = this.editingId ? alarms.find(a => a.id === this.editingId) : null;
      return normalizeAlarm({
        id: base ? base.id : undefined,
        createdAt: base ? base.createdAt : Date.now(),
        name: $('#edName').value.trim(),
        hour: Number($('#edHour').value), minute: Number($('#edMinute').value),
        enabled: true,
        repeat: { type: rep, days: $$('input[name="day"]:checked').map(c => Number(c.value)) },
        date: rep === 'once' ? ($('#edDate').value || null) : null,
        sound: $('#edSound').value,
        volume: Number($('#edVolume').value),
        gradual: { enabled: $('#edGradual').checked, duration: Number($('#edGradualDur').value) },
        snooze: { enabled: $('#edSnooze').checked, minutes: snzSel === 'custom' ? Number($('#edSnoozeCustom').value) : Number(snzSel), maxCount: Number($('#edSnoozeMax').value) },
        mission: { type: $('#edMission').value, difficulty: $('#edMissionDiff').value },
      });
    },
    validate(a, now = Date.now()) {
      if (a.repeat.type === 'custom' && !a.repeat.days.length) return '반복할 요일을 하나 이상 선택하세요.';
      if (a.repeat.type === 'once' && a.date && nextTrigger(a, now) == null) return '이미 지난 날짜·시각입니다. 날짜를 비우면 가장 가까운 시각으로 설정됩니다.';
      const snzSel = ($('input[name="snoozeMin"]:checked') || {}).value;
      if (snzSel === 'custom') {
        const v = Number($('#edSnoozeCustom').value);
        if (!Number.isInteger(v) || v < 1 || v > 60) return '스누즈 간격은 1~60분 사이의 정수로 입력하세요.';
      }
      const mx = Number($('#edSnoozeMax').value);
      if (a.snooze.enabled && (!Number.isInteger(mx) || mx < 1 || mx > 10)) return '스누즈 최대 반복 횟수는 1~10회 사이로 입력하세요.';
      return null;
    },
    updateCountdown() {
      if (!this.isOpen) return;
      const a = this.collect();
      const now = Date.now();
      if (a.repeat.type === 'once' && !a.date) a.date = nearestDateFor(a.hour, a.minute, now);
      if (a.repeat.type === 'custom' && !a.repeat.days.length) { $('#edCountdown').textContent = '요일을 선택하세요'; return; }
      const t = nextTrigger(a, now);
      $('#edCountdown').textContent = t ? `${fmtUntil(t - now)} 후 울림 · ${fmtDateTime(t, true)}` : '이미 지난 시각입니다';
    },
    save() {
      const a = this.collect();
      const err = this.validate(a);
      if (err) { const e = $('#edError'); e.textContent = err; e.hidden = false; return; }
      if (a.repeat.type === 'once' && !a.date) a.date = nearestDateFor(a.hour, a.minute);
      const idx = alarms.findIndex(x => x.id === a.id);
      if (idx >= 0) alarms[idx] = a; else alarms.push(a);
      state.snoozes = state.snoozes.filter(s => s.alarmId !== a.id);
      const t = Scheduler.reschedule(a);
      saveAlarms(); saveState();
      renderAlarms(); renderNextSummary();
      AudioEngine.prefetch(a.sound);
      this.close();
      toast(t ? `알람 저장됨 · ${fmtUntil(t - Date.now())} 후에 울립니다.` : '알람을 저장했습니다.', 'ok');
    },
  };

  /* ---------------------------------------------------------
     18. 기록 화면 — 통계, 차트, 표
     --------------------------------------------------------- */
  const RESULT_KO = {
    dismissed: ['정상 종료', 'res-ok'], forced: ['강제 중지', 'res-warn'], timeout: ['자동 종료', 'res-warn'],
    missed: ['놓침', 'res-bad'], completed: ['완료', 'res-ok'], stopped: ['중간 종료', 'res-warn'], missedRing: ['완료(알림 없음)', 'res-warn'],
  };
  let historyCache = [];
  async function renderHistory() {
    const recs = (await History.all()).sort((a, b) => (b.startedAt || b.scheduledAt || 0) - (a.startedAt || a.scheduledAt || 0));
    historyCache = recs;
    const now = Date.now();
    const tp = TZ.parts(now);
    const todayKey = `${tp.y}-${pad(tp.mo)}-${pad(tp.d)}`;
    const mondayOf = ms => { const p = TZ.parts(ms); const m = TZ.addDays(p.y, p.mo, p.d, -((p.wd + 6) % 7)); return `${m.y}-${pad(m.mo)}-${pad(m.d)}`; };
    const thisWeek = mondayOf(now);
    const ts = r => r.startedAt || r.scheduledAt || r.createdAt;
    const rang = recs.filter(r => r.type === 'alarm' && r.result !== 'missed');
    const naps = recs.filter(r => r.type === 'nap');
    const todayAlarms = rang.filter(r => TZ.dateKey(ts(r)) === todayKey).length;
    const weekAlarms = rang.filter(r => mondayOf(ts(r)) === thisWeek).length;
    const napAvg = naps.length ? naps.reduce((s, r) => s + (r.actualMs || 0), 0) / naps.length : 0;
    const snzAvg = rang.length ? rang.reduce((s, r) => s + (r.snoozeCount || 0), 0) / rang.length : 0;
    const withMission = rang.filter(r => r.missionCompleted !== null && r.missionCompleted !== undefined);
    const missionRate = withMission.length ? Math.round(withMission.filter(r => r.missionCompleted).length / withMission.length * 100) : null;
    const missed = recs.filter(r => r.result === 'missed').length;
    const stat = (label, value, unit = '') => `<div class="stat"><div class="stat-label">${label}</div><div class="stat-value">${value}${unit ? `<small>${unit}</small>` : ''}</div></div>`;
    $('#statGrid').innerHTML = [
      stat('오늘 알람', todayAlarms, '회'),
      stat('이번 주 알람', weekAlarms, '회'),
      stat('파워냅 사용', naps.length, '회'),
      stat('평균 파워냅 시간', naps.length ? fmtDur(napAvg) : '—'),
      stat('알람당 평균 스누즈', rang.length ? snzAvg.toFixed(1) : '—', rang.length ? '회' : ''),
      stat('미션 성공률', missionRate == null ? '—' : missionRate, missionRate == null ? '' : '%'),
      stat('놓친 알람', missed, '회'),
    ].join('');

    // 최근 7일 (설정된 시간대 기준)
    const dayLabels = [], dayKeys = [];
    for (let k = 6; k >= 0; k--) {
      const d = TZ.addDays(tp.y, tp.mo, tp.d, -k);
      dayKeys.push(`${d.y}-${pad(d.mo)}-${pad(d.d)}`);
      dayLabels.push(k === 0 ? '오늘' : `${d.mo}/${d.d}(${WD_KO[d.wd]})`);
    }
    const countBy = (list, keyFn, keys) => keys.map(k => list.filter(r => keyFn(ts(r)) === k).length);
    renderBarChart($('#chartDaily'), dayLabels, [
      { name: '알람', cls: 'bar-1', color: 'var(--series-1)', values: countBy(rang, ms => TZ.dateKey(ms), dayKeys) },
      { name: '파워냅', cls: 'bar-2', color: 'var(--series-2)', values: countBy(naps, ms => TZ.dateKey(ms), dayKeys) },
    ], '최근 7일 일별 사용 횟수');

    // 최근 8주 (월요일 시작)
    const wkKeys = [], wkLabels = [];
    const [my, mm, md] = thisWeek.split('-').map(Number);
    for (let k = 7; k >= 0; k--) {
      const d = TZ.addDays(my, mm, md, -7 * k);
      wkKeys.push(`${d.y}-${pad(d.mo)}-${pad(d.d)}`);
      wkLabels.push(k === 0 ? '이번 주' : `${d.mo}/${d.d}~`);
    }
    renderBarChart($('#chartWeekly'), wkLabels, [
      { name: '알람', cls: 'bar-1', color: 'var(--series-1)', values: countBy(rang, mondayOf, wkKeys) },
      { name: '파워냅', cls: 'bar-2', color: 'var(--series-2)', values: countBy(naps, mondayOf, wkKeys) },
    ], '최근 8주 주간 사용 횟수');

    renderHistoryTable();
  }
  function renderHistoryTable() {
    const f = $('#historyFilter').value;
    const rows = historyCache.filter(r => f === 'all' || r.type === f).slice(0, 50);
    $('#historyEmpty').hidden = rows.length > 0;
    $('#historyTable').hidden = rows.length === 0;
    $('#historyTable tbody').innerHTML = rows.map(r => {
      const [label, cls] = RESULT_KO[r.result] || [r.result || '—', ''];
      const mission = r.type === 'nap' ? '—' : (!r.missionType || r.missionType === 'none' ? '없음' : `${MISSIONS[r.missionType] || r.missionType} ${r.missionCompleted === true ? '✅' : r.missionCompleted === false ? '❌' : ''}`);
      const sched = r.type === 'nap' ? `${fmtDur(r.plannedMs || 0)} 예정` : fmtDateTime(r.scheduledAt, true);
      const name = r.type === 'nap' && r.actualMs ? `${r.name} · 실제 ${fmtDur(r.actualMs)}` : r.name;
      return `<tr>
        <td><span class="tag ${r.type === 'nap' ? 'tag-nap' : 'tag-alarm'}">${r.type === 'nap' ? '파워냅' : '알람'}</span></td>
        <td>${esc(name)}</td>
        <td>${esc(sched)}</td>
        <td>${esc(r.startedAt ? fmtDateTime(r.startedAt, true) : '—')}</td>
        <td>${esc(r.endedAt ? fmtTime(r.endedAt, true) : '—')}</td>
        <td>${r.type === 'nap' ? '—' : (r.snoozeCount || 0) + '회'}</td>
        <td>${esc(mission)}</td>
        <td class="${cls}">${esc(label)}</td>
      </tr>`;
    }).join('');
  }

  /** 묶음 막대 그래프 (SVG). 호버/포커스 시 툴팁, '표로 보기'로 접근성 확보 */
  function renderBarChart(el, labels, series, title) {
    const W = Math.max(300, Math.round(el.clientWidth || 520)), H = 230;
    const m = { t: 14, r: 6, b: 30, l: 30 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const maxV = Math.max(0, ...series.flatMap(s => s.values));
    const step = maxV <= 4 ? 1 : maxV <= 10 ? 2 : maxV <= 25 ? 5 : Math.ceil(maxV / 5 / 5) * 5;
    const top = Math.max(step * Math.ceil(maxV / step), step * 2);
    const y = v => m.t + ih - (v / top) * ih;
    const gw = iw / labels.length;
    const n = series.length, gap = 2;
    const bw = Math.max(4, Math.min(20, (gw * 0.62 - gap * (n - 1)) / n));
    const rounded = (x, yy, w, hgt) => {
      const r = Math.min(4, hgt, w / 2);
      return `M${x},${yy + hgt}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + w - r}Q${x + w},${yy} ${x + w},${yy + r}V${yy + hgt}Z`;
    };
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">`;
    for (let v = 0; v <= top; v += step) {
      svg += `<line class="grid-line" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
      svg += `<text class="axis-text" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
    }
    labels.forEach((lab, i) => {
      const gx = m.l + i * gw;
      const x0 = gx + (gw - (bw * n + gap * (n - 1))) / 2;
      series.forEach((s, j) => {
        const v = s.values[i];
        if (v > 0) { const hh = Math.max(2, (v / top) * ih); svg += `<path class="${s.cls}" d="${rounded(x0 + j * (bw + gap), m.t + ih - hh, bw, hh)}"/>`; }
      });
      const short = labels.length > 7 || W < 420 ? lab.replace(/\(.\)/, '') : lab;
      svg += `<text class="axis-text" x="${gx + gw / 2}" y="${H - 10}" text-anchor="middle">${esc(short)}</text>`;
      svg += `<rect class="hit" x="${gx}" y="${m.t}" width="${gw}" height="${ih}" data-i="${i}" tabindex="0" aria-label="${esc(lab)}: ${series.map(s => `${s.name} ${s.values[i]}회`).join(', ')}"/>`;
    });
    svg += '</svg>';
    const table = `<table class="table chart-table" hidden><thead><tr><th>기간</th>${series.map(s => `<th>${s.name}</th>`).join('')}</tr></thead><tbody>${labels.map((l, i) => `<tr><td>${esc(l)}</td>${series.map(s => `<td>${s.values[i]}회</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const showTable = el.dataset.table === '1';
    el.innerHTML = svg + table;
    el.querySelector('svg').style.display = showTable ? 'none' : '';
    el.querySelector('table').hidden = !showTable;
    const tip = $('#chartTooltip');
    const showTip = (i, cx, cy) => {
      tip.innerHTML = `<b>${esc(labels[i])}</b>${series.map(s => `<div><i style="background:${s.color}"></i>${s.name} ${s.values[i]}회</div>`).join('')}`;
      tip.hidden = false;
      const r = tip.getBoundingClientRect();
      tip.style.left = clamp(cx + 14, 8, window.innerWidth - r.width - 8) + 'px';
      tip.style.top = clamp(cy - r.height - 10, 8, window.innerHeight - r.height - 8) + 'px';
    };
    $$('.hit', el).forEach(h => {
      const i = Number(h.dataset.i);
      h.addEventListener('pointermove', e => showTip(i, e.clientX, e.clientY));
      h.addEventListener('pointerdown', e => showTip(i, e.clientX, e.clientY));
      h.addEventListener('pointerleave', () => { tip.hidden = true; });
      h.addEventListener('focus', () => { const b = h.getBoundingClientRect(); showTip(i, b.left + b.width / 2, b.top + 30); });
      h.addEventListener('blur', () => { tip.hidden = true; });
    });
  }

  /* ---------------------------------------------------------
     19. 설정 화면 연결
     --------------------------------------------------------- */
  function buildStaticOptions() {
    $('#napPrep').innerHTML = Array.from({ length: 16 }, (_, i) => `<option value="${i}">${i === 0 ? '없음 (0분)' : i + '분'}</option>`).join('');
    $$('[data-duration-select]').forEach(s => { s.innerHTML = GRADUAL_OPTIONS.map(v => `<option value="${v}">${fmtSecOpt(v)}</option>`).join(''); });
    $$('[data-mission-select]').forEach(s => { s.innerHTML = Object.entries(MISSIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join(''); });
  }
  function syncSettingsUI() {
    $$('[data-setting]').forEach(inp => {
      const v = settings[inp.dataset.setting];
      if (inp.type === 'checkbox') inp.checked = !!v;
      else if (inp.type === 'radio') inp.checked = String(v) === inp.value;
      else if (document.activeElement !== inp || inp.type === 'range') {
        if (inp.tagName === 'SELECT' && inp.hasAttribute('data-sound-select')) inp.value = resolveSoundId(v);
        else inp.value = String(v);
      }
    });
    $$('[data-out]').forEach(o => { o.textContent = settings[o.dataset.out] + '%'; });
    $('#alarmSort').value = settings.alarmSort;
  }
  function applyTheme() {
    document.documentElement.dataset.theme = settings.theme;
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.content = settings.theme === 'dark' ? '#070a14' : '#f2f4fa';
  }
  function setSetting(key, value) {
    settings[key] = value;
    saveSettings();
    switch (key) {
      case 'theme': applyTheme(); if (document.body.dataset.view === 'history') renderHistory(); break;
      case 'hour12': renderAll(); break;
      case 'showSeconds': renderClock(Date.now()); break;
      case 'timezone': TZ.cache.clear(); Scheduler.rescheduleAll(); renderAll(); toast(`시간대: ${TZ.zone()} (${TZ.offsetLabel()})`); break;
      case 'masterVolume': AudioEngine.setMaster(); break;
      case 'keepAwake': if (value) WakeLock.add('manual'); else WakeLock.remove('manual'); break;
      case 'napWakeLock': if (Nap.active && value) WakeLock.add('nap'); else if (!value) WakeLock.remove('nap'); break;
      case 'sleepWakeLock': if (Sleep.active) { if (value) WakeLock.add('sleep'); else WakeLock.remove('sleep'); } break;
      case 'sleepDim': document.documentElement.style.setProperty('--sleep-dim', value); break;
      case 'alarmSort': renderAlarms(); break;
      case 'defaultSound': case 'napSound': AudioEngine.prefetch(value); break;
    }
    syncSettingsUI();
  }
  function bindSettings() {
    $$('[data-setting]').forEach(inp => {
      const evt = inp.type === 'range' ? 'input' : 'change';
      inp.addEventListener(evt, () => {
        const key = inp.dataset.setting;
        let v;
        if (inp.type === 'checkbox') v = inp.checked;
        else if (inp.type === 'radio') { if (!inp.checked) return; v = inp.value; }
        else v = inp.value;
        if (inp.dataset.type === 'number') {
          v = Number(v);
          if (!Number.isFinite(v)) { syncSettingsUI(); return; }
          if (inp.min !== '') v = Math.max(Number(inp.min), v);
          if (inp.max !== '') v = Math.min(Number(inp.max), v);
          if (inp.type === 'number') v = Math.round(v);
        }
        if (inp.dataset.type === 'bool') v = v === 'true' || v === true;
        setSetting(key, v);
      });
    });
  }

  async function renderCustomSounds() {
    const ul = $('#customSoundList');
    if (!customSounds.length) { ul.innerHTML = '<li class="smeta">업로드한 음원이 없습니다.</li>'; return; }
    ul.innerHTML = customSounds.map(s => `<li data-sid="${esc(s.id)}">
      <div class="grow"><div class="sname">${esc(s.name)}</div><div class="smeta">${(s.size / 1024 / 1024).toFixed(2)} MB · ${esc((s.type || '').replace('audio/', '') || 'audio')}</div></div>
      <button class="btn btn-ghost" data-sact="preview">미리 듣기</button>
      <button class="btn btn-ghost" data-sact="rename">이름</button>
      <button class="btn btn-ghost btn-danger-text" data-sact="delete">삭제</button>
    </li>`).join('');
  }
  async function handleUpload(file) {
    if (!file) return;
    const okType = /audio\/(mpeg|mp3|wav|x-wav|wave|vnd\.wave)/i.test(file.type) || /\.(mp3|wav)$/i.test(file.name);
    if (!okType) { toast('MP3 또는 WAV 파일만 업로드할 수 있습니다.', 'err'); return; }
    if (file.size > 20 * 1024 * 1024) { toast('파일이 너무 큽니다. 20MB 이하만 가능합니다.', 'err'); return; }
    let data;
    try { data = await file.arrayBuffer(); } catch (e) { toast('파일을 읽지 못했습니다.', 'err'); return; }
    try { if (AudioEngine.ensure()) await AudioEngine.decode(data.slice(0)); }
    catch (e) { toast('재생할 수 없는 오디오 파일입니다. 다른 파일을 선택하세요.', 'err'); return; }
    const id = uid();
    const name = ($('#soundUploadName').value.trim() || file.name.replace(/\.[^.]+$/, '')).slice(0, 40);
    const rec = { id, name, type: file.type || (/\.wav$/i.test(file.name) ? 'audio/wav' : 'audio/mpeg'), size: file.size, data, createdAt: Date.now() };
    try { await DB.put('sounds', rec); }
    catch (e) { toast('음원 저장에 실패했습니다. 브라우저 저장 공간을 확인하세요.', 'err'); return; }
    customSounds.push({ id, name, type: rec.type, size: rec.size, createdAt: rec.createdAt });
    $('#soundUploadName').value = '';
    fillSoundSelects(); renderCustomSounds(); renderAlarms();
    toast(`"${name}" 음원을 저장했습니다.${DB.ok ? '' : ' (임시 저장: 새로고침하면 사라집니다)'}`, 'ok');
  }
  async function renameSound(sid) {
    const li = $(`[data-sid="${CSS.escape(sid)}"]`);
    const s = customSounds.find(x => x.id === sid);
    if (!li || !s) return;
    const box = $('.sname', li);
    box.innerHTML = `<input type="text" maxlength="40" value="${esc(s.name)}" aria-label="새 음원 이름">`;
    const inp = $('input', box);
    inp.focus(); inp.select();
    let saved = false;
    const commit = async () => {
      if (saved) return; saved = true;
      const name = inp.value.trim().slice(0, 40);
      if (name && name !== s.name) {
        const rec = await DB.get('sounds', sid);
        if (rec) { rec.name = name; await DB.put('sounds', rec); }
        s.name = name;
        fillSoundSelects(); renderAlarms();
        toast('이름을 바꿨습니다.', 'ok');
      }
      renderCustomSounds();
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') { saved = true; e.stopPropagation(); renderCustomSounds(); } });
    inp.addEventListener('blur', commit);
  }
  async function deleteSound(sid) {
    const s = customSounds.find(x => x.id === sid);
    if (!s) return;
    const key = 'custom:' + sid;
    const users = alarms.filter(a => a.sound === key);
    const ok = await Confirm.open('음원 삭제', `"${s.name}" 음원을 삭제할까요?${users.length ? `\n이 음원을 쓰는 알람 ${users.length}개는 기본 소리로 바뀝니다.` : ''}`, '삭제', true);
    if (!ok) return;
    try { await DB.del('sounds', sid); } catch (e) { toast('삭제하지 못했습니다.', 'err'); return; }
    AudioEngine.forget(key);
    customSounds = customSounds.filter(x => x.id !== sid);
    if (settings.defaultSound === key) settings.defaultSound = DEFAULT_SETTINGS.defaultSound;
    if (settings.napSound === key) settings.napSound = DEFAULT_SETTINGS.napSound;
    users.forEach(a => { a.sound = settings.defaultSound; });
    saveSettings(); saveAlarms();
    fillSoundSelects(); renderCustomSounds(); renderAlarms(); syncSettingsUI();
    toast('음원을 삭제했습니다.');
  }

  // 내보내기 / 가져오기 / 초기화
  function exportData() {
    const data = { app: 'smart-alarm', version: 1, exportedAt: new Date().toISOString(), alarms, settings };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const p = TZ.parts(Date.now());
    a.href = url; a.download = `smart-alarm-backup-${p.y}${pad(p.mo)}${pad(p.d)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('알람 설정을 내보냈습니다.', 'ok');
  }
  async function importData(file) {
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { toast('올바른 JSON 파일이 아닙니다.', 'err'); return; }
    if (!data || data.app !== 'smart-alarm' || !Array.isArray(data.alarms)) { toast('Smart Alarm 백업 파일이 아닙니다.', 'err'); return; }
    const ok = await Confirm.open('설정 가져오기', `알람 ${data.alarms.length}개와 환경설정을 가져옵니다.\n현재 알람 목록은 가져온 내용으로 바뀝니다.`, '가져오기');
    if (!ok) return;
    const keepNotice = settings.noticeDismissed;
    if (data.settings && typeof data.settings === 'object') settings = sanitizeSettings(data.settings);
    settings.noticeDismissed = keepNotice;
    saveSettings();
    const seen = new Set();
    alarms = data.alarms.map(normalizeAlarm).map(a => { if (seen.has(a.id)) a.id = uid(); seen.add(a.id); return a; });
    alarms.forEach(a => { if (a.enabled && a.repeat.type === 'once' && (!a.date || nextTrigger(a, Date.now()) == null)) a.enabled = false; });
    state.next = {}; state.snoozes = [];
    Scheduler.rescheduleAll();
    applyTheme(); TZ.cache.clear(); fillSoundSelects(); renderAll();
    if (settings.keepAwake) WakeLock.add('manual'); else WakeLock.remove('manual');
    const missing = alarms.filter(a => !soundExists(a.sound)).length;
    toast(`가져오기 완료 · 알람 ${alarms.length}개${missing ? ` (음원 없는 알람 ${missing}개는 기본 소리로 재생)` : ''}`, 'ok', 5000);
  }
  async function clearHistory() {
    const ok = await Confirm.open('기록 삭제', '알람·파워냅 실행 기록을 모두 삭제할까요? 되돌릴 수 없습니다.', '삭제', true);
    if (!ok) return;
    await DB.clear('history');
    renderHistory();
    toast('실행 기록을 삭제했습니다.');
  }
  async function resetSettings() {
    const ok = await Confirm.open('설정 초기화', '환경설정을 기본값으로 되돌립니다. 알람과 기록, 음원은 유지됩니다.', '초기화', true);
    if (!ok) return;
    settings = Object.assign({}, DEFAULT_SETTINGS, { noticeDismissed: true });
    saveSettings();
    applyTheme(); TZ.cache.clear(); Scheduler.rescheduleAll();
    WakeLock.remove('manual');
    Nap.st.restMs = settings.napRestMs; Nap.st.prepMs = 0; if (!Nap.active) Nap.save();
    fillSoundSelects(); renderAll();
    toast('설정을 초기화했습니다.', 'ok');
  }
  async function resetAll() {
    const ok = await Confirm.open('모든 데이터 삭제', '알람, 설정, 기록, 업로드한 음원을 모두 삭제하고 처음 상태로 돌아갑니다. 되돌릴 수 없습니다.', '모두 삭제', true);
    if (!ok) return;
    Object.values(KEYS).forEach(k => { try { localStorage.removeItem(k); } catch (e) { /* 무시 */ } });
    try { await DB.clear('history'); await DB.clear('sounds'); } catch (e) { /* 무시 */ }
    location.reload();
  }

  /* ---------------------------------------------------------
     20. PWA (Service Worker 등록, 설치)
     --------------------------------------------------------- */
  let deferredInstall = null;
  function isStandalone() {
    return ['standalone', 'minimal-ui', 'window-controls-overlay', 'fullscreen'].some(m => window.matchMedia(`(display-mode: ${m})`).matches) || navigator.standalone === true;
  }
  function markInstalled(v) { try { if (v) localStorage.setItem(KEYS.installed, '1'); else localStorage.removeItem(KEYS.installed); } catch (e) { /* 무시 */ } }
  function installedFlag() { try { return localStorage.getItem(KEYS.installed) === '1'; } catch (e) { return false; } }

  /* 앱 설치 권유 팝업: 앱을 열 때, 알람·파워냅이 끝난 뒤마다 표시합니다.
     알람이 울리는 중이거나 편집 중·취침 모드일 때는 끝날 때까지 기다렸다가 띄웁니다. */
  const InstallPromo = {
    pending: null, reason: null,
    get isOpen() { return !$('#installPromo').hidden; },
    shouldShow() {
      if (!/^https?:$/.test(location.protocol)) return false;   // 파일로 열면 설치 불가
      if (isStandalone()) return false;                          // 이미 앱으로 실행 중
      if (installedFlag() && !deferredInstall) return false;     // 이 기기에 이미 설치됨
      return true;
    },
    blocked() { return !!(Ring.current || Editor.isOpen || Confirm.isOpen || Sleep.active); },
    request(reason) {
      if (!this.shouldShow()) return;
      this.pending = reason;
      this.tryShow();
    },
    tryShow() {
      if (!this.pending || this.blocked()) return;
      if (!this.shouldShow()) { this.pending = null; return; }
      const r = this.pending; this.pending = null;
      this.show(r);
    },
    show(reason) {
      this.reason = reason;
      $('#promoSub').textContent = {
        open: '앱으로 설치하면 바탕화면·홈 화면에서 바로 열 수 있어요.',
        alarm: '좋은 아침이에요! ☀️ 앱으로 설치하면 다음 알람을 더 안정적으로 받을 수 있어요.',
        nap: '개운하게 쉬셨나요? 😌 앱으로 설치하면 다음 파워냅을 한 번에 시작할 수 있어요.',
      }[reason] || '앱으로 설치하면 더 편하게 쓸 수 있어요.';
      this.render();
      if (!this.isOpen) {
        $('#installPromo').hidden = false;
        setTimeout(() => { const b = deferredInstall ? $('#promoInstall') : $('#installPromo .promo-card'); if (b && this.isOpen) b.focus(); }, 60);
      }
    },
    render() {
      const can = !!deferredInstall;
      $('#promoInstall').hidden = !can;
      $('#promoManual').hidden = can;
      if (!can) $('#promoSteps').innerHTML = installSteps().map(t => `<li>${esc(t)}</li>`).join('');
    },
    hide() {
      const el = $('#installPromo');
      if (el.contains(document.activeElement)) document.activeElement.blur();
      el.hidden = true;
    },
    async install() {
      if (!deferredInstall) { this.render(); return; }
      const ev = deferredInstall;
      deferredInstall = null;
      try {
        await ev.prompt();
        const choice = await ev.userChoice;
        if (choice && choice.outcome === 'accepted') { markInstalled(true); this.hide(); toast('설치를 시작했어요. 바탕화면·홈 화면에서 Smart Alarm을 찾아보세요!', 'ok', 5000); }
        else this.render();
      } catch (e) { this.render(); }
      renderInstallStatus();
    },
  };
  function installSteps() {
    const ua = navigator.userAgent;
    if (/KAKAOTALK|Instagram|FBAN|FBAV|NAVER\(inapp|Line\//i.test(ua)) {
      return ['지금은 앱 안의 브라우저로 열려 있어요.', '⋮ 또는 공유 메뉴에서 "다른 브라우저로 열기"를 누르세요.', 'Chrome(아이폰은 Safari)에서 다시 열어 설치해 주세요.'];
    }
    const iOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (iOS) return ['화면 아래(또는 위)의 공유 버튼(□↑)을 누르세요.', '목록에서 "홈 화면에 추가"를 누르세요.', '오른쪽 위 "추가"를 누르면 끝!'];
    if (/CrOS/.test(ua)) return ['주소창 오른쪽 끝의 설치 아이콘(⊕)을 누르세요.', '안 보이면 ⋮ 메뉴 → "전송, 저장, 공유" → "Smart Alarm 설치"', '"설치"를 누르면 런처에 아이콘이 생겨요.'];
    if (/Android/.test(ua)) {
      if (/SamsungBrowser/.test(ua)) return ['아래쪽 ≡ 메뉴를 누르세요.', '"현재 페이지 추가" → "홈 화면"을 누르세요.'];
      return ['오른쪽 위 ⋮ 메뉴를 누르세요.', '"앱 설치" 또는 "홈 화면에 추가"를 누르세요.', '"설치"를 누르면 홈 화면에 아이콘이 생겨요.'];
    }
    if (/Firefox\//.test(ua)) return ['PC용 Firefox는 앱 설치를 지원하지 않아요.', 'Chrome 또는 Edge로 이 주소를 열어 설치해 주세요.'];
    if (/Edg\//.test(ua)) return ['주소창 오른쪽의 앱 설치 아이콘을 누르세요.', '안 보이면 … 메뉴 → 앱 → "이 사이트를 앱으로 설치"'];
    if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return ['메뉴 막대의 파일 → "Dock에 추가"를 누르세요. (macOS Sonoma 이상)'];
    return ['주소창 오른쪽 끝의 설치 아이콘(⊕)을 누르세요.', '안 보이면 ⋮ 메뉴 → "전송, 저장, 공유" → "Smart Alarm 설치"'];
  }
  function renderInstallStatus() {
    const el = $('#installStatus'), btn = $('#btnInstall');
    const isHttp = /^https?:$/.test(location.protocol);
    btn.hidden = !deferredInstall;
    if (isStandalone()) el.textContent = '🟢 설치된 앱으로 실행 중입니다.';
    else if (!isHttp) el.textContent = '⚠️ 파일로 열어서 설치할 수 없습니다. node server.js 실행 후 http://localhost:8080 에서 여세요.';
    else if (deferredInstall) el.textContent = '설치하면 바탕화면·홈 화면에서 독립된 창으로 실행되고, 오프라인에서도 열 수 있습니다.';
    else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) el.textContent = 'iPhone/iPad: Safari 공유 버튼 › "홈 화면에 추가"로 설치하세요.';
    else el.textContent = '브라우저 주소창의 설치 아이콘(⊕) 또는 메뉴 › "앱 설치"로 설치할 수 있습니다. (이미 설치되었거나 브라우저가 지원하지 않으면 버튼이 표시되지 않습니다)';
  }
  function setupPWA() {
    // beforeinstallprompt가 온다 = 아직 설치되지 않았다는 뜻 (설치된 앱이 있으면 Chrome은 이 이벤트를 보내지 않음)
    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; markInstalled(false); renderInstallStatus(); if (InstallPromo.isOpen) InstallPromo.render(); });
    window.addEventListener('appinstalled', () => { deferredInstall = null; markInstalled(true); InstallPromo.hide(); renderInstallStatus(); toast('앱이 설치되었습니다.', 'ok'); });
    if (isStandalone()) markInstalled(true);
    $('#btnInstall').addEventListener('click', () => InstallPromo.install());
    $('#promoInstall').addEventListener('click', () => InstallPromo.install());
    $$('[data-promo-close]').forEach(b => b.addEventListener('click', () => InstallPromo.hide()));
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('service-worker.js').catch(e => console.warn('Service Worker 등록 실패:', e && e.message));
      navigator.serviceWorker.addEventListener('message', e => {
        const d = e.data || {};
        if (d.type !== 'notification-click') return;
        window.focus();
        if (d.action === 'snooze' && Ring.current && d.tag === 'ring-' + Ring.current.id) Ring.snooze();
      });
    }
    renderInstallStatus();
  }

  /* ---------------------------------------------------------
     21. 화면 전환, 제목, 틱(시간 검사 루프)
     --------------------------------------------------------- */
  function setView(v) {
    if (!VIEWS.includes(v)) v = 'alarms';
    document.body.dataset.view = v;
    $$('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.view === v)));
    VIEWS.forEach(x => { $('#view-' + x).hidden = x !== v; });
    if (v === 'history') renderHistory();
    if (v === 'nap') Nap.render();
    if (v === 'settings') { renderNotifStatus(); WakeLock.renderStatus(); renderInstallStatus(); renderCustomSounds(); }
    $('#chartTooltip').hidden = true;
    if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
  }
  function updateTitle(now) {
    if (Ring.current) {
      Ring.titleFlip = !Ring.titleFlip;
      document.title = Ring.titleFlip ? `⏰ ${Ring.current.kind === 'nap' ? '파워냅 종료' : Ring.current.name}` : '⏰ 알람이 울리고 있습니다';
    } else if (Nap.active) {
      document.title = `${Nap.st.status === 'paused' ? '⏸' : '⏳'} ${fmtTimer(Nap.remaining(now))} · 파워냅 — Smart Alarm`;
    } else document.title = 'Smart Alarm';
  }
  function renderAll() {
    const now = Date.now();
    renderClock(now); renderTzLabel(); renderAlarms(); renderNextSummary(); Nap.render(now);
    syncSettingsUI();
    if (document.body.dataset.view === 'history') renderHistory();
    if (Editor.isOpen) Editor.updateCountdown();
  }

  let lastSec = -1, lastTickAt = Date.now(), lastDateKey = '';
  function tick() {
    const now = Date.now();
    try {
      Scheduler.check(now);
      Nap.check(now);
      Ring.checkTimeout(now);
    } catch (e) { console.error('[tick]', e); }
    if (now - lastTickAt > 10000) { // 절전·백그라운드에서 돌아옴 → 전체 갱신
      renderAlarms(); renderNextSummary();
    }
    lastTickAt = now;
    const sec = Math.floor(now / 1000);
    const visible = document.visibilityState === 'visible';
    if (visible && (document.body.dataset.view === 'nap' || Nap.active)) Nap.render(now);
    if (sec !== lastSec) {
      lastSec = sec;
      updateTitle(now);
      InstallPromo.tryShow();
      if (visible) {
        renderClock(now);
        updateCountdowns(now);
        Sleep.render(now);
        Ring.renderTime(now);
        if (Editor.isOpen && sec % 5 === 0) Editor.updateCountdown();
        const dk = TZ.dateKey(now);
        if (dk !== lastDateKey) { lastDateKey = dk; renderAlarms(); }
      }
    }
  }
  const Ticker = {
    start() {
      // 백그라운드 탭에서는 setInterval이 1분에 1번까지 늦춰질 수 있어,
      // 덜 제한되는 Web Worker 타이머로 '깨우는 신호'를 받습니다. (시간 자체는 항상 Date.now() 기준)
      try {
        const code = 'let iv=null;onmessage=function(e){if(e.data==="start"){clearInterval(iv);iv=setInterval(function(){postMessage(0)},250)}};';
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        const w = new Worker(url);
        w.onmessage = tick;
        w.postMessage('start');
        this.worker = w;
      } catch (e) { /* Worker 미지원 → 아래 setInterval만 사용 */ }
      setInterval(tick, 1000);
      document.addEventListener('visibilitychange', () => {
        tick();
        if (document.visibilityState === 'visible') { WakeLock.sync(); renderAll(); }
        else WakeLock.renderStatus();
      });
      window.addEventListener('focus', tick);
      window.addEventListener('pageshow', tick);
    },
  };

  /* ---------------------------------------------------------
     22. 이벤트 연결, 키보드 단축키
     --------------------------------------------------------- */
  function bindUI() {
    // 최초 사용자 상호작용 시 오디오 활성화
    const unlock = () => {
      if (!AudioEngine.isReady()) AudioEngine.unlock().then(ok => { if (ok && Ring.current && (!Ring.audio || Ring.audio.failed)) Ring.playAudio(); });
    };
    document.addEventListener('pointerdown', unlock, true);
    document.addEventListener('keydown', unlock, true);
    $('#btnUnlockAudio').addEventListener('click', async () => {
      const ok = await AudioEngine.unlock();
      toast(ok ? '소리가 활성화되었습니다.' : '소리를 활성화하지 못했습니다. 다시 클릭해 주세요.', ok ? 'ok' : 'err');
    });

    $$('.tab').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));
    $('#btnTheme').addEventListener('click', () => setSetting('theme', settings.theme === 'dark' ? 'light' : 'dark'));
    $('#btnFormat').addEventListener('click', () => setSetting('hour12', !settings.hour12));
    $('#btnSleep').addEventListener('click', () => Sleep.enter());
    $('#btnDismissNotice').addEventListener('click', () => { $('#firstRunNotice').hidden = true; setSetting('noticeDismissed', true); });

    // 알람
    $('#btnAddAlarm').addEventListener('click', () => Editor.open());
    $$('[data-action="add-alarm"]').forEach(b => b.addEventListener('click', () => Editor.open()));
    $('#alarmSort').addEventListener('change', e => setSetting('alarmSort', e.target.value));
    $('#alarmList').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      const card = e.target.closest('.alarm-card');
      if (!btn || !card) return;
      const a = alarms.find(x => x.id === card.dataset.id);
      if (!a) return;
      const act = btn.dataset.act;
      if (act === 'edit') Editor.open(a);
      else if (act === 'delete') deleteAlarm(a);
      else if (act === 'cancel-snooze') {
        state.snoozes = state.snoozes.filter(s => s.alarmId !== a.id);
        saveState(); renderAlarms(); renderNextSummary(); toast('스누즈를 취소했습니다.');
      }
    });
    $('#alarmList').addEventListener('change', e => {
      if (e.target.dataset.act !== 'toggle') return;
      const card = e.target.closest('.alarm-card');
      const a = card && alarms.find(x => x.id === card.dataset.id);
      if (a) toggleAlarm(a, e.target.checked);
    });

    // 편집기
    $('#alarmForm').addEventListener('submit', e => { e.preventDefault(); Editor.save(); });
    $('#alarmForm').addEventListener('input', () => { $('#edError').hidden = true; Editor.sync(); });
    $('#alarmForm').addEventListener('change', () => Editor.sync());
    $$('#editorModal [data-close-modal]').forEach(b => b.addEventListener('click', () => Editor.close()));
    $('#edDelete').addEventListener('click', async () => {
      const a = alarms.find(x => x.id === Editor.editingId);
      if (a && await deleteAlarm(a)) Editor.close();
    });

    // 확인 대화상자
    $('#confirmOk').addEventListener('click', () => Confirm.close(true));
    $('#confirmCancel').addEventListener('click', () => Confirm.close(false));

    // 미리 듣기 (모든 data-preview-for 버튼 공통)
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-preview-for]');
      if (!b) return;
      e.preventDefault();
      const sel = document.getElementById(b.dataset.previewFor);
      const volInp = b.dataset.previewVolume && document.getElementById(b.dataset.previewVolume);
      const vol = volInp ? Number(volInp.value) : 80;
      AudioEngine.togglePreview(sel.value, effectiveVolume(vol), b);
    });

    // 울림 화면
    $('#ringDismiss').addEventListener('click', () => Ring.onDismissClick());
    $('#ringSnooze').addEventListener('click', () => Ring.snooze());
    $('#ringRetryAudio').addEventListener('click', async () => { await AudioEngine.unlock(); Ring.playAudio(); });
    const force = $('#ringForce');
    force.addEventListener('pointerdown', e => Force.start(e));
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => force.addEventListener(ev, () => Force.cancel()));
    force.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); Force.start(); } });
    force.addEventListener('keyup', e => { if (e.key === 'Enter' || e.key === ' ') Force.cancel(); });
    force.addEventListener('contextmenu', e => e.preventDefault());

    // 파워냅
    $('#napStart').addEventListener('click', () => Nap.start());
    $('#napPause').addEventListener('click', () => Nap.pause());
    $('#napResume').addEventListener('click', () => Nap.resume());
    $('#napReset').addEventListener('click', () => Nap.reset());
    $('#napStop').addEventListener('click', () => Nap.stop());
    $$('[data-nap-preset]').forEach(b => b.addEventListener('click', () => Nap.setRest(Number(b.dataset.napPreset) * 60000)));
    const customMs = () => {
      let m = Math.floor(num($('#napMin').value, 0)), s = Math.floor(num($('#napSec').value, 0));
      m = clamp(m, 0, 30); s = clamp(s, 0, 59);
      let ms = (m * 60 + s) * 1000;
      if (ms > NAP_MAX_MS) { ms = NAP_MAX_MS; toast('파워냅은 최대 30분까지 설정할 수 있습니다.'); }
      if (ms < NAP_MIN_MS) { ms = NAP_MIN_MS; toast('최소 10초 이상으로 설정하세요.'); }
      return ms;
    };
    ['#napMin', '#napSec'].forEach(id => $(id).addEventListener('change', () => Nap.setRest(customMs())));
    $('#napCustomStart').addEventListener('click', () => { if (Nap.setRest(customMs())) Nap.start(); });
    $('#napPrep').addEventListener('change', e => Nap.setPrep(Number(e.target.value)));
    $$('[data-quick-nap]').forEach(b => b.addEventListener('click', async () => {
      if (Nap.active) {
        const ok = await Confirm.open('파워냅 다시 시작', '진행 중인 파워냅을 종료하고 새로 시작할까요?', '새로 시작');
        if (!ok) return;
      }
      Nap.start(Number(b.dataset.quickNap) * 60000);
      setView('nap');
    }));
    $('#quickNapStatus').addEventListener('click', () => setView('nap'));

    // 기록
    $('#historyFilter').addEventListener('change', renderHistoryTable);
    $('#btnClearHistory').addEventListener('click', clearHistory);
    $('#btnClearHistory2').addEventListener('click', clearHistory);
    $$('[data-table-toggle]').forEach(b => b.addEventListener('click', () => {
      const el = document.getElementById(b.dataset.tableToggle);
      const on = el.dataset.table !== '1';
      el.dataset.table = on ? '1' : '0';
      b.textContent = on ? '그래프로 보기' : '표로 보기';
      el.querySelector('svg').style.display = on ? 'none' : '';
      el.querySelector('table').hidden = !on;
    }));
    let resizeT;
    window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (document.body.dataset.view === 'history') renderHistory(); }, 200); });

    // 설정
    bindSettings();
    $('#soundUpload').addEventListener('change', e => { handleUpload(e.target.files[0]); e.target.value = ''; });
    $('#customSoundList').addEventListener('click', e => {
      const b = e.target.closest('[data-sact]');
      const li = e.target.closest('[data-sid]');
      if (!b || !li) return;
      const sid = li.dataset.sid;
      if (b.dataset.sact === 'preview') AudioEngine.togglePreview('custom:' + sid, effectiveVolume(80), b);
      else if (b.dataset.sact === 'rename') renameSound(sid);
      else if (b.dataset.sact === 'delete') deleteSound(sid);
    });
    $('#btnRestoreSound').addEventListener('click', () => {
      ['defaultSound', 'napSound', 'napVolume', 'masterVolume', 'maxVolume', 'loop', 'gradualEnabled', 'gradualDuration'].forEach(k => { settings[k] = DEFAULT_SETTINGS[k]; });
      saveSettings(); AudioEngine.setMaster(); fillSoundSelects(); syncSettingsUI();
      toast('기본 사운드 설정으로 복원했습니다.', 'ok');
    });
    $('#btnMissionTry').addEventListener('click', () => Ring.test());
    $('#btnNotifRequest').addEventListener('click', () => Notify.request());
    $('#btnNotifTest').addEventListener('click', async () => {
      const ok = await Notify.show('Smart Alarm 테스트', '알림이 정상적으로 표시됩니다. ⏰', { tag: 'test' });
      toast(ok ? '테스트 알림을 보냈습니다.' : '알림을 표시하지 못했습니다.', ok ? 'ok' : 'err');
    });
    $('#btnExport').addEventListener('click', exportData);
    $('#importFile').addEventListener('change', e => { importData(e.target.files[0]); e.target.value = ''; });
    $('#btnResetSettings').addEventListener('click', resetSettings);
    $('#btnResetAll').addEventListener('click', resetAll);

    // 취침 모드
    const sm = $('#sleepMode');
    ['pointermove', 'pointerdown'].forEach(ev => sm.addEventListener(ev, () => Sleep.showUI()));
    $('#sleepExit').addEventListener('click', () => Sleep.exit());

    // 다른 탭에서 바뀐 데이터 동기화
    window.addEventListener('storage', e => {
      if (e.key === KEYS.alarms) { const raw = loadJSON(KEYS.alarms, []); alarms = Array.isArray(raw) ? raw.map(normalizeAlarm) : []; renderAlarms(); renderNextSummary(); }
      else if (e.key === KEYS.state) { const ringing = state.ringing; state = loadState(); state.ringing = ringing; renderAlarms(); renderNextSummary(); }
      else if (e.key === KEYS.settings) { settings = sanitizeSettings(loadJSON(KEYS.settings, {})); applyTheme(); TZ.cache.clear(); renderAll(); }
    });

    document.addEventListener('keydown', onKeyDown);
  }

  function isTypingTarget(t) {
    if (!t || !t.closest) return false;
    if (t.isContentEditable) return true;
    const f = t.closest('input, textarea, select');
    if (!f) return false;
    if (f.tagName === 'INPUT' && ['checkbox', 'radio', 'button', 'submit', 'range'].includes(f.type)) return f.type === 'range';
    return true;
  }
  function onKeyDown(e) {
    const t = e.target;
    if (e.key === 'Escape') {
      $('#chartTooltip').hidden = true;
      if (Ring.current) {
        e.preventDefault();
        const s = Ring.current;
        if (Ring.mission) Ring.closeMission();
        else if (s.test || s.kind === 'nap' || s.alarm.mission.type === 'none') Ring.dismiss('dismissed');
        else toast('미션을 완료해야 알람이 꺼집니다. 비상시에는 강제 중지를 3초간 누르세요.');
        return;
      }
      if (InstallPromo.isOpen) { e.preventDefault(); InstallPromo.hide(); return; }
      if (Confirm.isOpen) { e.preventDefault(); Confirm.close(false); return; }
      if (Editor.isOpen) { e.preventDefault(); Editor.close(); return; }
      if (Sleep.active) { e.preventDefault(); Sleep.exit(); return; }
      return;
    }
    if (e.key === 'Enter' && Ring.mission && !isTypingTarget(t) && !(t && t.closest && t.closest('button'))) {
      e.preventDefault(); Ring.mission.submit(); return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(t)) return;
    if (Ring.current || Confirm.isOpen || Editor.isOpen || InstallPromo.isOpen) return;
    const onControl = t && t.closest && t.closest('button, a, summary, label, [role="tab"], input');
    if (e.key === ' ' || e.code === 'Space') {
      if (onControl || Sleep.active) return; // 버튼 위의 Space는 버튼 자체 클릭으로 처리
      e.preventDefault();
      Nap.toggle();
      if (document.body.dataset.view !== 'nap') toast({ running: '파워냅 진행', paused: '파워냅 일시정지', idle: '파워냅 대기' }[Nap.st.status] || '파워냅');
      return;
    }
    if (Sleep.active) return;
    const k = e.key.toLowerCase();
    if (k >= '1' && k <= '4') { setView(VIEWS[Number(k) - 1]); return; }
    if (k === 'n') { e.preventDefault(); Editor.open(); return; }
    if (k === 'b') { Sleep.enter(); return; }
    if (k === 't') { setSetting('theme', settings.theme === 'dark' ? 'light' : 'dark'); return; }
    if (k === 'h') { setSetting('hour12', !settings.hour12); return; }
  }

  /* ---------------------------------------------------------
     23. 시작
     --------------------------------------------------------- */
  async function init() {
    $('#appVersion').textContent = APP_VERSION;
    applyTheme();
    buildStaticOptions();
    Nap.load();
    bindUI();
    fillSoundSelects();
    syncSettingsUI();
    $('#firstRunNotice').hidden = !!settings.noticeDismissed;
    $('#protocolBanner').hidden = location.protocol !== 'file:';
    $('#audioBanner').hidden = !(window.AudioContext || window.webkitAudioContext);
    document.documentElement.style.setProperty('--sleep-dim', settings.sleepDim);

    const dbOk = await DB.open();
    if (!dbOk) toast('IndexedDB를 사용할 수 없어 음원과 기록이 이번 세션에만 저장됩니다.', 'err', 6000);
    await loadCustomSounds();
    fillSoundSelects();
    renderCustomSounds();

    Scheduler.init();
    Ring.restore();
    if (Nap.st.status === 'ringing' && !(Ring.current && Ring.current.kind === 'nap') && !Ring.queue.some(s => s.kind === 'nap')) Nap.onRingDismissed({}, 'timeout');

    const params = new URLSearchParams(location.search);
    setView((location.hash || '').slice(1) || 'alarms');
    renderAll();
    if (settings.keepAwake) WakeLock.add('manual');
    if (Nap.st.status === 'running' && settings.napWakeLock) WakeLock.add('nap');
    WakeLock.renderStatus();
    renderNotifStatus();
    setupPWA();
    Ticker.start();
    tick();

    // 앱 바로가기 (manifest shortcuts)
    const napParam = Number(params.get('nap'));
    if (napParam >= 1 && napParam <= 30) { Nap.start(napParam * 60000); setView('nap'); }
    if (params.get('action') === 'new') Editor.open();
    if (params.has('nap') || params.has('action')) history.replaceState(null, '', location.pathname + location.hash);

    setTimeout(() => $('#splash').classList.add('done'), 350);
    setTimeout(() => InstallPromo.request('open'), 1500);
    window.SmartAlarm = { version: APP_VERSION, get alarms() { return alarms; }, get state() { return state; }, get settings() { return settings; }, Nap, Ring, AudioEngine, WakeLock, TZ, nextTrigger, tick, InstallPromo };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

// 기본 알람 음원(WAV) 생성기 — 외부 의존성 없이 PCM 파형을 직접 합성합니다.
// 실행: node tools/generate-sounds.js
'use strict';
const fs = require('fs');
const path = require('path');

const SR = 22050; // 샘플레이트(초당 샘플 수)
const OUT = path.join(__dirname, '..', 'sounds');

function writeWav(name, samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  let peak = 0; for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const norm = peak > 0 ? 0.89 / peak : 1;
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i] * norm)) * 32767), 44 + i * 2);
  fs.writeFileSync(path.join(OUT, name), buf);
  console.log(name, (buf.length / 1024).toFixed(1) + ' KB', (n / SR).toFixed(2) + 's');
}

const buffer = sec => new Float32Array(Math.round(sec * SR));
const TAU = Math.PI * 2;
const sq = x => (Math.sin(x) >= 0 ? 1 : -1);
// 클릭 노이즈 방지용 짧은 페이드
function env(t, dur, a = 0.005, r = 0.01) {
  if (t < 0 || t > dur) return 0;
  return Math.min(1, t / a, (dur - t) / r);
}
function addTone(b, start, dur, fn) {
  const s0 = Math.round(start * SR), n = Math.round(dur * SR);
  for (let i = 0; i < n && s0 + i < b.length; i++) b[s0 + i] += fn(i / SR, dur);
}

// 1) Classic — 기계식 쌍종 벨: 두 금속 톤을 빠르게 번갈아 치는 소리
(function classic() {
  const b = buffer(2.0);
  for (let k = 0; k < 24; k++) {
    const f = k % 2 ? 2350 : 1870;
    addTone(b, k * 0.05, 0.3, (t) => {
      const e = Math.exp(-t * 14) * env(t, 0.3, 0.001, 0.02);
      return e * (Math.sin(TAU * f * t) + 0.5 * Math.sin(TAU * f * 2.76 * t) + 0.25 * Math.sin(TAU * f * 5.4 * t));
    });
  }
  writeWav('classic.wav', b);
})();

// 2) Digital — 전자시계 "삐삐삐삐" 사각파
(function digital() {
  const b = buffer(1.6);
  for (let k = 0; k < 4; k++) addTone(b, k * 0.14, 0.07, (t, d) => 0.5 * sq(TAU * 2048 * t) * env(t, d, 0.002, 0.004));
  writeWav('digital.wav', b);
})();

// 3) Bell — 교회 종: 비정수 배음(inharmonic partial)이 길게 감쇠
(function bell() {
  const b = buffer(4.0);
  const partials = [[0.5, 0.5, 1.2], [1, 1, 1.6], [1.19, 0.6, 2.2], [1.56, 0.45, 2.8], [2, 0.35, 3.2], [2.74, 0.25, 4.5], [3, 0.2, 5], [4.07, 0.12, 6]];
  const notes = [[0, 523.25], [1.0, 392.0], [2.0, 440.0], [3.0, 329.63]];
  for (const [st, f0] of notes) addTone(b, st, 1.0, (t, d) => {
    let s = 0; for (const [r, a, dk] of partials) s += a * Math.sin(TAU * f0 * r * t) * Math.exp(-t * dk);
    return s * env(t, d, 0.002, 0.06);
  });
  writeWav('bell.wav', b);
})();

// 4) Emergency — 사이렌: 톱니파 주파수가 600↔1400Hz로 오르내림
(function emergency() {
  const b = buffer(2.0);
  let ph = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / SR;
    const sweep = 0.5 - 0.5 * Math.cos(TAU * t / 1.0);
    const f = 600 + 800 * sweep;
    ph += f / SR;
    const saw = 2 * (ph - Math.floor(ph + 0.5));
    b[i] = 0.6 * saw + 0.3 * Math.sin(TAU * ph);
  }
  writeWav('emergency.wav', b);
})();

// 5) Gentle — 부드러운 마림바 상승 아르페지오
(function gentle() {
  const b = buffer(3.2);
  const seq = [523.25, 659.25, 783.99, 1046.5, 783.99, 659.25];
  seq.forEach((f, k) => addTone(b, k * 0.32, 1.2, (t, d) => {
    const e = Math.exp(-t * 4.5) * env(t, d, 0.004, 0.1);
    return e * (Math.sin(TAU * f * t) + 0.2 * Math.sin(TAU * f * 4 * t) * Math.exp(-t * 20));
  }));
  writeWav('gentle.wav', b);
})();

// 6) Chime — 파워냅용 맑은 풍경(차임) 소리
(function chime() {
  const b = buffer(4.0);
  const seq = [[0, 1318.5], [0.45, 1567.98], [0.9, 1975.5], [1.6, 1760], [2.3, 1318.5]];
  for (const [st, f] of seq) addTone(b, st, 1.6, (t, d) => {
    const e = Math.exp(-t * 2.6) * env(t, d, 0.003, 0.2);
    return e * (Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * f * 2.01 * t) + 0.12 * Math.sin(TAU * f * 3.02 * t));
  });
  writeWav('chime.wav', b);
})();

// 7) Pulse — 트레몰로가 걸린 사인파 펄스
(function pulse() {
  const b = buffer(2.0);
  for (let k = 0; k < 2; k++) addTone(b, k * 1.0, 0.6, (t, d) => {
    const trem = 0.6 + 0.4 * Math.sin(TAU * 12 * t);
    return trem * env(t, d, 0.02, 0.08) * (Math.sin(TAU * 880 * t) + 0.35 * Math.sin(TAU * 1320 * t));
  });
  writeWav('pulse.wav', b);
})();

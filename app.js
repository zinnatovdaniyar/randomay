(() => {
  'use strict';

  const STORAGE_KEY = 'randomay.options.v1';
  const SOUND_KEY = 'randomay.sound.v1';
  const MAX_OPTIONS = 100;
  const TAU = Math.PI * 2;
  const POINTER_ANGLE = -Math.PI / 2; // стрелка указывает вверх

  const $ = (sel) => document.querySelector(sel);

  const els = {
    soundBtn: $('#soundBtn'),
    setupScreen: $('#setupScreen'),
    wheelScreen: $('#wheelScreen'),
    optionsInput: $('#optionsInput'),
    optionsInfo: $('#optionsInfo'),
    toWheelBtn: $('#toWheelBtn'),
    resultStrip: $('#resultStrip'),
    resultText: $('#resultText'),
    wheelStage: $('#wheelStage'),
    wheelWrap: $('#wheelWrap'),
    canvas: $('#wheel'),
    pointer: $('#pointer'),
    spinBtn: $('#spinBtn'),
    editBtn: $('#editBtn'),
  };

  const wheel = { ctx: els.canvas.getContext('2d'), size: 0, dpr: 1 };

  const state = {
    options: [],
    rotation: 0,
    spinning: false,
    winnerIndex: -1,
    highlight: -1,
    soundOn: true,
    screen: 'setup',
  };

  /* ================= Хранилище ================= */

  function loadStored() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved !== null) els.optionsInput.value = saved;
      state.soundOn = localStorage.getItem(SOUND_KEY) !== '0';
    } catch (_) {
      /* хранилище недоступно — работаем без сохранения */
    }
  }

  function storeOptions() {
    try {
      localStorage.setItem(STORAGE_KEY, els.optionsInput.value);
    } catch (_) {}
  }

  function storeSound() {
    try {
      localStorage.setItem(SOUND_KEY, state.soundOn ? '1' : '0');
    } catch (_) {}
  }

  /* ================= Честный рандом ================= */

  // Равномерное целое из [0, max) на crypto.getRandomValues,
  // без перекоса: значения, не попавшие в "ровный" остаток, отбрасываются.
  function randomInt(max) {
    if (max <= 1) return 0;
    const c = window.crypto || window.msCrypto;
    if (!c || !c.getRandomValues) return Math.floor(Math.random() * max);
    const limit = Math.floor(0x100000000 / max) * max;
    const buf = new Uint32Array(1);
    let x;
    do {
      c.getRandomValues(buf);
      x = buf[0];
    } while (x >= limit);
    return x % max;
  }

  function random01() {
    return randomInt(1000000) / 1000000;
  }

  /* ================= Варианты ================= */

  function parseOptions(text) {
    return text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function formatPercent(x) {
    const r = Math.round(x * 10) / 10;
    return (Number.isInteger(r) ? String(r) : r.toFixed(1)) + '%';
  }

  function refreshOptions() {
    const all = parseOptions(els.optionsInput.value);
    state.options = all.slice(0, MAX_OPTIONS);
    const n = state.options.length;

    let info;
    if (n === 0) info = 'Впиши варианты — каждый с новой строки';
    else if (n === 1) info = 'Добавь ещё хотя бы один вариант';
    else info = `Вариантов: ${n} · шанс каждого — ${formatPercent(100 / n)}`;

    if (all.length > MAX_OPTIONS) {
      info += ` · лишние сверх ${MAX_OPTIONS} не учитываются`;
    }

    els.optionsInfo.textContent = info;
    els.toWheelBtn.disabled = n < 2;
  }

  /* ================= Звук ================= */

  let audioCtx = null;

  function ensureAudio() {
    if (!state.soundOn) return null;
    try {
      if (!audioCtx) {
        const Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return null;
        audioCtx = new Ctor();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return audioCtx;
    } catch (_) {
      return null;
    }
  }

  function playTick() {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1500, t);
      osc.frequency.exponentialRampToValueAtTime(700, t + 0.035);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.09, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.06);
    } catch (_) {}
  }

  function playWin() {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const notes = [659.25, 880, 1318.5];
      const t = ctx.currentTime;
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = t + i * 0.095;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.11, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.55);
      });
    } catch (_) {}
  }

  function applySoundUI() {
    els.soundBtn.classList.toggle('is-muted', !state.soundOn);
    els.soundBtn.setAttribute('aria-pressed', String(state.soundOn));
    els.soundBtn.setAttribute(
      'aria-label',
      state.soundOn ? 'Выключить звук' : 'Включить звук'
    );
  }

  /* ================= Отрисовка колеса ================= */

  function sectorColor(i, n) {
    const hue = Math.round((i * 360) / n + 8) % 360;
    const light = i % 2 === 0 ? 58 : 48;
    return `hsl(${hue} 72% ${light}%)`;
  }

  // Подбирает размер шрифта и сколько символов влезает в сектор.
  function labelLayout(n, S, Rw) {
    const step = TAU / n;
    const pad = Math.max(7, S * 0.026);
    const span = Rw - pad;

    let longest = 0;
    for (const o of state.options) {
      if (o.length > longest) longest = o.length;
    }

    let base =
      n <= 4 ? 16 : n <= 8 ? 14.5 : n <= 14 ? 12.5 : n <= 24 ? 11 : n <= 40 ? 10 : 9;
    base *= Math.min(1.1, Math.max(0.8, S / 340));

    const minFs = n <= 6 ? 10 : 8.5;
    const charW = 0.54; // средняя ширина символа в долях от кегля

    // Узкое место — внутренний конец надписи: там дуга сектора короче всего.
    const fitFs = (step * span) / (Math.max(1, longest) * charW * (1.05 + step));
    const fs = Math.max(minFs, Math.min(base, fitFs));
    const maxChars = Math.floor((step * span) / (charW * fs * (1.05 + step)));

    return { fs, maxChars, pad };
  }

  function fitLabel(text, maxChars) {
    if (text.length <= maxChars) return text;
    return text.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
  }

  function drawStar(ctx, cx, cy, r) {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const rad = i % 2 === 0 ? r : r * 0.36;
      const a = -Math.PI / 2 + (i * Math.PI) / 4;
      const x = cx + Math.cos(a) * rad;
      const y = cy + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  }

  function drawWheel() {
    const { ctx, size: S, dpr } = wheel;
    const n = state.options.length;
    if (!S || !n) return;

    const cx = S / 2;
    const cy = S / 2;
    const R = S / 2 - 2;
    const rimW = Math.max(9, S * 0.036);
    const Rw = R - rimW;
    const step = TAU / n;
    const rot = state.rotation;
    const hi = state.highlight;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, S, S);

    // Секторы: у всех одинаковый угол 2π/n.
    for (let i = 0; i < n; i++) {
      const a0 = rot + i * step;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, Rw, a0, a0 + step);
      ctx.closePath();
      ctx.fillStyle = sectorColor(i, n);
      ctx.fill();
    }

    // Тонкие разделители между секторами.
    if (n > 1 && n <= 48) {
      ctx.save();
      ctx.strokeStyle = 'rgba(10, 12, 30, 0.22)';
      ctx.lineWidth = Math.max(1, S * 0.004);
      for (let i = 0; i < n; i++) {
        const a = rot + i * step;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * Rw * 0.15, cy + Math.sin(a) * Rw * 0.15);
        ctx.lineTo(cx + Math.cos(a) * Rw, cy + Math.sin(a) * Rw);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Подсветка победителя: остальные секторы притухают.
    if (hi >= 0 && hi < n) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, Rw, 0, TAU);
      ctx.fillStyle = 'rgba(8, 10, 26, 0.55)';
      ctx.fill();
      ctx.restore();

      const a0 = rot + hi * step;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, Rw, a0, a0 + step);
      ctx.closePath();
      ctx.fillStyle = sectorColor(hi, n);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = Math.max(2, S * 0.007);
      ctx.stroke();
      ctx.restore();
    }

    // Подписи вариантов.
    const { fs, maxChars, pad } = labelLayout(n, S, Rw);
    if (maxChars >= 3) {
      ctx.save();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${fs.toFixed(1)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      for (let i = 0; i < n; i++) {
        const a = rot + (i + 0.5) * step;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(a);
        ctx.globalAlpha = hi >= 0 && hi !== i ? 0.5 : 1;
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(8, 10, 26, 0.55)';
        ctx.shadowBlur = Math.max(2, fs * 0.25);
        ctx.shadowOffsetY = 1;
        ctx.fillText(fitLabel(state.options[i], maxChars), Rw - pad, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // Обод.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R - rimW / 2, 0, TAU);
    ctx.strokeStyle = '#161b3f';
    ctx.lineWidth = rimW;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, R - 1, 0, TAU);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, Rw + 0.75, 0, TAU);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Лампочки на ободе — крутятся вместе с колесом.
    const bulbR = Math.max(1.5, rimW * 0.17);
    const bulbOrbit = R - rimW / 2;
    const bulbs = 24;
    for (let k = 0; k < bulbs; k++) {
      const a = rot + (k / bulbs) * TAU;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * bulbOrbit, cy + Math.sin(a) * bulbOrbit, bulbR, 0, TAU);
      ctx.fillStyle = k % 2 === 0 ? '#ffd166' : '#9aa8ff';
      ctx.fill();
    }
    ctx.restore();

    // Золотой маркер на ободе у сектора победителя — заметен даже,
    // когда вариантов много и секторы совсем узкие.
    if (hi >= 0 && hi < n) {
      const a = rot + (hi + 0.5) * step;
      const orbit = R - rimW / 2;
      ctx.save();
      ctx.shadowColor = 'rgba(255, 214, 102, 0.95)';
      ctx.shadowBlur = Math.max(8, rimW * 0.9);
      ctx.beginPath();
      ctx.arc(
        cx + Math.cos(a) * orbit,
        cy + Math.sin(a) * orbit,
        Math.max(4, rimW * 0.4),
        0,
        TAU
      );
      ctx.fillStyle = '#ffe49a';
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0e1230';
      ctx.stroke();
      ctx.restore();
    }

    // Ступица.
    const hubR = Math.max(16, Rw * 0.155);
    ctx.save();
    const grad = ctx.createRadialGradient(
      cx - hubR * 0.35,
      cy - hubR * 0.35,
      hubR * 0.1,
      cx,
      cy,
      hubR
    );
    grad.addColorStop(0, '#2a3270');
    grad.addColorStop(1, '#0e1230');
    ctx.beginPath();
    ctx.arc(cx, cy, hubR, 0, TAU);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = Math.max(2, S * 0.006);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.stroke();

    ctx.fillStyle = hi >= 0 ? '#ffe49a' : '#ffd166';
    drawStar(ctx, cx, cy, hubR * 0.62);
    ctx.restore();
  }

  function sizeWheel() {
    if (state.screen !== 'wheel') return;
    const rect = els.wheelStage.getBoundingClientRect();
    const size = Math.floor(Math.min(rect.width, rect.height, 460));
    if (size < 120 || size === wheel.size) return;

    wheel.size = size;
    wheel.dpr = Math.min(window.devicePixelRatio || 1, 3);
    els.wheelWrap.style.width = size + 'px';
    els.wheelWrap.style.height = size + 'px';
    els.canvas.width = Math.round(size * wheel.dpr);
    els.canvas.height = Math.round(size * wheel.dpr);
    drawWheel();
  }

  /* ================= Вращение ================= */

  function sectorAtPointer(rotation, n) {
    let local = (POINTER_ANGLE - rotation) % TAU;
    if (local < 0) local += TAU;
    return Math.floor(local / (TAU / n)) % n;
  }

  let lastPulseAt = 0;

  function pulsePointer(now) {
    if (now - lastPulseAt < 45) return;
    lastPulseAt = now;
    els.pointer.classList.remove('tick');
    void els.pointer.offsetWidth; // перезапуск CSS-анимации
    els.pointer.classList.add('tick');
  }

  function setResultIdle() {
    els.resultStrip.classList.remove('is-win', 'is-spinning');
    els.resultText.textContent = 'Нажми «Крутить» — удача решит';
    els.spinBtn.disabled = false;
    els.spinBtn.textContent = 'Крутить';
    els.editBtn.disabled = false;
  }

  function spin() {
    const n = state.options.length;
    if (state.spinning || n < 2 || state.screen !== 'wheel') return;

    ensureAudio();

    // 1. Честно выбираем победителя: все n вариантов равновероятны.
    const winner = randomInt(n);

    // 2. Считаем, куда довернуть колесо, чтобы под стрелкой оказался
    //    именно сектор победителя (с небольшим случайным смещением внутри него).
    const step = TAU / n;
    const jitter = (random01() - 0.5) * 0.56 * step; // ±0.28 сектора
    const desired = POINTER_ANGLE - (winner + 0.5) * step - jitter;
    let delta = (desired - state.rotation) % TAU;
    if (delta < 0) delta += TAU;

    const start = state.rotation;
    const end = start + (6 + randomInt(3)) * TAU + delta; // 6–8 полных оборотов + доводка
    const duration = 3800 + randomInt(900);
    const wobbleDur = 420;
    const wobbleAmp = Math.min(0.03, step * 0.06);

    state.spinning = true;
    state.winnerIndex = winner;
    state.highlight = -1;

    els.spinBtn.disabled = true;
    els.spinBtn.textContent = 'Крутим…';
    els.editBtn.disabled = true;
    els.resultStrip.classList.remove('is-win');
    els.resultStrip.classList.add('is-spinning');
    els.resultStrip.removeAttribute('aria-label');
    els.resultText.textContent = 'Крутим…';

    const easeOut = (t) => 1 - Math.pow(1 - t, 4);
    const t0 = performance.now();
    let lastSector = sectorAtPointer(start, n);
    let lastTickAt = 0;

    const frame = (now) => {
      const elapsed = now - t0;
      let done = false;

      if (elapsed < duration) {
        const t = elapsed / duration;
        state.rotation = start + (end - start) * easeOut(t);
      } else {
        const u = (elapsed - duration) / wobbleDur;
        if (u < 1) {
          // лёгкое затухающее покачивание в самом конце
          state.rotation = end - wobbleAmp * Math.exp(-4.5 * u) * Math.sin(Math.PI * 3 * u);
        } else {
          state.rotation = end;
          done = true;
        }
      }

      drawWheel();

      if (done) {
        finishSpin();
        return;
      }

      const sec = sectorAtPointer(state.rotation, n);
      if (sec !== lastSector) {
        lastSector = sec;
        if (now - lastTickAt > 24) {
          lastTickAt = now;
          playTick();
          pulsePointer(now);
        }
      }

      requestAnimationFrame(frame);
    };

    requestAnimationFrame(frame);
  }

  function finishSpin() {
    state.spinning = false;
    state.highlight = state.winnerIndex;
    drawWheel();

    els.spinBtn.disabled = false;
    els.spinBtn.textContent = 'Крутить ещё';
    els.editBtn.disabled = false;

    const winner = state.options[state.winnerIndex] || '';
    els.resultStrip.classList.remove('is-spinning', 'is-win');
    void els.resultStrip.offsetWidth;
    els.resultStrip.classList.add('is-win');
    els.resultStrip.setAttribute('aria-label', 'Победитель: ' + winner);
    els.resultText.textContent = '🏆 ' + winner;

    playWin();
  }

  /* ================= Переключение экранов ================= */

  function showSetup() {
    if (state.spinning) return;
    state.screen = 'setup';
    state.highlight = -1;
    state.winnerIndex = -1;
    els.wheelScreen.hidden = true;
    els.setupScreen.hidden = false;
    refreshOptions();
  }

  function startFromSetup() {
    if (state.options.length < 2) return;
    ensureAudio();
    state.screen = 'wheel';
    state.highlight = -1;
    state.winnerIndex = -1;
    els.setupScreen.hidden = true;
    els.wheelScreen.hidden = false;
    setResultIdle();

    // Даём экрану разложиться, чтобы узнать размер колеса, и запускаем.
    requestAnimationFrame(() => {
      sizeWheel();
      spin();
    });
  }

  /* ================= События ================= */

  els.optionsInput.addEventListener('input', () => {
    refreshOptions();
    storeOptions();
  });

  els.toWheelBtn.addEventListener('click', startFromSetup);

  els.spinBtn.addEventListener('click', () => {
    if (state.screen !== 'wheel' || state.spinning) return;
    ensureAudio();
    spin();
  });

  els.editBtn.addEventListener('click', showSetup);

  els.canvas.addEventListener('click', () => {
    if (state.screen !== 'wheel' || state.spinning) return;
    ensureAudio();
    spin();
  });

  els.soundBtn.addEventListener('click', () => {
    state.soundOn = !state.soundOn;
    storeSound();
    applySoundUI();
    if (state.soundOn) {
      ensureAudio();
      playTick();
    }
  });

  window.addEventListener('resize', sizeWheel);
  window.addEventListener('orientationchange', () => setTimeout(sizeWheel, 150));

  if ('ResizeObserver' in window) {
    new ResizeObserver(() => sizeWheel()).observe(els.wheelStage);
  }

  /* ================= Старт ================= */

  loadStored();
  applySoundUI();
  refreshOptions();

  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();

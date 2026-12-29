(() => {
  const STORAGE_KEY = 'pulse_ppg_history_v1';
  const RING_CIRCUMFERENCE = 2 * Math.PI * 98; // r=98 in SVG

  // DOM elements
  const video = document.getElementById('video');
  const sampleCanvas = document.getElementById('sampleCanvas');
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  const waveCanvas = document.getElementById('waveCanvas');
  const waveCtx = waveCanvas.getContext('2d');

  const liveDot = document.getElementById('liveDot');
  const statusIndicator = document.getElementById('statusIndicator');
  const statusText = document.getElementById('statusText');
  const progressRing = document.getElementById('progressRing');
  const bpmValue = document.getElementById('bpmValue');
  const timerLabel = document.getElementById('timerLabel');
  const signalMeta = document.getElementById('signalMeta');

  const startBtn = document.getElementById('startBtn');
  const torchBtn = document.getElementById('torchBtn');
  const durationSwitch = document.getElementById('durationSwitch');

  // Metric elements
  const hrvValue = document.getElementById('hrvValue');
  const hrvTag = document.getElementById('hrvTag');
  const sdnnSub = document.getElementById('sdnnSub');
  const stressValue = document.getElementById('stressValue');
  const stressTag = document.getElementById('stressTag');
  const stressSub = document.getElementById('stressSub');
  const respValue = document.getElementById('respValue');
  const respTag = document.getElementById('respTag');
  const respSub = document.getElementById('respSub');
  const piValue = document.getElementById('piValue');
  const piTag = document.getElementById('piTag');
  const regValue = document.getElementById('regValue');
  const regTag = document.getElementById('regTag');
  const rrValue = document.getElementById('rrValue');
  const beatsSub = document.getElementById('beatsSub');

  // History drawer
  const historyBtn = document.getElementById('historyBtn');
  const closeDrawerBtn = document.getElementById('closeDrawerBtn');
  const clearHistoryBtn = document.getElementById('clearHistoryBtn');
  const historyDrawer = document.getElementById('historyDrawer');
  const drawerBackdrop = document.getElementById('drawerBackdrop');
  const historyList = document.getElementById('historyList');

  // State
  const ppg = new PPGProcessor();
  let stream = null;
  let videoTrack = null;
  let torchSupported = false;
  let torchOn = false;
  let running = false;
  let rafId = null;
  let targetDurationSec = 15;
  let activeMeasureMs = 0;
  let lastFrameMs = 0;
  let lastUiUpdateMs = 0;

  // Register Service Worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Duration selector
  durationSwitch.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || running) return;
    targetDurationSec = Number(btn.dataset.sec);
    durationSwitch.querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
  });

  // Start / Stop button
  startBtn.addEventListener('click', () => {
    if (running) {
      stopMeasurement(false);
    } else {
      startMeasurement();
    }
  });

  // Manual torch toggle
  torchBtn.addEventListener('click', async () => {
    if (!videoTrack || !torchSupported) return;
    await setTorch(!torchOn);
  });

  // Cleanly release camera & torch if user leaves or backgrounds the PWA (critical on iOS)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && running) {
      stopMeasurement(false);
    }
  });
  window.addEventListener('pagehide', () => {
    if (running) stopMeasurement(false);
  });

  function setStatus(text, level = '') {
    statusText.textContent = text;
    statusIndicator.className = 'status-indicator' + (level ? ` ${level}` : '');
  }

  function setTag(el, text, level = '') {
    el.textContent = text;
    el.className = 'metric-tag' + (level ? ` ${level}` : '');
  }

  function setProgress(ratio) {
    const clamped = Math.max(0, Math.min(1, ratio));
    progressRing.style.strokeDashoffset = RING_CIRCUMFERENCE * (1 - clamped);
  }

  function resetMetricsUI() {
    bpmValue.textContent = '--';
    hrvValue.textContent = '--';
    setTag(hrvTag, '—');
    sdnnSub.textContent = 'SDNN: — мс';
    stressValue.textContent = '--';
    setTag(stressTag, '—');
    stressSub.textContent = 'Оцінка за HRV';
    respValue.textContent = '--';
    setTag(respTag, '—');
    respSub.textContent = 'Потрібно ≥20 с';
    piValue.textContent = '--';
    setTag(piTag, '—');
    regValue.textContent = '--';
    setTag(regTag, '—');
    rrValue.textContent = '--';
    beatsSub.textContent = 'Ударів: 0';
    signalMeta.textContent = 'Якість: —';
    setProgress(0);
  }

  async function setTorch(enable) {
    if (!videoTrack || !torchSupported) return false;
    try {
      await videoTrack.applyConstraints({ advanced: [{ torch: enable }] });
      torchOn = enable;
      torchBtn.classList.toggle('active', torchOn);
      return true;
    } catch {
      return false;
    }
  }

  async function startMeasurement() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus('Камера недоступна (потрібен HTTPS)', 'bad');
      return;
    }

    ppg.reset();
    resetMetricsUI();
    activeMeasureMs = 0;
    lastFrameMs = performance.now();
    lastUiUpdateMs = 0;

    setStatus('Запуск камери та спалаху...', 'warn');
    startBtn.disabled = true;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 320 },
          height: { ideal: 240 },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });

      video.srcObject = stream;
      await video.play();

      videoTrack = stream.getVideoTracks()[0];
      const caps = typeof videoTrack.getCapabilities === 'function' ? videoTrack.getCapabilities() : {};
      torchSupported = Boolean(caps && caps.torch);

      if (torchSupported) {
        torchBtn.hidden = false;
        const ok = await setTorch(true);
        if (!ok) {
          setStatus('Спалах не ввімкнувся — додайте світла', 'warn');
        }
      } else {
        torchBtn.hidden = true;
        setStatus('Автоспалах не підтримується — увімкніть світло', 'warn');
      }

      running = true;
      startBtn.disabled = false;
      startBtn.textContent = 'Зупинити';
      startBtn.classList.add('stopping');
      timerLabel.textContent = 'Прикладіть палець до камери';

      rafId = requestAnimationFrame(loop);
    } catch (err) {
      startBtn.disabled = false;
      setStatus('Немає доступу до камери', 'bad');
      timerLabel.textContent = err.name === 'NotAllowedError'
        ? 'Дозвольте камеру в налаштуваннях Safari'
        : 'Перевірте HTTPS-підключення';
    }
  }

  async function stopMeasurement(completed) {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (videoTrack && torchSupported && torchOn) {
      await setTorch(false);
    }
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
      videoTrack = null;
    }
    video.srcObject = null;
    torchBtn.hidden = true;

    startBtn.textContent = 'Почати вимір';
    startBtn.classList.remove('stopping');

    if (completed) {
      const m = ppg.getMetrics();
      updateMetricsUI(m, true);
      setProgress(1);
      setStatus('Вимір завершено', 'ok');
      timerLabel.textContent = `Готово (${targetDurationSec} с)`;
      if (m.bpm) {
        saveHistoryEntry(m);
      }
    } else {
      setStatus('Зупинено', '');
      timerLabel.textContent = 'Натисніть «Почати вимір»';
    }
  }

  function loop(now) {
    if (!running) return;

    const dtMs = Math.min(100, Math.max(0, now - lastFrameMs));
    lastFrameMs = now;

    if (video.readyState >= 2) {
      sampleCtx.drawImage(video, 0, 0, sampleCanvas.width, sampleCanvas.height);
      const frame = sampleCtx.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height);
      const res = ppg.processFrame(frame.data, now);

      if (res.beatDetected) {
        liveDot.classList.add('pulse');
        setTimeout(() => liveDot.classList.remove('pulse'), 140);
      }

      if (res.fingerDetected) {
        activeMeasureMs += dtMs;
        const progress = activeMeasureMs / (targetDurationSec * 1000);
        setProgress(progress);

        const secLeft = Math.max(0, Math.ceil((targetDurationSec * 1000 - activeMeasureMs) / 1000));
        timerLabel.textContent = `Тримайте нерухомо · ${secLeft} с`;

        if (activeMeasureMs >= targetDurationSec * 1000) {
          stopMeasurement(true);
          return;
        }
      } else {
        setStatus('Прикладіть палець до камери та спалаху', 'warn');
        timerLabel.textContent = 'Палець не виявлено';
      }

      drawWaveform(ppg.waveBuffer, res.fingerDetected);

      if (now - lastUiUpdateMs > 250) {
        lastUiUpdateMs = now;
        const m = ppg.getMetrics();
        updateMetricsUI(m, false);
      }
    }

    rafId = requestAnimationFrame(loop);
  }

  function updateMetricsUI(m, isFinal) {
    if (m.fingerDetected && !isFinal) {
      if (m.sqi >= 65) {
        setStatus('Сигнал стабільний', 'ok');
      } else if (m.sqi >= 35) {
        setStatus('Тримайте палець спокійно', 'warn');
      } else {
        setStatus('Слабкий сигнал — послабте натиск', 'warn');
      }
    }

    signalMeta.textContent = m.fingerDetected ? `Якість: ${m.sqi}%` : 'Якість: —';

    if (m.bpm !== null) {
      bpmValue.textContent = m.bpm;
    }

    if (m.rmssd !== null) {
      hrvValue.textContent = m.rmssd;
      sdnnSub.textContent = `SDNN: ${m.sdnn ?? '—'} мс`;
      if (m.rmssd >= 50) setTag(hrvTag, 'Висока', 'ok');
      else if (m.rmssd >= 25) setTag(hrvTag, 'Норма', 'ok');
      else setTag(hrvTag, 'Низька', 'warn');
    }

    if (m.stress !== null) {
      stressValue.textContent = m.stress;
      if (m.stress <= 35) {
        setTag(stressTag, 'Спокій', 'ok');
        stressSub.textContent = 'Гарне відновлення';
      } else if (m.stress <= 65) {
        setTag(stressTag, 'Норма', 'warn');
        stressSub.textContent = 'Помірне навантаження';
      } else {
        setTag(stressTag, 'Високий', 'bad');
        stressSub.textContent = 'Симпатичний тонус';
      }
    }

    if (m.respRate !== null) {
      respValue.textContent = m.respRate;
      respSub.textContent = 'Модуляція PPG';
      if (m.respRate >= 12 && m.respRate <= 20) setTag(respTag, 'Норма', 'ok');
      else setTag(respTag, m.respRate < 12 ? 'Повільне' : 'Часте', 'warn');
    }

    if (m.pi !== null) {
      piValue.textContent = m.pi.toFixed(1);
      if (m.pi >= 1.0) setTag(piTag, 'Добра', 'ok');
      else if (m.pi >= 0.4) setTag(piTag, 'Середня', 'warn');
      else setTag(piTag, 'Слабка', 'bad');
    }

    if (m.regularity !== null) {
      regValue.textContent = m.regularity;
      if (m.regularity >= 85) setTag(regTag, 'Рівний', 'ok');
      else if (m.regularity >= 70) setTag(regTag, 'Помірний', 'warn');
      else setTag(regTag, 'Змішаний', 'bad');
    }

    if (m.meanRR !== null) {
      rrValue.textContent = m.meanRR;
    }
    beatsSub.textContent = `Ударів: ${m.beatsCount}`;
  }

  function drawWaveform(buffer, active) {
    const dpr = window.devicePixelRatio || 1;
    const rect = waveCanvas.getBoundingClientRect();
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (waveCanvas.width !== w || waveCanvas.height !== h) {
      waveCanvas.width = w;
      waveCanvas.height = h;
    }

    waveCtx.clearRect(0, 0, w, h);

    // Subtle center baseline
    waveCtx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    waveCtx.lineWidth = 1 * dpr;
    waveCtx.beginPath();
    waveCtx.moveTo(0, h / 2);
    waveCtx.lineTo(w, h / 2);
    waveCtx.stroke();

    if (buffer.length < 2) return;

    let min = Infinity, max = -Infinity;
    for (const v of buffer) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const range = Math.max(0.4, max - min);
    const pad = h * 0.14;

    waveCtx.beginPath();
    for (let i = 0; i < buffer.length; i++) {
      const x = (i / (buffer.length - 1)) * w;
      const norm = (buffer[i] - min) / range;
      const y = h - pad - norm * (h - pad * 2);
      if (i === 0) waveCtx.moveTo(x, y);
      else waveCtx.lineTo(x, y);
    }

    waveCtx.strokeStyle = active ? '#22c55e' : 'rgba(255, 255, 255, 0.18)';
    waveCtx.lineWidth = 2.2 * dpr;
    waveCtx.lineJoin = 'round';
    waveCtx.lineCap = 'round';
    waveCtx.stroke();
  }

  // History persistence
  function loadHistory() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    } catch {
      return [];
    }
  }

  function saveHistoryEntry(m) {
    const list = loadHistory();
    list.unshift({
      ts: Date.now(),
      bpm: m.bpm,
      rmssd: m.rmssd,
      stress: m.stress,
      respRate: m.respRate,
      pi: m.pi,
      regularity: m.regularity,
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 50)));
    renderHistory();
  }

  function renderHistory() {
    const list = loadHistory();
    if (!list.length) {
      historyList.innerHTML = '<div class="empty-state">Поки немає збережених вимірів.</div>';
      return;
    }
    historyList.innerHTML = list.map(item => {
      const d = new Date(item.ts);
      const dateStr = d.toLocaleString('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
      return `
        <div class="history-item">
          <div class="history-left">
            <div class="history-bpm">${item.bpm} <span style="font-size:12px;color:var(--accent)">BPM</span></div>
            <div class="history-date">${dateStr}</div>
          </div>
          <div class="history-right">
            <span>HRV <strong>${item.rmssd ?? '—'}</strong></span>
            <span>Стрес <strong>${item.stress ?? '—'}</strong></span>
            <span>Дих. <strong>${item.respRate ?? '—'}</strong></span>
          </div>
        </div>
      `;
    }).join('');
  }

  function openDrawer() {
    renderHistory();
    drawerBackdrop.hidden = false;
    historyDrawer.classList.add('open');
    historyDrawer.setAttribute('aria-hidden', 'false');
  }

  function closeDrawer() {
    drawerBackdrop.hidden = true;
    historyDrawer.classList.remove('open');
    historyDrawer.setAttribute('aria-hidden', 'true');
  }

  historyBtn.addEventListener('click', openDrawer);
  closeDrawerBtn.addEventListener('click', closeDrawer);
  drawerBackdrop.addEventListener('click', closeDrawer);
  clearHistoryBtn.addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEY);
    renderHistory();
  });

  // Initial empty waveform
  drawWaveform([0, 0], false);
})();

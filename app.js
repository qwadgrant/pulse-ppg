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

  // Alert banner & mini info popup
  const alertBanner = document.getElementById('alertBanner');
  const alertTitle = document.getElementById('alertTitle');
  const alertText = document.getElementById('alertText');
  const alertClose = document.getElementById('alertClose');
  const infoBackdrop = document.getElementById('infoBackdrop');
  const infoTitle = document.getElementById('infoTitle');
  const infoDesc = document.getElementById('infoDesc');
  const infoNorm = document.getElementById('infoNorm');
  const infoCloseBtn = document.getElementById('infoCloseBtn');

  const METRIC_INFO = {
    bpm: {
      title: 'Пульс (BPM)',
      desc: 'Кількість скорочень серця за хвилину. Показує поточне навантаження на серцево-судинну систему.',
      norm: 'Норма у спокої для дорослого: 60–100 BPM (у тренованих людей може бути 50–60).',
    },
    hrv: {
      title: 'HRV — RMSSD та SDNN',
      desc: 'Варіабельність серцевого ритму — мілісекундні коливання між сусідніми ударами. Вищий показник зазвичай означає краще відновлення нервової системи.',
      norm: 'Орієнтир у спокої: RMSSD 25–90 мс. Для точності краще вимір 30–60 с.',
    },
    stress: {
      title: 'Індекс стресу (0–100)',
      desc: 'Розрахункова оцінка напруження нервової системи на основі HRV. Зростає при втомі, недосипанні, кофеїні чи емоційному стресі.',
      norm: '0–35: спокій · 36–65: помірне навантаження · 66+: підвищений стрес.',
    },
    resp: {
      title: 'Частота дихання',
      desc: 'Орієнтовна кількість вдихів за хвилину, визначена за повільними коливаннями пульсової хвилі.',
      norm: 'Норма у спокої: 12–20 вдихів/хв. Для розрахунку потрібно щонайменше 20 секунд.',
    },
    pi: {
      title: 'Перфузія (PI, %)',
      desc: 'Відносна сила пульсового кровотоку в капілярах пальця. Також підказує, чи правильно притиснутий палець.',
      norm: 'Добре: від 1.0%. Якщо < 0.4% — холодні руки або палець притиснутий занадто сильно.',
    },
    reg: {
      title: 'Регулярність ритму',
      desc: 'Відсоток ударів, інтервали між якими стабільно близькі до середнього. Реагує на рухи пальця або перебої ритму.',
      norm: 'Стабільний ритм у спокої: ≥ 85%. Якщо нижче — повторіть вимір нерухомо.',
    },
    rr: {
      title: 'Серцевий інтервал (RR)',
      desc: 'Середній час у мілісекундах між двома сусідніми ударами серця (60 000 / BPM).',
      norm: 'При пульсі 60–100 BPM інтервал становить 600–1000 мс.',
    },
  };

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
    hideAlert();
    setProgress(0);
  }

  function showAlert(title, text, level = 'warn') {
    alertTitle.textContent = title;
    alertText.textContent = text;
    alertBanner.className = 'alert-banner' + (level === 'bad' ? ' bad' : '');
    alertBanner.hidden = false;
  }

  function hideAlert() {
    alertBanner.hidden = true;
  }

  function evaluateAlerts(m, isFinal) {
    if (!m.fingerDetected && !isFinal) return;
    // Don't spam alerts on noisy low-quality live frames
    if (!isFinal && m.sqi < 45) return;

    if (m.bpm !== null && m.bpm >= 120) {
      showAlert(
        'Дуже високий пульс',
        `Зафіксовано ${m.bpm} BPM. Якщо ви не після тренування і відчуваєте слабкість чи дискомфорт — відпочиньте або зверніться до лікаря.`,
        'bad'
      );
      return;
    }
    if (m.bpm !== null && m.bpm <= 45) {
      showAlert(
        'Дуже низький пульс',
        `Зафіксовано ${m.bpm} BPM. Якщо є запаморочення чи слабкість — варто проконсультуватися з лікарем.`,
        'bad'
      );
      return;
    }
    if (m.bpm !== null && m.bpm > 100) {
      showAlert(
        'Підвищений пульс у спокої',
        `${m.bpm} BPM (норма у спокої 60–100). Присядьте, подихайте спокійно та переміряйте через кілька хвилин.`,
        'warn'
      );
      return;
    }
    if (m.bpm !== null && m.bpm < 50) {
      showAlert(
        'Знижений пульс',
        `${m.bpm} BPM. Для тренованих людей це може бути нормою, але за поганого самопочуття зверніть увагу.`,
        'warn'
      );
      return;
    }
    if (isFinal && m.regularity !== null && m.regularity < 70 && m.sqi >= 50) {
      showAlert(
        'Нерівномірний ритм',
        `Регулярність ${m.regularity}%. Повторіть вимір 30–60 с максимально нерухомо; якщо повторюється — порадьтесь із лікарем.`,
        'warn'
      );
      return;
    }
    if (isFinal && m.stress !== null && m.stress >= 78) {
      showAlert(
        'Високе напруження / втома',
        `Індекс стресу ${m.stress}/100 (низький HRV). Спробуйте 1–2 хвилини повільного глибокого дихання.`,
        'warn'
      );
      return;
    }
    if (isFinal && m.pi !== null && m.pi < 0.3) {
      showAlert(
        'Слабкий сигнал кровотоку',
        `Перфузія ${m.pi.toFixed(1)}%. Можливо, палець притиснутий занадто сильно або руки холодні — повторіть вимір.`,
        'warn'
      );
      return;
    }
    hideAlert();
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

    evaluateAlerts(m, isFinal);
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

  // Alert close
  alertClose.addEventListener('click', hideAlert);

  // Mini info popover
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.info-btn');
    if (!btn) return;
    const item = METRIC_INFO[btn.dataset.info];
    if (!item) return;
    infoTitle.textContent = item.title;
    infoDesc.textContent = item.desc;
    infoNorm.textContent = item.norm;
    infoBackdrop.hidden = false;
  });

  function closeInfoPopup() {
    infoBackdrop.hidden = true;
  }

  infoCloseBtn.addEventListener('click', closeInfoPopup);
  infoBackdrop.addEventListener('click', (e) => {
    if (e.target === infoBackdrop) closeInfoPopup();
  });

  // Initial empty waveform
  drawWaveform([0, 0], false);
})();

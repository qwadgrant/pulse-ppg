/**
 * PPG Signal Processor
 * Extracts BPM, HRV (RMSSD, SDNN), Stress score, Respiratory Rate,
 * Perfusion Index (PI), Rhythm Regularity, and Signal Quality Index (SQI)
 * from camera RGB frames.
 */
class PPGProcessor {
  constructor() {
    this.reset();
  }

  reset() {
    this.samples = [];        // { t, rawR, dc, ac, lp }
    this.waveBuffer = [];     // recent filtered values for waveform drawing
    this.peaks = [];          // { t, val }
    this.rrIntervals = [];    // ms
    this.dcEma = null;
    this.lpEma = 0;
    this.lastT = null;
    this.fingerDetected = false;
    this.fingerFrames = 0;
    this.maxWavePoints = 180;
    this.lastPeakTime = 0;
    this.acAbsEma = 0.01;
    this.noiseEma = 0.001;
  }

  /**
   * Process one video frame RGBA buffer
   * @param {Uint8ClampedArray} data
   * @param {number} timestampMs
   */
  processFrame(data, timestampMs) {
    let sumR = 0, sumG = 0, sumB = 0;
    const pixelCount = data.length / 4;

    for (let i = 0; i < data.length; i += 4) {
      sumR += data[i];
      sumG += data[i + 1];
      sumB += data[i + 2];
    }

    const avgR = sumR / pixelCount;
    const avgG = sumG / pixelCount;
    const avgB = sumB / pixelCount;

    // Finger detection: with torch on skin, Red channel dominates strongly
    const isFinger =
      avgR > 105 &&
      avgR > avgG * 1.35 &&
      avgR > avgB * 1.35 &&
      avgG < 180;

    if (isFinger) {
      this.fingerFrames = Math.min(this.fingerFrames + 1, 30);
    } else {
      this.fingerFrames = Math.max(this.fingerFrames - 2, 0);
    }
    this.fingerDetected = this.fingerFrames >= 6;

    if (!this.fingerDetected) {
      this.dcEma = null;
      this.lpEma = 0;
      this.lastT = timestampMs;
      this.waveBuffer.push(0);
      if (this.waveBuffer.length > this.maxWavePoints) this.waveBuffer.shift();
      return {
        fingerDetected: false,
        beatDetected: false,
        avgR,
        avgG,
        avgB,
      };
    }

    const dt = this.lastT ? Math.max(0.005, Math.min(0.15, (timestampMs - this.lastT) / 1000)) : 1 / 30;
    this.lastT = timestampMs;

    // 1. Baseline (DC) removal via exponential moving average (~0.65 Hz high-pass)
    if (this.dcEma === null) {
      this.dcEma = avgR;
    }
    const alphaHP = 1 - Math.exp(-2 * Math.PI * 0.65 * dt);
    this.dcEma += alphaHP * (avgR - this.dcEma);

    // Invert AC so systolic blood volume increase points UP
    const rawAC = -(avgR - this.dcEma);

    // 2. Low-pass filter (~3.5 Hz, removes high-frequency camera noise)
    const alphaLP = 1 - Math.exp(-2 * Math.PI * 3.5 * dt);
    const prevLp = this.lpEma;
    this.lpEma += alphaLP * (rawAC - this.lpEma);

    // Track signal amplitude & high-freq noise for SQI
    const diffNoise = Math.abs(rawAC - this.lpEma);
    this.noiseEma = 0.95 * this.noiseEma + 0.05 * diffNoise;
    this.acAbsEma = 0.96 * this.acAbsEma + 0.04 * Math.abs(this.lpEma);

    const sample = {
      t: timestampMs,
      rawR: avgR,
      dc: this.dcEma,
      ac: this.lpEma,
    };
    this.samples.push(sample);

    // Keep last 70 seconds of samples
    while (this.samples.length > 0 && timestampMs - this.samples[0].t > 70000) {
      this.samples.shift();
    }

    this.waveBuffer.push(this.lpEma);
    if (this.waveBuffer.length > this.maxWavePoints) {
      this.waveBuffer.shift();
    }

    // 3. Peak detection (3-point local maximum with adaptive threshold & refractory period)
    let beatDetected = false;
    const n = this.samples.length;
    if (n >= 5) {
      const s0 = this.samples[n - 3];
      const s1 = this.samples[n - 2]; // candidate peak
      const s2 = this.samples[n - 1];

      const threshold = Math.max(0.08, this.acAbsEma * 0.55);
      const minRefractoryMs = 310; // max ~193 BPM

      if (
        s1.ac > s0.ac &&
        s1.ac >= s2.ac &&
        s1.ac > threshold &&
        s1.t - this.lastPeakTime > minRefractoryMs
      ) {
        // Parabolic interpolation for sub-frame peak timing
        const denom = (s0.ac - 2 * s1.ac + s2.ac);
        let peakT = s1.t;
        if (Math.abs(denom) > 1e-6) {
          const delta = 0.5 * (s0.ac - s2.ac) / denom;
          const clampedDelta = Math.max(-0.5, Math.min(0.5, delta));
          peakT = s1.t + clampedDelta * ((s2.t - s0.t) / 2);
        }

        if (this.lastPeakTime > 0) {
          const rr = peakT - this.lastPeakTime;
          if (rr >= 310 && rr <= 1500) { // 40..193 BPM physiological range
            this.rrIntervals.push(rr);
            beatDetected = true;
          }
        }
        this.lastPeakTime = peakT;
        this.peaks.push({ t: peakT, val: s1.ac });
      }
    }

    return {
      fingerDetected: true,
      beatDetected,
      avgR,
      ac: this.lpEma,
      prevLp,
    };
  }

  /**
   * Filter outlier RR intervals using median filter (keeps intervals within ±28% of local median)
   */
  getCleanNN() {
    if (this.rrIntervals.length < 3) return [...this.rrIntervals];
    const sorted = [...this.rrIntervals].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    return this.rrIntervals.filter(rr => Math.abs(rr - med) / med <= 0.28);
  }

  /**
   * Estimate Respiratory Rate (breaths/min) via DFT on low-frequency
   * baseline/DC modulation (0.12 - 0.45 Hz => 7.2 - 27 brpm)
   */
  estimateRespiratoryRate() {
    if (this.samples.length < 300) return null;
    const tEnd = this.samples[this.samples.length - 1].t;
    const tStart = this.samples[0].t;
    const durationSec = (tEnd - tStart) / 1000;
    if (durationSec < 18) return null;

    // Resample DC (slow baseline wander caused by breathing) at 4 Hz
    const fs = 4;
    const stepMs = 1000 / fs;
    const resampled = [];
    let idx = 0;
    for (let t = tStart; t <= tEnd; t += stepMs) {
      while (idx < this.samples.length - 1 && this.samples[idx + 1].t < t) {
        idx++;
      }
      resampled.push(this.samples[idx].dc);
    }

    if (resampled.length < 60) return null;

    // Remove linear trend / mean
    const mean = resampled.reduce((a, b) => a + b, 0) / resampled.length;
    const centered = resampled.map(v => v - mean);

    // Direct DFT in respiratory band: 0.13 Hz (8 brpm) to 0.42 Hz (25 brpm)
    let bestFreq = null;
    let bestPower = -1;
    const N = centered.length;

    for (let f = 0.13; f <= 0.42; f += 0.008) {
      let re = 0, im = 0;
      for (let n = 0; n < N; n++) {
        // Hann window to avoid spectral leakage
        const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (N - 1)));
        const angle = (2 * Math.PI * f * n) / fs;
        re += centered[n] * w * Math.cos(angle);
        im -= centered[n] * w * Math.sin(angle);
      }
      const power = re * re + im * im;
      if (power > bestPower) {
        bestPower = power;
        bestFreq = f;
      }
    }

    if (!bestFreq) return null;
    return Math.round(bestFreq * 60);
  }

  /**
   * Compute all live or final health metrics
   */
  getMetrics() {
    const nn = this.getCleanNN();
    const beatsCount = nn.length;

    let bpm = null;
    let meanRR = null;
    let rmssd = null;
    let sdnn = null;
    let stress = null;
    let regularity = null;

    if (beatsCount >= 2) {
      // Use last 12 clean intervals for live responsiveness (works even for 5s quick checks)
      const recent = nn.slice(-12);
      meanRR = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
      bpm = Math.round(60000 / meanRR);
    }

    if (beatsCount >= 3) {
      const fullMean = nn.reduce((a, b) => a + b, 0) / nn.length;
      meanRR = Math.round(fullMean);

      // SDNN
      const variance = nn.reduce((acc, v) => acc + (v - fullMean) ** 2, 0) / (nn.length - 1);
      sdnn = Math.round(Math.sqrt(variance));

      // RMSSD (consecutive differences)
      let sumSqDiff = 0;
      let validDiffs = 0;
      for (let i = 1; i < nn.length; i++) {
        const diff = nn[i] - nn[i - 1];
        if (Math.abs(diff) < 250) { // exclude missed-beat artifacts
          sumSqDiff += diff * diff;
          validDiffs++;
        }
      }
      if (validDiffs >= 2) {
        rmssd = Math.round(Math.sqrt(sumSqDiff / validDiffs));
        // Map ln(RMSSD) to intuitive Stress 0..100 (typical resting RMSSD: 15ms=high stress .. 90ms+=low stress)
        const lnRmssd = Math.log(Math.max(5, rmssd));
        const normalized = (lnRmssd - 2.2) / (4.5 - 2.2); // 0..1
        stress = Math.round(Math.max(5, Math.min(98, (1 - normalized) * 100)));
      }

      // Rhythm regularity (% of consecutive beats within 15% of mean)
      const steady = nn.filter(v => Math.abs(v - fullMean) / fullMean <= 0.15).length;
      regularity = Math.round((steady / nn.length) * 100);
    }

    // Perfusion Index (PI %) = (AC peak-to-peak / DC) * 100 over last 3 seconds
    let pi = null;
    if (this.samples.length > 30) {
      const recentSamples = this.samples.slice(-90);
      let minAC = Infinity, maxAC = -Infinity, sumDC = 0;
      for (const s of recentSamples) {
        if (s.ac < minAC) minAC = s.ac;
        if (s.ac > maxAC) maxAC = s.ac;
        sumDC += s.dc;
      }
      const avgDC = sumDC / recentSamples.length;
      if (avgDC > 10) {
        pi = Number((((maxAC - minAC) / avgDC) * 100).toFixed(2));
      }
    }

    // Signal Quality Index (0..100)
    let sqi = 0;
    if (this.fingerDetected) {
      const snr = this.acAbsEma / (this.noiseEma + 0.005);
      const snrScore = Math.min(1, snr / 3.0);
      const regScore = regularity !== null ? regularity / 100 : 0.6;
      sqi = Math.round((0.65 * snrScore + 0.35 * regScore) * 100);
    }

    const respRate = this.estimateRespiratoryRate();

    return {
      fingerDetected: this.fingerDetected,
      bpm,
      meanRR,
      rmssd,
      sdnn,
      stress,
      respRate,
      pi,
      regularity,
      sqi,
      beatsCount,
    };
  }
}

window.PPGProcessor = PPGProcessor;

/**
 * Local microphone voice-activity detector using Web Audio API AnalyserNode.
 * Emits debounced boolean speaking updates so participant avatar borders glow #F97316 (REQ-035).
 */
export class AudioLevelDetector {
  private ctx: AudioContext | null = null;
  private rafId: number | null = null;
  private isSpeaking = false;
  private lastAboveThresholdAt = 0;

  private readonly threshold = 0.025;
  private readonly releaseMs = 260;

  start(audioTrack: MediaStreamTrack, onChange: (speaking: boolean) => void): void {
    this.stop();
    if (typeof window === 'undefined') return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const stream = new MediaStream([audioTrack]);
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);

      const data = new Uint8Array(analyser.fftSize);

      const tick = () => {
        if (!this.ctx) return;

        if (!audioTrack.enabled || audioTrack.readyState !== 'live') {
          if (this.isSpeaking) {
            this.isSpeaking = false;
            onChange(false);
          }
          this.rafId = window.requestAnimationFrame(tick);
          return;
        }

        analyser.getByteTimeDomainData(data);
        let sumSquares = 0;
        for (let i = 0; i < data.length; i += 1) {
          const normalized = (data[i] - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / data.length);
        const now = performance.now();

        if (rms >= this.threshold) {
          this.lastAboveThresholdAt = now;
          if (!this.isSpeaking) {
            this.isSpeaking = true;
            onChange(true);
          }
        } else if (this.isSpeaking && now - this.lastAboveThresholdAt > this.releaseMs) {
          this.isSpeaking = false;
          onChange(false);
        }

        this.rafId = window.requestAnimationFrame(tick);
      };

      this.rafId = window.requestAnimationFrame(tick);
    } catch {
      // Ignore unsupported AudioContext environments
    }
  }

  stop(): void {
    if (this.rafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.isSpeaking = false;
  }
}

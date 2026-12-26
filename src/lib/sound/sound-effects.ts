/**
 * Lightweight Web Audio API sound synthesizer for the 5 basic With Vu alerts:
 * 1. User joined room (REQ-037, 092)
 * 2. User left room (REQ-037, 093)
 * 3. Mic toggled on/off (REQ-094)
 * 4. Deafen toggled on/off (REQ-095)
 * 5. Chat message received (REQ-096)
 *
 * Uses zero external MP3 assets for instant zero-bandwidth playback and Safari iOS unlock support.
 */

class SoundEffectsManager {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /** Call inside a user click gesture (e.g. clicking a room) to unlock Safari iOS audio. */
  unlock(): void {
    this.getContext();
  }

  private playTone(
    freq: number,
    startOffsetSec: number,
    durationSec: number,
    volume = 0.08,
    type: OscillatorType = 'sine'
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime + startOffsetSec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  playJoinRoom(isDeafened: boolean): void {
    if (isDeafened) return;
    this.playTone(523.25, 0, 0.11, 0.07, 'sine'); // C5
    this.playTone(659.25, 0.09, 0.14, 0.07, 'sine'); // E5
  }

  playLeaveRoom(isDeafened: boolean): void {
    if (isDeafened) return;
    this.playTone(587.33, 0, 0.1, 0.06, 'sine'); // D5
    this.playTone(440.0, 0.09, 0.14, 0.06, 'sine'); // A4
  }

  playMicToggle(micEnabled: boolean): void {
    if (micEnabled) {
      this.playTone(660, 0, 0.07, 0.06, 'triangle');
    } else {
      this.playTone(390, 0, 0.08, 0.06, 'triangle');
    }
  }

  playDeafenToggle(isDeafened: boolean): void {
    if (isDeafened) {
      this.playTone(480, 0, 0.08, 0.07, 'sine');
      this.playTone(320, 0.07, 0.11, 0.07, 'sine');
    } else {
      this.playTone(340, 0, 0.08, 0.07, 'sine');
      this.playTone(520, 0.07, 0.11, 0.07, 'sine');
    }
  }

  playMessageReceived(isDeafened: boolean): void {
    if (isDeafened) return;
    this.playTone(880, 0, 0.09, 0.05, 'sine');
  }
}

export const soundEffects = new SoundEffectsManager();

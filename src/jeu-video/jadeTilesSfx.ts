/**
 * Effets sonores synthétisés via Web Audio API (aucun fichier externe requis).
 */
class JadeTilesSfx {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playTone(
    freq: number,
    durationSec: number,
    type: OscillatorType = 'sine',
    gainPeak = 0.08,
    delaySec = 0
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  tap(enabled: boolean): void {
    if (!enabled) return;
    this.playTone(520, 0.06, 'triangle', 0.05);
  }

  match(enabled: boolean, combo: number): void {
    if (!enabled) return;
    const semitoneBoost = Math.min(combo - 1, 8);
    const base = 523.25 * Math.pow(2, semitoneBoost / 12);
    this.playTone(base, 0.12, 'sine', 0.08, 0);
    this.playTone(base * 1.25, 0.18, 'sine', 0.08, 0.06);
  }

  mismatch(enabled: boolean): void {
    if (!enabled) return;
    this.playTone(210, 0.14, 'sawtooth', 0.05, 0);
    this.playTone(170, 0.16, 'sawtooth', 0.05, 0.07);
  }

  hint(enabled: boolean): void {
    if (!enabled) return;
    this.playTone(660, 0.1, 'sine', 0.06, 0);
    this.playTone(880, 0.16, 'sine', 0.06, 0.08);
  }

  waveClear(enabled: boolean): void {
    if (!enabled) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, idx) => {
      this.playTone(f, 0.18, 'triangle', 0.07, idx * 0.065);
    });
  }

  gameOver(enabled: boolean): void {
    if (!enabled) return;
    this.playTone(392, 0.18, 'triangle', 0.07, 0);
    this.playTone(329.63, 0.22, 'triangle', 0.06, 0.12);
    this.playTone(261.63, 0.3, 'triangle', 0.06, 0.24);
  }
}

export const jadeSfx = new JadeTilesSfx();

// Synthesized Web Audio POS hardware tactile audio engine (zero external audio files)

export type PosSoundKind =
  | 'tap'
  | 'add'
  | 'remove'
  | 'scan'
  | 'kot'
  | 'settle'
  | 'print'
  | 'web_order'
  | 'error';

export type PosSoundProfile = 'modern' | 'classic' | 'chime';

let audioCtx: AudioContext | null = null;
let soundEnabled = true;
let soundVolume = 0.85;
let soundProfile: PosSoundProfile = 'modern';

if (typeof window !== 'undefined') {
  const savedProfile = window.localStorage.getItem('butterpos_sound_profile');
  if (savedProfile === 'modern' || savedProfile === 'classic' || savedProfile === 'chime') {
    soundProfile = savedProfile;
  }
  const savedVol = Number(window.localStorage.getItem('butterpos_sound_volume'));
  if (Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1) {
    soundVolume = savedVol;
  }
}

export function setPosSoundEnabled(enabled: boolean): void {
  soundEnabled = enabled;
}

export function isPosSoundEnabled(): boolean {
  return soundEnabled;
}

export function setPosSoundProfile(profile: PosSoundProfile): void {
  soundProfile = profile;
  if (typeof window !== 'undefined') {
    window.localStorage.setItem('butterpos_sound_profile', profile);
  }
}

export function getPosSoundProfile(): PosSoundProfile {
  return soundProfile;
}

export function setPosSoundVolume(vol: number): void {
  soundVolume = Math.max(0.1, Math.min(1, vol));
  if (typeof window !== 'undefined') {
    window.localStorage.setItem('butterpos_sound_volume', String(soundVolume));
  }
}

export function getPosSoundVolume(): number {
  return soundVolume;
}

function getContext(): AudioContext | null {
  if (!soundEnabled || typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function scheduleTone(
  ctx: AudioContext,
  startAt: number,
  duration: number,
  freqStart: number,
  freqEnd: number,
  type: OscillatorType,
  peakGain: number
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqStart, startAt);
  if (freqEnd !== freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startAt + duration);
  }
  const scaledPeak = Math.max(0.002, peakGain * soundVolume);
  gain.gain.setValueAtTime(0.001, startAt);
  gain.gain.linearRampToValueAtTime(scaledPeak, startAt + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0008, startAt + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.015);
}

function triggerTouchHaptic(ms: number): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // Ignore on desktop browsers
  }
}

export function playPosBeep(kind: PosSoundKind = 'tap'): void {
  try {
    const ctx = getContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const pitchScale = soundProfile === 'chime' ? 1.15 : soundProfile === 'classic' ? 0.92 : 1;

    switch (kind) {
      case 'tap': {
        scheduleTone(ctx, now, 0.038, 660 * pitchScale, 590 * pitchScale, 'triangle', 0.036);
        break;
      }
      case 'add': {
        triggerTouchHaptic(10);
        scheduleTone(ctx, now, 0.055, 760 * pitchScale, 1080 * pitchScale, 'sine', 0.055);
        scheduleTone(ctx, now + 0.032, 0.06, 1140 * pitchScale, 1320 * pitchScale, 'triangle', 0.038);
        break;
      }
      case 'remove': {
        triggerTouchHaptic(8);
        scheduleTone(ctx, now, 0.065, 580 * pitchScale, 390 * pitchScale, 'triangle', 0.045);
        break;
      }
      case 'scan': {
        triggerTouchHaptic(18);
        // Laser barcode scanner double chirp
        scheduleTone(ctx, now, 0.055, 1960 * pitchScale, 2020 * pitchScale, 'square', 0.03);
        scheduleTone(ctx, now + 0.062, 0.075, 2480 * pitchScale, 2540 * pitchScale, 'sine', 0.055);
        break;
      }
      case 'kot': {
        triggerTouchHaptic(22);
        // Two-strike kitchen pass bell
        scheduleTone(ctx, now, 0.14, 987.77 * pitchScale, 987.77 * pitchScale, 'sine', 0.068);
        scheduleTone(ctx, now + 0.1, 0.2, 1318.51 * pitchScale, 1318.51 * pitchScale, 'triangle', 0.065);
        break;
      }
      case 'print': {
        triggerTouchHaptic(14);
        // Subtle thermal receipt feed + cutter click
        scheduleTone(ctx, now, 0.045, 480, 720, 'triangle', 0.04);
        scheduleTone(ctx, now + 0.055, 0.04, 1280, 920, 'sine', 0.04);
        break;
      }
      case 'web_order': {
        triggerTouchHaptic(30);
        // Online order notification triad
        scheduleTone(ctx, now, 0.11, 783.99, 783.99, 'sine', 0.06);
        scheduleTone(ctx, now + 0.09, 0.11, 987.77, 987.77, 'sine', 0.06);
        scheduleTone(ctx, now + 0.18, 0.24, 1174.66, 1174.66, 'triangle', 0.065);
        break;
      }
      case 'settle': {
        triggerTouchHaptic(28);
        // Cash-drawer & payment confirmation arpeggio
        scheduleTone(ctx, now, 0.09, 523.25 * pitchScale, 523.25 * pitchScale, 'triangle', 0.055);
        scheduleTone(ctx, now + 0.055, 0.1, 659.25 * pitchScale, 659.25 * pitchScale, 'triangle', 0.06);
        scheduleTone(ctx, now + 0.11, 0.12, 783.99 * pitchScale, 783.99 * pitchScale, 'sine', 0.065);
        scheduleTone(ctx, now + 0.165, 0.24, 1046.5 * pitchScale, 1046.5 * pitchScale, 'sine', 0.072);
        break;
      }
      case 'error': {
        triggerTouchHaptic(35);
        scheduleTone(ctx, now, 0.09, 250, 190, 'sawtooth', 0.045);
        scheduleTone(ctx, now + 0.095, 0.12, 200, 145, 'sawtooth', 0.045);
        break;
      }
    }
  } catch {
    // Audio playback blocked or unavailable in headless mode
  }
}

// Sound and vibration after a scan, so that nobody has to look at the phone: one short high beep for accepted, two low beeps for refused.
const PREF = "ims-scan-sound";
let context: AudioContext | null = null;
/** Each tone as frequency in Hz, start and length in seconds. */
export const tonePlan = (ok: boolean): [number, number, number][] => ok ? [[1320, 0, 0.09]] : [[330, 0, 0.14], [330, 0.2, 0.14]];
export const vibration = (ok: boolean): number | number[] => ok ? 70 : [70, 60, 70];
/** The choice belongs to the device, not to the person: a shared tablet in the office stays quiet for everybody. */
export function scanSound(): boolean { try { return localStorage.getItem(PREF) !== "off"; } catch { return true; } }
export function setScanSound(on: boolean) { try { localStorage.setItem(PREF, on ? "on" : "off"); } catch { /* storage blocked: the sound stays on */ } }
export function scanFeedback(ok: boolean) {
  try { navigator.vibrate?.(vibration(ok)); } catch { /* no vibration on this device */ }
  if (!scanSound()) return;
  try {
    const Audio = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext; if (!Audio) return;
    context ??= new Audio(); if (context.state === "suspended") void context.resume(); const now = context.currentTime;
    for (const [hz, start, length] of tonePlan(ok)) {
      const tone = context.createOscillator(), gain = context.createGain(); tone.type = ok ? "sine" : "square"; tone.frequency.value = hz;
      gain.gain.setValueAtTime(0.0001, now + start); gain.gain.exponentialRampToValueAtTime(0.25, now + start + 0.01); gain.gain.exponentialRampToValueAtTime(0.0001, now + start + length);
      tone.connect(gain).connect(context.destination); tone.start(now + start); tone.stop(now + start + length + 0.02);
    }
  } catch { /* no sound on this device */ }
}

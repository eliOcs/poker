/** @type {AudioContext | undefined} */
let audioContext = undefined;
let volume = 0.75;
let vibrationEnabled = true;
/** When the voice clip playing now ends, for the next to wait its turn. */
let voiceClipsEnd = 0;

/** @param {number} v */
export function setVolume(v) {
  volume = v;
}

/** @param {boolean} enabled */
export function setVibrationEnabled(enabled) {
  vibrationEnabled = enabled;
}

function getContext() {
  audioContext ??= new AudioContext();
  return audioContext;
}

/**
 * @param {AudioContext} ctx
 * @param {number} frequency
 * @param {number} startTime
 * @param {number} duration
 * @param {number} [gain]
 */
function playBeep(ctx, frequency, startTime, duration, gain = 0.15) {
  if (volume === 0) return;
  const oscillator = ctx.createOscillator();
  const gainNode = ctx.createGain();

  oscillator.type = "square";
  oscillator.frequency.setValueAtTime(frequency, startTime);

  gainNode.gain.setValueAtTime(gain * volume, startTime);
  gainNode.gain.setValueAtTime(0, startTime + duration);

  oscillator.connect(gainNode);
  gainNode.connect(ctx.destination);

  oscillator.start(startTime);
  oscillator.stop(startTime + duration);
}

export function playTurnSound() {
  const ctx = getContext();
  if (ctx.state === "suspended") return;

  const now = ctx.currentTime;
  // Two-tone ping: A5 (880Hz) → C6 (1047Hz)
  playBeep(ctx, 880, now, 0.07);
  playBeep(ctx, 1047, now + 0.08, 0.07);
}

export function playTurnVibration() {
  if (!vibrationEnabled) return;

  // Safari has no vibration API.
  if ("vibrate" in navigator) navigator.vibrate(120);
}

export function playClockSound() {
  const ctx = getContext();
  if (ctx.state === "suspended") return;

  const now = ctx.currentTime;
  // Three rapid beeps at E6 (1319Hz) for urgency
  playBeep(ctx, 1319, now, 0.08, 0.2);
  playBeep(ctx, 1319, now + 0.12, 0.08, 0.2);
  playBeep(ctx, 1319, now + 0.24, 0.08, 0.2);
}

/**
 * Plays a voice clip another player recorded at the table, once the clips
 * before it have played: players who talk at once are heard in turn.
 * @param {ArrayBuffer} clip
 * @returns {Promise<{ delay: number, duration: number } | undefined>} in how
 *   many seconds the clip starts, and for how long it plays, if it plays
 */
export async function playVoiceClip(clip) {
  const ctx = getContext();
  if (ctx.state === "suspended" || volume === 0) return undefined;

  const source = ctx.createBufferSource();
  source.buffer = await ctx.decodeAudioData(clip);
  const gainNode = ctx.createGain();
  gainNode.gain.setValueAtTime(volume, ctx.currentTime);
  source.connect(gainNode);
  gainNode.connect(ctx.destination);
  const { duration } = /** @type {AudioBuffer} */ (source.buffer);
  const startTime = Math.max(ctx.currentTime, voiceClipsEnd);
  source.start(startTime);
  voiceClipsEnd = startTime + duration;
  return { delay: startTime - ctx.currentTime, duration };
}

export function resume() {
  const ctx = getContext();
  if (ctx.state === "suspended") {
    ctx.resume();
  }
}

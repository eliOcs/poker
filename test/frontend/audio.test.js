import { expect } from "@open-wc/testing";
import * as Audio from "../../src/frontend/audio.js";

class RecordingAudioContext {
  static instance;

  constructor() {
    RecordingAudioContext.instance = this;
    this.state = "running";
    this.currentTime = 10;
    this.destination = {};
    this.oscillators = [];
    this.clips = [];
    this.resumed = 0;
  }

  /** @param {ArrayBuffer} clip */
  /** @param {ArrayBuffer} clip - as many seconds long as its first byte */
  async decodeAudioData(clip) {
    const bytes = [...new Uint8Array(clip)];
    return { bytes, duration: bytes[0] };
  }

  createBufferSource() {
    const source = {
      connect: (node) => (source.output = node),
      start: (time) => {
        source.startTime = time;
        this.clips.push(source);
      },
    };
    return source;
  }

  resume() {
    this.resumed += 1;
  }

  createOscillator() {
    const oscillator = {
      frequency: {
        setValueAtTime: (frequency) => (oscillator.pitch = frequency),
      },
      connect: (node) => (oscillator.output = node),
      start: (time) => (oscillator.startTime = time),
      stop: (time) => (oscillator.stopTime = time),
    };
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createGain() {
    const gainNode = {
      levels: [],
      gain: { setValueAtTime: (level) => gainNode.levels.push(level) },
      connect: (node) => (gainNode.output = node),
    };
    return gainNode;
  }
}

const scheduledSpeakerBeeps = () => {
  const context = RecordingAudioContext.instance;
  return context.oscillators
    .filter(({ output }) => output?.output === context.destination)
    .map(({ pitch, startTime, stopTime, output }) => [
      pitch,
      Number((startTime - context.currentTime).toFixed(2)),
      Number((stopTime - startTime).toFixed(2)),
      output.levels.map((level) => Number(level.toFixed(4))),
    ])
    .sort(([, firstStart], [, secondStart]) => firstStart - secondStart);
};

describe("audio", () => {
  const originalAudioContext = window.AudioContext;

  before(() => {
    window.AudioContext = RecordingAudioContext;
  });

  after(() => {
    window.AudioContext = originalAudioContext;
  });

  beforeEach(() => {
    Audio.resume();
    const context = RecordingAudioContext.instance;
    context.state = "running";
    context.oscillators = [];
    context.clips = [];
    context.resumed = 0;
    Audio.setVolume(0.5);
  });

  it("pings twice, rising, when it becomes the player's turn", () => {
    Audio.playTurnSound();

    expect(scheduledSpeakerBeeps()).to.deep.equal([
      [880, 0, 0.07, [0.075, 0]],
      [1047, 0.08, 0.07, [0.075, 0]],
    ]);
  });

  it("beeps three times, louder, when the clock runs low", () => {
    Audio.playClockSound();

    expect(scheduledSpeakerBeeps()).to.deep.equal([
      [1319, 0, 0.08, [0.1, 0]],
      [1319, 0.12, 0.08, [0.1, 0]],
      [1319, 0.24, 0.08, [0.1, 0]],
    ]);
  });

  it("plays a voice clip at the player's volume", async () => {
    const context = RecordingAudioContext.instance;

    await Audio.playVoiceClip(Uint8Array.of(1, 2).buffer);

    const [{ buffer, output }] = context.clips;
    expect([buffer.bytes, output.levels]).to.deep.equal([[1, 2], [0.5]]);
    expect(output.output).to.equal(context.destination);
  });

  it("plays voice clips that come together one after another", async () => {
    const context = RecordingAudioContext.instance;
    context.currentTime += 100;

    const playing = [
      await Audio.playVoiceClip(Uint8Array.of(3).buffer),
      await Audio.playVoiceClip(Uint8Array.of(2).buffer),
    ];
    context.currentTime += 10;
    playing.push(await Audio.playVoiceClip(Uint8Array.of(1).buffer));

    expect(
      context.clips.map(({ startTime }) => startTime - context.currentTime),
    ).to.deep.equal([-10, -7, 0]);
    expect(playing).to.deep.equal([
      { delay: 0, duration: 3 },
      { delay: 3, duration: 2 },
      { delay: 0, duration: 1 },
    ]);
  });

  it("stays silent at zero volume", async () => {
    Audio.setVolume(0);

    Audio.playTurnSound();
    Audio.playClockSound();
    await Audio.playVoiceClip(Uint8Array.of(1).buffer);

    expect(scheduledSpeakerBeeps()).to.deep.equal([]);
    expect(RecordingAudioContext.instance.clips).to.deep.equal([]);
  });

  it("stays silent until the page may play sound, then resumes", () => {
    RecordingAudioContext.instance.state = "suspended";

    Audio.playTurnSound();
    Audio.playClockSound();
    Audio.resume();

    expect(scheduledSpeakerBeeps()).to.deep.equal([]);
    expect(RecordingAudioContext.instance.resumed).to.equal(1);
  });

  it("skips vibration on a browser without it", () => {
    const vibrate = Object.getOwnPropertyDescriptor(
      Navigator.prototype,
      "vibrate",
    );
    delete Navigator.prototype.vibrate;
    try {
      Audio.setVibrationEnabled(true);

      expect(() => Audio.playTurnVibration()).not.to.throw();
    } finally {
      Object.defineProperty(Navigator.prototype, "vibrate", vibrate);
    }
  });
});

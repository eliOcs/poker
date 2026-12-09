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
    this.resumed = 0;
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

  it("stays silent at zero volume", () => {
    Audio.setVolume(0);

    Audio.playTurnSound();
    Audio.playClockSound();

    expect(scheduledSpeakerBeeps()).to.deep.equal([]);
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

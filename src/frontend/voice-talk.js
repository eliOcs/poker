import { MAX_VOICE_CLIP_BYTES } from "../shared/voice-clip.js";

const AUDIO_BITS_PER_SECOND = 32_000;
/** The recorder hands over what it has every slice, and once more on stopping. */
const SLICE_MS = 250;
/** A bitrate is only a hint, so a clip stops short of the limit by its size. */
const STOP_AT_BYTES = MAX_VOICE_CLIP_BYTES - 16 * 1024;

/**
 * Most browsers clean up a voice this way by default; asking makes sure each
 * one that can does, so every player sounds about as clear and as loud.
 */
const VOICE_PROCESSING = {
  noiseSuppression: true,
  autoGainControl: true,
  echoCancellation: true,
};

/**
 * Records the microphone while the player holds the talk button, and sends
 * the table each clip, once it ends, as a game action of its own. The
 * microphone is open only while recording, and voice-recording events say
 * when it starts and stops.
 */
export class VoiceTalk {
  /** @param {EventTarget} table */
  constructor(table) {
    this.table = table;
    /** @type {Promise<() => void> | undefined} resolves to what stops it */
    this._recording = undefined;
    /** @type {object | undefined} the press the player holds the button in */
    this._press = undefined;
  }

  start() {
    if (this._recording) return;
    const press = {};
    this._press = press;
    this._recording = this._record(() => this._press === press).catch(() => {
      const toast = {
        message: "Allow the microphone to talk",
        variant: "error",
      };
      this._dispatch("toast", toast);
      return () => {};
    });
  }

  stop() {
    void this._recording?.then((stopRecording) => {
      stopRecording();
    });
    this._recording = undefined;
    this._press = undefined;
  }

  /** @param {() => boolean} held - whether the player still holds the button */
  async _record(held) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: VOICE_PROCESSING,
    });
    // The first press is often over by the time the player allows the
    // microphone, and what it would record then is no clip at all.
    if (!held()) {
      for (const track of stream.getTracks()) track.stop();
      return () => {};
    }
    const recorder = new MediaRecorder(stream, {
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    });
    /** @type {Blob[]} */
    const chunks = [];
    let bytes = 0;
    const stop = () => {
      if (recorder.state === "recording") recorder.stop();
    };
    recorder.ondataavailable = (event) => {
      chunks.push(event.data);
      bytes += event.data.size;
      if (bytes > STOP_AT_BYTES) stop();
    };
    recorder.onstop = async () => {
      for (const track of stream.getTracks()) track.stop();
      this._dispatch("voice-recording", false);
      this._dispatch("game-action", await new Blob(chunks).arrayBuffer());
    };
    recorder.start(SLICE_MS);
    this._dispatch("voice-recording", true);
    return stop;
  }

  /**
   * @param {string} type
   * @param {unknown} detail
   */
  _dispatch(type, detail) {
    this.table.dispatchEvent(new CustomEvent(type, { detail, bubbles: true }));
  }
}

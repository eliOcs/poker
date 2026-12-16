/**
 * Stands in for the microphone and MediaRecorder. A recording is what the
 * test says into it, then two bytes the recorder hands over on stopping.
 * @param {{ refuse?: boolean }} [options] - refuse as a player who denies it
 */
export function installFakeMicrophone({ refuse = false } = {}) {
  const mediaDevices = Object.getOwnPropertyDescriptor(
    Navigator.prototype,
    "mediaDevices",
  );
  const { MediaRecorder } = window;
  const track = { stop: () => (microphone.open = false) };
  const microphone = {
    open: false,
    recorders: [],
    /** @type {MediaStreamConstraints | undefined} what the page asked for */
    asked: undefined,
    /** @param {number} bytes - as many as the recorder hands over at once */
    say: (bytes) =>
      microphone.recorders.at(-1).ondataavailable({
        data: new Blob([new Uint8Array(bytes)]),
      }),
    restore() {
      Object.defineProperty(Navigator.prototype, "mediaDevices", mediaDevices);
      window.MediaRecorder = MediaRecorder;
    },
  };
  Object.defineProperty(Navigator.prototype, "mediaDevices", {
    configurable: true,
    get: () => ({
      /** @param {MediaStreamConstraints} constraints */
      async getUserMedia(constraints) {
        microphone.asked = constraints;
        if (refuse) throw new DOMException("denied", "NotAllowedError");
        microphone.open = true;
        return { getTracks: () => [track] };
      },
    }),
  });
  window.MediaRecorder = class {
    state = "recording";
    constructor() {
      microphone.recorders.push(this);
    }
    start() {}
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob([Uint8Array.of(9, 9)]) });
      void this.onstop();
    }
  };
  return microphone;
}

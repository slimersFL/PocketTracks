// Mic capture: forwards mono input in ~2048-frame blocks tagged with the
// context frame of their first sample, so recordings can be placed sample-accurately.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048);
    this.n = 0;
    this.startFrame = 0;
    this.active = false;
    this.port.onmessage = (e) => {
      if (e.data === 'start') { this.active = true; this.n = 0; }
      else if (e.data === 'stop') { this.flush(); this.active = false; this.port.postMessage({ done: true }); }
    };
  }
  flush() {
    if (this.n > 0) {
      this.port.postMessage({ frame: this.startFrame, data: this.buf.slice(0, this.n) });
      this.n = 0;
    }
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (this.active && ch) {
      for (let i = 0; i < ch.length; i++) {
        if (this.n === 0) this.startFrame = currentFrame + i;
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) this.flush();
      }
    }
    return true;
  }
}
registerProcessor('capture', CaptureProcessor);

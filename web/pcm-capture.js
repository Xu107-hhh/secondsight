/* Capture stays silent; only microphone samples are sent to the main thread. */
class SecondSightPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super(); this.samples = new Float32Array(2048); this.length = 0; this.finished = false;
    this.port.onmessage = event => {
      if (event.data?.type !== 'finish' || this.finished) return;
      this.finished = true; this.flush(); this.port.postMessage({ type: 'flushed' });
    };
  }
  flush() {
    if (!this.length) return;
    const samples = this.samples.slice(0, this.length); this.length = 0;
    this.port.postMessage({ type: 'samples', samples }, [samples.buffer]);
  }
  process(inputs) {
    if (this.finished) return false;
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i];
      this.samples[this.length++] = value / channels.length;
      if (this.length === this.samples.length) this.flush();
    }
    return true;
  }
}
registerProcessor('secondsight-pcm-capture', SecondSightPcmCapture);

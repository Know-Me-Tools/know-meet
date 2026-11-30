// Transfer one 80 ms frame at a time. A blocked main thread cannot accumulate PCM.
class KnowMeetLocalSpeechPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(1_280);
    this.filled = 0;
    this.awaitingAck = false;
    this.dropped = null;
    this.offset = 0;
    this.expectedFrame = null;
    this.port.onmessage = ({ data }) => {
      if (data !== "ack") return;
      this.awaitingAck = false;
      if (this.dropped !== null) {
        this.port.postMessage({ gap: this.dropped });
        this.dropped = null;
      }
    };
  }

  process(inputs) {
    const source = inputs[0]?.[0];
    if (!source?.length) return true;
    if (this.expectedFrame !== null && currentFrame > this.expectedFrame) {
      const interval = {
        start: this.filled ? this.offset : this.expectedFrame,
        end: currentFrame,
      };
      if (this.awaitingAck) {
        this.dropped = { start: this.dropped?.start ?? interval.start, end: interval.end };
      } else {
        this.port.postMessage({ gap: interval });
      }
      this.buffer.fill(0);
      this.filled = 0;
    }
    this.expectedFrame = currentFrame + source.length;
    for (let i = 0; i < source.length; i += 1) {
      if (this.filled === 0) this.offset = currentFrame + i;
      this.buffer[this.filled++] = source[i];
      if (this.filled !== this.buffer.length) continue;
      if (this.awaitingAck) {
        this.dropped = {
          start: this.dropped?.start ?? this.offset,
          end: this.offset + this.filled,
        };
        this.buffer.fill(0);
      } else {
        this.awaitingAck = true;
        const pcm = this.buffer;
        this.port.postMessage({ offset: this.offset, quantum: source.length, pcm }, [pcm.buffer]);
        this.buffer = new Float32Array(1_280);
      }
      this.filled = 0;
    }
    return true;
  }
}
registerProcessor("know-meet-local-speech-pcm", KnowMeetLocalSpeechPcm);

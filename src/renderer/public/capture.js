/* global AudioWorkletProcessor, registerProcessor */
// Runs on the audio thread. The output stays silent to avoid microphone feedback.
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(2048)
    this.length = 0
    this.port.onmessage = () => {
      if (this.length) this.port.postMessage(this.block.slice(0, this.length))
      this.port.postMessage(null)
      this.closed = true
    }
  }
  process(inputs) {
    if (this.closed) return false
    const samples = inputs[0]?.[0]
    if (samples) {
      for (const value of samples) {
        this.block[this.length++] = value
        if (this.length === this.block.length) {
          this.port.postMessage(this.block)
          this.length = 0
        }
      }
    }
    return true
  }
}
registerProcessor('microphone', Microphone)

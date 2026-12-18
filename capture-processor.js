class FlixIDCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0]
    if (input && input.length > 0 && input[0] && input[0].length > 0) {
      const frames = input[0].length
      const channels = input.length
      const mono = new Float32Array(frames)
      if (channels === 1) {
        mono.set(input[0])
      } else {
        for (let ch = 0; ch < channels; ch++) {
          const buf = input[ch]
          if (!buf) continue
          for (let i = 0; i < frames; i++) {
            mono[i] += buf[i]
          }
        }
        const inv = 1 / channels
        for (let i = 0; i < frames; i++) {
          mono[i] *= inv
        }
      }
      this.port.postMessage(mono, [mono.buffer])
    }
    return true
  }
}

registerProcessor('flixid-capture', FlixIDCaptureProcessor)

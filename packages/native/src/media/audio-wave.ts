export interface PCMFormat {
  readonly sampleRate: number
  readonly channels: number
}

const headerBytes = 44
const maxWaveDataBytes = 0xffffffff - 36

export function validatePCMFormat({ sampleRate, channels }: PCMFormat): void {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || !Number.isInteger(channels) || channels <= 0 ||
      channels * 2 > 0xffff || sampleRate * channels * 2 > 0xffffffff) {
    throw new RangeError("The sample rate and channel count must describe a valid 16-bit PCM WAV.")
  }
}

function waveHeader(format: PCMFormat, dataBytes: number): Buffer<ArrayBuffer> {
  const header = Buffer.alloc(headerBytes)
  const frameBytes = format.channels * 2
  header.write("RIFF", 0)
  header.writeUInt32LE(36 + dataBytes, 4)
  header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(format.channels, 22)
  header.writeUInt32LE(format.sampleRate, 24)
  header.writeUInt32LE(format.sampleRate * frameBytes, 28)
  header.writeUInt16LE(frameBytes, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36)
  header.writeUInt32LE(dataBytes, 40)
  return header
}

export function createWaveBuffer(format: PCMFormat, maxBytes: number) {
  const frameBytes = format.channels * 2
  if (!Number.isSafeInteger(maxBytes) || maxBytes < headerBytes + frameBytes) {
    throw new RangeError("The recording limit must fit the WAV header and at least one PCM frame.")
  }
  const limit = Math.floor(Math.min(maxWaveDataBytes, maxBytes - headerBytes) / frameBytes) * frameBytes
  let buffer = new Uint8Array(0)
  let size = 0
  return {
    get full() { return size === limit },
    get byteLength() { return size },
    append(data: Uint8Array): void {
      if (!(data instanceof Uint8Array) || data.byteLength % frameBytes !== 0) {
        throw new TypeError("The audio input must supply whole PCM16 frames.")
      }
      const accepted = data.subarray(0, limit - size)
      const required = size + accepted.byteLength
      if (required > buffer.byteLength) {
        const capacity = Math.min(limit, Math.max(required, buffer.byteLength * 2, 64 * 1024))
        const next = new Uint8Array(capacity)
        next.set(buffer.subarray(0, size))
        buffer = next
      }
      buffer.set(accepted, size)
      size = required
    },
    blob(start = 0, end = size): Blob {
      if (start === end) throw new Error("No audio samples were captured.")
      return new Blob([waveHeader(format, end - start), buffer.subarray(start, end)], { type: "audio/wav" })
    },
  }
}

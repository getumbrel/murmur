// The wrist sends one µ-law byte per sample at 16 kHz. Hermes gets the same
// mono PCM WAV as a call in the app. Neither direction needs a scratch file.
export function recording(samples: Buffer) {
  const wav = Buffer.alloc(44 + 2 * samples.length)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) {
    const value = ~samples[i]
    const level = ((132 + ((value & 15) << 3)) << ((value >> 4) & 7)) - 132
    wav.writeInt16LE(value & 128 ? -level : level, 44 + i * 2)
  }
  return 'data:audio/wav;base64,' + wav.toString('base64')
}

// Leave compressed replies alone. For ordinary 16-bit mono WAV, keep the
// sample rate and put µ-law in a WAV container the watch can play directly.
export function compact(audio: Buffer) {
  if (audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') return audio
  let rate = 0
  for (let at = 12; at + 8 <= audio.length;) {
    const kind = audio.toString('ascii', at, at + 4)
    const length = audio.readUInt32LE(at + 4)
    at += 8
    if (at + length > audio.length) break
    if (kind === 'fmt ' && length >= 16 && audio.readUInt32LE(at) === 0x10001 && audio.readUInt16LE(at + 14) === 16)
      rate = audio.readUInt32LE(at + 4)
    if (kind === 'data' && rate && length % 2 === 0) {
      const n = length / 2
      const wav = Buffer.alloc(58 + n + (n % 2))
      wav.write('RIFF')
      wav.writeUInt32LE(wav.length - 8, 4)
      wav.write('WAVEfmt ', 8)
      wav.writeUInt32LE(18, 16)
      wav.writeUInt16LE(7, 20)
      wav.writeUInt16LE(1, 22)
      wav.writeUInt32LE(rate, 24)
      wav.writeUInt32LE(rate, 28)
      wav.writeUInt16LE(1, 32)
      wav.writeUInt16LE(8, 34)
      wav.write('fact', 38)
      wav.writeUInt32LE(4, 42)
      wav.writeUInt32LE(n, 46)
      wav.write('data', 50)
      wav.writeUInt32LE(n, 54)
      for (let i = 0; i < n; i++) {
        const sample = audio.readInt16LE(at + i * 2)
        const level = Math.min(32635, Math.abs(sample)) + 132
        const exponent = 24 - Math.clz32(level)
        wav[58 + i] = ~((sample < 0 ? 128 : 0) | (exponent << 4) | ((level >> (exponent + 3)) & 15))
      }
      return wav
    }
    at += length + length % 2
  }
  return audio
}

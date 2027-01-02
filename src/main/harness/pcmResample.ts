/**
 * Exact 3:1 downsampler from 48 kHz s16le mono PCM (Discord Opus decode output)
 * to 16 kHz s16le mono PCM (Gemini Live `audio/pcm;rate=16000` input).
 *
 * Uses a 3-tap box anti-aliasing filter and preserves 1–2 trailing remainder
 * samples across arbitrary chunk boundaries so streaming never drifts or clicks.
 */
export class Pcm48kTo16kResampler {
  private remainder: number[] = [];

  push(pcm48kMono: Buffer): Buffer {
    const sampleCount = Math.floor(pcm48kMono.length / 2);
    if (sampleCount === 0) return Buffer.alloc(0);

    const totalSamples = this.remainder.length + sampleCount;
    const outSamples = Math.floor(totalSamples / 3);
    const out = Buffer.allocUnsafe(outSamples * 2);

    const readSample = (idx: number): number => {
      if (idx < this.remainder.length) {
        return this.remainder[idx];
      }
      return pcm48kMono.readInt16LE((idx - this.remainder.length) * 2);
    };

    for (let i = 0; i < outSamples; i++) {
      const base = i * 3;
      const avg = Math.round(
        (readSample(base) + readSample(base + 1) + readSample(base + 2)) / 3
      );
      const clamped = Math.max(-32768, Math.min(32767, avg));
      out.writeInt16LE(clamped, i * 2);
    }

    const consumed = outSamples * 3;
    const nextRemainder: number[] = [];
    for (let idx = consumed; idx < totalSamples; idx++) {
      nextRemainder.push(readSample(idx));
    }
    this.remainder = nextRemainder;

    return out;
  }

  reset(): void {
    this.remainder = [];
  }
}

/** One-shot helper for converting a complete 48 kHz s16le mono PCM buffer to 16 kHz. */
export function downsample48kTo16k(pcm48kMono: Buffer): Buffer {
  return new Pcm48kTo16kResampler().push(pcm48kMono);
}

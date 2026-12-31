import { HarnessSttConfig } from "../../types/harness";

export const PCM_SAMPLE_RATE = 48000;
export const PCM_CHANNELS = 1;
export const PCM_BITS_PER_SAMPLE = 16;

export interface SttOptions {
  config: HarnessSttConfig;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Wrap raw signed 16-bit little-endian PCM into an in-memory WAV buffer.
 * Audio is never written to disk (RFC 0001 §7 rule 7).
 */
export function pcmToWav(
  pcm: Buffer,
  sampleRate = PCM_SAMPLE_RATE,
  channels = PCM_CHANNELS
): Buffer {
  const byteRate = sampleRate * channels * (PCM_BITS_PER_SAMPLE / 8);
  const blockAlign = channels * (PCM_BITS_PER_SAMPLE / 8);
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM subchunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(PCM_BITS_PER_SAMPLE, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

/**
 * Transcribe 48 kHz s16le mono PCM via any OpenAI-compatible
 * `/audio/transcriptions` endpoint (OpenAI Whisper, Groq, local whisper.cpp,
 * faster-whisper, Speaches, etc.).
 */
export async function transcribePcm(
  pcm: Buffer,
  options: SttOptions
): Promise<string> {
  const url = options.config.url?.trim();
  if (!url) {
    throw new Error("STT endpoint URL is not configured");
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 20000;

  const wav = pcmToWav(pcm);
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(wav)], { type: "audio/wav" }),
    "utterance.wav"
  );
  form.append("model", options.config.model || "whisper-1");
  form.append("response_format", "json");

  const headers: Record<string, string> = {};
  if (options.apiKey) {
    headers["Authorization"] = `Bearer ${options.apiKey}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers,
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(
        `STT request failed (${res.status} ${res.statusText})${
          errText ? `: ${errText.slice(0, 200)}` : ""
        }`
      );
    }
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = (await res.json()) as { text?: string };
      return (data.text ?? "").trim();
    }
    return (await res.text()).trim();
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`STT request timed out after ${timeoutMs} ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

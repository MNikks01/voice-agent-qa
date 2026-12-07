import { z } from "zod";

/** A failed speech API call. retryable: timeouts, network errors, 429 and 5xx. */
export class SpeechError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface Speech {
  readonly enabled: boolean;
  /** Synthesizes the caller's line; base64 WAV. */
  tts(text: string, language: string): Promise<string>;
  /** Transcribes the agent's spoken reply. */
  stt(audioBase64: string, language: string): Promise<string>;
}

export interface SarvamOptions {
  apiKey: string;
  baseUrl: string;
  ttsModel: string;
  speaker: string;
  sttModel: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

const TtsReply = z.object({ audios: z.array(z.string()).min(1) });
const SttReply = z.object({ transcript: z.string() });

/** Sarvam's REST TTS (Bulbul) and STT (Saaras), called with a per-request deadline; replies are schema-checked. */
export class SarvamSpeech implements Speech {
  readonly enabled = true;
  private readonly fetch: typeof fetch;

  constructor(private readonly o: SarvamOptions) {
    this.fetch = o.fetchImpl ?? fetch;
  }

  async tts(text: string, language: string): Promise<string> {
    const body = JSON.stringify({
      text,
      language_code: language,
      model: this.o.ttsModel,
      speaker: this.o.speaker,
      speech_sample_rate: 16000,
    });
    const json = await this.call("/text-to-speech", { "content-type": "application/json" }, body);
    const parsed = TtsReply.safeParse(json);
    if (!parsed.success) throw new SpeechError("TTS reply had no audio", true);
    return parsed.data.audios.join("");
  }

  async stt(audioBase64: string, language: string): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([Buffer.from(audioBase64, "base64")], { type: "audio/wav" }), "reply.wav");
    form.append("model", this.o.sttModel);
    form.append("language_code", language);
    const parsed = SttReply.safeParse(await this.call("/speech-to-text", {}, form));
    if (!parsed.success) throw new SpeechError("STT reply had no transcript", true);
    return parsed.data.transcript;
  }

  private async call(path: string, headers: Record<string, string>, body: string | FormData): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetch(new URL(path, this.o.baseUrl), {
        method: "POST",
        headers: { "api-subscription-key": this.o.apiKey, ...headers },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
    } catch {
      throw new SpeechError(`Sarvam ${path} timed out or could not connect`, true);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new SpeechError(`Sarvam ${path} returned ${res.status}`, res.status === 429 || res.status >= 500);
    }
    return res.json().catch(() => {
      throw new SpeechError(`Sarvam ${path} reply is not JSON`, true);
    });
  }
}

/** Used when no Sarvam key is set: audio agents cannot be run, text agents are unaffected. */
export const noSpeech: Speech = {
  enabled: false,
  tts: () => Promise.reject(new SpeechError("SARVAM_API_KEY is not set", false)),
  stt: () => Promise.reject(new SpeechError("SARVAM_API_KEY is not set", false)),
};

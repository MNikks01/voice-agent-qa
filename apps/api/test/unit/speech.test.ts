import { describe, expect, it } from "vitest";
import { noSpeech, SarvamSpeech } from "../../src/modules/speech/sarvam.js";

const fake = (status: number, body: unknown) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl: typeof fetch = (url, init) => {
    calls.push({ url: url instanceof Request ? url.url : url.toString(), init: init ?? {} });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return Object.assign(impl, { calls });
};
const opts = {
  apiKey: "sk_test",
  baseUrl: "https://api.sarvam.ai",
  ttsModel: "bulbul:v3",
  speaker: "shubh",
  sttModel: "saaras:v3",
  timeoutMs: 1_000,
};

describe("Sarvam speech client", () => {
  it("sends TTS requests with the key header and joins the base64 audio", async () => {
    const f = fake(200, { request_id: "r", audios: ["UklG", "Rg=="] });
    expect(await new SarvamSpeech({ ...opts, fetchImpl: f }).tts("नमस्ते", "hi-IN")).toBe("UklGRg==");
    expect(f.calls[0]!.url).toBe("https://api.sarvam.ai/text-to-speech");
    expect(f.calls[0]!.init.headers).toMatchObject({ "api-subscription-key": "sk_test" });
    expect(JSON.parse(f.calls[0]!.init.body as string)).toMatchObject({
      text: "नमस्ते",
      language_code: "hi-IN",
      model: "bulbul:v3",
      speaker: "shubh",
    });
  });

  it("uploads audio as multipart for STT", async () => {
    const f = fake(200, { request_id: "r", transcript: "नमस्ते", language_code: "hi-IN" });
    expect(await new SarvamSpeech({ ...opts, fetchImpl: f }).stt(Buffer.from("RIFF").toString("base64"), "hi-IN")).toBe("नमस्ते");
    const form = f.calls[0]!.init.body as FormData;
    expect(form.get("model")).toBe("saaras:v3");
    expect(form.get("file")).toBeInstanceOf(Blob);
  });

  it("marks 429 and 5xx retryable, 4xx and bad replies accordingly", async () => {
    await expect(new SarvamSpeech({ ...opts, fetchImpl: fake(429, {}) }).tts("x", "hi-IN")).rejects.toMatchObject({ retryable: true });
    await expect(new SarvamSpeech({ ...opts, fetchImpl: fake(503, {}) }).tts("x", "hi-IN")).rejects.toMatchObject({ retryable: true });
    await expect(new SarvamSpeech({ ...opts, fetchImpl: fake(403, {}) }).tts("x", "hi-IN")).rejects.toMatchObject({ retryable: false });
    await expect(new SarvamSpeech({ ...opts, fetchImpl: fake(200, { audios: [] }) }).tts("x", "hi-IN")).rejects.toThrow(/no audio/);
    const down: typeof fetch = () => Promise.reject(new Error("ECONNRESET"));
    await expect(new SarvamSpeech({ ...opts, fetchImpl: down }).stt("", "hi-IN")).rejects.toMatchObject({ retryable: true });
  });

  it("refuses calls without a key", async () => {
    expect(noSpeech.enabled).toBe(false);
    await expect(noSpeech.tts("x", "hi-IN")).rejects.toMatchObject({ retryable: false });
  });
});

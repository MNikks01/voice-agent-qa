import { z } from "zod";

export const NewAgent = z.object({
  name: z.string().trim().min(1).max(200),
  url: z.string().trim().max(2_000),
  /** text: the caller's turn is sent as text. audio: as Sarvam TTS speech, and a spoken reply is transcribed with Sarvam STT. */
  mode: z.enum(["text", "audio"]).default("text"),
});
export type NewAgent = z.infer<typeof NewAgent>;

/** What the agent under test sends back for one turn. Validated, since it is untrusted. */
export const AgentReply = z.object({
  text: z.string().max(10_000).optional(),
  audio: z.object({ base64: z.string().max(8_000_000) }).optional(),
  /** The agent's own transcript of what the caller said (its ASR output), scored as WER. */
  heard: z.string().max(10_000).optional(),
});
export type AgentReply = z.infer<typeof AgentReply>;

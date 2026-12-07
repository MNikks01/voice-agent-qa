import { createServer, type Server } from "node:http";
import { pathToFileURL } from "node:url";

/**
 * A deterministic stand-in voice bot (text mode) for local runs, the smoke test, e2e and load tests. It answers a few
 * banking intents in Hindi and Tamil, reports what it "heard" with a simulated ASR slip (drops the last word of long
 * lines), and on /broken falls back to English for Tamil callers: the kind of regression the gate should catch.
 */
const INTENTS: { match: RegExp; reply: string }[] = [
  { match: /बैलेंस|शेष/, reply: "आपके खाते में बैलेंस पाँच हज़ार रुपये है।" },
  { match: /ब्लॉक/, reply: "आपका कार्ड ब्लॉक कर दिया गया है। नया कार्ड सात दिन में आएगा।" },
  { match: /धन्यवाद|शुक्रिया/, reply: "धन्यवाद! आपका दिन शुभ हो।" },
  { match: /இருப்பு/, reply: "உங்கள் கணக்கில் இருப்பு ஐந்தாயிரம் ரூபாய்." },
  { match: /முடக்க|பிளாக்/, reply: "உங்கள் அட்டை முடக்கப்பட்டது." },
  { match: /நன்றி/, reply: "நன்றி! இனிய நாள்." },
];

export function reply(text: string, path: string): { text: string; heard: string } {
  const words = text.trim().split(/\s+/);
  const heard = words.length > 6 ? words.slice(0, -1).join(" ") : text;
  if (path.startsWith("/broken") && /[஀-௿]/.test(text)) return { text: "Sorry, I did not understand. Please speak in English.", heard };
  const hit = INTENTS.find((i) => i.match.test(text));
  return { text: hit?.reply ?? "माफ़ कीजिए, मैं समझ नहीं पाया।", heard };
}

export function mockAgent(delayMs = 50): Server {
  return createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") return void res.writeHead(200).end("ok");
    if (req.method !== "POST") return void res.writeHead(405).end();
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      let text = "";
      try {
        const parsed = JSON.parse(body) as { text?: unknown };
        text = typeof parsed.text === "string" ? parsed.text : "";
      } catch {
        return void res.writeHead(400).end();
      }
      setTimeout(
        () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply(text, req.url ?? "/"))),
        delayMs,
      );
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const server = mockAgent(Number(process.env.MOCK_DELAY_MS ?? 50));
  server.listen(Number(process.env.PORT ?? 4000), "0.0.0.0");
  process.once("SIGTERM", () => server.close(() => process.exit(0)));
  process.once("SIGINT", () => server.close(() => process.exit(0)));
}

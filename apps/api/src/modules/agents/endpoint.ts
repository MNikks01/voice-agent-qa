import { createHmac } from "node:crypto";
import { lookup as dnsLookup, promises as dns, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
] as const)
  blocked.addSubnet(net, prefix, "ipv6");

/** True for loopback, private, link-local (cloud metadata), CGNAT, multicast and reserved addresses, including IPv4-mapped IPv6. */
export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1]!, "ipv4");
  const family = isIP(ip);
  if (family === 0) return true;
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

export class UnsafeUrlError extends Error {}

/** Rejects agent URLs we must never call. allowInsecure (dev/CI only) permits http and private hosts such as a local mock bot. */
export async function assertSafeUrl(raw: string, allowInsecure: boolean): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("url is not a valid URL");
  }
  if (url.username || url.password) throw new UnsafeUrlError("url must not contain credentials");
  if (url.protocol !== "https:" && !(allowInsecure && url.protocol === "http:")) throw new UnsafeUrlError("url must use https");
  if (allowInsecure) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addresses.length === 0) throw new UnsafeUrlError("url host does not resolve");
  if (addresses.some(isPrivateAddress)) throw new UnsafeUrlError("url must resolve to a public address");
  return url;
}

export const sign = (secret: string, timestamp: number, body: string) =>
  createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

/** A failed agent call. retryable: timeouts, connection errors, 429 and 5xx. */
export class AgentError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface CallOptions {
  allowInsecure: boolean;
  timeoutMs: number;
  /** Replies above this are cut off and fail the turn (a reply with audio is base64, so it is large). */
  maxBytes?: number;
}

/**
 * POSTs one signed JSON turn to the agent and returns its JSON reply and the round-trip time. The private-address
 * check runs again inside DNS lookup at connect time, so a host that re-resolves to a private address (DNS rebinding)
 * is still refused. Redirects are not followed.
 */
export async function postTurn(
  rawUrl: string,
  secret: string,
  payload: unknown,
  o: CallOptions,
): Promise<{ body: unknown; latencyMs: number }> {
  let url: URL;
  try {
    url = await assertSafeUrl(rawUrl, o.allowInsecure);
  } catch (err) {
    throw new AgentError(err instanceof Error ? err.message : "unsafe url", false);
  }
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const maxBytes = o.maxBytes ?? 8 * 1024 * 1024;
  const lookup = ((
    hostname: string,
    options: object,
    cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) =>
    dnsLookup(hostname, { ...options, all: true }, (err, list) => {
      if (err) return cb(err, []);
      if (!o.allowInsecure && list.some((a) => isPrivateAddress(a.address)))
        return cb(new UnsafeUrlError("resolved to a private address"), []);
      if ((options as { all?: boolean }).all) return cb(null, list);
      cb(null, list[0]!.address, list[0]!.family);
    })) as typeof dnsLookup;

  const started = performance.now();
  const client = url.protocol === "https:" ? https : http;
  const text = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const fail = (err: AgentError) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      req.destroy();
      reject(err);
    };
    const req = client.request(
      url,
      {
        method: "POST",
        lookup,
        timeout: o.timeoutMs,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          "user-agent": "voice-agent-qa/0.1",
          "x-vqa-timestamp": String(timestamp),
          "x-vqa-signature": `sha256=${sign(secret, timestamp, body)}`,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) return fail(new AgentError(`agent returned ${status}`, status === 429 || status >= 500));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) fail(new AgentError(`agent reply is over ${maxBytes} bytes`, false));
          else chunks.push(chunk);
        });
        res.on("error", () => fail(new AgentError("agent connection dropped", true)));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          resolve(Buffer.concat(chunks).toString("utf8"));
        });
      },
    );
    // A hard deadline for the whole exchange, not just socket idle time.
    const deadline = setTimeout(() => fail(new AgentError(`agent timed out after ${o.timeoutMs} ms`, true)), o.timeoutMs);
    req.on("error", (err) =>
      fail(err instanceof UnsafeUrlError ? new AgentError(err.message, false) : new AgentError("could not reach the agent", true)),
    );
    req.end(body);
  });
  const latencyMs = Math.round(performance.now() - started);
  try {
    return { body: JSON.parse(text) as unknown, latencyMs };
  } catch {
    throw new AgentError("agent reply is not JSON", false);
  }
}

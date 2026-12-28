import { RequestGate, MetadataUnavailableError } from "../metadata/RequestGate.js";
import { readBoundedBody } from "../metadata/bounded-body.js";
import { providerResponseError, registerDiagnosticSecret } from "../metadata/provider-diagnostics.js";
import { statedWaitEnd } from "../metadata/stated-wait.js";

export function retryAt(headers, now = Date.now(), provider) {
  // A rate header of 0 or less states no wait.
  const positive = name => (Number(headers.get(name)) > 0 ? headers.get(name) : null);
  const reset = Number(headers.get("x-ratelimit-reset"));
  const end = statedWaitEnd([headers.get("retry-after"), positive("x-ratelimit-reset-after"),
    reset > 0 ? reset * 1000 : null, positive("ratelimit-reset")], now, provider);
  return end === null ? now + 60_000 : Math.max(now + 1000, end);
}

/** One shared request budget per provider, not one per viewer or endpoint. */
export class ProviderHttp {
  constructor({ name, origin, headers, fetch = globalThis.fetch, perSecond = 1 }) {
    this.name = name;
    this.origin = origin;
    this.headers = { "User-Agent": "TorrentTV v1", ...headers };
    for (const [name, value] of Object.entries(headers ?? {})) if (/authorization|api-key/iu.test(name)) registerDiagnosticSecret(value);
    this.fetch = fetch;
    // A conservative local ceiling; response headers can require longer pauses.
    this.gate = new RequestGate({ concurrency: 1, perSecond, queueLimit: 16 });
  }

  async json(path, body, { deadlineAt = Date.now() + 20_000 } = {}) {
    return this.gate.run(async () => {
      const response = await this.fetch(new URL(path, this.origin), {
        headers: { ...this.headers, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadlineAt - Date.now()))), redirect: "error"
      });
      if (response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0" || response.headers.get("ratelimit-remaining") === "0") {
        this.gate.pause(retryAt(response.headers, Date.now(), this.name));
      }
      if (!response.ok) {
        const cause = await providerResponseError(response);
        const error = new MetadataUnavailableError(`provider returned ${response.status}`, { cause });
        error.httpStatus = response.status;
        throw error;
      }
      return JSON.parse((await readBoundedBody(response, 1024 * 1024)).toString("utf8"));
    }, { deadlineAt, priority: body ? 1 : 0 });
  }

  async file(address, allowedHosts) {
    const deadlineAt = Date.now() + 20_000;
    return this.gate.run(async () => {
      let url = new URL(address);
      for (let redirects = 0; redirects < 4; redirects++) {
        if (url.protocol !== "https:" || url.username || url.password || url.port || !allowedHosts.includes(url.hostname)) {
          throw new MetadataUnavailableError("invalid provider download address");
        }
        // API credentials must not be forwarded to file hosts or redirects.
        if (Date.now() >= deadlineAt) throw new MetadataUnavailableError("subtitle download deadline passed");
        const response = await this.fetch(url, { headers: { "User-Agent": "TorrentTV v1" }, signal: AbortSignal.timeout(Math.min(15_000, deadlineAt - Date.now())), redirect: "manual" });
        if (response.status === 429) this.gate.pause(retryAt(response.headers, Date.now(), this.name));
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get("location");
          await response.body?.cancel();
          if (!location) break;
          url = new URL(location, url);
          continue;
        }
        if (!response.ok) throw new MetadataUnavailableError(`subtitle download returned ${response.status}`, { cause: await providerResponseError(response) });
        return readBoundedBody(response, 4 * 1024 * 1024);
      }
      throw new MetadataUnavailableError("too many download redirects");
    }, { deadlineAt, priority: 1 });
  }
}

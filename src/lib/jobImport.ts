import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/**
 * Import a job posting from a URL the user pasted.
 *
 * The URL is untrusted, so this is written as a small guarded
 * fetcher rather than a plain fetch():
 * - http/https only, no credentials in the URL, standard ports only
 * - the host must resolve to public addresses only (no loopback,
 *   private, link-local, cloud-metadata, multicast or reserved
 *   ranges, IPv4 or IPv6), and the connection is pinned to the
 *   addresses that were checked, so DNS cannot answer differently
 *   a second time (rebinding)
 * - redirects are followed by hand and every hop is checked again
 * - the body is streamed with a hard size cap, a content-type
 *   check and one overall timeout
 *
 * Paste is always the reliable path; every failure here says so.
 */

/** Thrown when a job-posting URL cannot be read. The message is
 * shown to the user as-is and always points at the paste option. */
export class JobImportError extends Error {}

const PASTE_HINT = "Paste the job description text instead.";
const MAX_IMPORTED_CHARS = 60_000;
const MAX_BODY_BYTES = 1_000_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/plain",
]);

export interface ResolvedAddress {
  address: string;
  family: number;
}

interface PageResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array> & { destroy?: () => void };
}

/** Seams for tests: a fake DNS answer and a fake page fetch, so
 * the guard logic can be tested without touching the network. */
export interface JobImportDeps {
  lookupHost?: (hostname: string) => Promise<ResolvedAddress[]>;
  fetchPage?: (
    url: URL,
    addresses: ResolvedAddress[],
    signal: AbortSignal,
  ) => Promise<PageResponse>;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Public-address check
// ---------------------------------------------------------------------------

// IPv4 ranges that are not ordinary public internet addresses:
// "this host", private, carrier-grade NAT, loopback, link-local
// (which includes the 169.254.169.254 cloud metadata address),
// benchmarking, documentation, multicast and reserved.
const BLOCKED_IPV4_RANGES: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 29],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function isPublicIpv4(address: string): boolean {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  for (const [base, prefix] of BLOCKED_IPV4_RANGES) {
    const baseValue = ipv4ToInt(base);
    if (baseValue === null) continue;
    const blockSize = 2 ** (32 - prefix);
    if (Math.floor(value / blockSize) === Math.floor(baseValue / blockSize)) {
      return false;
    }
  }
  return true;
}

/** Expand an IPv6 address to its eight 16-bit groups, or null. */
function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase();
  // An embedded IPv4 tail (::ffff:192.0.2.1) counts as two groups.
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const value = ipv4ToInt(tail);
    if (value === null) return null;
    const high = Math.floor(value / 65536).toString(16);
    const low = (value % 65536).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parseHalf = (half: string): number[] | null => {
    if (half === "") return [];
    const groups: number[] = [];
    for (const part of half.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      groups.push(parseInt(part, 16));
    }
    return groups;
  };
  const left = parseHalf(halves[0]);
  const right = halves.length === 2 ? parseHalf(halves[1]) : [];
  if (left === null || right === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isPublicIpv6(address: string): boolean {
  const groups = ipv6Groups(address);
  if (!groups) return false;
  // IPv4-mapped (::ffff:a.b.c.d) is judged by the IPv4 inside it,
  // so ::ffff:127.0.0.1 cannot sneak past as an IPv6 address.
  const isMapped =
    groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (isMapped) {
    const value = groups[6] * 65536 + groups[7];
    const ipv4 = [24, 16, 8, 0]
      .map((shift) => Math.floor(value / 2 ** shift) % 256)
      .join(".");
    return isPublicIpv4(ipv4);
  }
  // Only global unicast (2000::/3) is public. That one check
  // covers loopback, link-local, unique-local, multicast and the
  // unspecified address. A few special ranges inside it that can
  // tunnel or translate to another address are refused too.
  if ((groups[0] & 0xe000) !== 0x2000) return false;
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false; // documentation
  if (groups[0] === 0x2001 && groups[1] === 0x0000) return false; // Teredo
  if (groups[0] === 0x2001 && groups[1] === 0x0002) return false; // benchmarking
  if (groups[0] === 0x2001 && (groups[1] & 0xfff0) === 0x0010) return false; // ORCHID
  if (groups[0] === 0x2001 && (groups[1] & 0xfff0) === 0x0020) return false; // ORCHIDv2
  if (groups[0] === 0x2002) return false; // 6to4 embeds an IPv4 address
  return true;
}

/** True only for an ordinary public internet address. Anything
 * unparseable is refused. */
export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

// ---------------------------------------------------------------------------
// URL and DNS checks
// ---------------------------------------------------------------------------

function blockedError(): JobImportError {
  return new JobImportError(
    `That link points to a local or private address and cannot be imported. ${PASTE_HINT}`,
  );
}

/** Parse the pasted URL and apply every check that needs no DNS. */
function parseImportUrl(urlValue: string): URL {
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    throw new JobImportError(`That does not look like a valid URL. ${PASTE_HINT}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new JobImportError(
      `Only http and https links can be imported. ${PASTE_HINT}`,
    );
  }
  if (url.username || url.password) {
    throw new JobImportError(
      `Links with a username or password in them cannot be imported. ${PASTE_HINT}`,
    );
  }
  // The URL parser drops a default port, so any port still
  // present is a non-standard one.
  if (url.port) {
    throw new JobImportError(
      `Only standard web ports (80 and 443) can be imported. ${PASTE_HINT}`,
    );
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname.includes("%")) throw blockedError();
  const bareHost = hostname.replace(/\.$/, "");
  if (
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal") ||
    bareHost.endsWith(".home.arpa")
  ) {
    throw blockedError();
  }
  if (isIP(bareHost) && !isPublicIpAddress(bareHost)) throw blockedError();
  return url;
}

async function defaultLookupHost(hostname: string): Promise<ResolvedAddress[]> {
  return lookup(hostname, { all: true, verbatim: true });
}

/** Resolve a hostname and refuse it if any answer is not public.
 * The returned addresses are the ones the connection will use. */
async function resolvePublicAddresses(
  url: URL,
  lookupHost: (hostname: string) => Promise<ResolvedAddress[]>,
): Promise<ResolvedAddress[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const family = isIP(hostname);
  if (family) return [{ address: hostname, family }];
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookupHost(hostname.replace(/\.$/, ""));
  } catch {
    throw new JobImportError(`We could not reach that page. ${PASTE_HINT}`);
  }
  if (addresses.length === 0) {
    throw new JobImportError(`We could not reach that page. ${PASTE_HINT}`);
  }
  // One private answer among public ones still refuses the host:
  // the connection could pick either.
  if (addresses.some((entry) => !isPublicIpAddress(entry.address))) {
    throw blockedError();
  }
  return addresses;
}

// ---------------------------------------------------------------------------
// The guarded fetch itself
// ---------------------------------------------------------------------------

/** One GET request, connected to a checked address. The custom
 * lookup hands Node only the validated addresses, so the address
 * that was checked is the address that is connected to. The
 * hostname is still used for the Host header and, on https, for
 * the certificate check. Redirects are not followed here. */
function fetchPageOnce(
  url: URL,
  addresses: ResolvedAddress[],
  signal: AbortSignal,
): Promise<PageResponse> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const isHttps = url.protocol === "https:";
  const send = isHttps ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      {
        hostname,
        port: isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        signal,
        servername: isHttps && !isIP(hostname) ? hostname : undefined,
        lookup: (_host, options, callback) => {
          if (typeof options === "object" && options.all) {
            callback(null, addresses);
          } else {
            callback(null, addresses[0].address, addresses[0].family);
          }
        },
        headers: {
          // url.host keeps the brackets an IPv6 literal needs.
          Host: url.host,
          "User-Agent": "CareerCraft/0.1 (job import)",
          Accept: "text/html, application/xhtml+xml, text/plain",
        },
      },
      (res) => {
        const encoding = String(res.headers["content-encoding"] ?? "")
          .trim()
          .toLowerCase();
        let body: PageResponse["body"] = res;
        // We never ask for compression, but some servers send it
        // anyway. The size cap counts decoded bytes, so a small
        // compressed body cannot expand past it.
        if (encoding === "gzip" || encoding === "x-gzip") {
          body = res.pipe(createGunzip());
        } else if (encoding === "deflate") {
          body = res.pipe(createInflate());
        } else if (encoding === "br") {
          body = res.pipe(createBrotliDecompress());
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function headerValue(
  headers: PageResponse["headers"],
  name: string,
): string {
  const value = headers[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function discardBody(body: PageResponse["body"]): void {
  try {
    body.destroy?.();
  } catch {
    // Already gone; nothing to clean up.
  }
}

/** Read a response body as text, stopping at the size cap and
 * at the overall deadline, whichever comes first. */
async function readBodyText(
  response: PageResponse,
  signal: AbortSignal,
): Promise<string> {
  const declaredLength = Number(headerValue(response.headers, "content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    discardBody(response.body);
    throw new JobImportError(`That page is too large to import. ${PASTE_HINT}`);
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const iterator = response.body[Symbol.asyncIterator]();
  for (;;) {
    if (signal.aborted) {
      discardBody(response.body);
      throw new JobImportError(
        `That page took too long to load. ${PASTE_HINT}`,
      );
    }
    let step: IteratorResult<Uint8Array>;
    try {
      step = await Promise.race([
        iterator.next(),
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new Error("import timed out")),
            { once: true },
          );
        }),
      ]);
    } catch {
      discardBody(response.body);
      throw new JobImportError(
        signal.aborted
          ? `That page took too long to load. ${PASTE_HINT}`
          : `We could not read that page. ${PASTE_HINT}`,
      );
    }
    if (step.done) break;
    totalBytes += step.value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      discardBody(response.body);
      throw new JobImportError(`That page is too large to import. ${PASTE_HINT}`);
    }
    chunks.push(step.value);
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const charset = headerValue(response.headers, "content-type").match(
    /charset=([\w-]+)/i,
  )?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** Strip an HTML page down to readable text. Deliberately simple:
 * job boards that render with JavaScript will yield little text,
 * and the caller then tells the user to paste instead. */
export function htmlToText(html: string): { text: string; title: string } {
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = (titleMatch?.[1] ?? "").replace(/\s+/g, " ").trim();
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return { text, title };
}

/** Fetch a job-posting URL and extract its text. Throws
 * JobImportError with a clear, honest message on any failure —
 * the UI then asks the user to paste the text instead. */
export async function fetchJobTextFromUrl(
  urlValue: string,
  deps: JobImportDeps = {},
): Promise<{ text: string; title: string }> {
  const lookupHost = deps.lookupHost ?? defaultLookupHost;
  const fetchPage = deps.fetchPage ?? fetchPageOnce;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    deps.timeoutMs ?? TIMEOUT_MS,
  );
  try {
    let url = parseImportUrl(urlValue);
    for (let hop = 0; ; hop++) {
      const addresses = await resolvePublicAddresses(url, lookupHost);
      let response: PageResponse;
      try {
        response = await fetchPage(url, addresses, controller.signal);
      } catch {
        throw new JobImportError(
          controller.signal.aborted
            ? `That page took too long to load. ${PASTE_HINT}`
            : `We could not reach that page. ${PASTE_HINT}`,
        );
      }
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = headerValue(response.headers, "location");
        discardBody(response.body);
        if (!location) {
          throw new JobImportError(
            `That page answered with an error (${response.status}). ${PASTE_HINT}`,
          );
        }
        if (hop >= MAX_REDIRECTS) {
          throw new JobImportError(
            `That link redirects too many times. ${PASTE_HINT}`,
          );
        }
        // Every hop goes through the same checks as the first
        // URL, so a public page cannot redirect us somewhere
        // private.
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new JobImportError(
            `That link redirects to an invalid address. ${PASTE_HINT}`,
          );
        }
        url = parseImportUrl(next.toString());
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        discardBody(response.body);
        throw new JobImportError(
          `That page answered with an error (${response.status}). ${PASTE_HINT}`,
        );
      }
      const contentType = headerValue(response.headers, "content-type")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
        discardBody(response.body);
        throw new JobImportError(
          `That link is not a readable web page. ${PASTE_HINT}`,
        );
      }
      const body = await readBodyText(response, controller.signal);
      const extracted =
        contentType === "text/plain"
          ? { text: body, title: "" }
          : htmlToText(body);
      const text = extracted.text.slice(0, MAX_IMPORTED_CHARS).trim();
      if (text.length < 200) {
        throw new JobImportError(
          `We could not read enough text from that page (many job boards need JavaScript). ${PASTE_HINT}`,
        );
      }
      return { text, title: extracted.title };
    }
  } finally {
    clearTimeout(timeout);
  }
}

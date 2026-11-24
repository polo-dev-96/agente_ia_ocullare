import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';
import { get as httpsGet } from 'node:https';

type Resolver = (hostname: string) => Promise<string[]>;
const resolveIpv4: Resolver = async hostname => (await dnsLookup(hostname, { family: 4, all: true, verbatim: true })).map(x => x.address);

// Bloqueio conservador de redes locais, reservadas, documentação, multicast e CGNAT.
function publicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number) as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224 || a >= 240) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99) || (b === 2 && c === 0))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

export async function validateMediaTarget(raw: string, allowedHosts: readonly string[], resolver: Resolver = resolveIpv4): Promise<{ url: URL; address: string }> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('invalid_media_url'); }
  const allowed = allowedHosts.map(host => host.toLowerCase());
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || url.hash ||
      isIP(url.hostname) || !allowed.includes(url.hostname.toLowerCase())) throw new Error('disallowed_media_url');
  const addresses = await resolver(url.hostname);
  if (!addresses.length || addresses.some(address => !publicIpv4(address))) throw new Error('disallowed_media_address');
  return { url, address: addresses[0]! };
}

export interface DownloadedMedia { bytes: Buffer; mimeType: string }
export async function downloadMedia(raw: string, expectedMime: string, allowedHosts: readonly string[],
  options: { maxBytes: number; timeoutMs: number; resolver?: Resolver }): Promise<DownloadedMedia> {
  if (!Number.isInteger(options.maxBytes) || options.maxBytes < 1 || options.maxBytes > 25000000 ||
      !Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 60000 ||
      !/^(audio\/[a-z0-9.+-]+|image\/[a-z0-9.+-]+|application\/pdf)$/i.test(expectedMime)) throw new Error('invalid_media_options');
  const started = Date.now();
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  const target = await Promise.race([
    validateMediaTarget(raw, allowedHosts, options.resolver),
    new Promise<never>((_, reject) => { dnsTimer = setTimeout(() => reject(new Error('media_timeout')), options.timeoutMs); })
  ]).finally(() => { if (dnsTimer) clearTimeout(dnsTimer); });
  const { url, address } = target;
  const remaining = options.timeoutMs - (Date.now() - started);
  if (remaining <= 0) throw new Error('media_timeout');
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error?: Error, value?: DownloadedMedia) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(value!);
    };
    // O destino DNS é validado e fixado no socket; TLS continua validando o hostname original.
    const lookup = ((_host, _options, callback) => callback(null, address, 4)) as LookupFunction;
    const req = httpsGet(url, { lookup, family: 4, headers: { accept: expectedMime } }, response => {
      if (response.statusCode !== 200) { response.destroy(); done(new Error('media_download_failed')); return; }
      const mime = String(response.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (mime !== expectedMime.toLowerCase()) { response.destroy(); done(new Error('media_type_mismatch')); return; }
      const parts: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > options.maxBytes) { response.destroy(); done(new Error('media_too_large')); }
        else parts.push(chunk);
      });
      response.on('error', () => done(new Error('media_download_failed')));
      response.on('end', () => {
        const bytes = Buffer.concat(parts);
        if (!bytes.length || (mime === 'application/pdf' && !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))) { done(new Error('invalid_media_content')); return; }
        done(undefined, { bytes, mimeType: mime });
      });
    });
    const timer = setTimeout(() => { req.destroy(); done(new Error('media_timeout')); }, remaining);
    req.on('error', () => done(new Error('media_download_failed')));
  });
}

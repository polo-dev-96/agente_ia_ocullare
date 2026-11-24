import type { IncomingMessage } from './messages.js';
import type { MessageSource } from './shadow-pipeline.js';

/** Leitura injetável: ainda não ativada pelo worker nem configurada com credenciais reais. */
export class WtsMessageReader {
  constructor(private readonly fetcher: typeof fetch, private readonly authHeader: { name: string; value: string },
    private readonly timeoutMs = 15000, private readonly maxBytes = 1048576) {
    if (!/^[a-zA-Z0-9-]+$/.test(authHeader.name) || /^(host|cookie|content-length)$/i.test(authHeader.name) || !authHeader.value || /[\r\n]/.test(authHeader.value)) throw new Error('invalid_auth');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || !Number.isInteger(maxBytes) || maxBytes < 1) throw new Error('invalid_limits');
  }
  async list(sessionId: string, after: string): Promise<IncomingMessage[]> {
    if (!sessionId || sessionId.length > 256 || sessionId === '.' || sessionId === '..' || /[\x00-\x1f\x7f]/.test(sessionId) || !Number.isFinite(Date.parse(after))) throw new Error('invalid_request');
    const url = new URL(`https://api.wts.chat/chat/v1/session/${encodeURIComponent(sessionId)}/message`);
    url.searchParams.set('CreatedAt.After', after);
    url.searchParams.set('OrderBy', 'createdAt');
    url.searchParams.set('OrderDirection', 'ASCENDING');
    const response = await this.fetcher(url, { method: 'GET', headers: { accept: 'application/json', [this.authHeader.name]: this.authHeader.value },
      redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) });
    if (!response.ok || !response.body) throw new Error('wts_unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > this.maxBytes) throw new Error('response_too_large');
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => undefined); }
    let json: unknown;
    try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('invalid_response'); }
    if (!json || typeof json !== 'object' || !Array.isArray((json as { items?: unknown }).items)) throw new Error('invalid_response');
    const metadata = json as { next?: unknown; nextPage?: unknown; hasNext?: unknown; count?: unknown; items: unknown[] };
    if (metadata.next || metadata.nextPage || metadata.hasNext === true ||
        (typeof metadata.count === 'number' && metadata.count > metadata.items.length)) throw new Error('incomplete_response');
    // Contrato completo da plataforma continua pendente; não tratar registros malformados como mensagens válidas.
    const result: IncomingMessage[] = [];
    for (const item of (json as { items: unknown[] }).items) {
      if (!item || typeof item !== 'object') throw new Error('invalid_response');
      const m = item as Record<string, unknown>;
      if (m.direction !== 'FROM_HUB' || m.origin !== 'GATEWAY') continue;
      if (typeof m.id !== 'string' || typeof m.createdAt !== 'string' || typeof m.type !== 'string') throw new Error('invalid_response');
      result.push(m as unknown as IncomingMessage);
    }
    return result;
  }
}

/** Liga o leitor ao pipeline sem ativar rede nem armazenar credenciais no código. */
export function wtsMessageSource(reader: WtsMessageReader): MessageSource {
  return { requiresMarker: true, async list(_channel, sessionId, after) { return reader.list(sessionId, after); } };
}

/** Credencial compartilhada dos dois canais; token sem o prefixo Bearer. */
export function sharedWtsMessageSource(token: string, fetcher: typeof fetch): MessageSource {
  if (!token || token !== token.trim() || /[\r\n]/.test(token) || /^Bearer\s/i.test(token)) throw new Error('invalid_wts_api_token');
  return wtsMessageSource(new WtsMessageReader(fetcher, { name: 'Authorization', value: `Bearer ${token}` }));
}

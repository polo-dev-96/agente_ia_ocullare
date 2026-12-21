import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Channel } from './config.js';
import type { SendResult } from './outgoing.js';

export interface ChatbotRequest { channel: Channel; sessionId: string; sender: string; recipient: string }
type Diagnostics = { body: 'empty' | 'json_object' | 'json_other' | 'non_json' | 'too_large' | 'unreadable'; success?: boolean; skipped?: boolean; isSuccess?: boolean };
type ChatbotResult = SendResult & { diagnostics?: Diagnostics };
async function diagnostics(response: Response): Promise<Diagnostics> {
  if (!response.body) return { body: 'empty' };
  const reader = response.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength;
      if (size > 32768) return { body: 'too_large' }; parts.push(value); }
  } catch { return { body: 'unreadable' }; }
  finally { await reader.cancel().catch(() => undefined); }
  if (!size) return { body: 'empty' };
  let data: unknown;
  try { data = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return { body: 'non_json' }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { body: 'json_other' };
  const obj = data as Record<string, unknown>; const safe: Diagnostics = { body: 'json_object' };
  for (const key of ['success', 'skipped', 'isSuccess'] as const) if (typeof obj[key] === 'boolean') safe[key] = obj[key];
  return safe;
}
export class WtsChatbot {
  constructor(private readonly token: string, private readonly botKeys: Record<Channel, string>, private readonly fetcher: typeof fetch = fetch) {
    if (!token || token.trim() !== token || /[\r\n]/.test(token) || /^Bearer\s/i.test(token)) throw new Error('invalid_chatbot_config');
  }
  async send(request: ChatbotRequest): Promise<ChatbotResult> {
    const botKey = this.botKeys[request.channel];
    if (![botKey, request.sessionId, request.sender, request.recipient].every(v => typeof v === 'string' && !!v.trim() && v === v.trim() && !/[\x00-\x1f\x7f]/.test(v))) throw new Error('invalid_chatbot_request');
    try {
      const response = await this.fetcher('https://api.wts.chat/chat/v1/chatbot/send', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
        body: JSON.stringify({ botKey, to: request.recipient, sessionId: request.sessionId, from: request.sender,
          options: { skipIfBotInExecution: true, skipIfInProgress: true, forceStartSession: false } })
      });
      return { status: response.ok ? 'accepted' : 'unknown', httpStatus: response.status, diagnostics: await diagnostics(response) };
    } catch { return { status: 'unknown', httpStatus: null }; }
  }
}

/** Registra a tentativa antes do POST; resultado incerto não é repetido automaticamente. */
export class PostgresChatbotContinuations {
  private readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, max: 4 }); }
  async next(afterEventId: string, enabledChannels: readonly Channel[] = ['fixo', 'movel']): Promise<string | null> {
    if (!/^\d+$/.test(afterEventId)) throw new Error('invalid_event_watermark');
    const result = await this.pool.query(`SELECT c.outgoing_id FROM test_chatbot_continuations c
      JOIN outgoing_messages o ON o.id=c.outgoing_id JOIN test_delivery_results r ON r.outgoing_id=o.id
      JOIN incoming_events e ON e.id=r.event_id
      WHERE e.id>$1::bigint AND o.status='accepted' AND c.status='pending' AND e.channel=ANY($2::text[]) ORDER BY e.id LIMIT 1`, [afterEventId, enabledChannels]);
    return result.rows[0]?.outgoing_id ?? null;
  }
  async run(id: string, sender: WtsChatbot): Promise<SendResult | { status: 'not_claimed' }> {
    const attempt = randomUUID();
    const claimed = await this.pool.query(`UPDATE test_chatbot_continuations c SET status='sending',attempt_id=$2,attempted_at=now()
      FROM outgoing_messages o WHERE c.outgoing_id=$1 AND o.id=c.outgoing_id AND o.status='accepted' AND c.status='pending'
      RETURNING o.channel,o.session_id,o.sender,c.recipient`, [id, attempt]);
    if (!claimed.rowCount) return { status: 'not_claimed' };
    const row = claimed.rows[0];
    let result: ChatbotResult;
    try { result = await sender.send({ channel: row.channel, sessionId: row.session_id, sender: row.sender, recipient: row.recipient }); }
    catch { result = { status: 'unknown', httpStatus: null }; }
    const saved = await this.pool.query(`UPDATE test_chatbot_continuations SET status=$3,http_status=$4,completed_at=now(),response_diagnostics=$5::jsonb
      WHERE outgoing_id=$1 AND attempt_id=$2 AND status='sending'`, [id, attempt, result.status, result.httpStatus, JSON.stringify(result.diagnostics ?? null)]);
    if (saved.rowCount !== 1) throw new Error('chatbot_result_not_persisted');
    return result;
  }
  async close(): Promise<void> { await this.pool.end(); }
}

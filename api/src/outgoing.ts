import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Channel, Config } from './config.js';

export interface OutgoingRequest { channel: Channel; sessionId: string; responseKey: string; sender: string; recipient: string; text: string }
export interface ClaimedMessage extends OutgoingRequest { id: string; attemptId: string }
export interface Outbox {
  enqueue(request: OutgoingRequest): Promise<string>;
  claim(id: string): Promise<ClaimedMessage | null>;
  finish(id: string, attemptId: string, result: SendResult): Promise<boolean>;
  close(): Promise<void>;
}
export type ReplyIntent = Omit<OutgoingRequest, 'sender'>;
export async function enqueueReply(outbox: Outbox, config: Pick<Config, 'channels' | 'enabledChannels'>, intent: ReplyIntent): Promise<string> {
  if (!config.enabledChannels.includes(intent.channel)) throw new Error('channel_disabled');
  const sender = config.channels[intent.channel]?.whatsappNumber;
  if (!sender) throw new Error('channel_sender_not_configured');
  return outbox.enqueue({ ...intent, sender });
}
export type SendResult = { status: 'accepted' | 'unknown'; httpStatus: number | null };

function validId(value: string, max: number): boolean {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}
export function normalizeOutgoing(request: OutgoingRequest): OutgoingRequest {
  if (!['fixo', 'movel'].includes(request.channel) || !validId(request.sessionId, 256) || !validId(request.responseKey, 256) ||
      !validId(request.sender, 128) || !validId(request.recipient, 128) || typeof request.text !== 'string' || !request.text.trim() ||
      Buffer.byteLength(request.text, 'utf8') > 16384) throw new Error('invalid_outgoing_message');
  return { ...request, text: request.text.trim().replaceAll('**', '*') };
}

/** O cliente não é ativado por nenhum endpoint ou worker; fetch é injetado. */
export class WtsSender {
  constructor(private readonly token: string, private readonly fetcher: typeof fetch, private readonly timeoutMs = 15000) {
    if (!token || token !== token.trim() || /[\r\n]/.test(token) || /^Bearer\s/i.test(token) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new Error('invalid_sender_config');
  }
  async send(message: OutgoingRequest): Promise<SendResult> {
    const clean = normalizeOutgoing(message);
    try {
      const response = await this.fetcher('https://api.wts.chat/chat/v1/message/send', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
        body: JSON.stringify({ body: { text: clean.text }, from: clean.sender, to: clean.recipient })
      });
      // Nenhuma suposição sobre confirmação de entrega ou idempotência do fornecedor.
      return { status: response.ok ? 'accepted' : 'unknown', httpStatus: response.status };
    } catch { return { status: 'unknown', httpStatus: null }; }
  }
}

export class PostgresOutbox implements Outbox {
  private readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, max: 4 }); }
  async enqueue(request: OutgoingRequest): Promise<string> {
    const clean = normalizeOutgoing(request);
    const hash = createHash('sha256').update(JSON.stringify([clean.sender, clean.recipient, clean.text])).digest('hex');
    const result = await this.pool.query(`INSERT INTO outgoing_messages
      (id, channel, session_id, response_key, payload_hash, sender, recipient, message_text)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (channel, session_id, response_key) DO UPDATE SET payload_hash=outgoing_messages.payload_hash
        WHERE outgoing_messages.payload_hash=EXCLUDED.payload_hash RETURNING id`,
      [randomUUID(), clean.channel, clean.sessionId, clean.responseKey, hash, clean.sender, clean.recipient, clean.text]);
    if (!result.rowCount) throw new Error('outgoing_idempotency_conflict');
    return result.rows[0].id as string;
  }
  async claim(id: string): Promise<ClaimedMessage | null> {
    const attempt = randomUUID();
    const result = await this.pool.query(`UPDATE outgoing_messages SET status='sending', attempt_id=$2, attempted_at=clock_timestamp()
      WHERE id=$1 AND status='pending' RETURNING id, channel, session_id, response_key, sender, recipient, message_text`, [id, attempt]);
    const r = result.rows[0];
    return r ? { id: r.id, attemptId: attempt, channel: r.channel, sessionId: r.session_id, responseKey: r.response_key,
      sender: r.sender, recipient: r.recipient, text: r.message_text } : null;
  }
  async finish(id: string, attemptId: string, result: SendResult): Promise<boolean> {
    const update = await this.pool.query(`UPDATE outgoing_messages SET status=$3, http_status=$4, completed_at=clock_timestamp()
      WHERE id=$1 AND attempt_id=$2 AND status='sending'`, [id, attemptId, result.status, result.httpStatus]);
    return update.rowCount === 1;
  }
  async close(): Promise<void> { await this.pool.end(); }
}

/** Uma tentativa apenas. Falha de persistência após POST deixa status sending para conciliação. */
export async function deliverOnce(outbox: Outbox, sender: WtsSender, id: string): Promise<SendResult | { status: 'not_claimed' }> {
  const message = await outbox.claim(id);
  if (!message) return { status: 'not_claimed' };
  const result = await sender.send(message);
  if (!await outbox.finish(id, message.attemptId, result)) throw new Error('outgoing_result_not_persisted');
  return result;
}

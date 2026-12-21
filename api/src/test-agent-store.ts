import pg from 'pg';
import type { SpecialtyApi } from './consultar-especialidades.js';
import type { AgentModule } from './prompts.js';
import { simulateIncomingTurn } from './main-flow.js';
import type { KnowledgeRetriever } from './pinecone.js';
import type { ModelAdapter } from './main-agent.js';
import { disabledMedia, localMessageSource } from './shadow-pipeline.js';
import type { Channel } from './config.js';
import { createHash, randomUUID } from 'node:crypto';
import { normalizeOutgoing } from './outgoing.js';
import type { ClinicEffects } from './clinic-effects.js';
import type { WtsConsultationEffects } from './wts-consultation-effects.js';
import type { Supervisor } from './supervisor.js';
import type { MediaProcessors } from './messages.js';
import { examHandoffConfirmed } from './exames-intencao.js';

/** Consome eventos em modo de simulação. Não envia mensagens nem altera a fila de produção. */
export class TestAgentStore {
  private readonly pool: pg.Pool;
  constructor(url: string, private readonly deps: { prompts: Record<AgentModule, string>; model: () => ModelAdapter; clinic: SpecialtyApi; effects?: ClinicEffects; wtsEffects?: WtsConsultationEffects; knowledge?: KnowledgeRetriever; supervisor?: Supervisor; media?: MediaProcessors; bufferWindowMs?: number; enabledChannels?: readonly Channel[]; delivery?: { senders: Record<Channel, string>; resumeChatbot?: boolean } }) {
    if (!Number.isInteger(deps.bufferWindowMs ?? 0) || (deps.bufferWindowMs ?? 0) < 0 || (deps.bufferWindowMs ?? 0) > 3600000) throw new Error('invalid_buffer_window');
    this.pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, max: 4 });
  }
  async lastEventId(): Promise<string> {
    const result = await this.pool.query('SELECT COALESCE(MAX(id),0)::text AS id FROM incoming_events');
    return result.rows[0].id as string;
  }
  async nextPendingDelivery(afterEventId: string): Promise<string | null> {
    if (!this.deps.delivery || !/^\d+$/.test(afterEventId)) throw new Error('invalid_delivery_config');
    const result = await this.pool.query(`SELECT o.id FROM test_delivery_results r JOIN incoming_events e ON e.id=r.event_id
      JOIN outgoing_messages o ON o.id=r.outgoing_id WHERE e.id>$1::bigint AND o.status='pending' AND e.channel=ANY($2::text[]) ORDER BY e.id LIMIT 1`, [afterEventId, this.deps.enabledChannels ?? ['fixo','movel']]);
    return result.rows[0]?.id ?? null;
  }
  async processNext(sessionId?: string, afterEventId = '0'): Promise<'idle' | 'simulated' | 'blocked'> {
    if (!/^\d+$/.test(afterEventId)) throw new Error('invalid_event_watermark');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const resultsTable = this.deps.delivery ? 'test_delivery_results' : 'test_agent_results';
      const sessionsTable = this.deps.delivery ? 'test_delivery_sessions' : 'test_agent_sessions';
      // Uma nova chegada após o término incerto comprova que a sessão voltou a
      // emitir webhooks. Não repete a chamada anterior nem altera seu diagnóstico.
      const continuationGuard = this.deps.delivery?.resumeChatbot ? `OR EXISTS (
        SELECT 1 FROM test_chatbot_continuations c WHERE c.outgoing_id=o.id AND c.status <> 'accepted'
        AND NOT (c.status='unknown' AND c.completed_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM incoming_events recovered
          WHERE recovered.channel=e.channel AND recovered.session_id=e.session_id
            AND recovered.id>=e.id AND recovered.received_at>c.completed_at
        )))` : '';
      const deliveryGuard = this.deps.delivery ? `AND NOT EXISTS (SELECT 1 FROM incoming_events p JOIN test_delivery_results r ON r.event_id=p.id
        LEFT JOIN outgoing_messages o ON o.id=r.outgoing_id WHERE p.channel=e.channel AND p.session_id=e.session_id AND p.id<e.id
        AND (r.status='blocked' OR o.status IS DISTINCT FROM 'accepted' ${continuationGuard}))` : '';
      const candidates = await client.query(`SELECT e.id, e.channel, e.session_id, e.message_id, e.payload
        FROM incoming_events e WHERE ($1::text IS NULL OR e.session_id=$1) AND e.id > $2::bigint AND e.channel=ANY($4::text[]) AND NOT EXISTS (SELECT 1 FROM ${resultsTable} r WHERE r.event_id=e.id)
          AND NOT EXISTS (SELECT 1 FROM incoming_events p LEFT JOIN ${resultsTable} r ON r.event_id=p.id
            WHERE p.channel=e.channel AND p.session_id=e.session_id AND p.id<e.id AND p.id>$2::bigint AND (r.event_id IS NULL OR r.status='blocked'))
        ${deliveryGuard}
        AND NOT EXISTS (SELECT 1 FROM incoming_events recent WHERE recent.channel=e.channel AND recent.session_id=e.session_id AND recent.id>$2::bigint
          AND recent.received_at > clock_timestamp() - ($3::integer * interval '1 millisecond'))
        ORDER BY e.id LIMIT 1`, [sessionId ?? null, afterEventId, this.deps.bufferWindowMs ?? 0, this.deps.enabledChannels ?? ['fixo','movel']]);
      if (!candidates.rowCount) { await client.query('COMMIT'); return 'idle'; }
      let event = candidates.rows[0];
      const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked', [JSON.stringify(['test-agent', event.channel, event.session_id])]);
      if (!lock.rows[0].locked) { await client.query('COMMIT'); return 'idle'; }
      const fresh = await client.query(`SELECT 1 FROM ${resultsTable} WHERE event_id=$1`, [event.id]);
      if (fresh.rowCount) { await client.query('COMMIT'); return 'idle'; }
      const recent = await client.query(`SELECT 1 FROM incoming_events WHERE channel=$1 AND session_id=$2 AND id>$3::bigint
        AND received_at > clock_timestamp() - ($4::integer * interval '1 millisecond') LIMIT 1`, [event.channel, event.session_id, afterEventId, this.deps.bufferWindowMs ?? 0]);
      if (recent.rowCount) { await client.query('COMMIT'); return 'idle'; }
      const batchResult = (this.deps.bufferWindowMs ?? 0) > 0 ? await client.query(`SELECT e.id,e.channel,e.session_id,e.message_id,e.payload FROM incoming_events e
        WHERE e.channel=$1 AND e.session_id=$2 AND e.id >= $3 AND e.id>$4::bigint AND NOT EXISTS (SELECT 1 FROM ${resultsTable} r WHERE r.event_id=e.id)
        ORDER BY e.id LIMIT 101`, [event.channel,event.session_id,event.id,afterEventId]) : { rows: [event] };
      const batch = batchResult.rows;
      if (batch.length > 100) {
        await client.query(`INSERT INTO ${resultsTable} (event_id,status,reason) VALUES ($1,'blocked','batch_too_large')`, [event.id]);
        await client.query('COMMIT'); return 'blocked';
      }
      const ordered = [...batch].sort((a,b) => Date.parse(a.payload?.lastMessage?.createdAt ?? '') - Date.parse(b.payload?.lastMessage?.createdAt ?? ''));
      event = ordered.at(-1)!;
      const saved = await client.query(`SELECT * FROM ${sessionsTable} WHERE channel=$1 AND session_id=$2`, [event.channel, event.session_id]);
      const row = saved.rows[0];
      const message = event.payload?.lastMessage;
      const marker = row?.last_message_id && row?.last_message_created_at ? { id: row.last_message_id as string, createdAt: (row.last_message_created_at as Date).toISOString() } : null;
      const result = await simulateIncomingTurn({ channel: event.channel as Channel, sessionId: event.session_id, payloads: batch.map(row => row.payload),
        state: { contactId: row?.contact_id ?? null, consultation: row?.consultation ?? { etapa: 'inicio' }, exams: row?.exams ?? {} },
        marker, processedIds: new Set(marker ? [marker.id] : []), history: row?.history ?? [], now: new Date() },
        { source: localMessageSource, media: this.deps.media ?? disabledMedia, prompts: this.deps.prompts, model: this.deps.model(), clinic: this.deps.clinic, effects: this.deps.effects, wtsEffects: this.deps.wtsEffects, knowledge: this.deps.knowledge, supervisor: this.deps.supervisor });
      if (result.status === 'blocked') {
        await client.query(`INSERT INTO ${resultsTable} (event_id,status,reason) VALUES ($1,$2,$3)`, [batch[0].id, 'blocked', result.reason]);
      } else {
        let outgoingId: string | null = null;
        if (this.deps.delivery) {
          const humanHandoff = result.route === 'exames' && examHandoffConfirmed(result.exams) || result.route === 'consulta' && result.consultation.transferencia_urgencia_concluida === true;
          const resumeChatbot = this.deps.delivery.resumeChatbot && !humanHandoff;
          const recipient = typeof event.payload?.contact?.phonenumber === 'string' ? event.payload.contact.phonenumber.trim() : '';
          const chatbotRecipient = typeof event.payload?.contact?.['display-phonenumber'] === 'string' ? event.payload.contact['display-phonenumber'].trim() : '';
          if (!recipient || (resumeChatbot && !chatbotRecipient)) {
            await client.query(`INSERT INTO ${resultsTable} (event_id,status,reason) VALUES ($1,$2,$3)`, [batch[0].id, 'blocked', 'missing_recipient']);
            await client.query('COMMIT'); return 'blocked';
          }
          const messageOut = normalizeOutgoing({ channel: event.channel, sessionId: event.session_id, responseKey: `test-delivery:${event.id}`,
            sender: this.deps.delivery.senders[event.channel as Channel], recipient, text: result.response });
          outgoingId = randomUUID();
          const hash = createHash('sha256').update(JSON.stringify([messageOut.sender, messageOut.recipient, messageOut.text])).digest('hex');
          await client.query(`INSERT INTO outgoing_messages (id,channel,session_id,response_key,payload_hash,sender,recipient,message_text)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [outgoingId,messageOut.channel,messageOut.sessionId,messageOut.responseKey,hash,messageOut.sender,messageOut.recipient,messageOut.text]);
          if (resumeChatbot) await client.query('INSERT INTO test_chatbot_continuations (outgoing_id,recipient) VALUES ($1,$2)', [outgoingId, chatbotRecipient]);
        }
        const history = [...(row?.history ?? []), { role: 'user', text: result.historyInput ?? ordered.map(item => item.payload.lastMessage.text ?? '').join('\n').trim() }, { role: 'assistant', text: result.response }].slice(-12);
        await client.query(`INSERT INTO ${sessionsTable} (channel,session_id,contact_id,consultation,exams,history,last_message_id,last_message_created_at)
          VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8)
          ON CONFLICT (channel,session_id) DO UPDATE SET contact_id=EXCLUDED.contact_id, consultation=EXCLUDED.consultation,
            exams=EXCLUDED.exams, history=EXCLUDED.history, last_message_id=EXCLUDED.last_message_id, last_message_created_at=EXCLUDED.last_message_created_at`,
          [event.channel,event.session_id,event.payload.contact.id,JSON.stringify(result.consultation),JSON.stringify(result.exams),JSON.stringify(history),message.id,message.createdAt]);
        for (const item of batch) {
          if (this.deps.delivery) await client.query(`INSERT INTO ${resultsTable} (event_id,status,route,response,outgoing_id) VALUES ($1,$2,$3,$4,$5)`, [item.id, 'simulated', result.route, result.response, outgoingId]);
          else await client.query(`INSERT INTO ${resultsTable} (event_id,status,route,response) VALUES ($1,$2,$3,$4)`, [item.id, 'simulated', result.route, result.response]);
        }
      }
      await client.query('COMMIT');
      return result.status;
    } catch (err) { await client.query('ROLLBACK').catch(() => undefined); throw err; }
    finally { client.release(); }
  }
  async close(): Promise<void> { await this.pool.end(); }
}

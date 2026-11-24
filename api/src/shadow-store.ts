import pg from 'pg';
import { prepareShadowPipeline, localMessageSource, disabledMedia, type MessageSource, type ShadowMarker } from './shadow-pipeline.js';
import type { MediaProcessors } from './messages.js';
import type { Channel } from './config.js';
import type { ShadowSession } from './shadow-domain.js';

export type ShadowOutcome = 'processed' | 'blocked' | 'idle' | 'retry';
type BatchRow = { id: string; payload: unknown };
type Snapshot = { channel: Channel; sessionId: string; rows: BatchRow[]; state: ShadowSession; marker: ShadowMarker | null };

/** Resultados externos são obtidos sem locks e validados novamente antes do commit. */
export class ShadowStore {
  private readonly pool: pg.Pool;
  constructor(url: string, private readonly bufferWindowMs = 20000,
    private readonly source: MessageSource = localMessageSource, private readonly media: MediaProcessors = disabledMedia) {
    if (!Number.isInteger(bufferWindowMs) || bufferWindowMs < 0 || bufferWindowMs > 3600000) throw new Error('invalid_buffer_window');
    this.pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, max: 4 });
  }

  private async snapshot(): Promise<Snapshot | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const head = await client.query(`SELECT e.id, e.channel, e.session_id FROM incoming_events e
        WHERE NOT EXISTS (SELECT 1 FROM shadow_results r WHERE r.event_id=e.id)
          AND NOT EXISTS (SELECT 1 FROM incoming_events p LEFT JOIN shadow_results r ON r.event_id=p.id
            WHERE p.channel=e.channel AND p.session_id=e.session_id AND p.id<e.id AND (r.event_id IS NULL OR r.status='blocked'))
          AND NOT EXISTS (SELECT 1 FROM incoming_events recent WHERE recent.channel=e.channel AND recent.session_id=e.session_id
            AND recent.received_at > clock_timestamp() - ($1::integer * interval '1 millisecond'))
        ORDER BY e.id FOR UPDATE OF e SKIP LOCKED LIMIT 1`, [this.bufferWindowMs]);
      if (!head.rowCount) { await client.query('COMMIT'); return null; }
      const e = head.rows[0];
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([e.channel, e.session_id])]);
      const recent = await client.query(`SELECT 1 FROM incoming_events WHERE channel=$1 AND session_id=$2
        AND received_at > clock_timestamp() - ($3::integer * interval '1 millisecond') LIMIT 1`, [e.channel, e.session_id, this.bufferWindowMs]);
      if (recent.rowCount) { await client.query('COMMIT'); return null; }
      const rows = await client.query(`SELECT e.id, e.payload FROM incoming_events e WHERE e.channel=$1 AND e.session_id=$2
        AND e.id >= $3 AND NOT EXISTS (SELECT 1 FROM shadow_results r WHERE r.event_id=e.id) ORDER BY e.id LIMIT 101`, [e.channel, e.session_id, e.id]);
      const stateResult = await client.query(`SELECT contact_id, consultation, exams, last_message_id, last_message_created_at
        FROM shadow_sessions WHERE channel=$1 AND session_id=$2`, [e.channel, e.session_id]);
      const s = stateResult.rows[0];
      const state: ShadowSession = s ? { contactId: s.contact_id, consultation: s.consultation, exams: s.exams }
        : { contactId: null, consultation: { etapa: 'inicio' }, exams: { ativo: false, iniciado_explicitamente: false, etapa: null } };
      const marker = s?.last_message_id && s?.last_message_created_at
        ? { id: s.last_message_id as string, createdAt: (s.last_message_created_at as Date).toISOString() } : null;
      await client.query('COMMIT');
      return { channel: e.channel, sessionId: e.session_id, rows: rows.rows, state, marker };
    } catch (err) { await client.query('ROLLBACK').catch(() => undefined); throw err; }
    finally { client.release(); }
  }

  async processNext(): Promise<ShadowOutcome> {
    const snapshot = await this.snapshot();
    if (!snapshot) return 'idle';
    const processed = await this.pool.query('SELECT message_id FROM shadow_processed_messages WHERE channel=$1 AND session_id=$2', [snapshot.channel, snapshot.sessionId]);
    const result = snapshot.rows.length > 100 ? { status: 'blocked' as const, reason: 'batch_too_large' }
      : await prepareShadowPipeline({ channel: snapshot.channel, sessionId: snapshot.sessionId,
        payloads: snapshot.rows.map(r => r.payload), state: snapshot.state, marker: snapshot.marker,
        processedIds: new Set(processed.rows.map(r => r.message_id as string)) }, this.source, this.media);
    if (result.status === 'blocked' && ['message_source_unavailable', 'media_unavailable'].includes(result.reason)) return 'retry';
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Mesma ordem de locks da seleção: evento, depois sessão.
      const head = await client.query('SELECT id FROM incoming_events WHERE id=$1 FOR UPDATE SKIP LOCKED', [snapshot.rows[0]!.id]);
      if (!head.rowCount) { await client.query('COMMIT'); return 'idle'; }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([snapshot.channel, snapshot.sessionId])]);
      const current = await client.query(`SELECT e.id FROM incoming_events e WHERE e.channel=$1 AND e.session_id=$2
        AND e.id >= $3 AND NOT EXISTS (SELECT 1 FROM shadow_results r WHERE r.event_id=e.id) ORDER BY e.id LIMIT 101`,
        [snapshot.channel, snapshot.sessionId, snapshot.rows[0]!.id]);
      const recent = await client.query(`SELECT 1 FROM incoming_events WHERE channel=$1 AND session_id=$2
        AND received_at > clock_timestamp() - ($3::integer * interval '1 millisecond') LIMIT 1`, [snapshot.channel, snapshot.sessionId, this.bufferWindowMs]);
      if (recent.rowCount || current.rows.length !== snapshot.rows.length || current.rows.some((r, i) => r.id !== snapshot.rows[i]?.id)) {
        await client.query('COMMIT'); return 'idle';
      }
      await client.query(`INSERT INTO shadow_sessions (channel, session_id) VALUES ($1,$2) ON CONFLICT (channel,session_id) DO NOTHING`, [snapshot.channel, snapshot.sessionId]);
      const state = await client.query('SELECT last_message_id FROM shadow_sessions WHERE channel=$1 AND session_id=$2 FOR UPDATE', [snapshot.channel, snapshot.sessionId]);
      if ((state.rows[0].last_message_id ?? null) !== (snapshot.marker?.id ?? null)) { await client.query('COMMIT'); return 'idle'; }
      if (result.status === 'routed') {
        const next = result.decision.nextSession;
        await client.query(`UPDATE shadow_sessions SET contact_id=$3, consultation=$4::jsonb, exams=$5::jsonb,
          last_message_id=$6, last_message_created_at=$7, updated_at=now() WHERE channel=$1 AND session_id=$2`,
          [snapshot.channel, snapshot.sessionId, next.contactId, JSON.stringify(next.consultation), JSON.stringify(next.exams), result.marker.id, result.marker.createdAt]);
        for (const m of result.messages) await client.query(`INSERT INTO shadow_processed_messages (channel, session_id, message_id, created_at)
          VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [snapshot.channel, snapshot.sessionId, m.id, m.createdAt]);
      }
      const rows = result.status === 'blocked' ? [snapshot.rows[0]!] : snapshot.rows;
      for (const row of rows) await client.query('INSERT INTO shadow_results (event_id, status, route, reason) VALUES ($1,$2,$3,$4)',
        [row.id, result.status, result.status === 'routed' ? result.decision.route : null, result.status === 'routed' ? result.decision.reason : result.reason]);
      await client.query('COMMIT');
      return result.status === 'blocked' ? 'blocked' : 'processed';
    } catch (err) { await client.query('ROLLBACK').catch(() => undefined); throw err; }
    finally { client.release(); }
  }
  async close(): Promise<void> { await this.pool.end(); }
}

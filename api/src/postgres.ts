import pg from 'pg';
import type { EventInput, EventStore } from './events.js';

export class PostgresEventStore implements EventStore {
  private pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, max: 10 });
  }
  async accept(event: EventInput): Promise<'accepted' | 'duplicate'> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serializa a aceitação com o fechamento da janela da mesma sessão.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([event.channel, event.sessionId])]);
      const result = await client.query(
        `INSERT INTO incoming_events (channel, session_id, message_id, payload, received_at)
         VALUES ($1, $2, $3, $4::jsonb, clock_timestamp())
         ON CONFLICT (channel, session_id, message_id) DO NOTHING RETURNING id`,
        [event.channel, event.sessionId, event.messageId, JSON.stringify(event.payload)]
      );
      await client.query('COMMIT');
      return result.rowCount === 1 ? 'accepted' : 'duplicate';
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally { client.release(); }
  }
  async ready(): Promise<boolean> {
    try {
      const result = await this.pool.query("SELECT to_regclass('public.incoming_events') IS NOT NULL AS ready");
      return result.rows[0]?.ready === true;
    } catch { return false; }
  }
  async workerReady(): Promise<boolean> {
    try {
      const result = await this.pool.query("SELECT EXISTS (SELECT 1 FROM agent_worker_heartbeat WHERE heartbeat_at > clock_timestamp() - interval '45 seconds') AS ready");
      return result.rows[0]?.ready === true;
    } catch { return false; }
  }
  async close(): Promise<void> { await this.pool.end(); }
}

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
const dbUrl = process.env.TEST_AGENT_DATABASE_URL;
if (!dbUrl || !['127.0.0.1', 'localhost'].includes(new URL(dbUrl).hostname)) throw new Error('Banco local de teste necessário');
const sessionId = `teste-agente-${randomUUID()}`;
const messageId = `mensagem-ficticia-${randomUUID()}`;
const payload = { sessionId, contact: { id: 'contato-ficticio-processador', name: 'Pessoa Fictícia' },
  lastMessage: { id: messageId, createdAt: new Date().toISOString(), type: 'TEXT', text: 'Quero agendar uma consulta. Quais especialidades estão disponíveis?' } };
const suffix = process.env.WEBHOOK_TEST_PATH_SECRET ? `/${encodeURIComponent(process.env.WEBHOOK_TEST_PATH_SECRET)}` : '';
const sent = await fetch(`http://127.0.0.1:3015/webhooks/wts/fixo${suffix}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
if (sent.status !== 202) throw new Error(`Webhook não aceitou o teste: HTTP ${sent.status}`);
const pool = new pg.Pool({ connectionString: dbUrl, connectionTimeoutMillis: 5000 });
try {
  for (let i = 0; i < 30; i++) {
    const query = await pool.query(`SELECT r.status,r.route,r.reason,r.response FROM test_agent_results r JOIN incoming_events e ON e.id=r.event_id
      WHERE e.channel='fixo' AND e.session_id=$1 AND e.message_id=$2`, [sessionId, messageId]);
    if (query.rowCount) {
      const row = query.rows[0];
      if (row.status !== 'simulated') throw new Error(`Processamento bloqueado: ${row.reason}`);
      console.log(`Evento fictício processado. Rota: ${row.route}. Resposta registrada: ${row.response}`);
      process.exitCode = 0; break;
    }
    if (i === 29) throw new Error('Tempo esgotado aguardando o processador de teste');
    await delay(2000);
  }
} finally { await pool.end(); }

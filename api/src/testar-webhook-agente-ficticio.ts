import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import pg from 'pg';
import { simulateIncomingTurn } from './main-flow.js';
import { localMessageSource, disabledMedia } from './shadow-pipeline.js';
import { loadSystemPrompt } from './prompts.js';
import { OpenAIResponsesModel } from './openai-model.js';

// O comando cria seu próprio evento sintético, confirma o conteúdo no banco e
// somente então permite que ele seja enviado ao modelo. Não consome a fila.
const dbUrl = process.env.E2E_TEST_DATABASE_URL;
const key = process.env.OPENAI_API_KEY;
if (!dbUrl || !key) throw new Error('Credenciais do teste não configuradas');
const db = new URL(dbUrl);
if (!['postgres:', 'postgresql:'].includes(db.protocol) || db.hostname !== '127.0.0.1' || db.port !== '55447' || db.pathname !== '/ocullare') throw new Error('Banco isolado de teste é obrigatório');
const sessionId = `e2e-ficticio-${randomUUID()}`;
const messageId = `mensagem-ficticia-${randomUUID()}`;
const now = new Date();
const event = { sessionId, contact: { id: 'contato-ficticio-e2e', name: 'Pessoa Fictícia' },
  lastMessage: { id: messageId, createdAt: now.toISOString(), type: 'TEXT', text: 'Quero agendar consulta. Quais especialidades estão disponíveis?' } };
const suffix = process.env.WEBHOOK_TEST_PATH_SECRET ? `/${encodeURIComponent(process.env.WEBHOOK_TEST_PATH_SECRET)}` : '';
const response = await fetch(`http://127.0.0.1:3015/webhooks/wts/fixo${suffix}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event), signal: AbortSignal.timeout(10000) });
const receipt: unknown = await response.json();
if (response.status !== 202 || !receipt || typeof receipt !== 'object' || !('status' in receipt) || receipt.status !== 'accepted') throw new Error('Webhook de teste não aceitou o evento');
const pool = new pg.Pool({ connectionString: dbUrl, connectionTimeoutMillis: 5000 });
try {
  const query = await pool.query('SELECT payload FROM incoming_events WHERE channel=$1 AND session_id=$2 AND message_id=$3', ['fixo', sessionId, messageId]);
  if (query.rowCount !== 1 || !isDeepStrictEqual(query.rows[0].payload, event)) throw new Error('O evento salvo não corresponde ao evento fictício enviado');
  const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
  let specialtyCalls = 0;
  const clinic = { async specialties() { specialtyCalls++; return { statusCode: 200, body: [{ id: 1, nome: 'Especialidade Fictícia' }] }; },
    async doctors() { return { statusCode: 200, body: [] }; } };
  const result = await simulateIncomingTurn({ channel: 'fixo', sessionId, payloads: [query.rows[0].payload],
    state: { contactId: null, consultation: { etapa: 'inicio' }, exams: {} }, marker: null, processedIds: new Set(), history: [], now },
    { source: localMessageSource, media: disabledMedia, prompts, model: new OpenAIResponsesModel(key, process.env.OPENAI_MODEL || 'gpt-4.1-mini', fetch), clinic });
  if (result.status !== 'simulated') throw new Error(`Processamento bloqueado: ${result.reason}`);
  if (result.route !== 'consulta' || !specialtyCalls) throw new Error('O agente não consultou as especialidades fictícias');
  console.log('Webhook aceito e recuperado do banco isolado; rota de consulta e ferramenta fictícia executadas.');
  console.log(`Resposta gerada para a conversa fictícia: ${result.response}`);
  console.log('Nenhuma mensagem enviada. O evento permanece pendente; este teste não ativa o processamento automático.');
} finally { await pool.end(); }

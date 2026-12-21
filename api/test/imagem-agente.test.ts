import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIImageProcessor } from '../src/openai-image.js';
import { simulateIncomingTurn } from '../src/main-flow.js';
import { simulateMainFlow } from '../src/main-agent.js';
import { localMessageSource, disabledMedia } from '../src/shadow-pipeline.js';

const now = new Date('2026-11-26T14:00:00Z');
const prompts = { consulta: 'Consulta', exames: 'Exames' };
const model = { async step(): Promise<any> { throw new Error('modelo não deve ser chamado'); } };
const clinic = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; }, async exams(q: string) { const nome = q.trim(); return { statusCode: 200, body: { results: [{ id: nome === 'Exame A' ? 1 : 2, nome }], next: null } }; } };
const imageEvent = { sessionId: 'sessao', contact: { id: 'contato', name: 'Pessoa' }, lastMessage: { id: 'imagem', createdAt: '2026-11-26T13:00:00Z', type: 'IMAGE', file: { mimeType: 'image/jpeg', publicUrl: 'https://media.example/imagem' } } };
const state = { contactId: 'contato', consultation: { modulo_rota_ocullare: 'exames' }, exams: { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame' } };
const input = { channel: 'fixo' as const, sessionId: 'sessao', payloads: [imageEvent], state, marker: null, processedIds: new Set<string>(), history: [], now };

test('transporte de imagem usa download permitido e envia os bytes à Responses API', async () => {
  let called = 0;
  const fetcher: typeof fetch = async (_url, init) => { called++; const body = JSON.parse(String(init?.body)); assert.equal(body.store, false); assert.equal(body.model, 'gpt-6-luna'); assert.match(body.input[0].content[1].image_url, /^data:image\/jpeg;base64,/); return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Exame A\nExame B' }] }] })); };
  const download = async (_url: string, _mime: string, hosts: readonly string[]) => { assert.deepEqual(hosts, ['media.example']); return { bytes: Buffer.from('imagem'), mimeType: 'image/jpeg' }; };
  const processor = new OpenAIImageProcessor('token-ficticio', 'gpt-6-luna', ['media.example'], fetcher, download);
  assert.equal(await processor.analyzeImage({ mimeType: 'image/jpeg', publicUrl: 'https://media.example/imagem' }), 'Exame A\nExame B'); assert.equal(called, 1);
});
test('imagem de exames pede confirmação e somente depois seleciona todos', async () => {
  const media = { ...disabledMedia, async analyzeImage() { return 'Exame A\nExame B'; } };
  const first = await simulateIncomingTurn(input, { source: localMessageSource, media, prompts, model, clinic });
  assert.equal(first.status, 'simulated'); if (first.status !== 'simulated') return;
  assert.match(first.response, /corretos/); assert.equal(first.exams.imagem_exames_pendente, 'Exame A\nExame B'); assert.equal(first.exams.exames, undefined);
  const result = await simulateMainFlow({ channel: 'fixo', sessionId: 'sessao', contactId: 'contato', name: 'Pessoa', message: 'sim', consultation: first.consultation, exams: first.exams, history: [], now }, prompts, model, clinic);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /Exame A/); assert.match(result.response, /Exame B/); assert.equal(result.exams.etapa, 'aguardando_modalidade_exame'); }
});
test('imagem indisponível solicita texto e preserva o atendimento de consulta', async () => {
  const result = await simulateIncomingTurn({ ...input, state: { ...state, consultation: { modulo_rota_ocullare: 'consulta', etapa: 'aguardando_especialidade' }, exams: {} } }, { source: localMessageSource, media: disabledMedia, prompts, model, clinic });
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /Não consegui ler/); assert.equal(result.consultation.etapa, 'aguardando_especialidade'); }
});
test('confirmação de leitura não confirma pré-agendamento anterior', async () => {
  let posts = 0;
  const effects = { async registerPatient() { throw new Error('não chamar'); }, async bookConsultation() { throw new Error('não chamar'); }, async preScheduleExam() { posts++; return { statusCode: 201, body: {} }; } };
  const exams = { ...state.exams, etapa: 'aguardando_confirmacao_exame', imagem_exames_pendente: 'sim', resumo_apresentado: true, modalidade: 'particular', modalidade_confirmada_paciente: 'particular', exames: [{ exame_id: 1, nome: 'Exame A' }], paciente: { id: 1 }, preferencias: { data_preferencial: '2026-12-01' } };
  const assistant = { async step(): Promise<any> { return { type: 'tool', name: 'registrar_pre_agendamento_exame', arguments: {}, callId: 'id' }; } };
  const result = await simulateMainFlow({ channel: 'fixo', sessionId: 'sessao', contactId: 'contato', name: 'Pessoa', message: 'sim', consultation: state.consultation, exams, history: [], now }, prompts, assistant, clinic, effects);
  assert.equal(result.status, 'simulated'); assert.equal(posts, 0);
});
test('confirmação de leitura consulta o conteúdo como nome de exame e não executa transferência', async () => {
  let transfers = 0;
  const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async transfer() { transfers++; } };
  const catalog = { ...clinic, async exams(q: string) { assert.equal(q, 'encaminhar para a equipe'); return { statusCode: 200, body: { results: [], next: null } }; } };
  const result = await simulateMainFlow({ channel: 'fixo', sessionId: 'sessao', contactId: 'contato', messageId: 'msg', name: 'Pessoa', message: 'sim',
    consultation: state.consultation, exams: { ...state.exams, imagem_exames_pendente: 'encaminhar para a equipe' }, history: [], now }, prompts, model, catalog, undefined, wts);
  assert.equal(result.status, 'simulated');
  if (result.status === 'simulated') assert.match(result.response, /Não encontrei/);
  assert.equal(transfers, 0);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIImageProcessor } from '../src/openai-image.js';
import { simulateIncomingTurn } from '../src/main-flow.js';
import { localMessageSource, disabledMedia } from '../src/shadow-pipeline.js';

const prompts = { consulta: 'Consulta', exames: 'Exames' };
const model = { async step(): Promise<any> { return { type: 'final', text: 'Resposta do agente.' }; } };
const clinic = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } };
const event = (id: string, type: string, mimeType: string, text = '') => ({ sessionId: 's', contact: { id: 'c', name: 'Teste' }, lastMessage: { id, createdAt: '2026-12-13T13:00:00Z', type, text, file: { mimeType, publicUrl: 'https://media.example/ficticio' } } });
const state = { contactId: 'c', consultation: { modulo_rota_ocullare: 'exames' }, exams: { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame' } };
const input = { channel: 'fixo' as const, sessionId: 's', state, marker: null, processedIds: new Set<string>(), history: [], now: new Date('2026-12-13T14:00:00Z') };
const response = (text: string) => new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }));

function typedExamPdf(graphics = ''): Buffer {
  const stream = [
    'BT /F1 12 Tf 1 0 0 1 50 700 Tm (Exames solicitados) Tj ET',
    'BT /F1 12 Tf 1 0 0 1 60 670 Tm (Biometria IOL Master) Tj ET',
    'BT /F1 12 Tf 1 0 0 1 60 640 Tm (Pentacam) Tj ET',
    'BT /F1 12 Tf 1 0 0 1 50 600 Tm (Data) Tj ET',
    graphics
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test('PDF digitado com seção de exames solicitados independe da interpretação da IA', async () => {
  const processor = new OpenAIImageProcessor('token-ficticio', 'gpt-6-luna', ['media.example'],
    async () => { throw new Error('não deve chamar o modelo'); },
    async () => ({ bytes: typedExamPdf(), mimeType: 'application/pdf' }));
  const file = { mimeType: 'application/pdf', publicUrl: 'https://media.example/ficticio' };
  assert.equal(await processor.extractPdf(file), 'Biometria IOL Master\nPentacam');
  assert.equal(await processor.extractPdf(file), 'Biometria IOL Master\nPentacam');
});

test('PDF com caixas desenhadas mantém a análise visual das marcações', async () => {
  let calls = 0;
  const processor = new OpenAIImageProcessor('token-ficticio', 'gpt-6-luna', ['media.example'],
    async () => { calls++; return response('Pentacam'); },
    async () => ({ bytes: typedExamPdf('45 665 9 9 re S\n45 635 9 9 re S'), mimeType: 'application/pdf' }));
  assert.equal(await processor.extractPdf({ mimeType: 'application/pdf', publicUrl: 'https://media.example/ficticio' }), 'Pentacam');
  assert.equal(calls, 1);
});

test('áudio OGG é baixado e enviado como arquivo para transcrição', async () => {
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/audio/transcriptions');
    const form = init!.body as FormData; assert.equal(form.get('model'), 'gpt-transcribe');
    assert.equal((form.get('file') as File).name, 'audio.ogg');
    return new Response(JSON.stringify({ text: 'Quero marcar uma consulta' }));
  };
  const download = async (_url: string, mime: string, hosts: readonly string[]) => { assert.equal(mime, 'audio/ogg'); assert.deepEqual(hosts, ['media.example']); return { bytes: Buffer.from('audio'), mimeType: mime }; };
  const processor = new OpenAIImageProcessor('token-ficticio', 'gpt-6-luna', ['media.example'], fetcher, download);
  assert.equal(await processor.transcribe({ mimeType: 'audio/ogg; codecs=opus', publicUrl: 'https://media.example/ficticio' }), 'Quero marcar uma consulta');
});
test('PDF é enviado como arquivo e o conteúdo é apresentado para confirmação', async () => {
  const fetcher: typeof fetch = async (_url, init) => { const body = JSON.parse(String(init!.body)); assert.equal(body.store, false); assert.equal(body.input[0].content[1].type, 'input_file'); assert.match(body.input[0].content[1].file_data, /^data:application\/pdf;base64,/); return response('Exame A\nExame B'); };
  const download = async () => ({ bytes: Buffer.from('%PDF-1.7 ficticio'), mimeType: 'application/pdf' });
  const processor = new OpenAIImageProcessor('token-ficticio', 'gpt-6-luna', ['media.example'], fetcher, download);
  const result = await simulateIncomingTurn({ ...input, payloads: [event('pdf', 'DOCUMENT', 'application/pdf')] }, { source: localMessageSource, media: processor, prompts, model, clinic });
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /no PDF/); assert.match(result.response, /Exame A/); assert.equal(result.exams.imagem_exames_pendente, 'Exame A\nExame B'); assert.equal(result.exams.exames, undefined); }
});
test('áudio transcrito chega ao agente e é preservado no histórico', async () => {
  const media = { ...disabledMedia, async transcribe() { return 'Quero marcar uma consulta'; } };
  const result = await simulateIncomingTurn({ ...input, state: { contactId: 'c', consultation: {}, exams: {} }, payloads: [event('audio', 'AUDIO', 'audio/ogg; codecs=opus')] }, { source: localMessageSource, media, prompts, model, clinic });
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.equal(result.response, 'Resposta do agente.'); assert.equal(result.historyInput, 'Quero marcar uma consulta'); }
});
test('confirmação por áudio não executa pré-agendamento pendente', async () => {
  let posts = 0;
  const media = { ...disabledMedia, async transcribe() { return 'sim'; } };
  const effects = { async registerPatient() { throw new Error('não chamar'); }, async bookConsultation() { throw new Error('não chamar'); }, async preScheduleExam() { posts++; return { statusCode: 201, body: {} }; } };
  const exams = { ...state.exams, etapa: 'aguardando_confirmacao_exame', resumo_apresentado: true, modalidade: 'particular', modalidade_confirmada_paciente: 'particular', paciente: { id: 1 }, exames: [{ exame_id: 1, nome: 'Exame A' }], preferencias: { data_preferencial: '2026-12-20' } };
  const result = await simulateIncomingTurn({ ...input, state: { ...state, exams }, payloads: [event('audio', 'AUDIO', 'audio/ogg')] }, { source: localMessageSource, media, prompts, model, clinic, effects });
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /escreva/); assert.equal(result.exams.etapa, 'aguardando_confirmacao_exame'); } assert.equal(posts, 0);
});
test('falha de PDF ou áudio, inclusive em lote com texto, solicita reenvio', async () => {
  const first = await simulateIncomingTurn({ ...input, payloads: [event('pdf', 'DOCUMENT', 'application/pdf')] }, { source: localMessageSource, media: disabledMedia, prompts, model, clinic });
  assert.equal(first.status, 'simulated'); if (first.status === 'simulated') assert.match(first.response, /Não consegui/);
  const text = { sessionId: 's', contact: { id: 'c' }, lastMessage: { id: 'text', createdAt: '2026-12-13T13:00:01Z', type: 'TEXT', text: 'Preciso dos exames' } };
  const batch = await simulateIncomingTurn({ ...input, payloads: [event('audio', 'AUDIO', 'audio/ogg'), text] }, { source: localMessageSource, media: disabledMedia, prompts, model, clinic });
  assert.equal(batch.status, 'simulated'); if (batch.status === 'simulated') assert.match(batch.response, /reenvie também/);
});
test('PDF inválido ou resposta de transcrição vazia não é aceito', async () => {
  const bad = new OpenAIImageProcessor('token-ficticio', 'gpt-6-luna', ['media.example'], async () => new Response(JSON.stringify({ text: '' })), async (_u, mime) => ({ bytes: Buffer.from('não é PDF'), mimeType: mime }));
  await assert.rejects(bad.extractPdf({ mimeType: 'application/pdf', publicUrl: 'https://media.example/ficticio' }), /invalid_pdf/);
  await assert.rejects(bad.transcribe({ mimeType: 'audio/ogg', publicUrl: 'https://media.example/ficticio' }), /invalid_audio_response/);
});

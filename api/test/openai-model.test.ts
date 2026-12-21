import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIResponsesModel } from '../src/openai-model.js';
import { simulateMainFlow, type MainContext } from '../src/main-agent.js';
import { loadSystemPrompt } from '../src/prompts.js';

test('Responses API faz chamada de ferramenta e recebe resultado com call_id', async () => {
  let calls = 0;
  const fake: typeof fetch = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer chave-ficticia');
    const body = JSON.parse(String(options?.body));
    assert.equal(body.model, 'modelo-ficticio'); assert.equal(body.store, false); assert.equal(body.parallel_tool_calls, false);
    if (calls++ === 0) return new Response(JSON.stringify({ status: 'completed', output: [
      { type: 'function_call', name: 'consultar_especialidades', call_id: 'call-ficticia', arguments: '{"selecao":"LISTAR"}' }
    ] }));
    assert.equal(body.input.at(-2).call_id, 'call-ficticia');
    assert.equal(body.input.at(-1).type, 'function_call_output');
    assert.match(body.input.at(-1).output, /lista_especialidades/);
    return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Temos Retina.' }] }] }));
  };
  const model = new OpenAIResponsesModel('chave-ficticia', 'modelo-ficticio', fake);
  const context: MainContext = { channel: 'fixo', sessionId: 's1', contactId: 'p1', name: 'Paciente fictício', message: 'Quero consulta',
    consultation: { etapa: 'inicio' }, exams: {}, history: [], now: new Date('2026-11-23T14:00:00Z') };
  const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
  const clinic = { async specialties() { return { statusCode: 200, body: [{ id: 1, nome: 'Retina' }] }; }, async doctors() { return { statusCode: 200, body: [] }; } };
  const result = await simulateMainFlow(context, prompts, model, clinic);
  assert.equal(result.status, 'simulated');
  if (result.status === 'simulated') { assert.equal(result.response, 'Temos Retina.'); assert.equal(result.consultation.etapa, 'aguardando_especialidade'); }
  assert.equal(calls, 2);
});
test('resposta incompleta ou recusa não produz resposta de atendimento', async () => {
  const input = { system: 'teste', transcript: [{ role: 'user' as const, text: 'oi' }], tools: [] };
  const incomplete = new OpenAIResponsesModel('chave-ficticia', 'modelo-ficticio', async () => new Response(JSON.stringify({ status: 'incomplete', output: [] })));
  await assert.rejects(incomplete.step(input), /incomplete_model_response/);
  const refusal = new OpenAIResponsesModel('chave-ficticia', 'modelo-ficticio', async () => new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'não' }] }] })));
  await assert.rejects(refusal.step(input), /model_refusal/);
});
test('GPT-6 Luna mantém execução sem raciocínio adicional na Responses API', async () => {
  const model = new OpenAIResponsesModel('chave-ficticia', 'gpt-6-luna', async (_url, options) => {
    const body = JSON.parse(String(options?.body)); assert.equal(body.model, 'gpt-6-luna'); assert.deepEqual(body.reasoning, { effort: 'none' });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Olá.' }] }] });
  });
  const result = await model.step({ system: 'teste', transcript: [{ role: 'user', text: 'oi' }], tools: [] });
  assert.equal(result.type, 'final');
});
test('falha transitória repete apenas a inferência com o mesmo histórico', async () => {
  const attempts: string[] = [];
  const model = new OpenAIResponsesModel('chave-ficticia', 'gpt-6-luna', async (_url, init) => {
    attempts.push(String(init?.body));
    if (attempts.length === 1) return new Response(null, { status: 503 });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Olá.' }] }] });
  });
  const result = await model.step({ system: 'teste', transcript: [{ role: 'user', text: 'oi' }], tools: [] });
  assert.equal(result.type, 'final');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
});

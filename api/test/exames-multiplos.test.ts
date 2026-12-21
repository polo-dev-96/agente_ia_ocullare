import { test } from 'node:test';
import assert from 'node:assert/strict';
import { multipleExams } from '../src/exames-multiplos.js';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';

const a = 'AVALIAÇÃO DE VIAS LACRIMAIS MONOCULAR', b = 'BIOMETRIA IOL MASTER';
const exams = { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame', exames: [] };
const prompts = { consulta: 'Consulta', exames: 'Exames' };
const base: MainContext = { channel: 'fixo', sessionId: 's', contactId: 'c', name: 'Teste', message: `${a}\n${b}`, consultation: { modulo_rota_ocullare: 'exames' }, exams, history: [], now: new Date('2026-11-25T15:00:00Z') };
const never: ModelAdapter = { async step() { throw new Error('não deve usar IA para esta seleção'); } };
const option = (id: number, nome: string) => ({ id, nome, procedimento: null });
const api = (lookup: (s: string, page: number) => unknown) => ({ async specialties() { throw new Error('não chamar'); }, async doctors() { throw new Error('não chamar'); },
  async exams(query: string, page: number) { return { statusCode: 200, body: lookup(query, page) }; } });
const exact = api(q => ({ results: q === a ? [option(1, a)] : q === b ? [option(2, b)] : [], next: null }));

test('duas buscas oficiais são reunidas antes de solicitar modalidade', async () => {
  const result = await simulateMainFlow(base, prompts, never, exact);
  assert.equal(result.status, 'simulated'); if (result.status !== 'simulated') return;
  assert.deepEqual((result.exams.exames as any[]).map(x => x.exame_id), [1, 2]);
  assert.match(result.response, /AVALIAÇÃO DE VIAS LACRIMAIS MONOCULAR/); assert.match(result.response, /BIOMETRIA IOL MASTER/);
  assert.match(result.response, /particular ou por convênio/); assert.equal(result.exams.etapa, 'aguardando_modalidade_exame');
});
test('nomes do pedido em PDF correspondem aos nomes oficiais verificados e podem ser reconsultados', async () => {
  const pedido = 'Biometria óptica (IOL Master)\nTomografia de córnea (Pentacam)';
  const catalog = api(q => ({ results: q === b ? [option(2, b)] : q === 'PENTACAM' ? [option(3, 'PENTACAM')] : [], next: null }));
  const pdfState = { ...exams, imagem_exames_pendente: pedido };
  const first = await simulateMainFlow({ ...base, message: 'sim', exams: pdfState }, prompts, never, catalog);
  assert.equal(first.status, 'simulated');
  if (first.status !== 'simulated') return;
  assert.deepEqual((first.exams.exames as any[]).map(x => x.nome), [b, 'PENTACAM']);
  assert.match(first.response, /particular ou por convênio/);
  const old = await multipleExams(pedido, exams, api(() => ({ results: [], next: null })), []);
  assert.ok(old);
  const retry = await simulateMainFlow({ ...base, message: 'sim', exams: { ...old.state, imagem_exames_pendente: pedido } }, prompts, never, catalog);
  assert.equal(retry.status, 'simulated');
  if (retry.status !== 'simulated') return;
  assert.deepEqual((retry.exams.exames as any[]).map(x => x.nome), [b, 'PENTACAM']);
  assert.equal(retry.exams.selecao_multiplos_pendente, undefined);
});
test('não avança quando um exame está ausente; preserva o outro e aceita nome corrigido', async () => {
  const incomplete = await multipleExams(`${a}\nNOME INEXISTENTE`, exams, exact, []);
  assert.ok(incomplete); assert.match(incomplete.response, /Não encontrei/); assert.equal(incomplete.state.etapa, 'aguardando_exame');
  assert.deepEqual(incomplete.state.exames, []); assert.ok(incomplete.state.selecao_multiplos_pendente);
  const corrected = await multipleExams(b, incomplete.state, exact, []);
  assert.ok(corrected); assert.deepEqual((corrected.state.exames as any[]).map(x => x.exame_id), [1, 2]);
  assert.equal(corrected.state.selecao_multiplos_pendente, undefined);
});
test('exame não encontrado oferece outro nome ou encaminhamento completo', async () => {
  const first = await multipleExams(`${a}\nNOME INEXISTENTE`, exams, exact, []);
  assert.ok(first); assert.match(first.response, /outro nome/); assert.match(first.response, /encaminhar/);
  const retry = await multipleExams('outro nome', first.state, exact, []);
  assert.ok(retry); assert.match(retry.response, /outro nome/); assert.deepEqual(retry.state.selecao_multiplos_pendente, first.state.selecao_multiplos_pendente);
  const calls: { kind: string; summary: string }[] = [];
  const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async transfer(_session: string, summary: string, kind: string) { calls.push({ kind, summary }); } };
  const result = await simulateMainFlow({ ...base, messageId: 'msg-1', message: 'encaminhar', exams: first.state }, prompts, never, exact, undefined, wts, undefined, { async classify() { throw new Error('não chamar'); } });
  assert.equal(result.status, 'simulated'); if (result.status !== 'simulated') return;
  assert.match(result.response, /Encaminhei/); assert.deepEqual(result.exams.selecao_multiplos_pendente, first.state.selecao_multiplos_pendente);
  assert.equal(calls.length, 1); assert.equal(calls[0]!.kind, 'exames'); assert.match(calls[0]!.summary, /NOME INEXISTENTE/); assert.ok(calls[0]!.summary.includes(a));
  const repeated = await simulateMainFlow({ ...base, messageId: 'msg-2', message: 'encaminhar', exams: result.exams }, prompts, never, exact, undefined, wts);
  assert.equal(repeated.status, 'simulated'); assert.equal(calls.length, 1);
});
test('falha de encaminhamento mantém todos os exames e não informa sucesso', async () => {
  const first = await multipleExams(`${a}\nNOME INEXISTENTE`, exams, exact, []); assert.ok(first);
  const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async transfer() { throw new Error('falhou'); } };
  const result = await simulateMainFlow({ ...base, messageId: 'msg-1', message: 'encaminhar', exams: first.state }, prompts, never, exact, undefined, wts);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /Não consegui encaminhar/); assert.deepEqual(result.exams.selecao_multiplos_pendente, first.state.selecao_multiplos_pendente); assert.notEqual(result.exams.transferencia_pedido_exames_pendente, true); }
});
test('pedidos naturais de conferência não substituem exame e preservam o nome original', async () => {
  const first = await multipleExams(`${a}\nNOME INEXISTENTE`, exams, exact, []); assert.ok(first);
  const retried = await multipleExams('OUTRO NOME AUSENTE', first.state, exact, []); assert.ok(retried);
  for (const message of ['Pode verificar com a equipe por favor', 'encaminha']) {
    let summary = '';
    const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async transfer(_s: string, value: string) { summary = value; } };
    const result = await simulateMainFlow({ ...base, messageId: 'msg-1', message, exams: retried.state }, prompts, never, exact, undefined, wts, undefined, { async classify() { throw new Error('não chamar'); } });
    assert.equal(result.status, 'simulated'); assert.match(summary, /NOME INEXISTENTE/); assert.doesNotMatch(summary, /OUTRO NOME AUSENTE|; encaminha/);
  }
});
test('exame ambíguo exige escolha da lista oficial antes de prosseguir', async () => {
  const clinic = api(q => ({ results: q === a ? [option(1, a)] : [option(2, 'OCT MONOCULAR'), option(3, 'OCT BILATERAL')], next: null }));
  const first = await multipleExams(`${a}\nOCT`, exams, clinic, []);
  assert.ok(first); assert.match(first.response, /1\. OCT MONOCULAR/); assert.match(first.response, /2\. OCT BILATERAL/);
  assert.equal(first.state.etapa, 'aguardando_exame');
  const second = await multipleExams('2', first.state, clinic, [{ role: 'assistant', text: first.response }]);
  assert.ok(second); assert.deepEqual((second.state.exames as any[]).map(x => x.exame_id), [1, 3]);
});
test('erro na consulta e paginação incompleta não se passam por seleção completa', async () => {
  const fail = { ...exact, async exams(q: string) { return q === b ? { statusCode: 503, body: null } : { statusCode: 200, body: { results: [option(1, a)], next: null } }; } };
  const result = await multipleExams(`${a}\n${b}`, exams, fail, []);
  assert.ok(result); assert.match(result.response, /Não consegui consultar/); assert.equal(result.state.etapa, 'aguardando_exame');
  const paginated = api(q => ({ results: q === a ? [option(1, a)] : [option(2, b)], next: q === b ? 'pagina-seguinte' : null }));
  const partial = await multipleExams(`${a}\n${b}`, exams, paginated, []);
  assert.ok(partial); assert.match(partial.response, /muitos resultados/); assert.equal(partial.state.etapa, 'aguardando_exame');
});
test('preserva os dois pedidos quando já havia um exame selecionado na mesma sessão', async () => {
  const result = await simulateMainFlow({ ...base, exams: { ...exams, etapa: 'aguardando_modalidade_exame', exames: [{ exame_id: 1, nome: a }] } }, prompts, never, exact);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') assert.deepEqual((result.exams.exames as any[]).map(x => x.exame_id), [1, 2]);
});
test('acrescenta exame informado depois sem substituir o primeiro', async () => {
  const current = { ...exams, etapa: 'aguardando_modalidade_exame', exames: [{ exame_id: 1, nome: a }] };
  const result = await simulateMainFlow({ ...base, message: `Falta ${b}`, exams: current }, prompts, never, exact);
  assert.equal(result.status, 'simulated'); if (result.status !== 'simulated') return;
  assert.deepEqual((result.exams.exames as any[]).map(x => x.exame_id), [1, 2]); assert.match(result.response, /BIOMETRIA IOL MASTER/); assert.match(result.response, /VIAS LACRIMAIS/);
});
test('adicionar exame após resumo preserva dados e produz novo resumo antes de confirmar', async () => {
  const current = { ...exams, etapa: 'aguardando_confirmacao_exame', exames: [{ exame_id: 1, nome: a }], modalidade: 'particular', modalidade_confirmada_paciente: 'particular',
    paciente: { id: 5, nome: 'Pessoa Fictícia', cpf: '52998224725' }, pedido_medico: false, preferencias: { data_preferencial: '2026-11-26' }, resumo_apresentado: true };
  const result = await simulateMainFlow({ ...base, message: `Falta ${b}`, exams: current }, prompts, never, exact);
  assert.equal(result.status, 'simulated'); if (result.status !== 'simulated') return;
  assert.deepEqual((result.exams.exames as any[]).map(x => x.exame_id), [1, 2]); assert.equal((result.exams.paciente as any).id, 5);
  assert.equal(result.exams.modalidade, 'particular'); assert.equal(result.exams.etapa, 'aguardando_confirmacao_exame');
  assert.match(result.response, /Resumo do pré-agendamento/); assert.match(result.response, /BIOMETRIA IOL MASTER/); assert.match(result.response, /VIAS LACRIMAIS/);
});
test('opções numéricas múltiplas da lista são selecionadas juntas', async () => {
  const current = { ...exams, ultima_lista: { tipo: 'exames', opcoes: [{ opcao: 1, exame_id: 1, nome: a }, { opcao: 2, exame_id: 2, nome: b }] } };
  const result = await multipleExams('1, 2', current, exact, [{ role: 'assistant', text: `1. ${a}\n2. ${b}` }]);
  assert.ok(result); assert.deepEqual((result.state.exames as any[]).map(x => x.exame_id), [1, 2]);
});
test('impede que o agente substitua silenciosamente um exame já escolhido', async () => {
  const current = { ...exams, etapa: 'aguardando_exame', exames: [{ exame_id: 1, nome: a }], ultima_lista: { tipo: 'exames', opcoes: [{ opcao: 1, exame_id: 2, nome: b }] } };
  const select: ModelAdapter = { async step() { return { type: 'tool', name: 'selecionar_exames_ex', arguments: { selecao: '1' }, callId: 'c' }; } };
  const result = await simulateMainFlow({ ...base, message: b, exams: current }, prompts, select, exact);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /substituiria/); assert.deepEqual((result.exams.exames as any[]).map(x => x.exame_id), [1]); }
});

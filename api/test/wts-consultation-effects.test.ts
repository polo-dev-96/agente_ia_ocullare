import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildSummaryCard, WtsConsultationClient, type ConsultationTransfer } from '../src/wts-consultation-effects.js';

test('card de resumo reproduz o corpo do nó original para consulta normal e agenda especial', () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const name = readdirSync(dir).find(x => x.endsWith('sMqu8bBz7aQx17QJ.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, name), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const body: string = workflow.nodes.find((n: { name: string }) => n.name === 'Criar card').parameters.body;
  const original = new Function('$', `return (${body.slice(3, -3)});`) as (lookup: (name: string) => unknown) => string;
  const resumo = { paciente: 'Pessoa Fictícia', cpf_mascarado: 'XXX.XXX.XXX-25', especialidade: 'Retina', medico: 'Médica Fictícia',
    data: '2026-12-01', hora: '10:00', modalidade: 'Particular', convenio: null, valor: 'R$ 450,00', telefone: '92999999999' };
  for (const special of [false, true]) {
    const response = { sucesso: true, transferencia_humana: special, resumo, dados_tecnicos: { slot_id: 3, especialidade_id: 2 } };
    const expected = JSON.parse(original(name => ({ first: () => ({ json: name === 'Entrada - Preparar Resumo V6' ? { contactId: 'c-ficticio', sessionId: 's-ficticia' } : { resposta: response } }) })));
    expected.monetaryAmount = 450;
    assert.deepEqual(buildSummaryCard('s-ficticia', 'c-ficticio', response), expected);
    const insured = { ...response, resumo: { ...resumo, modalidade: 'Convênio', convenio: 'Convênio Fictício', valor: null } };
    assert.equal(buildSummaryCard('s-ficticia', 'c-ficticio', insured).monetaryAmount, null);
  }
});
test('transferência grava nota antes do PUT e usa equipe indicada sem enviar dados reais', async () => {
  const calls: {url: string; init: RequestInit}[] = [];
  const journal = { async execute(_key: string, _request: unknown, action: () => Promise<{statusCode: number; body: unknown}>) { return action(); }, async close() {} };
  const fetcher: typeof fetch = async (input, init) => { calls.push({ url: String(input), init: init! }); return new Response('{}', { status: 200 }); };
  const client = new WtsConsultationClient('token-ficticio', fetcher, journal);
  await client.transfer('sessao-ficticia', 'Resumo fictício', 'agenda_especial', 'escopo-ficticio');
  assert.deepEqual(calls.map(x => [x.init.method, x.url]), [['POST', 'https://api.wts.chat/chat/v1/session/sessao-ficticia/note'], ['PUT', 'https://api.wts.chat/chat/v1/session/sessao-ficticia/transfer']]);
  assert.deepEqual(JSON.parse(String(calls[1]!.init.body)), { type: 'DEPARTMENT', newDepartmentId: '5d5a7884-37b3-41fe-a6aa-c10809810cb7', options: { stopBotInExecution: false } });
});
test('equipes de transferência seguem os identificadores dos workflows selecionados', async () => {
  const transfers: [ConsultationTransfer, string][] = [['consulta', 'GVEighVcvXTFbrlE'], ['agenda_especial', 'KQtZDrQoxpMhrOFJ'],
    ['urgencia', 'PqJHByx3n3FrVhcm'], ['reagendamento', 'RVfZ99gU7hzVvDCY'], ['sem_preferencia', 'kECeocSKUogtzJa0'],
    ['lentes', 'g83dosoN6CiRvN9I'], ['cirurgia', 'pFJj2VpwBfTU1Bn7'], ['administrativo', 'ShWdfWUlRMTkeQej']];
  const dir = resolve(process.cwd(), '../workflows/Ocullare/toolsTranfer');
  const journal = { async execute(_key: string, _request: unknown, action: () => Promise<{statusCode: number; body: unknown}>) { return action(); }, async close() {} };
  for (const [kind, id] of transfers) {
    let transferBody: unknown;
    const client = new WtsConsultationClient('token-ficticio', async (_input, init) => { if (init?.method === 'PUT') transferBody = JSON.parse(String(init.body)); return new Response('{}', { status: 200 }); }, journal);
    await client.transfer('sessao-ficticia', 'Resumo fictício', kind, 'escopo-ficticio');
    const name = readdirSync(dir).find(x => x.endsWith(`${id}.json`))!;
    const raw = JSON.parse(readFileSync(resolve(dir, name), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
    const node = workflow.nodes.find((n: {type: string; parameters: {method?: string}}) => n.type.endsWith('.httpRequest') && n.parameters.method === 'PUT');
    assert.deepEqual(transferBody, JSON.parse(node.parameters.body.slice(1).trim()));
  }
});
test('erro ao criar nota impede tentativa de transferência', async () => {
  let calls = 0;
  const journal = { async execute(_key: string, _request: unknown, action: () => Promise<{statusCode: number; body: unknown}>) { return action(); }, async close() {} };
  const client = new WtsConsultationClient('token-ficticio', async () => { calls++; return new Response('{}', { status: 500 }); }, journal);
  await assert.rejects(client.transfer('sessao-ficticia', 'Resumo fictício', 'urgencia', 'escopo-ficticio'), /transfer_note_failed/);
  assert.equal(calls, 1);
});

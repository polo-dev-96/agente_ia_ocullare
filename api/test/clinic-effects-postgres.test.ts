import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { PostgresEffectJournal, OcullareClinicEffects } from '../src/clinic-effects.js';
import { prepararCadastroPaciente } from '../src/cadastrar-paciente.js';
import { prepararAgendamento } from '../src/agendar-consulta.js';

const url = process.env.PG_TEST_DATABASE_URL;
test('registro de efeitos impede repetição e conserva resultado incerto', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); await pool.query(await readFile('migrations/007_clinic_effects.sql', 'utf8'));
  const journal = new PostgresEffectJournal(url); let attempts = 0; const key = `teste-${randomUUID()}`;
  try {
    const action = async () => { attempts++; return { statusCode: 201, body: { id: 42 } }; };
    assert.deepEqual(await journal.execute(key, { value: 1 }, action), { statusCode: 201, body: { id: 42 } });
    assert.deepEqual(await journal.execute(key, { value: 1 }, action), { statusCode: 201, body: { id: 42 } });
    assert.equal(attempts, 1);
    await assert.rejects(journal.execute(key, { value: 2 }, action), /clinic_effect_conflict/);
    const uncertain = `${key}-uncertain`;
    await assert.rejects(journal.execute(uncertain, { value: 1 }, async () => { attempts++; throw new Error('timeout'); }), /clinic_effect_uncertain/);
    await assert.rejects(journal.execute(uncertain, { value: 1 }, action), /clinic_effect_uncertain/);
    assert.equal(attempts, 2);
  } finally { await journal.close(); await pool.end(); }
});
test('POSTs de cadastro e agendamento reproduzem os contratos com transporte simulado', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const journal = { async execute(_key: string, _body: unknown, action: () => Promise<{ statusCode: number; body: unknown }>) { return action(); }, async close() {} };
  const fetcher: typeof fetch = async (input, init) => { calls.push({ url: String(input), init: init! }); return new Response('{"id":1}', { status: 201 }); };
  const effects = new OcullareClinicEffects('https://clinica.example/api/v1/', { name: 'Authorization', value: 'Token ficticio' }, fetcher, journal);
  const patient = prepararCadastroPaciente({ slot: { id: 4 }, paciente_status: 'nao', modalidade: 'particular', cpf: '52998224725' },
    { nome: 'Pessoa Fictícia', cpf: '52998224725', data_nascimento: '01/02/2000', telefone: '92999999999' });
  assert.equal(patient.validacao_ok, true); await effects.registerPatient(patient);
  const booking = prepararAgendamento({ etapa: 'aguardando_confirmacao', resumo_apresentado: true, especialidade: { id: 1 }, medico: { id: 2 }, modalidade: 'particular',
    paciente: { id: 3, telefone: '92999999999' }, slot: { id: 4, medico: { id: 2 }, especialidade_agendamento: { id: 1 }, especialidades_permitidas: [{ id: 1 }] } }, 'sessao-ficticia', true);
  assert.equal(booking.validacao_ok, true); await effects.bookConsultation(booking);
  assert.equal(calls[0]!.url, 'https://clinica.example/api/v1/pacientes/');
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { nome: patient.nome, data_nascimento: patient.data_nascimento, cpf: patient.cpf, telefone: patient.telefone, convenio: null });
  assert.equal(calls[1]!.url, 'https://clinica.example/api/v1/agenda/slots/4/agendar/');
  assert.equal((calls[1]!.init.headers as Record<string,string>)['Idempotency-Key'], booking.idempotency_key);
  assert.deepEqual(JSON.parse(String(calls[1]!.init.body)), { paciente_id: 3, especialidade_id: 1, convenio_id: null, procedimento_id: null,
    telefone: '92999999999', valor: '450.00', observacao: 'Agendamento realizado pelo assistente virtual' });
});

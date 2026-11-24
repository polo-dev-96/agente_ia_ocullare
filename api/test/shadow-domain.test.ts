import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideShadow, type ShadowSession } from '../src/shadow-domain.js';

const initial = (): ShadowSession => ({ contactId: null, consultation: { etapa: 'inicio' }, exams: { ativo: false, iniciado_explicitamente: false, etapa: null } });
const message = (text: string, contact = 'paciente-ficticio') => ({ contact: { id: contact }, lastMessage: { type: 'TEXT', text } });

test('simulação mantém contexto de exame e suspende somente na troca explícita', () => {
  const first = decideShadow(message('quero marcar exame'), initial());
  assert.equal(first.status, 'routed');
  if (first.status !== 'routed') return;
  assert.equal(first.route, 'exames');
  const date = decideShadow(message('20/12/2026'), first.nextSession);
  assert.equal(date.status, 'routed');
  if (date.status !== 'routed') return;
  assert.equal(date.route, 'exames');
  const switched = decideShadow(message('quero consulta'), date.nextSession);
  assert.equal(switched.status, 'routed');
  if (switched.status === 'routed') {
    assert.equal(switched.route, 'consulta');
    assert.equal(switched.nextSession.exams.ativo, false);
    assert.equal(switched.nextSession.exams.suspenso_por_troca_de_modulo, true);
  }
});
test('contato ausente ou trocado bloqueia sem modificar o estado', () => {
  const state = initial(); state.contactId = 'pessoa-a';
  const original = structuredClone(state);
  assert.deepEqual(decideShadow(message('Olá', 'pessoa-b'), state), { status: 'blocked', reason: 'contact_changed' });
  assert.deepEqual(decideShadow({ lastMessage: { type: 'TEXT', text: 'Olá' } }, state), { status: 'blocked', reason: 'missing_contact' });
  assert.deepEqual(state, original);
});
test('mídias e textos vazios ficam bloqueados, sem classificação inventada', () => {
  assert.equal(decideShadow({ contact: { id: 'pessoa' }, lastMessage: { type: 'AUDIO' } }, initial()).status, 'blocked');
  assert.deepEqual(decideShadow(message(' '), initial()), { status: 'blocked', reason: 'empty_text' });
});

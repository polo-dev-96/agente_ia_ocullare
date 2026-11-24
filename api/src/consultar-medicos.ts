import type { SpecialtyApi, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';

const norm = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const obj = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Migração de bLUG8rpxJQmOAKTN, incluindo a regra de agenda especial. */
export async function consultarMedicos(stateInput: ConsultationState, selection: string, api: SpecialtyApi): Promise<SpecialtyResult> {
  const state = structuredClone(stateInput);
  const specialtyId = Number(obj(state.especialidade)?.id ?? 0);
  if (!Number.isInteger(specialtyId) || specialtyId <= 0) return { state, response: { sucesso: false, status: 'estado_invalido', mensagem: 'Selecione uma especialidade válida antes de consultar médicos.' } };
  let result;
  try { result = await api.doctors(specialtyId); } catch { result = { statusCode: 0, body: null }; }
  if (result.statusCode < 200 || result.statusCode >= 300) return { state, response: { sucesso: false, status: 'erro_api', mensagem: 'Não foi possível consultar os médicos.' } };
  const list = Array.isArray(result.body) ? result.body : obj(result.body)?.results;
  if (!Array.isArray(list)) return { state, response: { sucesso: false, status: 'retorno_invalido', mensagem: 'A API retornou médicos em formato inesperado.' } };
  const options = list.filter(x => { const v = obj(x); return !!v && Number(v.id) > 0 && String(v.nome ?? '').trim(); })
    .map((x, i) => { const v = obj(x)!; return { opcao: i + 1, medico_id: Number(v.id), nome: String(v.nome).trim(), crm: v.crm ?? null }; });
  const raw = String(selection ?? '').trim();
  if (raw.toUpperCase() === 'LISTAR') {
    state.etapa = 'aguardando_medico'; state.ultima_lista = { tipo: 'medicos', opcoes: options };
    return { state, response: { sucesso: true, status: 'lista_medicos', total: options.length, opcoes: options } };
  }
  let selected: typeof options[number] | null = null;
  const index = Number(raw);
  if (Number.isInteger(index) && index >= 1 && index <= options.length) selected = options[index - 1]!;
  if (!selected && raw) { const matches = options.filter(x => norm(x.nome) === norm(raw)); if (matches.length === 1) selected = matches[0]!; }
  if (!selected) return { state, response: { sucesso: false, status: 'opcao_invalida', mensagem: 'O médico informado não corresponde a uma opção válida.', opcoes: options } };
  Object.assign(state, { medico: { id: selected.medico_id, nome: selected.nome, crm: selected.crm }, slots: [], slot: null, resumo_apresentado: false, ultima_lista: null });
  const name = norm(selected.nome);
  const special = (name.includes('livia') && name.includes('adnet') && name.includes('done')) || (name.includes('afra') && name.includes('bernad'));
  state.medico_transferencia_humana = special;
  if (special) {
    Object.assign(state, { modalidade: null, convenio: null, etapa: 'aguardando_modalidade_transferencia' });
    return { state, response: { sucesso: true, status: 'medico_selecionado_transferencia', selecionado: selected, transferencia_humana: true,
      menu_modalidade: [{ opcao: 1, valor: 'particular', nome: 'Particular' }, { opcao: 2, valor: 'convenio', nome: 'Convênio' }],
      mensagem: 'Para este profissional, após definir Particular ou Convênio, o atendimento será encaminhado à equipe humana sem consulta automática de agenda.' } };
  }
  state.etapa = state.modalidade === 'particular' || (state.modalidade === 'convenio' && !!obj(state.convenio)?.id) ? 'pronto_consultar_agenda' : 'aguardando_modalidade';
  return { state, response: { sucesso: true, status: 'medico_selecionado', selecionado: selected, transferencia_humana: false } };
}

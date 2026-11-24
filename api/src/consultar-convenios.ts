import type { SpecialtyApi, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
const norm = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const obj = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Migração da seleção 0FeOiXa65kqNlp0P. */
export async function consultarConvenios(stateInput: ConsultationState, selection: string, api: SpecialtyApi): Promise<SpecialtyResult> {
  const state = structuredClone(stateInput);
  let result;
  try { result = api.insurances ? await api.insurances() : { statusCode: 0, body: null }; } catch { result = { statusCode: 0, body: null }; }
  if (state.modalidade !== 'convenio') return { state, response: { sucesso: false, status: 'estado_invalido', mensagem: 'A modalidade precisa estar definida como convênio antes da seleção.' } };
  if (result.statusCode < 200 || result.statusCode >= 300 || !Array.isArray(result.body)) return { state, response: { sucesso: false, status: 'erro_api', mensagem: 'Não foi possível consultar os convênios.' } };
  const options = result.body.filter(x => { const v = obj(x); return !!v && Number(v.id) > 0 && !!String(v.nome ?? '').trim() && norm(String(v.nome)) !== 'particular'; })
    .map((x, i) => { const v = obj(x)!; return { opcao: i + 1, convenio_id: Number(v.id), nome: String(v.nome).trim() }; });
  const raw = String(selection ?? '').trim(); const transfer = state.medico_transferencia_humana === true;
  const list = () => { state.etapa = transfer ? 'aguardando_convenio_transferencia' : 'aguardando_convenio';
    state.ultima_lista = { tipo: 'convenios', contexto: transfer ? 'transferencia_humana' : 'consulta_normal', opcoes: options }; };
  if (raw.toUpperCase() === 'LISTAR') {
    list(); return { state, response: { sucesso: true, status: transfer ? 'lista_convenios_transferencia' : 'lista_convenios', transferencia_humana: transfer,
      convenio_pendente: true, transferir_agora: false, total: options.length, opcoes: options } };
  }
  let selected: typeof options[number] | null = null;
  const index = Number(raw);
  if (Number.isInteger(index) && index >= 1 && index <= options.length) selected = options[index - 1]!;
  if (!selected && raw) { const matches = options.filter(x => norm(x.nome) === norm(raw)); if (matches.length === 1) selected = matches[0]!; }
  if (!selected) {
    list(); return { state, response: { sucesso: false, status: 'opcao_invalida', transferencia_humana: transfer, convenio_pendente: true,
      transferir_agora: false, mensagem: 'O convênio informado não corresponde a uma opção válida.', opcoes: options } };
  }
  state.convenio = { id: selected.convenio_id, nome: selected.nome }; state.ultima_lista = null; state.resumo_apresentado = false;
  if (transfer) {
    Object.assign(state, { slots: [], slot: null, paciente_status: null, cpf: null, paciente: null, resumo_apresentado: false, etapa: 'aguardando_dados_transferencia_humana' });
    return { state, response: { sucesso: true, status: 'convenio_selecionado_transferencia_coletar_dados', selecionado: selected, transferencia_humana: true,
      convenio_pendente: false, cadastro_pendente: true, transferir_agora: false, acao_recomendada: 'coletar_nome_cpf_nascimento_telefone' } };
  }
  state.etapa = obj(state.slot)?.id && obj(state.paciente)?.id ? 'pronto_resumo' : obj(state.slot)?.id ? 'aguardando_status_paciente' : 'pronto_consultar_agenda';
  return { state, response: { sucesso: true, status: 'convenio_selecionado', selecionado: selected, transferencia_humana: false } };
}

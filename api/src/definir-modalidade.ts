import type { SpecialtyApi, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
const norm = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const obj = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Migração de X4NABiPb5hpIEBrG, inclusive lista oficial para agenda especial. */
export async function definirModalidade(stateInput: ConsultationState, selection: string, api: SpecialtyApi): Promise<SpecialtyResult> {
  const state = structuredClone(stateInput);
  const m = norm(String(selection ?? ''));
  const mode = ['particular', '1'].includes(m) ? 'particular' : ['convenio', '2'].includes(m) ? 'convenio' : null;
  if (!obj(state.medico)?.id) return { state, response: { sucesso: false, status: 'estado_invalido', mensagem: 'Selecione o médico antes de definir a modalidade.' } };
  if (!mode) return { state, response: { sucesso: false, status: 'modalidade_invalida', mensagem: 'Informe particular ou convênio.' } };
  state.modalidade = mode; state.resumo_apresentado = false;
  if (state.medico_transferencia_humana === true) {
    state.slots = []; state.slot = null; state.convenio = null; state.ultima_lista = null;
    if (mode === 'particular') {
      state.etapa = 'pronto_transferencia_humana';
      return { state, response: { sucesso: true, status: 'modalidade_definida_transferencia', modalidade: 'particular', transferencia_humana: true, convenio_pendente: false, acao_recomendada: 'preparar_resumo' } };
    }
    state.etapa = 'aguardando_convenio_transferencia';
    let result;
    try { result = api.insurances ? await api.insurances() : { statusCode: 0, body: null }; } catch { result = { statusCode: 0, body: null }; }
    if (result.statusCode < 200 || result.statusCode >= 300 || !Array.isArray(result.body)) return { state, response: {
      sucesso: false, status: 'erro_listar_convenios_transferencia', transferencia_humana: true, convenio_pendente: true, transferir_agora: false,
      mensagem: 'Não foi possível consultar os convênios neste momento.', acao_recomendada: 'tentar_listar_convenios_novamente' } };
    const opcoes = result.body.filter(x => { const v = obj(x); return !!v && Number(v.id) > 0 && !!String(v.nome ?? '').trim() && norm(String(v.nome)) !== 'particular'; })
      .map((x, i) => { const v = obj(x)!; return { opcao: i + 1, convenio_id: Number(v.id), nome: String(v.nome).trim() }; });
    state.ultima_lista = { tipo: 'convenios', contexto: 'transferencia_humana', opcoes };
    return { state, response: { sucesso: true, status: 'modalidade_definida_transferencia_convenios_listados', modalidade: 'convenio',
      transferencia_humana: true, convenio_pendente: true, transferir_agora: false, total: opcoes.length, opcoes, acao_recomendada: 'aguardar_selecao_convenio' } };
  }
  if (mode === 'particular') {
    state.convenio = null;
    state.etapa = obj(state.slot)?.id && obj(state.paciente)?.id ? 'pronto_resumo' : obj(state.slot)?.id ? 'aguardando_status_paciente' : 'pronto_consultar_agenda';
  } else { state.convenio = null; state.etapa = 'aguardando_convenio'; }
  return { state, response: { sucesso: true, status: 'modalidade_definida', modalidade: mode, transferencia_humana: false } };
}

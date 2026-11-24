import type { SpecialtyApi, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const norm = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

/** Migração de 2yn0ea2Nj3HkO5m1; busca oficial paginada de exames. */
export async function consultarExames(input: ConsultationState, query: string, requestedPage: number, api: SpecialtyApi): Promise<SpecialtyResult> {
  const state = structuredClone(input); state.versao = 'EX1.1'; state.ativo = true;
  const consulta = String(query ?? 'LISTAR').trim(); const page = Number(requestedPage ?? 1);
  const pagina = Number.isInteger(page) && page >= 1 ? page : 1;
  let result;
  try { result = api.exams ? await api.exams(consulta, pagina) : { statusCode: 0, body: null }; } catch { result = { statusCode: 0, body: null }; }
  if (result.statusCode < 200 || result.statusCode >= 300) return { state, response: { sucesso: false, status: 'erro_api', mensagem: 'Não foi possível consultar os exames.' } };
  const body = obj(result.body); const list = Array.isArray(body?.results) ? body.results : Array.isArray(result.body) ? result.body : null;
  if (!list) return { state, response: { sucesso: false, status: 'retorno_invalido', mensagem: 'A API retornou exames em formato inesperado.' } };
  const options = list.filter(x => { const v = obj(x); return !!v && Number(v.id) > 0 && !!String(v.nome ?? '').trim(); })
    .map((x, i) => { const v = obj(x)!; return { opcao: i + 1, exame_id: Number(v.id), nome: String(v.nome).trim(), valor: v.valor ?? null,
      procedimento_id: v.procedimento === null ? null : Number(v.procedimento), procedimento_nome: v.procedimento_nome ?? null }; });
  const count = Number(body?.count ?? options.length), next = body?.next ?? null, previous = body?.previous ?? null;
  state.etapa = 'aguardando_exame'; state.ultima_lista = { tipo: 'exames', consulta, pagina, count, next, previous, opcoes: options };
  return { state, response: { sucesso: true, status: 'lista_exames', consulta, pagina, total_geral: count, total_pagina: options.length,
    tem_proxima: !!next, tem_anterior: !!previous, opcoes: options, exames_selecionados: state.exames ?? [] } };
}

/** Migração de ui3FY1pTAhyAPcjb; seleção sem criar agendamento. */
export function selecionarExames(input: ConsultationState, selection: string): SpecialtyResult {
  const state = structuredClone(input); const active = obj(state.ultima_lista);
  const list = active?.tipo === 'exames' && Array.isArray(active.opcoes) ? active.opcoes : [];
  if (!list.length) return { state, response: { sucesso: false, status: 'sem_lista_ativa', mensagem: 'Consulte a lista de exames antes de selecionar.' } };
  const tokens = String(selection ?? '').trim().split(/[;,]+/).map(x => x.trim()).filter(Boolean);
  const selected: Record<string, unknown>[] = [], invalid: string[] = [];
  for (const token of tokens) {
    const n = Number(token); let choice = Number.isInteger(n) && n >= 1 && n <= list.length ? obj(list[n - 1]) : null;
    if (!choice) { const matches = list.map(obj).filter(x => x && norm(String(x.nome ?? '')) === norm(token)); if (matches.length === 1) choice = matches[0]!; }
    if (choice) selected.push(choice); else invalid.push(token);
  }
  const seen = new Set<unknown>();
  const unique = selected.filter(x => { if (seen.has(x.exame_id)) return false; seen.add(x.exame_id); return true; });
  if (!unique.length || invalid.length) return { state, response: { sucesso: false, status: 'selecao_invalida', mensagem: 'Uma ou mais opções de exame não são válidas.', invalidos: invalid } };
  Object.assign(state, { exames: unique, ultima_lista: null, modalidade: null, convenio: null, pedido_medico: null, indicacao_clinica: null,
    preferencias: null, declaracao_paciente: null, consulta_cadastro_realizada: false, cadastro_localizado: null, cpf: null, paciente: null,
    resumo_apresentado: false, pre_agendamento_criado: false, pre_agendamento: null, etapa: 'aguardando_modalidade_exame' });
  return { state, response: { sucesso: true, status: 'exames_selecionados', total: unique.length, exames: unique, proximo_passo: 'perguntar_modalidade' } };
}

/** Workflow bwcsew4z3bg79fcs: modalidade e listagem de convênios de exames. */
export async function definirModalidadeExame(input: ConsultationState, value: string, api: SpecialtyApi): Promise<SpecialtyResult> {
  const state = structuredClone(input); state.versao = 'EX1.5';
  const normalized = norm(value); const modalidade = ['particular', '1'].includes(normalized) ? 'particular' : ['convenio', '2'].includes(normalized) ? 'convenio' : null;
  if (!Array.isArray(state.exames) || !state.exames.length) return { state, response: { sucesso: false, status: 'estado_invalido', mensagem: 'Selecione pelo menos um exame antes da modalidade.' } };
  if (!modalidade) return { state, response: { sucesso: false, status: 'modalidade_invalida', mensagem: 'Informe particular ou convênio.' } };
  Object.assign(state, { modalidade, resumo_apresentado: false, pre_agendamento_criado: false, pedido_medico: null, indicacao_clinica: null,
    convenio: null, cpf: null, paciente: null, consulta_cadastro_realizada: false, cadastro_localizado: null, preferencias: {} });
  if (modalidade === 'particular') {
    state.ultima_lista = null; state.etapa = 'aguardando_dados_paciente_exame';
    return { state, response: { sucesso: true, status: 'modalidade_particular_coletar_dados_paciente', modalidade: 'particular', cadastro_pendente: true, proximo_passo: 'coletar_nome_cpf_nascimento_telefone' } };
  }
  state.etapa = 'aguardando_convenio_exame';
  let result; try { result = api.insurances ? await api.insurances() : { statusCode: 0, body: null }; } catch { result = { statusCode: 0, body: null }; }
  if (result.statusCode < 200 || result.statusCode >= 300 || !Array.isArray(result.body)) return { state, response: { sucesso: false, status: 'erro_convenios', mensagem: 'Não foi possível consultar os convênios.' } };
  const options = result.body.filter(x => { const v = obj(x); return !!v && Number(v.id) > 0 && !!String(v.nome ?? '').trim() && norm(String(v.nome)) !== 'particular'; })
    .map((x, i) => { const v = obj(x)!; return { opcao: i + 1, convenio_id: Number(v.id), nome: String(v.nome).trim() }; });
  state.ultima_lista = { tipo: 'convenios_exame', opcoes: options };
  return { state, response: { sucesso: true, status: 'modalidade_convenio_lista_pronta', total: options.length, convenios: options } };
}

/** Workflow ltFuhZeWCeuHeRFT: seleciona convênio da lista ativa de exames. */
export function selecionarConvenioExame(input: ConsultationState, selection: string): SpecialtyResult {
  const state = structuredClone(input); state.versao = 'EX1.5';
  if (state.modalidade !== 'convenio') return { state, response: { sucesso: false, status: 'estado_invalido', mensagem: 'A modalidade não está definida como convênio.' } };
  const listObject = obj(state.ultima_lista);
  const list = listObject?.tipo === 'convenios_exame' && Array.isArray(listObject.opcoes) ? listObject.opcoes : [];
  const raw = String(selection ?? '').trim(), n = Number(raw);
  let selected = Number.isInteger(n) && n >= 1 && n <= list.length ? obj(list[n - 1]) : null;
  if (!selected && raw) { const matches = list.map(obj).filter(x => x && norm(String(x.nome ?? '')) === norm(raw)); if (matches.length === 1) selected = matches[0]!; }
  if (!selected) return { state, response: { sucesso: false, status: 'opcao_invalida', mensagem: 'O convênio informado não corresponde à lista apresentada.' } };
  const convenio = { id: selected.convenio_id, nome: selected.nome };
  Object.assign(state, { convenio, ultima_lista: null, cpf: null, paciente: null, consulta_cadastro_realizada: false,
    cadastro_localizado: null, pedido_medico: null, indicacao_clinica: null, preferencias: {}, etapa: 'aguardando_dados_paciente_exame', resumo_apresentado: false });
  return { state, response: { sucesso: true, status: 'convenio_exame_selecionado_coletar_dados_paciente', convenio, cadastro_pendente: true, proximo_passo: 'coletar_nome_cpf_nascimento_telefone' } };
}

/** Workflow me3xgJn6L3v9gsQA: resumo mínimo antes da confirmação. */
export function prepararResumoExame(input: ConsultationState): SpecialtyResult {
  const state = structuredClone(input); state.versao = 'EX1.3';
  const patient = obj(state.paciente), preferences = obj(state.preferencias), insurance = obj(state.convenio);
  const errors: string[] = [];
  if (!Array.isArray(state.exames) || !state.exames.length) errors.push('exames');
  if (!['particular', 'convenio'].includes(String(state.modalidade))) errors.push('modalidade');
  if (state.modalidade === 'convenio' && !insurance?.id) errors.push('convênio');
  if (!preferences?.data_preferencial) errors.push('data preferencial');
  if (!patient?.id) errors.push('paciente');
  if (errors.length) { state.resumo_apresentado = false; return { state, response: { sucesso: false, status: 'estado_incompleto', campos_faltantes: errors } }; }
  const cpf = String(patient?.cpf ?? state.cpf ?? '').replace(/\D/g, '');
  const summary = { paciente: patient?.nome ?? '', cpf_mascarado: cpf.length === 11 ? `XXX.XXX.XXX-${cpf.slice(-2)}` : 'CPF cadastrado',
    exames: (state.exames as unknown[]).map(x => obj(x)?.nome), modalidade: state.modalidade === 'convenio' ? 'Convênio' : 'Particular',
    convenio: state.modalidade === 'convenio' ? insurance?.nome ?? null : null, data_preferencial: preferences?.data_preferencial ?? null,
    pedido_medico: state.pedido_medico === true ? 'Sim' : state.pedido_medico === false ? 'Não' : 'Não informado' };
  Object.assign(state, { resumo_apresentado: true, etapa: 'aguardando_confirmacao_exame' });
  return { state, response: { sucesso: true, status: 'resumo_exame_minimo_pronto', resumo: summary } };
}

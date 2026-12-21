import { consultarExames, selecionarExames } from './exames.js';
import { octConfirmado } from './confirmacoes-atendimento.js';
import { dataExameDireto } from './exames-fluxo.js';
import type { SpecialtyApi } from './consultar-especialidades.js';
import type { ExamState } from './router.js';

type Option = { opcao: number; exame_id: number; nome: string; [key: string]: unknown };
type Item = { pedido: string; pedido_original?: string; escolhido?: Option; opcoes: Option[]; confirmado?: boolean; indisponivel?: boolean; incompleto?: boolean };
type Pending = { itens: Item[]; etapa_anterior?: string };
export type MultiResult = { state: ExamState; response: string };
const normalizar = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const validOption = (value: any): value is Option => value && Number.isInteger(Number(value.exame_id)) && Number(value.exame_id) > 0 && typeof value.nome === 'string' && !!value.nome.trim();
// Equivalências de nomenclatura verificadas no catálogo oficial da clínica.
const catalogNames = new Map([
  ['biometria optica iol master', 'BIOMETRIA IOL MASTER'],
  ['tomografia de cornea pentacam', 'PENTACAM'],
]);

function parseRequests(message: string, allowSingle = false): string[] | null {
  const pieces = message.split(/[\n;,]+/).map(s => s.trim().replace(/^\d+[.)-]\s*/, '').trim()).filter(Boolean);
  if (pieces.length < (allowSingle ? 1 : 2)) return null;
  if (pieces.length > 10 || pieces.some(p => p.length < 3 || p.length > 200)) return [];
  pieces[0] = pieces[0]!.replace(/^(?:gostaria de|preciso de|preciso fazer|quero fazer|quero agendar|solicito|exames?\s*:)\s*/i, '').trim();
  if (pieces.some(p => p.length < 3)) return [];
  const seen = new Set<string>();
  return pieces.filter(p => { const key = normalizar(p); if (seen.has(key)) return false; seen.add(key); return true; });
}

/** A confirmação do documento autoriza somente a consulta dos nomes transcritos. */
export async function confirmDocumentExams(description: string, input: ExamState, clinic: SpecialtyApi, history: { role: 'user' | 'assistant'; text: string }[], now: Date): Promise<MultiResult> {
  const state = structuredClone(input);
  const requests = parseRequests(description, true);
  if (!requests?.length) return { state, response: 'Informe os nomes dos exames solicitados, um por linha, por favor.' };
  const pending = state.selecao_multiplos_pendente as Pending | undefined;
  const items = await Promise.all(requests.map(name => {
    const previous = pending?.itens?.find(item => normalizar(item.pedido_original ?? item.pedido) === normalizar(name) && item.escolhido);
    return previous ?? search(name, state, clinic);
  }));
  const selected = Array.isArray(state.exames) ? state.exames.filter(validOption) : [];
  const retained: Item[] = selected.filter(option => !items.some(item => item.escolhido?.exame_id === option.exame_id))
    .map(option => ({ pedido: option.nome, opcoes: [option], escolhido: option, confirmado: true }));
  return resolve(state, [...retained, ...items], history, description, pending?.etapa_anterior ?? (selected.length ? String(state.etapa ?? 'aguardando_modalidade_exame') : undefined), now);
}

async function search(pedido: string, state: ExamState, clinic: SpecialtyApi): Promise<Item> {
  const query = catalogNames.get(normalizar(pedido)) ?? pedido;
  const collected = new Map<number, Option>(); let more = true;
  for (let page = 1; page <= 5 && more; page++) {
    const result = await consultarExames(state, query, page, clinic);
    if (result.response.sucesso !== true || !Array.isArray(result.response.opcoes)) return { pedido, opcoes: [], indisponivel: true };
    for (const value of result.response.opcoes) if (validOption(value)) collected.set(Number(value.exame_id), { ...value, exame_id: Number(value.exame_id) });
    more = result.response.tem_proxima === true;
  }
  const opcoes = [...collected.values()];
  const exact = opcoes.filter(option => normalizar(option.nome) === normalizar(query));
  if (more) return { pedido, opcoes: [], incompleto: true };
  return { pedido, opcoes, ...(exact.length === 1 ? { escolhido: exact[0] } : exact.length > 1 ? { opcoes: exact } : {}) };
}

function pendingPrompt(item: Item): string {
  const options = 'Você pode enviar outro nome para tentar novamente ou responder “encaminhar” para a equipe de exames conferir todo o pedido.';
  if (item.indisponivel) return `Não consegui consultar o exame “${item.pedido}” agora. ${options}`;
  if (item.incompleto) return `A busca de “${item.pedido}” retornou muitos resultados. ${options}`;
  if (!item.opcoes.length) return `Não encontrei “${item.pedido}” na lista consultada. ${options}`;
  const list = item.opcoes.slice(0, 10).map((x, i) => `${i + 1}. ${x.nome}`).join('\n');
  return `Para “${item.pedido}”, encontrei estas opções:\n${list}\n\nQual delas você precisa?`;
}
export function pendingMultiplePrompt(state: ExamState): string {
  const pending = state.selecao_multiplos_pendente as Pending | undefined;
  const item = pending?.itens?.find(x => !x.escolhido);
  return item ? pendingPrompt(item) : 'Antes de continuar, confirme os exames solicitados.';
}

function resolve(state: ExamState, items: Item[], history: { role: 'user' | 'assistant'; text: string }[], message: string, etapaAnterior?: string, now = new Date()): MultiResult {
  const pending = items.find(x => !x.escolhido);
  if (pending) {
    state.selecao_multiplos_pendente = { itens: items, ...(etapaAnterior ? { etapa_anterior: etapaAnterior } : {}) } satisfies Pending;
    state.etapa = 'aguardando_exame'; state.resumo_apresentado = false;
    return { state, response: pendingPrompt(pending) };
  }
  const options = [...new Map(items.map(x => [x.escolhido!.exame_id, x.escolhido!])).values()].map((x, i) => ({ ...x, opcao: i + 1 }));
  const selection = options.map(x => String(x.opcao)).join(',');
  const working = { ...state, ultima_lista: { tipo: 'exames', opcoes: options } };
  if (items.some(item => !item.confirmado && !octConfirmado(String(options.findIndex(x => x.exame_id === item.escolhido!.exame_id) + 1), working, item.pedido, history))) {
    state.selecao_multiplos_pendente = { itens: items, ...(etapaAnterior ? { etapa_anterior: etapaAnterior } : {}) } satisfies Pending;
    state.etapa = 'aguardando_exame'; state.oct_lateralidade_pendente = true;
    return { state, response: 'Seu pedido indica OCT monocular ou para ambos os olhos? Se preferir, informe o nome exato do exame.' };
  }
  const result = selecionarExames(working, selection);
  if (result.response.sucesso !== true) return { state, response: 'Não consegui confirmar a seleção dos exames. Pode informar os nomes novamente?' };
  const next: ExamState = result.state;
  delete next.selecao_multiplos_pendente; delete next.oct_lateralidade_pendente;
  next.oct_variantes_confirmadas = options.map(x => x.exame_id);
  if (etapaAnterior && etapaAnterior !== 'aguardando_modalidade_exame') {
    for (const key of ['modalidade', 'modalidade_declarada_paciente', 'modalidade_confirmada_paciente', 'convenio', 'cpf', 'paciente', 'consulta_cadastro_realizada', 'cadastro_localizado', 'pedido_medico', 'pedido_medico_arquivo_recebido', 'indicacao_clinica', 'preferencias', 'declaracao_paciente', 'paciente_status']) {
      if (Object.hasOwn(state, key)) next[key] = structuredClone(state[key]);
    }
    next.etapa = etapaAnterior; next.resumo_apresentado = false;
    const names = options.map(x => x.nome).join(', ');
    if (next.modalidade_confirmada_paciente !== next.modalidade || !['particular', 'convenio'].includes(String(next.modalidade))) {
      next.etapa = 'aguardando_modalidade_exame'; next.modalidade_perguntada_paciente = true;
      return { state: next, response: `Atualizei os exames para: ${names}. O atendimento será particular ou por convênio?` };
    }
    if (etapaAnterior === 'aguardando_confirmacao_exame') {
      const date = (next.preferencias as { data_preferencial?: unknown } | undefined)?.data_preferencial;
      next.etapa = 'aguardando_data_exame';
      const revised = dataExameDireto(next, String(date ?? ''), now);
      return { state: revised.state, response: `Atualizei os exames para: ${names}.\n\n${revised.output}` };
    }
    if (etapaAnterior === 'aguardando_pedido_medico_exame') return { state: next, response: `Atualizei os exames para: ${names}. Você possui pedido médico? Pode responder sim ou não.` };
    if (etapaAnterior === 'aguardando_data_exame') return { state: next, response: `Atualizei os exames para: ${names}. Qual a data de preferência para realização dos exames?` };
    if (etapaAnterior === 'aguardando_dados_paciente_exame') return { state: next, response: `Atualizei os exames para: ${names}. Para continuar, envie nome completo, CPF, data de nascimento e telefone com DDD.` };
  }
  next.modalidade_perguntada_paciente = true;
  return { state: next, response: `Selecionei os exames:\n${options.map((x, i) => `${i + 1}. ${x.nome}`).join('\n')}\n\nO atendimento será particular ou por convênio?` };
}

export async function multipleExams(message: string, input: ExamState, clinic: SpecialtyApi, history: { role: 'user' | 'assistant'; text: string }[], now = new Date()): Promise<MultiResult | null> {
  const state = structuredClone(input);
  const existing = state.selecao_multiplos_pendente as Pending | undefined;
  if (existing && Array.isArray(existing.itens) && existing.itens.length > 0) {
    const items: Item[] = structuredClone(existing.itens);
    const repeated = parseRequests(message);
    if (repeated && repeated.length === items.length && repeated.every((name, i) => normalizar(name) === normalizar(items[i]!.pedido_original ?? items[i]!.pedido))) {
      const refreshed = await Promise.all(items.map((item, i) => item.escolhido ? item : search(repeated[i]!, state, clinic)));
      return resolve(state, refreshed, history, message, existing.etapa_anterior, now);
    }
    const pending = items.find(x => !x.escolhido);
    if (!pending) return resolve(state, items, history, message, existing.etapa_anterior, now);
    const answer = message.trim();
    if ((!pending.opcoes.length || pending.indisponivel || pending.incompleto) && /^(outro nome|tentar outro nome|tentar novamente)$/i.test(normalizar(answer))) return { state, response: 'Pode me informar o outro nome do exame? Os demais exames do pedido continuam guardados.' };
    if (!answer || /\?|^(oi|olá|ola|não|nao|sim|voltar|cancelar|qual|quanto|preço|preco|valor)\b/i.test(answer)) return null;
    const n = Number(answer), selected = Number.isInteger(n) && n >= 1 ? pending.opcoes[n - 1] : pending.opcoes.find(x => normalizar(x.nome) === normalizar(answer));
    if (selected) {
      const working = { ultima_lista: { tipo: 'exames', opcoes: pending.opcoes } };
      if (!octConfirmado(Number.isInteger(n) ? String(n) : selected.nome, working, answer, history)) return { state, response: 'Seu pedido indica OCT monocular ou para ambos os olhos? Se preferir, informe o nome exato do exame.' };
      pending.escolhido = selected;
      pending.confirmado = true;
    } else {
      if (/^\d+$/.test(answer)) return { state, response: pendingPrompt(pending) };
      items[items.indexOf(pending)] = { ...await search(answer, state, clinic), pedido_original: pending.pedido_original ?? pending.pedido };
    }
    return resolve(state, items, history, message, existing.etapa_anterior, now);
  }
  const addition = message.trim().match(/^(?:falta|faltou|esqueceu|incluir|inclua|adicionar|adicione|acrescentar|acrescente|também (?:quero|preciso|falta)|tambem (?:quero|preciso|falta))\s+(?:(?:o|a|um|uma)\s+)?(?:exame\s+)?(.+)$/i);
  if (addition && Array.isArray(state.exames) && state.exames.length && state.pre_agendamento_criado !== true) {
    const selected = state.exames.filter(validOption);
    if (selected.length !== state.exames.length) return { state, response: 'Não consegui confirmar todos os exames já selecionados. Pode informar os nomes novamente?' };
    const extra = addition[1]!.trim();
    if (extra.length < 3 || extra.length > 200 || /[?\n;,]/.test(extra)) return { state, response: 'Informe o nome completo do exame que deseja acrescentar.' };
    const confirmedIds = Array.isArray(state.oct_variantes_confirmadas) ? state.oct_variantes_confirmadas : [];
    if (selected.some(item => /(?:oct|tomografia de coerencia optica)/.test(normalizar(item.nome)) && /\b(monocular|binocular|bilateral)\b/.test(normalizar(item.nome)) && !confirmedIds.includes(item.exame_id))) return null;
    const items: Item[] = selected.map(item => ({ pedido: item.nome, opcoes: [item], escolhido: item, confirmado: true }));
    items.push(await search(extra, state, clinic));
    return resolve(state, items, history, message, String(state.etapa ?? 'aguardando_modalidade_exame'), now);
  }
  if (/^\s*\d+(?:\s*(?:[,;]|\be\b)\s*\d+)+\s*$/i.test(message)) {
    const selections = message.trim().split(/\s*(?:[,;]|\be\b)\s*/i);
    if (selections.length > 10) return { state, response: 'Escolha até 10 exames por vez.' };
    if (selections.some(choice => !octConfirmado(choice, state, choice, history))) return { state, response: 'Seu pedido indica OCT monocular ou para ambos os olhos? Se preferir, informe o nome exato do exame.' };
    const result = selecionarExames(state, selections.join(','));
    if (result.response.sucesso !== true) return { state, response: 'Não consegui confirmar todas essas opções. Confira os números da lista e envie novamente.' };
    const next: ExamState = result.state, chosen = Array.isArray(next.exames) ? next.exames as Option[] : [];
    if (Array.isArray(state.exames) && state.exames.some((item: any) => !chosen.some(option => Number(option.exame_id) === Number(item?.exame_id)))) return { state, response: 'Essa escolha substituiria exames já selecionados. Para acrescentar um exame, informe “adicionar” seguido do nome completo.' };
    next.oct_variantes_confirmadas = chosen.map(x => x.exame_id); next.modalidade_perguntada_paciente = true;
    return { state: next, response: `Selecionei os exames:\n${chosen.map((x, i) => `${i + 1}. ${x.nome}`).join('\n')}\n\nO atendimento será particular ou por convênio?` };
  }
  const requests = parseRequests(message);
  if (!requests) return null;
  if (requests.length === 0) return { state, response: 'Envie até 10 nomes de exames, com um nome por linha, para eu consultar cada um.' };
  if (requests.length === 1) return null;
  const items = await Promise.all(requests.map(name => search(name, state, clinic)));
  return resolve(state, items, history, message, undefined, now);
}

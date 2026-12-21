import { OpenAIResponsesModel } from './openai-model.js';
import { hasUrgentOcularSignal, routeMessage, type ConsultationState, type ExamState, type RouteDecision } from './router.js';
import { examHandoffAcknowledged, examHandoffConfirmed, examHumanRequested, examRebooking } from './exames-intencao.js';

type Module = 'consulta' | 'exames';
export interface Supervisor {
  classify(input: { message: string; current: Module | null; history: { role: 'user' | 'assistant'; text: string }[] }): Promise<{ destino: Module | 'esclarecer'; solicitou_troca: boolean }>;
}

export class OpenAISupervisor implements Supervisor {
  constructor(private readonly key: string, private readonly fetcher: typeof fetch = fetch) {}
  async classify(input: { message: string; current: Module | null; history: { role: 'user' | 'assistant'; text: string }[] }) {
    const model = new OpenAIResponsesModel(this.key, 'gpt-6-luna', this.fetcher, 15000, 65536);
    const result = await model.step({ system: `Você é um classificador de intenção de uma clínica oftalmológica. Chame obrigatoriamente a função classificar. Não responda ao paciente e não execute ações. Escolha consulta para consultas por nome de profissional, perguntas gerais, urgências e encaminhamento humano. Escolha exames para intenção de realizar ou agendar exames, inclusive nomes como OCT, campimetria e retinografia. Use esclarecer quando não for possível identificar a intenção. Contextualize a mensagem com o módulo atual e histórico. Durante atendimento ativo, marque solicitou_troca apenas se houver intenção clara de iniciar outro módulo, não por uma pergunta incidental. Respostas curtas, números, datas, CPF e confirmações pertencem à etapa ativa.`,
      transcript: [{ role: 'user', text: JSON.stringify({ modulo_atual: input.current, historico: input.history.slice(-4), mensagem: input.message }) }], forceTool: 'classificar',
      tools: [{ name: 'classificar', description: 'Retorna apenas o destino e se o paciente solicita trocar o atendimento ativo.', parameters: { type: 'object', properties: { destino: { type: 'string', enum: ['consulta', 'exames', 'esclarecer'] }, solicitou_troca: { type: 'boolean' } }, required: ['destino', 'solicitou_troca'], additionalProperties: false } }] });
    if (result.type !== 'tool' || result.name !== 'classificar' || !result.arguments || typeof result.arguments !== 'object') throw new Error('invalid_supervisor_result');
    const value = result.arguments as Record<string, unknown>;
    if (!['consulta', 'exames', 'esclarecer'].includes(String(value.destino)) || typeof value.solicitou_troca !== 'boolean' || Object.keys(value).length !== 2) throw new Error('invalid_supervisor_result');
    return { destino: value.destino as Module | 'esclarecer', solicitou_troca: value.solicitou_troca };
  }
}

type Pending = { origem: Module; destino: Module; mensagem: string };
export type SupervisedRoute = { decision: RouteDecision; message: string; reply?: string };
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!?]+$/, '').trim();
function currentModule(c: ConsultationState, e: ExamState): Module | null {
  if (c.modulo_rota_ocullare === 'exames' && e.etapa !== 'concluido_exame') return 'exames';
  if (c.modulo_rota_ocullare === 'consulta' && c.etapa !== 'concluido') return 'consulta';
  if (e.ativo && e.iniciado_explicitamente && e.etapa !== 'concluido_exame') return 'exames';
  if (c.etapa && !['inicio', 'concluido'].includes(c.etapa)) return 'consulta';
  return null;
}
function forced(route: Module, c: ConsultationState, e: ExamState, reason: string): RouteDecision {
  const consultation = { ...c, modulo_rota_ocullare: route };
  if (route === 'consulta') return { route, reason, startExams: false, persistLock: true, consultation,
    exams: e.ativo ? { ...e, ativo: false, suspenso_por_troca_de_modulo: true } : { ...e } };
  const resume = e.suspenso_por_troca_de_modulo === true && e.etapa !== 'concluido_exame';
  const already = e.ativo === true && e.iniciado_explicitamente === true;
  const exams = resume ? { ...e, ativo: true, iniciado_explicitamente: true, suspenso_por_troca_de_modulo: false }
    : already ? { ...e } : routeMessage('exames', {}, {}).exams;
  return { route, reason, startExams: !resume && !already, persistLock: true, consultation, exams };
}
function contextual(s: string): boolean {
  return /^(sim|s|nao|n|nao tenho|tenho nao|sem preferencia|qualquer um|particular|convenio|confirmo|confirmar|pode agendar|sim confirmo|sim pode agendar|confirmo o agendamento|quero confirmar)$/.test(s)
    || /^[\d\s./:+()\-]+$/.test(s) || /^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+(?:as\s+)?\d{1,2}(?::|h)\d{2}$/.test(s);
}
const clarify = 'Você gostaria de agendar uma consulta, um exame ou falar com nossa equipe?';
export async function supervisedRoute(supervisor: Supervisor, message: string, consultation: ConsultationState, exams: ExamState,
  history: { role: 'user' | 'assistant'; text: string }[]): Promise<SupervisedRoute> {
  const c = structuredClone(consultation), e = structuredClone(exams), m = norm(message);
  const current = currentModule(c, e);
  const pending = c.supervisor_troca_pendente as Pending | undefined;
  if (hasUrgentOcularSignal(message)) {
    delete c.supervisor_troca_pendente;
    return { decision: forced('consulta', c, e, 'supervisor_urgencia'), message };
  }
  if (current === 'exames' && examHandoffConfirmed(e) && examHandoffAcknowledged(message)) {
    delete c.supervisor_troca_pendente;
    return { decision: forced('exames', c, e, 'supervisor_atendimento_humano'), message };
  }
  if (current === 'exames' && examRebooking(message)) {
    delete c.supervisor_troca_pendente;
    return { decision: forced('exames', c, e, 'supervisor_reagendamento'), message };
  }
  if ((current === 'exames' || !current && /\bexames?\b/.test(m)) && examHumanRequested(message)) {
    delete c.supervisor_troca_pendente;
    return { decision: forced('exames', c, e, 'supervisor_atendimento_humano'), message };
  }
  if (pending && ['consulta', 'exames'].includes(pending.origem) && ['consulta', 'exames'].includes(pending.destino) && typeof pending.mensagem === 'string') {
    if (/^(sim|s|confirmo|pode trocar|sim pode trocar|quero trocar)$/.test(m)) {
      delete c.supervisor_troca_pendente;
      return { decision: forced(pending.destino, c, e, 'supervisor_troca_confirmada'), message: pending.mensagem };
    }
    if (/^(nao|n|cancelar|nao quero|continuar|continuar aqui)$/.test(m)) {
      delete c.supervisor_troca_pendente;
      return { decision: forced(pending.origem, c, e, 'supervisor_troca_recusada'), message, reply: `Tudo bem, seguimos com ${pending.origem === 'consulta' ? 'a consulta' : 'os exames'}. Como posso ajudar?` };
    }
    return { decision: forced(pending.origem, c, e, 'supervisor_troca_pendente'), message, reply: 'Você deseja trocar de atendimento? Responda sim para trocar ou não para continuar no atual.' };
  }
  if (current === 'exames' && !/\bconsultas?\b/.test(m) && (e.selecao_multiplos_pendente || /^(falta|faltou|esqueceu|incluir|inclua|adicionar|adicione|acrescentar|acrescente|tambem (quero|preciso|falta))\b/.test(m) || (['inicio_exames', 'aguardando_exame', 'aguardando_modalidade_exame'].includes(String(e.etapa)) && /[\n;,]/.test(m)))) return { decision: forced('exames', c, e, 'supervisor_exames_multiplos'), message };
  if (current === 'exames' && e.etapa === 'aguardando_pedido_medico_exame' && /^(sim|s|nao|n|1|2|tenho|possuo|sim tenho|sim possuo|tenho pedido|tenho pedido medico|possuo pedido medico|nao tenho|nao possuo|sem pedido|ainda nao)$/.test(m)) return { decision: forced('exames', c, e, 'supervisor_resposta_contextual'), message };
  if (current === 'exames' && e.etapa === 'aguardando_exame' && /^(proxima|proxima pagina|mais exames|ver mais|anterior|pagina anterior|voltar pagina)$/.test(m)) return { decision: forced('exames', c, e, 'supervisor_resposta_contextual'), message };
  if (current && contextual(m)) return { decision: forced(current, c, e, 'supervisor_resposta_contextual'), message };
  if (!current && /^(oi|ola|bom dia|boa tarde|boa noite|#ocullare)$/.test(m)) return { decision: routeMessage(message, c, e), message };
  if (!current && /^(1|2)$/.test(m)) return { decision: routeMessage(message, c, e), message };
  let classified: Awaited<ReturnType<Supervisor['classify']>>;
  try {
    classified = await supervisor.classify({ message, current, history });
    if (!classified || !['consulta', 'exames', 'esclarecer'].includes(classified.destino) || typeof classified.solicitou_troca !== 'boolean') throw new Error('invalid_supervisor_result');
    console.log(`Supervisor: destino=${classified.destino} troca=${classified.solicitou_troca}`);
  } catch {
    console.log('Supervisor: indisponível; usando roteador de contingência');
    const fallback = routeMessage(message, {}, {});
    if (fallback.reason === 'intencao_exames_no_menu' || fallback.reason === 'intencao_consulta') classified = { destino: fallback.route, solicitou_troca: !!current && fallback.route !== current };
    else if (current) return { decision: forced(current, c, e, 'supervisor_contingencia_atual'), message };
    else if (fallback.reason === 'escolha_consulta_no_menu' || /^(oi|ola|bom dia|boa tarde|boa noite|#ocullare)$/.test(m)) classified = { destino: 'consulta', solicitou_troca: false };
    else return { decision: { ...fallback, consultation: c, exams: e, persistLock: false }, message, reply: clarify };
  }
  if (current && classified.destino !== 'esclarecer' && classified.destino !== current && classified.solicitou_troca) {
    c.supervisor_troca_pendente = { origem: current, destino: classified.destino, mensagem: message } satisfies Pending;
    return { decision: forced(current, c, e, 'supervisor_confirmar_troca'), message, reply: `Você deseja trocar o atendimento de ${current === 'consulta' ? 'consulta para exames' : 'exames para consulta'}? Responda sim ou não.` };
  }
  if (current && classified.destino === 'esclarecer') return { decision: forced(current, c, e, 'supervisor_esclarecer'), message, reply: `Você deseja continuar com ${current === 'consulta' ? 'a consulta' : 'os exames'} ou iniciar outro atendimento?` };
  if (current) return { decision: forced(current, c, e, 'supervisor_continuar'), message };
  if (classified.destino === 'esclarecer') return { decision: { ...routeMessage(message, c, e), consultation: c, exams: e, persistLock: false }, message, reply: clarify };
  return { decision: forced(classified.destino, c, e, 'supervisor_direcionar'), message };
}

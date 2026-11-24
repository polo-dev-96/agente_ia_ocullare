// Reproduz a decisão de roteamento do nó Roteador Módulo V6.3.11.
export interface ConsultationState { etapa?: string; modulo_rota_ocullare?: string; [key: string]: unknown }
export interface ExamState { ativo?: boolean; iniciado_explicitamente?: boolean; etapa?: string | null; [key: string]: unknown }
export interface RouteDecision {
  route: 'consulta' | 'exames';
  reason: string;
  startExams: boolean;
  persistLock: boolean;
  consultation: ConsultationState;
  exams: ExamState;
}
const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
function wantsConsultation(m: string): boolean {
  if (/^(consulta|consultas|consulta oftalmo|consulta oftalmologica|consulta com oftalmo|consulta com oftalmologista|oftalmologista)$/.test(m)) return true;
  return /\b(quero|preciso|gostaria|prefiro|desejo|agendar|marcar|fazer|realizar|trocar|mudar|seguir|passar)\b/.test(m)
    && /\b(consulta|consultas|oftalmo|oftalmologista)\b/.test(m);
}
function wantsExams(m: string): boolean {
  if (['exame', 'exames'].includes(m)) return true;
  if (!/\bexames?\b/.test(m)) return false;
  const verb = /\b(agendar|agendamento|marcar|marcacao|pre[- ]?agendar|pre[- ]?agendamento|quero|gostaria|preciso|fazer|realizar)\b/.test(m);
  const question = /\b(resultado|resultados|laudo|laudos|duvida|duvidas|informacao|informacoes|orientacao|orientacoes|ja fiz|fiz meu|fiz o|fiz um|retirar resultado|pegar resultado)\b/.test(m);
  const schedule = /\b(agendar|agendamento|marcar|marcacao|pre[- ]?agendar|pre[- ]?agendamento)\b/.test(m);
  return verb && (!question || schedule);
}
export function routeMessage(message: string, consultation: ConsultationState = {}, exams: ExamState = {}): RouteDecision {
  const m = normalize(message);
  const etapa = String(consultation.etapa || 'inicio');
  const inProgress = !['inicio', 'concluido'].includes(etapa);
  const completed = etapa === 'concluido';
  const examActive = exams.ativo === true && exams.iniciado_explicitamente === true && exams.etapa !== 'concluido_exame';
  const lock = ['consulta', 'exames'].includes(String(consultation.modulo_rota_ocullare)) ? consultation.modulo_rota_ocullare : null;
  const chooseConsultation = wantsConsultation(m);
  const consultationFree = !inProgress && (lock !== 'consulta' || completed);
  let route: 'consulta' | 'exames' = 'consulta';
  let reason = 'menu_ou_fallback';
  let startExams = false;
  if (chooseConsultation && (examActive || lock === 'exames' || !inProgress)) {
    reason = examActive ? 'troca_explicita_para_consulta' : 'intencao_consulta';
  } else if (inProgress && lock !== 'exames') reason = 'etapa_consulta_em_andamento';
  else if (lock === 'consulta' && !completed) reason = 'trava_consulta';
  else if (examActive) { route = 'exames'; reason = 'estado_exames_ativo'; }
  else if (consultationFree && (wantsExams(m) || m === '2')) {
    route = 'exames'; reason = 'intencao_exames_no_menu'; startExams = true;
  } else reason = m === '1' ? 'escolha_consulta_no_menu' : 'menu_ou_fallback';
  const chooseConsultationMenu = route === 'consulta' && (chooseConsultation || (m === '1' && !examActive));
  const persistLock = (chooseConsultationMenu || startExams || (inProgress && lock === null && route === 'consulta')) && lock !== route;
  const nextConsultation = { ...consultation, modulo_rota_ocullare: route };
  const suspended = route === 'consulta' && examActive && chooseConsultation;
  const nextExams: ExamState = startExams ? {
    versao: 'EX1.4', ativo: true, iniciado_explicitamente: true, etapa: 'inicio_exames', exames: [],
    modalidade: null, convenio: null, pedido_medico: null, indicacao_clinica: null, preferencias: null,
    declaracao_paciente: null, consulta_cadastro_realizada: false, cadastro_localizado: null, cpf: null,
    paciente: null, resumo_apresentado: false, pre_agendamento_criado: false
  } : { ...exams, ...(suspended ? { ativo: false, suspenso_por_troca_de_modulo: true } : {}) };
  return { route, reason, startExams, persistLock, consultation: nextConsultation, exams: nextExams };
}

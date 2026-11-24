import type { SpecialtyApi, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
function dateValid(v: string): boolean { if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; }
function localParts(now: Date): Record<string, string> {
  return Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Manaus', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]));
}
function hour(v: unknown): string | null {
  const m = String(v ?? '').trim().match(/^(\d{2}):(\d{2})/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1]}:${m[2]}`;
}
function moment(date: unknown, time: unknown): string | null {
  const d = String(date ?? '').trim(); const h = hour(time);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && h ? `${d}T${h}` : null;
}

/** Migração D4QsfsMSUgPaVWx0: bloqueio de agenda especial e margem de 15 minutos. */
export async function consultarAgenda(input: ConsultationState, start: string, end: string, api: SpecialtyApi, now: Date): Promise<SpecialtyResult> {
  const state = structuredClone(input); const errors: string[] = [];
  const parts = localParts(now); const today = `${parts.year}-${parts.month}-${parts.day}`;
  let inicio = String(start ?? '').trim(); const fim = String(end ?? '').trim();
  if (state.medico_transferencia_humana === true) errors.push('agenda bloqueada: profissional com transferência humana obrigatória');
  if (!obj(state.especialidade)?.id) errors.push('especialidade não selecionada');
  if (!obj(state.medico)?.id) errors.push('médico não selecionado');
  if (!['particular', 'convenio'].includes(String(state.modalidade))) errors.push('modalidade não definida');
  if (state.modalidade === 'convenio' && !obj(state.convenio)?.id) errors.push('convênio não selecionado');
  if (!dateValid(inicio)) errors.push('data inicial inválida');
  if (!dateValid(fim)) errors.push('data final inválida');
  if (dateValid(inicio) && dateValid(fim)) {
    if (fim < today) errors.push('período totalmente passado');
    if (inicio < today) inicio = today;
    if (fim < inicio) errors.push('data final anterior à inicial');
    if ((Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${inicio}T00:00:00Z`)) / 86400000 > 30) errors.push('intervalo maior que 31 dias');
  }
  if (errors.some(e => e.includes('transferência humana obrigatória'))) return { state, response: { sucesso: false, status: 'agenda_bloqueada_transferencia_humana', transferencia_humana: true,
    mensagem: 'Este profissional é atendido pela equipe humana. Não consulte nem apresente datas ou horários.', acao_recomendada: 'preparar_resumo_e_transferir' } };
  if (errors.length) return { state, response: { sucesso: false, status: 'estado_invalido', mensagem: 'Não foi possível consultar a agenda porque uma etapa anterior está incompleta.', erros: errors } };
  const specialtyId = Number(obj(state.especialidade)?.id ?? 0); const doctorId = Number(obj(state.medico)?.id ?? 0);
  let result;
  try { result = api.slots ? await api.slots({ inicio, fim, especialidade: specialtyId, medico: doctorId }) : { statusCode: 0, body: null }; }
  catch { result = { statusCode: 0, body: null }; }
  state.versao = 6.3;
  if (result.statusCode < 200 || result.statusCode >= 300) return { state, response: { sucesso: false, status: 'erro_api', mensagem: 'Não foi possível consultar a agenda.', status_code: result.statusCode || null, detalhes: result.body } };
  if (!Array.isArray(result.body)) return { state, response: { sucesso: false, status: 'retorno_invalido', mensagem: 'A agenda retornou formato inesperado.', detalhes: result.body } };
  const limit = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute) + 15, 0)).toISOString().slice(0, 16);
  let past = 0, invalid = 0, incompatible = 0;
  const slots: Record<string, unknown>[] = [];
  for (const raw of result.body) {
    const x = obj(raw); if (!x || !(Number(x.id) > 0) || !x.data || !x.hora) continue;
    const at = moment(x.data, x.hora); if (!at) { invalid++; continue; } if (at < limit) { past++; continue; }
    const specialty = obj(x.especialidade);
    const base = specialty && Number(specialty.id) > 0 ? { id: Number(specialty.id), nome: String(specialty.nome ?? '').trim() || null } : null;
    let allowed = Array.isArray(x.especialidades_permitidas) ? x.especialidades_permitidas.filter(e => obj(e) && Number(obj(e)?.id) > 0)
      .map(e => ({ id: Number(obj(e)?.id), nome: String(obj(e)?.nome ?? '').trim() || null })) : [];
    if (!allowed.length && base) allowed = [base];
    const chosen = allowed.find(e => Number(e.id) === specialtyId);
    if (!chosen) { incompatible++; continue; }
    const doctor = obj(x.medico);
    slots.push({ slot_id: Number(x.id), data: x.data, hora: hour(x.hora) ?? x.hora, data_atendimento: x.data_atendimento ?? null,
      medico: { id: Number(doctor?.id ?? doctorId), nome: doctor?.nome ?? obj(state.medico)?.nome ?? null, crm: doctor?.crm ?? null },
      especialidade_base: base, especialidades_permitidas: allowed,
      especialidade_agendamento: { id: specialtyId, nome: chosen.nome ?? obj(state.especialidade)?.nome ?? null } });
  }
  slots.sort((a, b) => (moment(a.data, a.hora) ?? '').localeCompare(moment(b.data, b.hora) ?? ''));
  const numbered = slots.map((slot, i) => ({ opcao: i + 1, ...slot }));
  Object.assign(state, { slots: numbered, slot: null, periodo: { inicio, fim }, resumo_apresentado: false, etapa: 'aguardando_slot', ultima_lista: { tipo: 'slots', opcoes: numbered } });
  const diagnostic = { slots_api: result.body.length, slots_descartados_horario_passado: past, slots_descartados_formato_horario: invalid,
    slots_descartados_especialidade_incompativel: incompatible, timezone: 'America/Manaus', margem_minutos: 15, limite_minimo_local: limit };
  return { state, response: numbered.length ? { sucesso: true, status: 'slots_encontrados', total: numbered.length, slots: numbered, diagnostico: diagnostic }
    : { sucesso: true, status: 'sem_disponibilidade', total: 0, slots: [], mensagem: 'Nenhum horário futuro disponível no período informado para a especialidade selecionada.', diagnostico: diagnostic } };
}

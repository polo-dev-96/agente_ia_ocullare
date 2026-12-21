import { createHash } from 'node:crypto';
import type { ApiResult } from './consultar-especialidades.js';
import type { EffectJournal } from './clinic-effects.js';
import { VALOR_CONSULTA_PARTICULAR } from './consulta-valor.js';

const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export type ConsultationTransfer = 'consulta' | 'agenda_especial' | 'urgencia' | 'reagendamento' | 'sem_preferencia' | 'lentes' | 'cirurgia' | 'administrativo' | 'exames';
const department: Record<ConsultationTransfer, string> = {
  consulta: '4859438c-f8f2-4aea-9078-088879872cff', agenda_especial: '5d5a7884-37b3-41fe-a6aa-c10809810cb7',
  urgencia: '4d5c7cf5-0f1f-4092-9ae4-1da924a9ade5', reagendamento: 'd71c0cb3-dc45-42af-bdae-5bf72c1e1ce6',
  sem_preferencia: '53e68db4-daf1-439f-accb-b9ed21862107', lentes: 'bdbb79d1-3d93-41ee-b2d1-7132f879a667',
  cirurgia: '7fe5273b-59d2-483c-94b0-0d2b01ee6b3c', administrativo: '3ad122f2-2e92-4080-803b-1e4ee34f4b51', exames: 'f1f2f400-dc5c-412e-9a5c-93c24bbe8a75'
};
export interface WtsConsultationEffects {
  createSummaryCard(sessionId: string, contactId: string, response: Record<string, unknown>, scope: string): Promise<ApiResult>;
  transfer(sessionId: string, summary: string, kind: ConsultationTransfer, scope: string): Promise<void>;
  createExamCard?(sessionId: string, contactId: string, state: Record<string, unknown>, scope: string): Promise<ApiResult>;
}

/** Corpo do nó Criar card de sMqu8bBz7aQx17QJ. */
export function buildSummaryCard(sessionId: string, contactId: string, response: Record<string, unknown>): Record<string, unknown> {
  const summary = obj(response.resumo), technical = obj(response.dados_tecnicos), special = response.transferencia_humana === true;
  const description = special ? [
    'SOLICITAÇÃO DE AGENDAMENTO — CONTINUIDADE PELA EQUIPE HUMANA', `Paciente: ${summary.paciente ?? ''}`, `CPF: ${summary.cpf_mascarado ?? ''}`,
    ...(summary.data_nascimento ? [`Nascimento: ${summary.data_nascimento}`] : []), `Especialidade: ${summary.especialidade ?? ''}`, `Médico: ${summary.medico ?? ''}`,
    `Modalidade: ${summary.modalidade ?? ''}`, `Convênio: ${summary.convenio ?? 'Não se aplica'}`, `Telefone: ${summary.telefone ?? ''}`,
    'Data/horário: não selecionados. A equipe humana deve verificar disponibilidade.'
  ] : [`Paciente: ${summary.paciente ?? ''}`, `CPF: ${summary.cpf_mascarado ?? ''}`, `Especialidade: ${summary.especialidade ?? ''}`,
    `Médico: ${summary.medico ?? ''}`, `Data: ${summary.data ?? ''}`, `Horário: ${summary.hora ?? ''}`, `Modalidade: ${summary.modalidade ?? ''}`,
    `Convênio: ${summary.convenio ?? 'Não se aplica'}`, ...(summary.valor ? [`Valor: ${summary.valor}`] : []), `Telefone: ${summary.telefone ?? ''}`];
  return { contactIds: [String(contactId ?? '').trim()].filter(Boolean), sessionId: String(sessionId ?? '').trim() || null,
    stepId: '8976bd31-dcc9-446a-999d-6f832bf9a755', title: special ? `Agendamento Humano - ${String(summary.medico ?? summary.paciente ?? 'Polo Clinic')}` : String(summary.paciente ?? 'Agendamento Polo Clinic'),
    description: description.join('\n'), monetaryAmount: summary.modalidade === 'Particular' ? VALOR_CONSULTA_PARTICULAR : null,
    customFields: { paciente: String(summary.paciente ?? ''), especialidade: String(summary.especialidade ?? ''), 'm-dico': String(summary.medico ?? ''),
      data: String(summary.data ?? ''), hora: String(summary.hora ?? ''), modalidade: String(summary.modalidade ?? ''), 'conv-nio': String(summary.convenio ?? ''), telefone: String(summary.telefone ?? '') },
    metadata: { origem: 'ocullare_n8n', modulo: 'consultas', tipo: special ? 'transferencia_humana_agenda_especial' : 'agendamento_consulta',
      transferencia_humana: special, slot_id: technical.slot_id ?? null, especialidade_id: technical.especialidade_id ?? null } };
}

export class WtsConsultationClient implements WtsConsultationEffects {
  constructor(private readonly token: string, private readonly fetcher: typeof fetch, private readonly journal: EffectJournal) {
    if (!token || token !== token.trim() || /[\r\n]/.test(token) || /^Bearer\s/i.test(token)) throw new Error('invalid_wts_token');
  }
  private async request(method: 'POST' | 'PUT', path: string, body: Record<string, unknown>): Promise<ApiResult> {
    const response = await this.fetcher(new URL(path, 'https://api.wts.chat/'), { method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${this.token}` }, body: JSON.stringify(body) });
    if (!response.body) return { statusCode: response.status, body: null };
    const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > 1048576) throw new Error('wts_response_too_large'); chunks.push(next.value); } }
    finally { await reader.cancel().catch(() => undefined); }
    try { return { statusCode: response.status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; } catch { return { statusCode: response.status, body: null }; }
  }
  async createSummaryCard(sessionId: string, contactId: string, response: Record<string, unknown>, scope: string): Promise<ApiResult> {
    if (!sessionId.trim() || !contactId.trim() || !scope || response.sucesso !== true) throw new Error('invalid_card_input');
    const body = buildSummaryCard(sessionId, contactId, response);
    return this.journal.execute(`wts-card:${hash(scope)}`, body, () => this.request('POST', 'crm/v1/panel/card', body));
  }
  async createExamCard(sessionId: string, contactId: string, state: Record<string, unknown>, scope: string): Promise<ApiResult> {
    if (!sessionId.trim() || !contactId.trim() || !scope || state.pre_agendamento_criado !== true) throw new Error('invalid_exam_card_input');
    const patient = obj(state.paciente), prefs = obj(state.preferencias), pre = obj(state.pre_agendamento), insurance = obj(state.convenio);
    const cpf = String(patient.cpf ?? state.cpf ?? '').replace(/\D/g, ''), mode = state.modalidade === 'convenio' ? 'Convênio' : 'Particular';
    const examNames = Array.isArray(state.exames) ? state.exames.map((x, i) => `${i + 1}. ${String(obj(x).nome ?? '')}`) : [];
    const iso = String(prefs.data_preferencial ?? ''), date = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8,10)}/${iso.slice(5,7)}/${iso.slice(0,4)}` : iso;
    const order = state.pedido_medico === true ? 'Sim' : state.pedido_medico === false ? 'Não' : 'Não informado';
    const convenio = state.modalidade === 'convenio' ? String(insurance.nome ?? '') : '', id = pre.id != null ? String(pre.id) : '', status = String(pre.status ?? 'aguardando_analise').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const body = { contactIds: [contactId.trim()], sessionId: sessionId.trim(), stepId: 'bce35772-9ea9-45fe-9e45-9690e5320035', title: `Pré-agendamento de Exame - ${String(patient.nome ?? 'Paciente')}`,
      description: [`Paciente: ${patient.nome ?? ''}`, `CPF: ${cpf.length === 11 ? `XXX.XXX.XXX-${cpf.slice(-2)}` : 'CPF cadastrado'}`, '', 'Exame(s):', ...examNames, '', `Atendimento: ${mode}`, ...(convenio ? [`Convênio: ${convenio}`] : []), `Pedido médico: ${order}`, `Data preferencial: ${date}`, `Solicitação: ${id}`, `Status: ${status}`, '', 'Pré-agendamento sujeito à análise da equipe. A data e o horário ainda não estão confirmados.'].join('\n'),
      customFields: { atendimento: mode, 'conv-nio-28': convenio, 'pedido-m-dico': order, 'data-prefer-ncial': date, 'solicita-o': id, 'status-9': status },
      metadata: { origem: 'ocullare_n8n', modulo: 'exames', tipo: 'pre_agendamento', pre_agendamento_id: pre.id ?? null, status_api: pre.status ?? 'aguardando_analise' } };
    return this.journal.execute(`wts-exam-card:${hash(scope)}`, body, () => this.request('POST', 'crm/v1/panel/card', body));
  }
  async transfer(sessionId: string, summary: string, kind: ConsultationTransfer, scope: string): Promise<void> {
    if (!sessionId.trim() || sessionId.length > 256 || !summary.trim() || summary.length > 5000 || !scope || !Object.hasOwn(department, kind)) throw new Error('invalid_transfer_input');
    const session = encodeURIComponent(sessionId.trim()), note = { text: summary.trim() };
    const noteResult = await this.journal.execute(`wts-note:${hash([scope, kind])}`, note, () => this.request('POST', `chat/v1/session/${session}/note`, note));
    if (noteResult.statusCode < 200 || noteResult.statusCode >= 300) throw new Error('transfer_note_failed');
    const body = { type: 'DEPARTMENT', newDepartmentId: department[kind], options: { stopBotInExecution: false } };
    const result = await this.journal.execute(`wts-transfer:${hash([scope, kind])}`, body, () => this.request('PUT', `chat/v1/session/${session}/transfer`, body));
    if (result.statusCode < 200 || result.statusCode >= 300) throw new Error('transfer_not_confirmed');
  }
}

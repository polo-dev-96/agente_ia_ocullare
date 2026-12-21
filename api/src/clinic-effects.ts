import { createHash } from 'node:crypto';
import pg from 'pg';
import type { ApiResult } from './consultar-especialidades.js';
import type { PatientPreparation } from './cadastrar-paciente.js';
import type { BookingPreparation } from './agendar-consulta.js';

export interface ClinicEffects {
  registerPatient(prepared: PatientPreparation): Promise<ApiResult>;
  bookConsultation(prepared: BookingPreparation): Promise<ApiResult>;
  preScheduleExam?(payload: Record<string, unknown>, sessionScope: string): Promise<ApiResult>;
}
export interface EffectJournal {
  execute(key: string, request: unknown, action: () => Promise<ApiResult>): Promise<ApiResult>;
  close(): Promise<void>;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** A intenção é gravada antes do POST. Resultado incerto nunca é reenviado automaticamente. */
export class PostgresEffectJournal implements EffectJournal {
  private readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, max: 4 }); }
  async execute(key: string, request: unknown, action: () => Promise<ApiResult>): Promise<ApiResult> {
    const digest = hash(request);
    const inserted = await this.pool.query(`INSERT INTO clinic_effects (effect_key,payload_hash,status) VALUES ($1,$2,'sending')
      ON CONFLICT (effect_key) DO NOTHING RETURNING effect_key`, [key, digest]);
    if (!inserted.rowCount) {
      const old = await this.pool.query('SELECT payload_hash,status,response_status,response_body FROM clinic_effects WHERE effect_key=$1', [key]);
      const row = old.rows[0];
      if (!row || row.payload_hash !== digest) throw new Error('clinic_effect_conflict');
      if (row.status !== 'received') throw new Error('clinic_effect_uncertain');
      return { statusCode: row.response_status, body: row.response_body };
    }
    let response: ApiResult;
    try { response = await action(); }
    catch { await this.pool.query("UPDATE clinic_effects SET status='unknown',completed_at=now() WHERE effect_key=$1 AND status='sending'", [key]).catch(() => undefined); throw new Error('clinic_effect_uncertain'); }
    const saved = await this.pool.query("UPDATE clinic_effects SET status='received',response_status=$2,response_body=$3::jsonb,completed_at=now() WHERE effect_key=$1 AND status='sending'",
      [key, response.statusCode, JSON.stringify(response.body ?? null)]);
    if (saved.rowCount !== 1) throw new Error('clinic_effect_uncertain');
    return response;
  }
  async close(): Promise<void> { await this.pool.end(); }
}

/** POSTs reproduzem os campos dos nós n8n; dependências e transporte são injetados. */
export class OcullareClinicEffects implements ClinicEffects {
  private readonly base: URL;
  constructor(baseUrl: string, private readonly credential: { name: string; value: string }, private readonly fetcher: typeof fetch, private readonly journal: EffectJournal) {
    this.base = new URL(baseUrl);
    if (this.base.protocol !== 'https:' || this.base.username || this.base.password || this.base.search || this.base.hash || !this.base.pathname.endsWith('/') ||
      !/^[A-Za-z0-9-]+$/.test(credential.name) || /^(host|cookie|content-length|idempotency-key)$/i.test(credential.name) || !credential.value || /[\r\n]/.test(credential.value)) throw new Error('invalid_clinic_config');
  }
  private async post(path: string, body: Record<string, unknown>, idempotency?: string): Promise<ApiResult> {
    const response = await this.fetcher(new URL(path, this.base), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { accept: 'application/json', 'content-type': 'application/json', [this.credential.name]: this.credential.value, ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) }, body: JSON.stringify(body) });
    if (!response.body) return { statusCode: response.status, body: null };
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > 1048576) throw new Error('clinic_response_too_large'); chunks.push(next.value); } }
    finally { await reader.cancel().catch(() => undefined); }
    try { return { statusCode: response.status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
    catch { return { statusCode: response.status, body: null }; }
  }
  async registerPatient(p: PatientPreparation): Promise<ApiResult> {
    if (!p.validacao_ok) throw new Error('invalid_patient_preparation');
    const body = { nome: p.nome, data_nascimento: p.data_nascimento, cpf: p.cpf, telefone: p.telefone, convenio: p.convenio };
    return this.journal.execute(`patient:${hash(p.cpf)}`, body, () => this.post('pacientes/', body));
  }
  async bookConsultation(p: BookingPreparation): Promise<ApiResult> {
    if (!p.validacao_ok || !Number.isInteger(p.slot_id) || p.slot_id <= 0) throw new Error('invalid_booking_preparation');
    const body = { paciente_id: p.paciente_id, especialidade_id: p.especialidade_id, convenio_id: p.convenio_id, procedimento_id: p.procedimento_id,
      telefone: p.telefone, valor: p.valor, observacao: p.observacao };
    return this.journal.execute(`booking:${hash(p.idempotency_key)}`, { slot_id: p.slot_id, body }, () => this.post(`agenda/slots/${p.slot_id}/agendar/`, body, p.idempotency_key));
  }
  async preScheduleExam(payload: Record<string, unknown>, sessionScope: string): Promise<ApiResult> {
    if (!sessionScope || !Number.isInteger(Number(payload.paciente_id)) || Number(payload.paciente_id) <= 0 || !Array.isArray(payload.exames) || !payload.exames.length) throw new Error('invalid_exam_preparation');
    return this.journal.execute(`exam:${hash([sessionScope, payload])}`, payload, () => this.post('pre-agendamentos/exames/', payload));
  }
}

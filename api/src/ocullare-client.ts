import type { ApiResult, SpecialtyApi } from './consultar-especialidades.js';

/** Cliente de leitura baseado nos nós da API da clínica; autenticação configurada externamente. */
export class OcullareClient implements SpecialtyApi {
  private readonly base: URL;
  constructor(baseUrl: string, private readonly credential: { name: string; value: string }, private readonly fetcher: typeof fetch,
    private readonly timeoutMs = 15000, private readonly maxBytes = 1048576) {
    this.base = new URL(baseUrl);
    if (this.base.protocol !== 'https:' || this.base.username || this.base.password || this.base.search || this.base.hash ||
        !this.base.pathname.endsWith('/') || !/^[a-zA-Z0-9-]+$/.test(credential.name) ||
        /^(host|cookie|content-length)$/i.test(credential.name) || !credential.value || /[\r\n]/.test(credential.value) ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 || !Number.isInteger(maxBytes) || maxBytes < 1) throw new Error('invalid_clinic_config');
  }
  private async get(path: string, params: Record<string, string>): Promise<ApiResult> {
    const url = new URL(path, this.base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await this.fetcher(url, { method: 'GET', redirect: 'error',
      headers: { accept: 'application/json', [this.credential.name]: this.credential.value }, signal: AbortSignal.timeout(this.timeoutMs) });
    if (!response.body) return { statusCode: response.status, body: null };
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > this.maxBytes) throw new Error('clinic_response_too_large');
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => undefined); }
    try { return { statusCode: response.status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
    catch { return { statusCode: response.status, body: null }; }
  }
  specialties(): Promise<ApiResult> { return this.get('especialidades/', { ordering: 'nome' }); }
  insurances(): Promise<ApiResult> { return this.get('convenios/', { ordering: 'nome' }); }
  patientByCpf(cpf: string): Promise<ApiResult> {
    if (!/^\d{11}$/.test(cpf)) throw new Error('invalid_cpf');
    return this.get('pacientes/localizar/', { cpf });
  }
  slots(args: { inicio: string; fim: string; especialidade: number; medico: number }): Promise<ApiResult> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.inicio) || !/^\d{4}-\d{2}-\d{2}$/.test(args.fim) ||
        !Number.isInteger(args.especialidade) || args.especialidade <= 0 || !Number.isInteger(args.medico) || args.medico <= 0) throw new Error('invalid_slot_query');
    return this.get('agenda/slots/disponiveis/', { inicio: args.inicio, fim: args.fim, especialidade: String(args.especialidade), medico: String(args.medico) });
  }
  exams(query: string, page: number): Promise<ApiResult> {
    if (!Number.isInteger(page) || page < 1 || query.length > 200) throw new Error('invalid_exam_query');
    const params: Record<string, string> = { page: String(page), page_size: '15', ordering: 'nome' };
    if (query && query.toUpperCase() !== 'LISTAR') params.search = query;
    return this.get('exames/', params);
  }
  doctors(specialtyId: number): Promise<ApiResult> {
    if (!Number.isInteger(specialtyId) || specialtyId <= 0) throw new Error('invalid_specialty_id');
    return this.get('medicos/', { especialidade: String(specialtyId), page_size: '100', ordering: 'nome' });
  }
}

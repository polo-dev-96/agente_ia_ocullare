import type { SpecialtyApi } from './consultar-especialidades.js';
const obj = (x: unknown): Record<string, unknown> | null => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : null;
const norm = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Workflow 8sjT4bqrMMOFE39L: consulta sem alterar estado e sem afirmar cobertura individual. */
export async function verificarConvenio(input: string, api: SpecialtyApi): Promise<Record<string, unknown>> {
  const nome = String(input ?? '').trim();
  const fail = (status: string, mensagem: string) => ({ sucesso: false, status, mensagem, nome_pesquisado: nome });
  if (!nome) return fail('nome_obrigatorio', 'Informe o nome do convênio para consultar.');
  let result; try { result = api.insurances ? await api.insurances() : { statusCode: 0, body: null }; } catch { result = { statusCode: 0, body: null }; }
  if (result.statusCode < 200 || result.statusCode >= 300) return fail('erro_api', 'A consulta de convênios não foi concluída.');
  const body = obj(result.body), list = Array.isArray(result.body) ? result.body : Array.isArray(body?.results) ? body.results : null;
  if (!list) return fail('erro_api', 'Resposta inesperada da API de convênios.');
  if (!Array.isArray(result.body) && body?.next) return fail('consulta_incompleta', 'Há mais páginas de convênios não consultadas.');
  const valid = list.map(obj).filter((v): v is Record<string, unknown> => !!v && Number(v.id) > 0 && !!String(v.nome ?? '').trim() && norm(v.nome) !== 'particular' && v.ativo !== false && v.is_active !== false);
  const searched = norm(nome), format = (v: Record<string, unknown>) => ({ nome: String(v.nome).trim(), convenio_id: Number(v.id) });
  let candidates = valid.filter(v => norm(v.nome) === searched), tipo = 'exata';
  if (!candidates.length && searched.length >= 5) { candidates = valid.filter(v => norm(v.nome).includes(searched) || searched.includes(norm(v.nome))); tipo = 'aproximada'; }
  const common = { nome_pesquisado: nome, consulta_somente_leitura: true, cobertura_beneficiario_confirmada: false };
  if (!candidates.length) return { sucesso: true, status: 'convenio_nao_localizado', nome_pesquisado: nome, mensagem: 'Nenhuma correspondência foi localizada na lista consultada.', consulta_somente_leitura: true, cobertura_beneficiario_confirmada: false };
  if (candidates.length > 1) return { sucesso: true, status: 'convenio_ambiguo', nome_pesquisado: nome, candidatos: candidates.slice(0, 15).map(format), consulta_somente_leitura: true, cobertura_beneficiario_confirmada: false };
  return { sucesso: true, status: 'convenio_localizado', nome_pesquisado: nome, convenio: format(candidates[0]!), tipo_correspondencia: tipo,
    consulta_somente_leitura: common.consulta_somente_leitura, cobertura_beneficiario_confirmada: false, mensagem: 'Convênio consta na lista da clínica. Isso não confirma elegibilidade/cobertura do beneficiário.' };
}

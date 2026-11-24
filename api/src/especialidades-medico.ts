import type { SpecialtyApi } from './consultar-especialidades.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const withoutTitle = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  .replace(/^(?:dra|dr|doutora|doutor)\s*\.?\s*/, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const canonical = (v: string) => v.replace(/\bneusimar\b/g, 'neuzimar');
const tokens = (v: string) => canonical(withoutTitle(v)).split(' ').filter(x => x && !['de', 'da', 'do', 'dos', 'das', 'e'].includes(x));
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const curr = [i]; for (let j = 1; j <= b.length; j++) curr[j] = Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = curr; }
  return prev[b.length]!;
}
function compare(query: string, name: string): { score: number; confirmar?: boolean; motivo?: string } {
  const qo = withoutTitle(query), mo = withoutTitle(name), qa = canonical(qo), ma = canonical(mo), qt = tokens(query), mt = tokens(name);
  if (!qa || !ma) return { score: 0 };
  if (qo === mo) return { score: 100, confirmar: false, motivo: 'nome_exato' };
  if (mo.startsWith(qo + ' ') || mo.endsWith(' ' + qo)) return { score: 96, confirmar: false, motivo: 'nome_parcial_exato' };
  if (qt.length && qt.every(t => withoutTitle(name).split(' ').includes(t)) && qa === qo && mt.length >= qt.length) return { score: 90, confirmar: false, motivo: 'tokens_exatos' };
  if (qa === ma) return { score: 89, confirmar: true, motivo: 'grafia_alternativa' };
  if (mt.length >= qt.length && qt.every(t => mt.includes(t))) return { score: 86, confirmar: true, motivo: 'nome_parcial_com_variacao' };
  let exact = 0, prox = 0; const used = new Set<number>();
  for (const t of qt) {
    let pos = mt.findIndex((u, i) => !used.has(i) && u === t);
    if (pos >= 0) { used.add(pos); exact++; continue; }
    pos = mt.findIndex((u, i) => !used.has(i) && t.length >= 5 && u.length >= 5 && distance(t, u) <= (Math.min(t.length, u.length) >= 9 ? 2 : 1));
    if (pos >= 0) { used.add(pos); prox++; }
  }
  const doctorCoverage = (exact + prox) / Math.max(1, mt.length), queryCoverage = (exact + prox) / Math.max(1, qt.length);
  if (qt.length === 1 && exact === 1 && mt.length >= 1) return { score: 82, confirmar: false, motivo: 'primeiro_nome_ou_sobrenome_unico' };
  if (qt.length === 1 && prox === 1 && doctorCoverage >= 0.33) return { score: 65, confirmar: true, motivo: 'erro_curto_de_digitacao' };
  if (qt.length >= 2 && exact >= 2 && queryCoverage >= 0.5 && doctorCoverage >= 0.5) return { score: 75 + Math.round(5 * queryCoverage), confirmar: true, motivo: 'dois_nomes_concordantes' };
  if (qt.length >= 2 && exact >= 1 && prox >= 1 && queryCoverage >= 0.67 && doctorCoverage >= 0.5) return { score: 67 + Math.round(5 * queryCoverage), confirmar: true, motivo: 'grafia_proxima' };
  return { score: 0 };
}
type Doctor = { medico_id: number; nome: string; crm: unknown; especialidades: { especialidade_id: number; nome: string }[] };
/** Workflow 4jMwgqaGFHarVzH2; leitura sem selecionar médico ou especialidade. */
export async function consultarEspecialidadesMedico(input: string, api: SpecialtyApi): Promise<Record<string, unknown>> {
  const query = String(input ?? '').trim();
  if (!query) return { sucesso: false, status: 'medico_nao_informado', mensagem: 'Informe o nome do médico para consultar as especialidades.' };
  let response; try { response = await api.specialties(); } catch { response = { statusCode: 0, body: null }; }
  const body = obj(response.body), list = Array.isArray(response.body) ? response.body : Array.isArray(body?.results) ? body.results : null;
  if (response.statusCode < 200 || response.statusCode >= 300 || !list) return { sucesso: false, status: 'erro_especialidades', mensagem: 'Não foi possível consultar as especialidades oficiais.' };
  const specialties = list.map(obj).filter((x): x is Record<string, unknown> => !!x && Number(x.id) > 0 && !!String(x.nome ?? '').trim())
    .map(x => ({ id: Number(x.id), nome: String(x.nome).trim() }));
  if (!specialties.length) return { sucesso: false, status: 'sem_especialidades', mensagem: 'Nenhuma especialidade oficial foi encontrada.' };
  const results = await Promise.all(specialties.map(async e => { try { return await api.doctors(e.id); } catch { return { statusCode: 0, body: null }; } }));
  const doctors = new Map<number, Doctor>(); let failures = 0;
  for (let i = 0; i < results.length; i++) {
    const result = results[i]!, specialty = specialties[i]!;
    if (result.statusCode < 200 || result.statusCode >= 300) { failures++; continue; }
    const envelope = obj(result.body), people = Array.isArray(result.body) ? result.body : Array.isArray(envelope?.results) ? envelope.results : [];
    for (const value of people) {
      const person = obj(value); if (!person || Number(person.id) <= 0 || !String(person.nome ?? '').trim()) continue;
      const id = Number(person.id); if (!doctors.has(id)) doctors.set(id, { medico_id: id, nome: String(person.nome).trim(), crm: person.crm ?? null, especialidades: [] });
      const doctor = doctors.get(id)!; if (!doctor.especialidades.some(e => e.especialidade_id === specialty.id)) doctor.especialidades.push({ especialidade_id: specialty.id, nome: specialty.nome });
    }
  }
  const matches = [...doctors.values()].map(m => ({ ...m, ...compare(query, m.nome) })).filter(m => m.score >= 60).sort((a, b) => b.score - a.score || a.nome.localeCompare(b.nome, 'pt-BR'));
  if (!withoutTitle(query)) return { sucesso: false, status: 'medico_nao_informado', mensagem: 'Informe o nome do médico.' };
  if (!matches.length) return { sucesso: false, status: failures ? 'falha_parcial_consulta_medicos' : 'medico_nao_encontrado', medico_informado: query,
    mensagem: failures ? 'Não foi possível verificar todos os médicos agora.' : 'Não foi localizada correspondência segura entre os médicos consultados.' };
  const best = matches.filter(x => x.score === matches[0]!.score);
  if (best.length > 1) return { sucesso: false, status: 'medico_ambiguo', medico_informado: query, candidatos: best.map(m => ({ medico_id: m.medico_id, nome: m.nome, crm: m.crm })), mensagem: 'Há mais de um médico possível. Peça ao paciente para escolher.' };
  const doctor = best[0]!, medico = { medico_id: doctor.medico_id, nome: doctor.nome, crm: doctor.crm }, diagnostico = { tipo: doctor.motivo, especialidades_consultadas: specialties.length, falhas_api: failures };
  if (doctor.confirmar) return { sucesso: false, status: 'medico_sugestao_confirmacao', medico_informado: query, medico_sugerido: medico, mensagem: 'Encontrei uma correspondência provável; confirme o nome oficial com o paciente antes de avançar.', diagnostico };
  const options = doctor.especialidades.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map((e, i) => ({ opcao: i + 1, ...e }));
  return { sucesso: true, status: options.length === 1 ? 'medico_encontrado_uma_especialidade' : 'medico_encontrado_especialidades', medico, total_especialidades: options.length, especialidades: options, diagnostico };
}

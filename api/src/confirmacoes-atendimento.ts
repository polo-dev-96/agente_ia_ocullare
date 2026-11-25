import type { ConsultationState, ExamState } from './router.js';

const normalizar = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
export type Modalidade = 'particular' | 'convenio';

/** Aceita apenas declaração afirmativa; perguntas sobre preços e cobertura não são seleção. */
export function modalidadeDeclarada(message: string, state: ConsultationState, history: { role: 'user' | 'assistant'; text: string }[]): Modalidade | null {
  const text = normalizar(message).replace(/[.!]+$/, '').trim();
  if (text.includes('?') || /\b(quanto|valor|preco|custa|aceita|atende|cobertura|quais|qual)\b/.test(text)) return null;
  const last = history.at(-1);
  const questionShown = state.modalidade_perguntada_paciente === true || (last?.role === 'assistant' && /particular[\s\S]{0,100}convenio|convenio[\s\S]{0,100}particular/.test(normalizar(last.text)));
  if (/^[12]$/.test(text)) return questionShown && ['aguardando_modalidade', 'aguardando_modalidade_transferencia'].includes(String(state.etapa)) ? (text === '1' ? 'particular' : 'convenio') : null;
  if (/\b(nao|sem|menos)\s+(?:e\s+|sera\s+|pelo?\s+)?(?:particular|convenio)\b/.test(text)) return null;
  if (/^(?:(?:vai ser|sera|e|quero|prefiro|atendimento|consulta|pode ser|vou usar|vou fazer|pelo|por|no)\s+)*(?:particular|convenio)(?:\s+(?:mesmo|sim|por favor))?$/.test(text)) {
    return /\bparticular\b/.test(text) ? 'particular' : 'convenio';
  }
  return null;
}

export function modalidadeValidada(state: ConsultationState): boolean {
  return (state.modalidade === 'particular' || state.modalidade === 'convenio') && state.modalidade_confirmada_paciente === state.modalidade;
}

/** Confirma que uma variante OCT foi solicitada ou escolhida em lista exibida ao paciente. */
export function octConfirmado(selection: string, state: ExamState, message: string, history: { role: 'user' | 'assistant'; text: string }[]): boolean {
  const active = state.ultima_lista as { tipo?: unknown; opcoes?: unknown } | undefined;
  if (active?.tipo !== 'exames' || !Array.isArray(active.opcoes)) return true;
  const choices = selection.split(/[;,]+/).map(s => s.trim()).filter(Boolean);
  for (const token of choices) {
    const n = Number(token);
    const item = Number.isInteger(n) && n >= 1 ? active.opcoes[n - 1] : active.opcoes.find((x: any) => normalizar(String(x?.nome ?? '')) === normalizar(token));
    const name = normalizar(String(item?.nome ?? ''));
    if (!/\b(oct|tomografia de coerencia optica)\b/.test(name) || !/\b(monocular|binocular|bilateral)\b/.test(name)) continue;
    const last = history.at(-1);
    const askedOct = last?.role === 'assistant' && /\b(oct|tomografia de coerencia optica)\b/.test(normalizar(last.text)) && /\b(monocular|binocular|bilateral|olhos|olho)\b/.test(normalizar(last.text));
    const userTexts = [...history.filter(h => h.role === 'user').map(h => h.text), message].map(normalizar);
    const side = /\bmonocular\b/.test(name) ? 'mono' : 'bi';
    const explicit = userTexts.some((text, index) => (/\b(oct|tomografia de coerencia optica)\b/.test(text) || (index === userTexts.length - 1 && askedOct)) && !/\b(nao|sem)\s+(?:quero\s+)?(?:monocular|binocular|bilateral)\b/.test(text) && (side === 'mono'
      ? /\b(monocular|um olho|olho direito|olho esquerdo|apenas um olho|so um olho)\b/.test(text)
      : /\b(binocular|bilateral|ambos os olhos|dois olhos|os dois olhos)\b/.test(text)));
    const explicitChoice = Number.isInteger(n) && normalizar(message).replace(/[.!]/g, '').trim() === token && last?.role === 'assistant'
      && new RegExp(`(?:^|\\n)\\s*${n}[.)-]\\s*(?=[^\\n]*(?:oct|tomografia de coerencia optica))(?=[^\\n]*${side === 'mono' ? 'monocular' : '(?:bilateral|binocular)'})[^\\n]*`, 'i').test(normalizar(last.text));
    if (!explicit && !explicitChoice) return false;
  }
  return true;
}

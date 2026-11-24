import type { ConsultationState } from './router.js';

export type SlotChoice = { kind: 'chosen'; option: string } | { kind: 'ambiguous'; hour: string } | { kind: 'missing'; hour: string } | { kind: 'unrecognized' };

/** Converte a escolha explícita para a opção da última lista, sem inventar ID de slot. */
export function interpretarEscolhaHorario(state: ConsultationState, input: string): SlotChoice {
  const text = input.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (!text || text.length > 100 || /\?|\b(nao posso|nao consigo|nao quero|outro horario|dor|urgencia|perda de visao|sintoma)\b/.test(text)) return { kind: 'unrecognized' };
  const options = Array.isArray(state.slots) ? state.slots.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && !Array.isArray(s)) : [];
  const exactOption = text.match(/^(?:opcao\s*)?(\d{1,3})[.!]?$/);
  if (exactOption) {
    const option = Number(exactOption[1]);
    return options.some(s => Number(s.opcao) === option) ? { kind: 'chosen', option: String(option) } : { kind: 'unrecognized' };
  }
  const hours = [...text.matchAll(/\b([01]?\d|2[0-3])(?:\s*:\s*([0-5]\d)|\s*h\s*([0-5]\d)?)/g)];
  if (hours.length > 1) return { kind: 'unrecognized' };
  const date = text.match(/\b(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b/);
  const pendingHour = typeof state.hora_pendente_escolha === 'string' ? state.hora_pendente_escolha : '';
  const hour = hours.length ? `${hours[0]![1]!.padStart(2,'0')}:${(hours[0]![2] ?? hours[0]![3] ?? '00')}` : date ? pendingHour : '';
  if (!hour) return { kind: 'unrecognized' };
  const matches = options.filter(s => {
    if (String(s.hora ?? '').slice(0,5) !== hour) return false;
    if (!date) return true;
    const d = String(s.data ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return !!d && Number(d[3]) === Number(date[1]) && Number(d[2]) === Number(date[2]) && (!date[3] || (date[3].length === 2 ? d[1]!.endsWith(date[3]) : d[1] === date[3]));
  });
  if (matches.length === 1 && Number.isInteger(Number(matches[0]!.opcao)) && Number(matches[0]!.opcao) > 0) return { kind: 'chosen', option: String(matches[0]!.opcao) };
  return { kind: matches.length > 1 ? 'ambiguous' : 'missing', hour };
}

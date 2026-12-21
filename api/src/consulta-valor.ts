export const VALOR_CONSULTA_PARTICULAR = 450;
export const VALOR_CONSULTA_PARTICULAR_FORMATADO = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL'
}).format(VALOR_CONSULTA_PARTICULAR).replace(/\u00a0/g, ' ');

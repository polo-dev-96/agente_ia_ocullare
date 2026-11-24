import { OcullareClient } from './ocullare-client.js';
const name = process.env.OCULLARE_API_HEADER_NAME;
const rawValue = process.env.OCULLARE_API_HEADER_VALUE;
const prefix = process.env.OCULLARE_TEST_AUTH_PREFIX;
if (prefix && !['Bearer', 'Token'].includes(prefix)) throw new Error('Prefixo inválido');
const value = rawValue && prefix ? `${prefix} ${rawValue}` : rawValue;
if (!name || !value) throw new Error('Credencial da clínica não configurada');
try {
  const client = new OcullareClient(process.env.OCULLARE_API_BASE_URL || 'https://ocullare.ippolo.com.br/api/v1/', { name, value }, fetch);
  const response = await client.specialties();
  if (response.statusCode >= 200 && response.statusCode < 300 && Array.isArray(response.body)) {
    console.log(`API da clínica acessível: HTTP ${response.statusCode}, ${response.body.length} especialidades retornadas.`);
  } else { console.error(`Consulta da API da clínica não confirmada: HTTP ${response.statusCode}.`); process.exitCode = 1; }
} catch { console.error('Não foi possível conectar à API da clínica.'); process.exitCode = 1; }

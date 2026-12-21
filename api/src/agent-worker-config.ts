import { readDatabaseUrl, readEnabledChannels, type Channel } from './config.js';

export type WorkerMode = 'test' | 'production';

export function readAgentWorkerConfig(mode: WorkerMode, env: NodeJS.ProcessEnv) {
  const production = mode === 'production';
  if (env.NODE_ENV !== mode || (production ? env.AGENT_WORKER_ENABLED : env.TEST_AGENT_ENABLED) !== 'true') throw new Error(production ? 'Processador de produção não habilitado' : 'Processador de teste não habilitado');
  const databaseUrl = production ? readDatabaseUrl(env) : env.TEST_AGENT_DATABASE_URL;
  const key = env.OPENAI_API_KEY, header = env.OCULLARE_API_HEADER_NAME, credential = env.OCULLARE_API_HEADER_VALUE, pineconeKey = env.PINECONE_API_KEY;
  if (!databaseUrl || !key || !header || !credential || !pineconeKey) throw new Error('Configuração do agente incompleta');
  const parsed = new URL(databaseUrl);
  if (!['postgresql:', 'postgres:'].includes(parsed.protocol)) throw new Error('Banco do agente inválido');
  if (!production && !['127.0.0.1', 'localhost'].includes(parsed.hostname)) throw new Error('O banco do processador de teste deve ser local');
  if (production && parsed.pathname === '/ocullare_test') throw new Error('O processador de produção exige banco próprio');
  const interval = Number((production ? env.AGENT_POLL_MS : env.TEST_AGENT_POLL_MS) ?? 2000);
  const bufferWindowMs = Number((production ? env.AGENT_BUFFER_WINDOW_MS : env.TEST_AGENT_BUFFER_WINDOW_MS) ?? 20000);
  if (!Number.isInteger(interval) || interval < 250 || interval > 60000) throw new Error('Intervalo inválido');
  if (!Number.isInteger(bufferWindowMs) || bufferWindowMs < 0 || bufferWindowMs > 3600000) throw new Error('Janela de agrupamento inválida');
  const sendEnabled = production || env.TEST_SEND_ENABLED === 'true';
  const effectsEnabled = production || env.TEST_CONSULTATION_EFFECTS_ENABLED === 'true';
  const token = env.WTS_API_TOKEN ?? '';
  const botKeys: Record<Channel, string> = { fixo: env.FIXO_BOT_KEY ?? '', movel: env.MOVEL_BOT_KEY ?? '' };
  const senders: Record<Channel, string> = { fixo: env.FIXO_WHATSAPP_NUMBER ?? '', movel: env.MOVEL_WHATSAPP_NUMBER ?? '' };
  const configured = (channel: Channel) => [botKeys[channel], senders[channel]].every(value => !!value && value === value.trim() && !/[\r\n]/.test(value));
  const requestedChannels = readEnabledChannels(env);
  const enabledChannels = !production && sendEnabled ? requestedChannels.filter(configured) : requestedChannels;
  if ((sendEnabled || effectsEnabled) && !token) throw new Error('Envio e efeitos exigem token WTS');
  if (sendEnabled && (!enabledChannels.length || enabledChannels.some(channel => !configured(channel)))) throw new Error('Configure botkey e número de cada canal habilitado');
  const imageHosts = (env.IMAGE_MEDIA_ALLOWED_HOSTS ?? '').split(',').map(host => host.trim()).filter(Boolean);
  if (production && !imageHosts.length) throw new Error('Configure os domínios de mídia do WTS');
  const watermark = production ? '0' : env.TEST_AGENT_AFTER_EVENT_ID;
  if (watermark !== undefined && !/^\d+$/.test(watermark)) throw new Error('Marcador inicial inválido');
  return {
    production, databaseUrl, key, header, credential, pineconeKey, interval, bufferWindowMs, sendEnabled, effectsEnabled, token, botKeys, senders, enabledChannels, imageHosts, watermark,
    model: env.OPENAI_MODEL || 'gpt-6-luna', transcriptionModel: env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe',
    clinicUrl: env.OCULLARE_API_BASE_URL || 'https://ocullare.ippolo.com.br/api/v1/',
    pineconeIndex: env.PINECONE_INDEX_NAME || 'baseocullare',
    supervisorEnabled: production ? env.SUPERVISOR_ENABLED !== 'false' : env.SUPERVISOR_ENABLED === 'true'
  };
}

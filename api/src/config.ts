export type Channel = 'fixo' | 'movel';
export interface Config {
  port: number;
  databaseUrl: string;
  captureWebhooks: boolean;
  testUnauthenticatedWebhooks?: boolean;
  testWebhookPathSecret?: string;
  webhookPathSecrets?: Partial<Record<Channel, string>>;
  processingExpected?: boolean;
  enabledChannels: Channel[];
  wtsApiToken: string;
  webhookTokens: Record<Channel, string>;
  channels: Record<Channel, { botKey: string; whatsappNumber: string }>;
}

/** No Compose, monta a URL interna sem exigir que a senha seja escapada manualmente. */
export function readDatabaseUrl(env: NodeJS.ProcessEnv): string {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  const host = env.POSTGRES_HOST;
  const password = env.POSTGRES_PASSWORD;
  const user = env.POSTGRES_USER || 'ocullare';
  const database = env.POSTGRES_DB || 'ocullare_ia';
  const port = Number(env.POSTGRES_PORT ?? 5432);
  if (!host || !/^[a-z0-9.-]+$/i.test(host) || !password || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DATABASE_URL ou configuração interna do PostgreSQL é obrigatória');
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}`;
}

export function readEnabledChannels(env: NodeJS.ProcessEnv): Channel[] {
  const enabled = (env.ENABLED_CHANNELS ?? 'fixo,movel').split(',').map(value => value.trim()).filter(Boolean);
  if (!enabled.length || enabled.some(value => value !== 'fixo' && value !== 'movel') || new Set(enabled).size !== enabled.length) throw new Error('ENABLED_CHANNELS inválido');
  return enabled as Channel[];
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT inválida');
  const databaseUrl = readDatabaseUrl(env);
  const fixo = env.WEBHOOK_FIXO_TOKEN;
  const movel = env.WEBHOOK_MOVEL_TOKEN;
  const enabledChannels = readEnabledChannels(env);
  const testUnauthenticatedWebhooks = env.WEBHOOK_TEST_ALLOW_UNAUTHENTICATED === 'true';
  const testWebhookPathSecret = env.WEBHOOK_TEST_PATH_SECRET || undefined;
  const webhookPathSecrets = { fixo: env.WEBHOOK_FIXO_PATH_SECRET || undefined, movel: env.WEBHOOK_MOVEL_PATH_SECRET || undefined };
  if (testUnauthenticatedWebhooks && env.NODE_ENV !== 'test') throw new Error('Webhook sem autenticação permitido somente em NODE_ENV=test');
  if (testWebhookPathSecret && (env.NODE_ENV !== 'test' || !/^[A-Za-z0-9_-]{32,128}$/.test(testWebhookPathSecret) || testUnauthenticatedWebhooks)) throw new Error('Segredo de rota de teste inválido');
  if (Object.values(webhookPathSecrets).some(secret => secret && (env.NODE_ENV !== 'production' || !/^[A-Za-z0-9_-]{32,128}$/.test(secret) || secret === env.WTS_API_TOKEN))) throw new Error('Segredo de rota de produção inválido');
  const webhookTokens = { fixo: fixo ?? '', movel: movel ?? '' };
  if (enabledChannels.some(channel => {
    const token = webhookTokens[channel];
    return token ? token.length < 32 || token !== token.trim() || /[\r\n]/.test(token) : !webhookPathSecrets[channel];
  })) throw new Error('Configure token de pelo menos 32 caracteres ou segredo de rota para os canais habilitados');
  return {
    port, databaseUrl, captureWebhooks: env.CAPTURE_WEBHOOKS === 'true', testUnauthenticatedWebhooks, testWebhookPathSecret, webhookPathSecrets: { ...(webhookPathSecrets.fixo ? { fixo: webhookPathSecrets.fixo } : {}), ...(webhookPathSecrets.movel ? { movel: webhookPathSecrets.movel } : {}) }, enabledChannels, wtsApiToken: env.WTS_API_TOKEN ?? '',
    processingExpected: env.NODE_ENV === 'production' && env.AGENT_WORKER_ENABLED === 'true',
    webhookTokens,
    channels: {
      fixo: { botKey: env.FIXO_BOT_KEY ?? '', whatsappNumber: env.FIXO_WHATSAPP_NUMBER ?? '' },
      movel: { botKey: env.MOVEL_BOT_KEY ?? '', whatsappNumber: env.MOVEL_WHATSAPP_NUMBER ?? '' }
    }
  };
}

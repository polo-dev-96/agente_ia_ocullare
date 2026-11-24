export type Channel = 'fixo' | 'movel';
export interface Config {
  port: number;
  databaseUrl: string;
  captureWebhooks: boolean;
  testUnauthenticatedWebhooks?: boolean;
  testWebhookPathSecret?: string;
  enabledChannels: Channel[];
  wtsApiToken: string;
  webhookTokens: Record<Channel, string>;
  channels: Record<Channel, { botKey: string; whatsappNumber: string }>;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT inválida');
  const databaseUrl = env.DATABASE_URL;
  const fixo = env.WEBHOOK_FIXO_TOKEN;
  const movel = env.WEBHOOK_MOVEL_TOKEN;
  const enabled = (env.ENABLED_CHANNELS ?? 'fixo,movel').split(',').map(value => value.trim()).filter(Boolean);
  if (!enabled.length || enabled.some(value => value !== 'fixo' && value !== 'movel') || new Set(enabled).size !== enabled.length) throw new Error('ENABLED_CHANNELS inválido');
  const enabledChannels = enabled as Channel[];
  const testUnauthenticatedWebhooks = env.WEBHOOK_TEST_ALLOW_UNAUTHENTICATED === 'true';
  const testWebhookPathSecret = env.WEBHOOK_TEST_PATH_SECRET || undefined;
  if (testUnauthenticatedWebhooks && env.NODE_ENV !== 'test') throw new Error('Webhook sem autenticação permitido somente em NODE_ENV=test');
  if (testWebhookPathSecret && (env.NODE_ENV !== 'test' || !/^[A-Za-z0-9_-]{32,128}$/.test(testWebhookPathSecret) || testUnauthenticatedWebhooks)) throw new Error('Segredo de rota de teste inválido');
  if (!databaseUrl) throw new Error('DATABASE_URL é obrigatória');
  if ((enabledChannels.includes('fixo') && (!fixo || fixo.length < 32)) || (enabledChannels.includes('movel') && (!movel || movel.length < 32))) throw new Error('Tokens dos canais habilitados devem ter ao menos 32 caracteres');
  return {
    port, databaseUrl, captureWebhooks: env.CAPTURE_WEBHOOKS === 'true', testUnauthenticatedWebhooks, testWebhookPathSecret, enabledChannels, wtsApiToken: env.WTS_API_TOKEN ?? '',
    webhookTokens: { fixo: fixo ?? '', movel: movel ?? '' },
    channels: {
      fixo: { botKey: env.FIXO_BOT_KEY ?? '', whatsappNumber: env.FIXO_WHATSAPP_NUMBER ?? '' },
      movel: { botKey: env.MOVEL_BOT_KEY ?? '', whatsappNumber: env.MOVEL_WHATSAPP_NUMBER ?? '' }
    }
  };
}

import { createApp } from './app.js';
import { readConfig } from './config.js';
import { PostgresEventStore } from './postgres.js';

const config = readConfig(process.env);
const store = new PostgresEventStore(config.databaseUrl);
const app = await createApp(config, store);
try {
  await app.listen({ host: '0.0.0.0', port: config.port });
  console.log(`API iniciada na porta ${config.port}`);
} catch {
  console.error('Falha ao iniciar API');
  await app.close();
  process.exitCode = 1;
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void app.close(); });
}

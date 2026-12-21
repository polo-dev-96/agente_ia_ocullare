import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readDatabaseUrl } from './config.js';

const pool = new pg.Pool({ connectionString: readDatabaseUrl(process.env), connectionTimeoutMillis: 5000 });
try {
  for (const filename of ['001_incoming_events.sql', '002_shadow_processing.sql', '003_shadow_message_markers.sql', '004_outgoing_messages.sql',
    '005_test_agent.sql', '006_test_delivery.sql', '007_clinic_effects.sql', '008_test_chatbot_continuations.sql', '009_test_chatbot_diagnostics.sql', '010_agent_worker_heartbeat.sql']) {
    const sql = await readFile(fileURLToPath(new URL(`../migrations/${filename}`, import.meta.url)), 'utf8');
    await pool.query(sql);
  }
  console.log('Migração aplicada');
} finally { await pool.end(); }

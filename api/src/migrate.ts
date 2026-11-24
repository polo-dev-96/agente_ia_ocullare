import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL é obrigatória');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
try {
  for (const filename of ['001_incoming_events.sql', '002_shadow_processing.sql', '003_shadow_message_markers.sql', '004_outgoing_messages.sql']) {
    const sql = await readFile(fileURLToPath(new URL(`../migrations/${filename}`, import.meta.url)), 'utf8');
    await pool.query(sql);
  }
  console.log('Migração aplicada');
} finally { await pool.end(); }

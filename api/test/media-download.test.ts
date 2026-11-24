import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadMedia, validateMediaTarget } from '../src/media-download.js';

test('valida HTTPS, host autorizado e DNS público fixado', async () => {
  const resolved = await validateMediaTarget('https://media.example.com/arquivo', ['media.example.com'], async () => ['8.8.8.8']);
  assert.equal(resolved.address, '8.8.8.8');
  await assert.rejects(validateMediaTarget('http://media.example.com/a', ['media.example.com'], async () => ['8.8.8.8']));
  await assert.rejects(validateMediaTarget('https://evil.example.com/a', ['media.example.com'], async () => ['8.8.8.8']));
  await assert.rejects(validateMediaTarget('https://media.example.com:8443/a', ['media.example.com'], async () => ['8.8.8.8']));
  await assert.rejects(validateMediaTarget('https://media.example.com/a', ['media.example.com'], async () => ['8.8.8.8', '127.0.0.1']));
});
test('download recusa DNS interno e limita o tempo de resolução', async () => {
  await assert.rejects(downloadMedia('https://media.example.com/x', 'application/pdf', ['media.example.com'],
    { maxBytes: 1000, timeoutMs: 100, resolver: async () => ['127.0.0.1'] }));
  await assert.rejects(downloadMedia('https://media.example.com/x', 'application/pdf', ['media.example.com'],
    { maxBytes: 1000, timeoutMs: 20, resolver: () => new Promise(() => {}) }), /media_timeout/);
});
test('rejeita redes internas, metadados e IPs literais', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', '192.0.2.1']) {
    await assert.rejects(validateMediaTarget('https://media.example.com/x', ['media.example.com'], async () => [address]));
  }
  await assert.rejects(validateMediaTarget('https://127.0.0.1/x', ['127.0.0.1'], async () => ['8.8.8.8']));
  await assert.rejects(validateMediaTarget('https://user:pass@media.example.com/x', ['media.example.com'], async () => ['8.8.8.8']));
});

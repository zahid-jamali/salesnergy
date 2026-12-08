import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const envFile = new URL('../../../.env', import.meta.url);
if (existsSync(envFile)) {
  const local = parseEnv(readFileSync(envFile, 'utf8'));
  for (const key of [
    'SALESNERGY_MARKETING_URL',
    'SALESNERGY_API_URL',
    'SALESNERGY_COMPANY_URL',
    'SALESNERGY_SUPPORT_EMAIL',
  ]) {
    if (process.env[key] === undefined && local[key] !== undefined) process.env[key] = local[key];
  }
}

await import('next/dist/bin/next');

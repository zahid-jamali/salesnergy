// Copies .agents/skills (source of truth) into .claude/skills for Claude Code.
// Run: pnpm agents:sync   (or: node scripts/sync-agent-files.mjs)
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const from = resolve(root, '.agents/skills');
const to = resolve(root, '.claude/skills');

if (!existsSync(from)) {
  console.error('Missing .agents/skills');
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
cpSync(from, to, { recursive: true });
console.log('Synced .agents/skills -> .claude/skills');

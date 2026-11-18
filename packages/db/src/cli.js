// `node src/cli.js setup|migrate|seed`. Used by `pnpm db:setup`, `pnpm db:migrate`, `pnpm db:seed`.
import { createDb } from './index.js';
import { setupDatabase } from './setup.js';

const command = process.argv[2];
const COMMANDS = ['setup', 'migrate', 'seed'];
if (!COMMANDS.includes(command)) {
  console.error(`Usage: node src/cli.js ${COMMANDS.join('|')}`);
  process.exit(1);
}

/** @param {string} name */
function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is missing. Add it to the root .env file (see .env.example).`);
    process.exit(1);
  }
  return value;
}

if (command === 'setup') {
  try {
    const result = await setupDatabase({
      adminUrl: requireEnv('DATABASE_ADMIN_URL'),
      ownerUrl: requireEnv('DATABASE_MIGRATION_URL'),
      appUrl: requireEnv('DATABASE_URL'),
      platformUrl: requireEnv('DATABASE_PLATFORM_URL'),
      // Strong passwords are required in production; development only warns.
      strict: process.env.NODE_ENV === 'production',
    });
    console.log(
      `Database "${result.database}" ready (owner "${result.owner}", app "${result.app}", platform "${result.platform}")`,
    );
  } catch (err) {
    console.error(`setup failed: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  }
} else {
  // Migrations and seeds run as the owner role, never the app role.
  const db = createDb(requireEnv('DATABASE_MIGRATION_URL'));
  try {
    if (command === 'migrate') {
      const [batch, files] = await db.migrate.latest();
      console.log(
        files.length ? `Batch ${batch}: ran ${files.length} migration(s)` : 'Already up to date',
      );
    } else {
      const [files] = await db.seed.run();
      console.log(`Ran ${files.length} seed file(s)`);
    }
  } catch (err) {
    console.error(`${command} failed: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

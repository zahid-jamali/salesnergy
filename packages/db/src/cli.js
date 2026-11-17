// Runs migrations or seeds: `node src/cli.js migrate|seed`. Used by `pnpm db:migrate` and `pnpm db:seed`.
import { createDb } from './index.js';

const command = process.argv[2];
if (command !== 'migrate' && command !== 'seed') {
  console.error('Usage: node src/cli.js migrate|seed');
  process.exit(1);
}

const db = createDb(process.env);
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

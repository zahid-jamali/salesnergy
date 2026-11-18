// Creates a Salesnergy super user, including two-step sign-in, on the server: `pnpm platform:create-superuser`.
// 2FA is enrolled here, never over the network, so a leaked password alone can never be used to put an
// attacker's phone on the most powerful account. Uses the owner database role (DATABASE_MIGRATION_URL):
// the API's app role cannot create platform users or change their 2FA.
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createDb } from '@salesnergy/db';
import { hashPassword, passwordProblem } from '../modules/auth/password.js';
import { createSecretBox } from '../modules/auth/secret-box.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../modules/auth/totp.js';
import { twoFactorKey } from '../modules/auth/two-factor-key.js';
import { newRecoveryCode, recoveryHash } from '../modules/platform-auth/recovery-codes.js';

/**
 * @param {import('knex').Knex} ownerDb
 * @param {{ fullName: string, email: string, password: string, totpSecret: string, totpCode: string }} input
 *   totpSecret: generated with generateTotpSecret() and added to the user's authenticator app;
 *   totpCode: the 6-digit code the app shows, proving it was added correctly.
 * @param {{ secretKey: Buffer, nowMs?: number }} options secretKey encrypts the 2FA secret (twoFactorKey(config))
 * @returns {Promise<{ id: string, recoveryCodes: string[] }>}
 */
export async function createSuperUser(ownerDb, input, { secretKey, nowMs = Date.now() }) {
  const email = String(input.email ?? '')
    .trim()
    .toLowerCase();
  const fullName = String(input.fullName ?? '').trim();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.');
  if (!fullName) throw new Error('Enter a full name.');
  const problem = passwordProblem(input.password, { email, fullName });
  if (problem) throw new Error(problem);
  const step = verifyTotp(input.totpSecret, String(input.totpCode ?? '').trim(), { nowMs });
  if (step === null) throw new Error('The code from the authenticator app is not correct.');

  return ownerDb.transaction(async (trx) => {
    if (await trx('platform_users').where({ email }).first('id')) {
      throw new Error('A platform user with this email already exists.');
    }
    const [row] = await trx('platform_users')
      .insert({
        email,
        full_name: fullName,
        password_hash: await hashPassword(input.password),
        role: 'super_user',
        two_factor_secret_enc: createSecretBox(secretKey).seal(input.totpSecret),
        two_factor_enabled_at: trx.fn.now(),
        two_factor_last_step: step,
      })
      .returning('id');
    const recoveryCodes = Array.from({ length: 10 }, newRecoveryCode);
    await trx('platform_recovery_codes').insert(
      recoveryCodes.map((c) => ({ user_id: row.id, code_hash: recoveryHash(c) })),
    );
    await trx('platform_audit_log').insert({
      action: 'platform.superuser_created',
      entity_type: 'platform_user',
      entity_id: row.id,
      new_values: { email, source: 'server command', twoFactor: true },
    });
    return { id: row.id, recoveryCodes };
  });
}

/** Asks a question; when `hidden`, typed characters are not shown. @param {string} question @param {boolean} [hidden] */
function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      /** @type {any} */ (rl)._writeToOutput = (s) => {
        if (s.includes(question)) process.stdout.write(question);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main() {
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url || !process.env.JWT_ACCESS_SECRET) {
    console.error('DATABASE_MIGRATION_URL and JWT_ACCESS_SECRET must be in the root .env file.');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production' && !process.env.TWO_FACTOR_ENCRYPTION_KEY) {
    console.error('TWO_FACTOR_ENCRYPTION_KEY must be set in production.');
    process.exit(1);
  }
  const fullName = await ask('Full name: ');
  const email = await ask('Email: ');
  const password = await ask('Password (not shown): ', true);
  const again = await ask('Type the password again: ', true);
  if (password !== again) {
    console.error('The two passwords do not match.');
    process.exit(1);
  }
  const secret = generateTotpSecret();
  console.log(
    '\nAdd Salesnergy Admin to your authenticator app (Google or Microsoft Authenticator):',
  );
  console.log(`  Key to type in: ${secret.match(/.{1,4}/g)?.join(' ')}`);
  console.log(
    `  Or open this link on the phone: ${otpauthUrl({ secret, accountName: email.trim().toLowerCase(), issuer: 'Salesnergy Admin' })}\n`,
  );
  const code = await ask('6-digit code shown in the app: ');

  const db = createDb(url);
  try {
    const { recoveryCodes } = await createSuperUser(
      db,
      { fullName, email, password, totpSecret: secret, totpCode: code },
      {
        secretKey: twoFactorKey({
          TWO_FACTOR_ENCRYPTION_KEY: process.env.TWO_FACTOR_ENCRYPTION_KEY,
          JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET,
        }),
      },
    );
    console.log(`\nSuper user ${email.trim().toLowerCase()} created with two-step sign-in.`);
    console.log(
      'Recovery codes (each works once; store them somewhere safe, they are not shown again):',
    );
    for (const c of recoveryCodes) console.log(`  ${c}`);
  } catch (err) {
    console.error(`Could not create the super user: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

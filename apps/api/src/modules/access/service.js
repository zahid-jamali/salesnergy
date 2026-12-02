// @ts-check
// Permissions, data scopes, roles, levels, departments and reporting lines for one company.
// Rules (docs/product/roles-and-hierarchy.md):
// - Union of roles, explicit deny wins. The owner role always has everything and cannot be changed.
// - Nobody can give out more access than they have themselves (no privilege escalation).
// - Only an owner can give or take the owner role, and the company always keeps one active owner.
// - Never check role names in logic; only permissions and scopes.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import {
  DEFAULT_DEPARTMENTS,
  DEFAULT_LEVELS,
  PERMISSIONS,
  ROLE_TEMPLATES,
  can,
  isPermissionKey,
  resolvePermissions,
  scopeCovers,
} from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword, passwordProblem } from '../auth/password.js';
import { LIMITS, createRateLimiter, rateKey } from '../auth/rate-limit.js';
import { newOpaqueToken, parseOpaqueToken, sameHash } from '../auth/tokens.js';
import { createEntitlementsService } from '../billing/service.js';
import * as repo from './repository.js';

/** @typedef {import('@salesnergy/permissions').Scope} Scope */
/** @typedef {{ userId: string, tenantId: string, sessionId?: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {{ permissions: Record<string, Scope[] | null>, isOwner: boolean, roles: { id: string, name: string }[] }} Access */
/** @typedef {{ key: string, effect: 'allow' | 'deny', scope: Scope | null }} Grant */

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Invitation emails go to addresses the company types in, so they are limited like other emails.
const INVITE_LIMITS = Object.freeze({
  perInviter: { max: 30, window: 60 * 60, block: 60 * 60 },
  resendPerPerson: { max: 3, window: 60 * 60, block: 60 * 60 },
});

const notFound = (what) => new AppError('NOT_FOUND', 404, `This ${what} was not found.`);
const forbidden = (message = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', 403, message);
const conflict = (message) => new AppError('CONFLICT', 409, message);

/** Turns database rule violations into plain answers. @param {unknown} err @param {Record<string, string>} messages */
function mapDbError(err, messages) {
  const e = /** @type {{ code?: string, constraint?: string, message?: string }} */ (err);
  if (e?.code === '23505') {
    if (e.constraint === 'users_tenant_email_key') {
      throw conflict('A user with this email already exists in your company.');
    }
    if (e.constraint === 'users_tenant_phone_key') {
      throw conflict('A user with this phone number already exists in your company.');
    }
    throw conflict(messages.duplicate ?? 'This name is already used.');
  }
  if (e?.code === '23503') throw conflict(messages.inUse ?? 'This is still in use.');
  if (e?.code === '23514' && /loop/.test(e.message ?? '')) {
    throw conflict('This would make someone report to a person below them.');
  }
  throw err;
}

/**
 * Checks grants for problems and, for non-owners, that the actor already has everything they give out.
 * @param {Grant[]} grants @param {Access} actor
 * @param {{ fromSeveralRoles?: boolean }} [options] grants collected from several roles may repeat a key
 */
function checkGrants(grants, actor, { fromSeveralRoles = false } = {}) {
  const seen = new Set();
  for (const g of grants) {
    if (!isPermissionKey(g.key))
      throw new AppError('VALIDATION_FAILED', 400, `Unknown permission: ${g.key}`);
    if (seen.has(g.key) && !fromSeveralRoles) {
      throw new AppError('VALIDATION_FAILED', 400, `Permission listed twice: ${g.key}`);
    }
    seen.add(g.key);
    const scoped = PERMISSIONS[g.key].scoped;
    if (g.effect === 'allow' && scoped !== (g.scope !== null)) {
      throw new AppError(
        'VALIDATION_FAILED',
        400,
        scoped
          ? `Choose whose records "${PERMISSIONS[g.key].label}" covers.`
          : `"${PERMISSIONS[g.key].label}" has no scope.`,
      );
    }
    if (actor.isOwner || g.effect === 'deny') continue;
    if (!can(actor.permissions, g.key) || !scopeCovers(actor.permissions[g.key], g.scope)) {
      throw forbidden(
        `You cannot give "${PERMISSIONS[g.key].label}" because you do not have it yourself.`,
      );
    }
  }
}

/** @param {Grant[]} grants */
const normaliseGrants = (grants) =>
  grants.map((g) => ({
    key: g.key,
    effect: g.effect,
    // A deny covers every scope. A scope on an unscoped permission is an error, reported by checkGrants.
    scope: g.effect === 'deny' ? null : g.scope,
  }));

/**
 * Lifting a deny can open up access from other roles that the actor does not have. A non-owner may only
 * lift a deny on a permission they hold company-wide themselves.
 * @param {string[]} keys denies being removed @param {Access} actor
 */
function checkDenyRemoval(keys, actor) {
  if (actor.isOwner) return;
  for (const key of keys) {
    const wide = PERMISSIONS[key]?.scoped ? 'all' : null;
    if (!can(actor.permissions, key) || !scopeCovers(actor.permissions[key], wide)) {
      throw forbidden(
        `You cannot lift the block on "${PERMISSIONS[key]?.label ?? key}" because you do not have it company-wide.`,
      );
    }
  }
}

/**
 * Changing reporting lines or departments changes whose records team and department scopes cover. Only
 * people whose every scoped permission already covers the whole company may do it, so they cannot widen
 * their own reach this way.
 * @param {Access} actor
 */
function hasCompanyWideAccess(actor) {
  return (
    actor.isOwner || Object.values(actor.permissions).every((v) => v === null || v.includes('all'))
  );
}

/** @param {{ key: string, effect: string }[]} grants */
const denyKeys = (grants) => grants.filter((g) => g.effect === 'deny').map((g) => g.key);

/**
 * @param {{
 *   db: import('knex').Knex,
 *   entitlementsService?: import('../billing/service.js').EntitlementsService,
 *   mailer?: import('../../lib/mailer.js').Mailer,
 *   webAppUrl?: string,
 * }} deps
 */
export function createAccessService({
  db,
  entitlementsService,
  mailer = {
    send: async () => {
      throw new Error('no mailer configured');
    },
  },
  webAppUrl = 'http://localhost:5173',
}) {
  const billing = entitlementsService ?? createEntitlementsService({ db });
  const limiter = createRateLimiter(db);
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
   */
  const inTenant = (auth, fn) =>
    runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () => withTenant(db, fn));

  /** @param {import('knex').Knex.Transaction} trx @param {string} userId @returns {Promise<Access>} */
  async function loadAccess(trx, userId) {
    const { roles, grants } = await repo.grantsForUser(trx, userId);
    const isOwner = roles.some((r) => r.is_owner);
    return {
      permissions: resolvePermissions(grants, { isOwner }),
      isOwner,
      roles: roles.map((r) => ({ id: r.id, name: r.name })),
    };
  }

  /**
   * Ids of users whose records the scopes cover. null means the whole company (only for an explicit 'all').
   * Fails closed: missing scopes (for example a route without requirePermission) is a programming error.
   * @param {import('knex').Knex.Transaction} trx @param {AuthContext} auth @param {Scope[]} scopes
   */
  async function visibleUserIds(trx, auth, scopes) {
    if (!Array.isArray(scopes) || scopes.length === 0) {
      throw new Error('visibleUserIds needs the scopes from requirePermission');
    }
    if (scopes.includes('all')) return null;
    const ids = new Set([auth.userId]);
    if (scopes.includes('team')) {
      for (const id of await repo.descendantIds(trx, auth.userId)) ids.add(id);
    } else if (scopes.includes('direct')) {
      for (const id of await repo.directReportIds(trx, auth.userId)) ids.add(id);
    }
    if (scopes.includes('department')) {
      const me = await repo.getUser(trx, auth.userId);
      if (me?.department_id) {
        for (const id of await repo.departmentMemberIds(trx, me.department_id)) ids.add(id);
      }
    }
    return [...ids];
  }

  /** @param {any} u */
  const publicUser = (u) => ({
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone,
    status: u.status,
    levelId: u.level_id,
    departmentId: u.department_id,
    reportsToId: u.reports_to,
    roleIds: u.role_ids,
  });

  /** @param {any} r */
  const publicRole = (r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    isOwner: r.is_owner,
    grants: r.grants,
    userCount: r.user_count,
    version: r.version,
  });

  // ---- Team helpers (goal 12) ------------------------------------------------------------------------

  /** Active people and open invitations take a seat. @param {import('knex').Knex.Transaction} trx */
  const countSeats = async (trx) =>
    Number(
      (
        await trx('users')
          .whereIn('status', ['active', 'invited'])
          .whereNull('deleted_at')
          .count({ n: '*' })
          .first()
      )?.n ?? 0,
    );

  /**
   * The package's seat limit. Read BEFORE opening the company transaction: the billing service uses its
   * own connection, and waiting for a second connection while holding the lock could drain the pool.
   * @param {AuthContext} auth @returns {Promise<{ max: number, suspended: boolean }>}
   */
  async function seatLimit(auth) {
    const ent = await billing.getTenantEntitlements(auth.tenantId, auth.userId);
    return {
      max: Number(ent.limits.maxUsers || 2),
      suspended: Boolean(ent.subscription?.isSuspended),
    };
  }

  /** @param {string} key @param {{ max: number, window: number, block: number }} rule */
  async function limitEmails(key, rule) {
    const wait = await limiter.hit(key, rule);
    if (wait > 0) {
      throw new AppError(
        'TOO_MANY_ATTEMPTS',
        429,
        'Too many invitation emails. Please try again later.',
        { retryAfterSeconds: wait },
      );
    }
  }

  /** A suspended company can look, and remove people, but not add or change them. @param {{ suspended: boolean }} limit */
  function notSuspended(limit) {
    if (limit.suspended) {
      throw new AppError(
        'SUBSCRIPTION_SUSPENDED',
        403,
        'Your company account is suspended. Please renew to add or change people.',
      );
    }
  }

  /** Call after lockAccess, inside the transaction that adds the seat. @param {import('knex').Knex.Transaction} trx @param {{ max: number, suspended: boolean }} limit */
  async function checkSeat(trx, limit) {
    notSuspended(limit);
    const { max } = limit;
    const used = await countSeats(trx);
    if (used >= max) {
      throw new AppError(
        'USER_LIMIT_REACHED',
        403,
        `Your package allows ${max} users. Upgrade your package or deactivate a user to add more people.`,
        { maxUsers: max, usedSeats: used },
      );
    }
  }

  /** The roles must exist and, for non-owners, not cover more than the actor has. @param {import('knex').Knex.Transaction} trx @param {Access} actor @param {string[]} roleIds */
  async function checkRolesGivable(trx, actor, roleIds) {
    if (!roleIds.length) return;
    const roles = await repo.rolesByIds(trx, roleIds);
    if (roles.length !== roleIds.length) throw notFound('role');
    if (actor.isOwner) return;
    if (!can(actor.permissions, 'company.role.manage')) {
      throw forbidden('You cannot give roles. Ask someone who manages roles.');
    }
    if (roles.some((r) => r.is_owner)) throw forbidden('Only an owner can give the Owner role.');
    checkGrants(
      /** @type {Grant[]} */ (await repo.grantsForRoles(trx, roleIds)).filter(
        (g) => g.effect === 'allow',
      ),
      actor,
      { fromSeveralRoles: true },
    );
  }

  /** @param {import('knex').Knex.Transaction} trx @param {{ level_id: string | null, department_id: string | null, reports_to: string | null }} p */
  async function checkPosition(trx, p) {
    const level = p.level_id ? await repo.getLevel(trx, p.level_id) : null;
    if (p.level_id && !level) throw notFound('level');
    if (p.department_id && !(await repo.getDepartment(trx, p.department_id)))
      throw notFound('department');
    if (p.reports_to && !(await repo.getUser(trx, p.reports_to))) throw notFound('manager');
    if (level?.rank === 1 && p.reports_to)
      throw conflict('People on the top level do not report to anyone.');
  }

  /**
   * Someone the actor may manage: inside their company.user.manage scope, not an owner (unless the actor
   * is one), and with no more access than the actor. 404 outside the scope so ids cannot be probed.
   * @param {import('knex').Knex.Transaction} trx @param {AuthContext} auth @param {string} userId
   */
  async function manageableTarget(trx, auth, userId) {
    const target = await repo.getUser(trx, userId);
    if (!target) throw notFound('person');
    const actor = await loadAccess(trx, auth.userId);
    if (actor.isOwner) return target;
    const scope = actor.permissions['company.user.manage'];
    const ids = scope ? await visibleUserIds(trx, auth, scope) : [];
    if (ids && !ids.includes(userId)) throw notFound('person');
    const targetRoleIds = await repo.roleIdsOfUser(trx, userId);
    if ((await repo.rolesByIds(trx, targetRoleIds)).some((r) => r.is_owner)) {
      throw forbidden('Only an owner can change an owner.');
    }
    checkGrants(
      /** @type {Grant[]} */ (await repo.grantsForRoles(trx, targetRoleIds)).filter(
        (g) => g.effect === 'allow',
      ),
      actor,
      { fromSeveralRoles: true },
    );
    return target;
  }

  /**
   * Replaces any open invitation of the person with a new 7-day link and queues the email.
   * @param {import('knex').Knex.Transaction} trx @param {AuthContext} auth @param {string} userId
   * @param {{ to: string, subject: string, text: string }[]} outbox sent after the transaction commits
   */
  async function sendInvitation(trx, auth, userId, outbox) {
    const user = await trx('users').where({ id: userId }).first('full_name', 'email');
    if (!user?.email)
      throw new AppError(
        'VALIDATION_FAILED',
        400,
        'An email address is needed to send an invitation.',
      );
    await trx('user_invitations')
      .where({ user_id: userId })
      .whereNull('used_at')
      .whereNull('revoked_at')
      .update({ revoked_at: trx.fn.now() });
    const id = randomUUID();
    const { token, hash } = newOpaqueToken(auth.tenantId, id);
    await trx('user_invitations').insert({
      id,
      tenant_id: auth.tenantId,
      user_id: userId,
      token_hash: hash,
      created_by: auth.userId,
      expires_at: new Date(Date.now() + INVITE_TTL_MS),
    });
    const company = await trx('tenants').first('name', 'code');
    const inviter = await trx('users').where({ id: auth.userId }).first('full_name');
    // Token in the URL fragment: it never reaches server logs or Referer headers.
    const link = `${webAppUrl.replace(/\/$/, '')}/accept-invite#token=${encodeURIComponent(token)}`;
    outbox.push({
      to: user.email,
      subject: `You are invited to ${company.name} on Salesnergy`,
      text:
        `Hello ${user.full_name},\n\n${inviter?.full_name ?? 'Your company'} invited you to join ${company.name} on Salesnergy.\n` +
        `Open this link within 7 days to choose your password:\n\n${link}\n\n` +
        `Your company code is ${company.code}. You will need it to sign in.\n`,
    });
  }

  /**
   * Runs work in the company's transaction, then sends the queued emails once it has committed.
   * @template T @param {AuthContext} auth
   * @param {(trx: import('knex').Knex.Transaction, outbox: { to: string, subject: string, text: string }[]) => Promise<T>} fn
   */
  async function withOutbox(auth, fn) {
    /** @type {{ to: string, subject: string, text: string }[]} */
    const outbox = [];
    const result = await inTenant(auth, (trx) => fn(trx, outbox));
    for (const mail of outbox) {
      try {
        await mailer.send(mail);
      } catch {
        throw new AppError(
          'EMAIL_NOT_SENT',
          502,
          'Saved, but the invitation email could not be sent. Use "Send again".',
        );
      }
    }
    return result;
  }

  return {
    /** For the authenticate step of a request. @param {AuthContext} auth */
    getAccess: (auth) => inTenant(auth, (trx) => loadAccess(trx, auth.userId)),

    visibleUserIds,

    /**
     * Sets up levels, departments and the template roles for a new company. Safe to call again.
     * @param {import('knex').Knex.Transaction} trx inside the new company's withTenant
     * @param {string} tenantId
     * @returns {Promise<Record<string, string>>} templateKey -> role id
     */
    async seedCompanyAccess(trx, tenantId) {
      /** @type {Record<string, string>} */
      const ids = {};
      const ownerRole = await trx.raw('select ensure_owner_role() as id');
      ids.owner = ownerRole.rows[0].id;
      const existing = await trx('roles').select('id', 'template_key');
      for (const t of ROLE_TEMPLATES) {
        if (t.isOwner) continue;
        const found = existing.find((r) => r.template_key === t.templateKey);
        if (found) {
          ids[t.templateKey] = found.id;
          continue;
        }
        const id = await repo.insertRole(trx, {
          tenantId,
          name: t.name,
          description: t.description,
          templateKey: t.templateKey,
        });
        await repo.replaceGrants(trx, tenantId, id, t.grants);
        ids[t.templateKey] = id;
      }
      if (!(await trx('hierarchy_levels').first('id'))) {
        await trx('hierarchy_levels').insert(
          DEFAULT_LEVELS.map((name, i) => ({ tenant_id: tenantId, name, rank: i + 1 })),
        );
      }
      if (!(await trx('departments').first('id'))) {
        await trx('departments').insert(
          DEFAULT_DEPARTMENTS.map((name, i) => ({ tenant_id: tenantId, name, sort_order: i + 1 })),
        );
      }
      return ids;
    },

    // ---- Users (list and view within scope) ---------------------------------------------------------

    /** @param {AuthContext} auth @param {Scope[]} scopes */
    listUsers: (auth, scopes) =>
      inTenant(auth, async (trx) =>
        (await repo.listUsers(trx, await visibleUserIds(trx, auth, scopes))).map(publicUser),
      ),

    /** Object-level check: 404 (not 403) when outside the scope, so ids cannot be probed. @param {AuthContext} auth @param {Scope[]} scopes @param {string} userId */
    getUser: (auth, scopes, userId) =>
      inTenant(auth, async (trx) => {
        const ids = await visibleUserIds(trx, auth, scopes);
        if (ids && !ids.includes(userId)) throw notFound('person');
        const [u] = await repo.listUsers(trx, [userId]);
        if (!u) throw notFound('person');
        return publicUser(u);
      }),

    // ---- Team members (goal 12) -----------------------------------------------------------------------

    /**
     * Invites a person. They get an email link and choose their own password; nobody else knows it.
     * The seat check runs inside the same locked transaction, so parallel invites cannot pass the limit.
     * @param {AuthContext} auth
     * @param {{ fullName: string, email: string, phone?: string | null, roleIds?: string[],
     *   levelId?: string | null, departmentId?: string | null, reportsToId?: string | null }} input
     * @param {RequestMeta} meta
     */
    async inviteUser(auth, input, meta) {
      const limit = await seatLimit(auth);
      notSuspended(limit);
      await limitEmails(rateKey('invite:send', auth.userId), INVITE_LIMITS.perInviter);
      return withOutbox(auth, async (trx, outbox) => {
        await repo.lockAccess(trx, auth.tenantId);
        await checkSeat(trx, limit);
        const actor = await loadAccess(trx, auth.userId);
        const roleIds = [...new Set(input.roleIds ?? [])];
        await checkRolesGivable(trx, actor, roleIds);

        // Without company-wide access the new person joins the inviter's own team.
        const companyWide = hasCompanyWideAccess(actor);
        if (
          !companyWide &&
          (input.levelId ||
            input.departmentId ||
            (input.reportsToId && input.reportsToId !== auth.userId))
        ) {
          throw forbidden(
            'Only people with company-wide access can choose the level, department or manager.',
          );
        }
        const position = {
          level_id: companyWide ? (input.levelId ?? null) : null,
          department_id: companyWide ? (input.departmentId ?? null) : null,
          reports_to: companyWide ? (input.reportsToId ?? null) : auth.userId,
        };
        await checkPosition(trx, position);

        let userId;
        try {
          const [row] = await trx('users')
            .insert({
              tenant_id: auth.tenantId,
              full_name: input.fullName,
              email: input.email,
              phone: input.phone || null,
              // Unusable until the person sets their own password from the invitation.
              password_hash: await hashPassword(randomBytes(32).toString('hex')),
              status: 'invited',
              created_by: auth.userId,
            })
            .returning('id');
          userId = row.id;
          await repo.updateUserPosition(trx, userId, position);
          if (roleIds.length) await repo.setUserRoles(trx, auth.tenantId, userId, roleIds);
        } catch (err) {
          return mapDbError(err, {});
        }
        await sendInvitation(trx, auth, userId, outbox);
        await recordAudit(trx, auth.tenantId, {
          action: 'user.invited',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          newValues: {
            fullName: input.fullName,
            email: input.email,
            phone: input.phone ?? null,
            roleIds,
            ...position,
          },
          meta,
        });
        const [created] = await repo.listUsers(trx, [userId]);
        return publicUser(created);
      });
    },

    /** Sends a new link (the old one stops working). @param {AuthContext} auth @param {string} userId @param {RequestMeta} meta */
    async resendInvitation(auth, userId, meta) {
      notSuspended(await seatLimit(auth));
      await limitEmails(rateKey('invite:send', auth.userId), INVITE_LIMITS.perInviter);
      await limitEmails(rateKey('invite:resend', userId), INVITE_LIMITS.resendPerPerson);
      return withOutbox(auth, async (trx, outbox) => {
        await repo.lockAccess(trx, auth.tenantId);
        const target = await manageableTarget(trx, auth, userId);
        if (target.status !== 'invited') throw conflict('This person has already joined.');
        await sendInvitation(trx, auth, userId, outbox);
        await recordAudit(trx, auth.tenantId, {
          action: 'user.invitation_resent',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          meta,
        });
      });
    },

    /** Withdraws an invitation; the seat becomes free. @param {AuthContext} auth @param {string} userId @param {RequestMeta} meta */
    cancelInvitation: (auth, userId, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const target = await manageableTarget(trx, auth, userId);
        if (target.status !== 'invited')
          throw conflict('This person has already joined. Deactivate them instead.');
        await trx('user_invitations')
          .where({ user_id: userId })
          .whereNull('used_at')
          .whereNull('revoked_at')
          .update({ revoked_at: trx.fn.now() });
        await trx('users')
          .where({ id: userId })
          .update({ status: 'disabled', deleted_at: trx.fn.now(), updated_at: trx.fn.now() });
        await recordAudit(trx, auth.tenantId, {
          action: 'user.invitation_cancelled',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          meta,
        });
      }),

    /**
     * Name, email and phone of someone the actor manages and who has no more access than the actor.
     * @param {AuthContext} auth @param {string} userId
     * @param {{ fullName?: string, email?: string | null, phone?: string | null }} input @param {RequestMeta} meta
     */
    async updateUser(auth, userId, input, meta) {
      notSuspended(await seatLimit(auth));
      return withOutbox(auth, async (trx, outbox) => {
        await repo.lockAccess(trx, auth.tenantId);
        const target = await manageableTarget(trx, auth, userId);
        const email = input.email !== undefined ? input.email : target.email;
        const phone = input.phone !== undefined ? input.phone : target.phone;
        const emailChanged = email !== target.email;
        const phoneChanged = phone !== target.phone;
        if (!email && !phone) {
          throw new AppError('VALIDATION_FAILED', 400, 'Keep an email or a mobile number.');
        }
        if (target.status === 'invited' && !email) {
          throw new AppError('VALIDATION_FAILED', 400, 'An invited person needs an email address.');
        }
        // Moving someone's sign-in to a new address is a takeover risk; it needs company-wide access.
        if ((emailChanged || phoneChanged) && userId !== auth.userId) {
          const actor = await loadAccess(trx, auth.userId);
          if (!hasCompanyWideAccess(actor)) {
            throw forbidden(
              'Only people with company-wide access can change the email or mobile number of others.',
            );
          }
        }
        /** @type {Record<string, unknown>} */
        const updates = { updated_at: trx.fn.now() };
        if (input.fullName !== undefined) updates.full_name = input.fullName;
        // A new email or number is not proven yet: the person confirms it at their next sign-in.
        if (emailChanged) Object.assign(updates, { email, email_verified_at: null });
        if (phoneChanged) Object.assign(updates, { phone, phone_verified_at: null });
        try {
          await trx('users').where({ id: userId }).update(updates);
        } catch (err) {
          return mapDbError(err, {});
        }
        if (emailChanged || phoneChanged) {
          // The old address must not keep any way in: open logins, reset links and codes all end.
          await trx('sessions')
            .where({ user_id: userId })
            .whereNull('revoked_at')
            .update({ revoked_at: trx.fn.now(), revoked_reason: 'revoked_by_admin' });
          await trx('password_reset_tokens')
            .where({ user_id: userId })
            .whereNull('used_at')
            .update({ used_at: trx.fn.now() });
          await trx('verification_codes')
            .where({ user_id: userId })
            .whereNull('used_at')
            .update({ used_at: trx.fn.now() });
        }
        // An invitation sent to the old address stops working; a new one goes to the new address.
        if (target.status === 'invited' && emailChanged) {
          await sendInvitation(trx, auth, userId, outbox);
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'user.updated',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          oldValues: { fullName: target.full_name, email: target.email, phone: target.phone },
          newValues: { fullName: input.fullName ?? target.full_name, email, phone },
          meta,
        });
        const [updated] = await repo.listUsers(trx, [userId]);
        return publicUser(updated);
      });
    },

    /**
     * Deactivates (signs the person out everywhere, frees the seat) or reactivates someone.
     * @param {AuthContext} auth @param {string} userId @param {'active' | 'disabled'} status @param {RequestMeta} meta
     */
    setUserStatus: async (auth, userId, status, meta) => {
      // Deactivating stays possible while suspended (removing access must always work).
      const limit = status === 'active' ? await seatLimit(auth) : null;
      return inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        if (userId === auth.userId) throw forbidden('You cannot change your own account status.');
        const target = await manageableTarget(trx, auth, userId);
        if (target.status === 'invited')
          throw conflict('This person has not joined yet. Cancel the invitation instead.');
        if (target.status === status) {
          const [same] = await repo.listUsers(trx, [userId]);
          return publicUser(same);
        }
        if (limit) await checkSeat(trx, limit);
        await trx('users').where({ id: userId }).update({ status, updated_at: trx.fn.now() });
        if (status === 'disabled') {
          await trx('sessions')
            .where({ user_id: userId })
            .whereNull('revoked_at')
            .update({ revoked_at: trx.fn.now(), revoked_reason: 'revoked_by_admin' });
          if ((await repo.activeOwnerIds(trx)).length === 0) {
            throw conflict('The company must always have at least one active owner.');
          }
        }
        await recordAudit(trx, auth.tenantId, {
          action: status === 'disabled' ? 'user.deactivated' : 'user.reactivated',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          oldValues: { status: target.status },
          newValues: { status },
          meta,
        });
        const [updated] = await repo.listUsers(trx, [userId]);
        return publicUser(updated);
      });
    },

    /** Seats used (active people and open invitations) against the package limit. @param {AuthContext} auth */
    async getSeatUsage(auth) {
      const { max } = await seatLimit(auth);
      const used = await inTenant(auth, countSeats);
      return { usedSeats: used, maxUsers: max, availableSeats: Math.max(0, max - used) };
    },

    /**
     * Invitation typed in the setup wizard (step 8): email and a starting role by template key.
     * Goes through the same checks as any invitation (seats, roles).
     * @param {AuthContext} auth @param {{ email: string, role?: string }} inv @param {RequestMeta} meta
     */
    async inviteFromWizard(auth, inv, meta) {
      const roleId = await inTenant(auth, async (trx) => {
        const role = inv.role
          ? await trx('roles').where({ template_key: inv.role }).first('id')
          : null;
        return role?.id ?? null;
      });
      const email = String(inv.email ?? '')
        .trim()
        .toLowerCase();
      return this.inviteUser(
        auth,
        {
          // The person can change their name later; until then the part before @ is shown.
          fullName: email.split('@')[0] || email,
          email,
          roleIds: roleId ? [roleId] : [],
        },
        meta,
      );
    },

    /**
     * The invited person chooses their password with the link from the email (no login yet).
     * The link works once, for 7 days, and only while the invitation is still open.
     * @param {{ token: string, password: string }} input @param {RequestMeta} meta
     * @returns {Promise<{ companyCode: string, email: string }>} to fill in the sign-in page
     */
    async acceptInvitation(input, meta) {
      const wait = await limiter.hit(rateKey('invite:ip', meta.ip ?? 'unknown'), LIMITS.resetPerIp);
      if (wait > 0) {
        throw new AppError('TOO_MANY_ATTEMPTS', 429, 'Too many attempts. Please try again later.', {
          retryAfterSeconds: wait,
        });
      }
      const invalid = () =>
        new AppError(
          'INVITATION_INVALID',
          400,
          'This invitation link is not valid or has expired. Ask your company admin to send it again.',
        );
      const parsed = parseOpaqueToken(input.token);
      if (!parsed) throw invalid();
      return runInTenantContext({ tenantId: parsed.tenantId }, () =>
        withTenant(db, async (trx) => {
          const inv = await trx('user_invitations').where({ id: parsed.id }).forUpdate().first();
          if (
            !inv ||
            !sameHash(inv.token_hash, parsed.secretHash) ||
            inv.used_at ||
            inv.revoked_at ||
            new Date(inv.expires_at) <= new Date()
          ) {
            throw invalid();
          }
          const user = await trx('users')
            .where({ id: inv.user_id })
            .whereNull('deleted_at')
            .first('id', 'full_name', 'email', 'status');
          const company = await trx('tenants').first('code', 'status');
          if (!user || user.status !== 'invited' || company?.status !== 'active') throw invalid();
          const problem = passwordProblem(input.password, {
            email: user.email,
            companyCode: company.code,
            fullName: user.full_name,
          });
          if (problem) throw new AppError('WEAK_PASSWORD', 400, problem);
          const r = await trx.raw('select auth_set_password(?, ?) as ok', [
            user.id,
            await hashPassword(input.password),
          ]);
          if (r.rows[0].ok !== true) throw invalid();
          // Opening the emailed link proves the email address.
          await trx('users').where({ id: user.id }).update({
            status: 'active',
            email_verified_at: trx.fn.now(),
            updated_at: trx.fn.now(),
          });
          await trx('user_invitations').where({ id: inv.id }).update({ used_at: trx.fn.now() });
          await recordAudit(trx, parsed.tenantId, {
            action: 'user.joined',
            actorUserId: user.id,
            entityType: 'user',
            entityId: user.id,
            meta,
          });
          return { companyCode: company.code, email: user.email };
        }),
      );
    },

    // ---- Roles --------------------------------------------------------------------------------------

    /** @param {AuthContext} auth */
    listRoles: (auth) => inTenant(auth, async (trx) => (await repo.listRoles(trx)).map(publicRole)),

    /**
     * @param {AuthContext} auth
     * @param {{ name: string, description?: string | null, grants: Grant[] }} input
     * @param {RequestMeta} meta
     */
    createRole: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const actor = await loadAccess(trx, auth.userId);
        const grants = normaliseGrants(input.grants);
        checkGrants(grants, actor);
        try {
          const id = await repo.insertRole(trx, {
            tenantId: auth.tenantId,
            name: input.name,
            description: input.description,
          });
          await repo.replaceGrants(trx, auth.tenantId, id, grants);
          await recordAudit(trx, auth.tenantId, {
            action: 'role.created',
            actorUserId: auth.userId,
            entityType: 'role',
            entityId: id,
            newValues: { name: input.name, grants },
            meta,
          });
          return publicRole(await repo.getRole(trx, id));
        } catch (err) {
          return mapDbError(err, { duplicate: 'A role with this name already exists.' });
        }
      }),

    /**
     * @param {AuthContext} auth @param {string} roleId
     * @param {{ version: number, name?: string, description?: string | null, grants?: Grant[] }} input
     * @param {RequestMeta} meta
     */
    updateRole: (auth, roleId, input, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const role = await repo.getRole(trx, roleId);
        if (!role) throw notFound('role');
        if (role.is_owner)
          throw conflict('The Owner role always has everything and cannot be changed.');
        if (role.version !== input.version) {
          throw conflict('Someone else changed this role just now. Reload it and try again.');
        }
        const actor = await loadAccess(trx, auth.userId);
        if (!actor.isOwner && actor.roles.some((r) => r.id === roleId)) {
          throw forbidden(
            'You cannot change a role you have yourself. Ask an owner or another admin.',
          );
        }
        const grants = input.grants ? normaliseGrants(input.grants) : undefined;
        if (grants) {
          checkGrants(grants, actor);
          const kept = new Set(denyKeys(grants));
          checkDenyRemoval(
            denyKeys(role.grants).filter((k) => !kept.has(k)),
            actor,
          );
        }
        try {
          if (input.name !== undefined || input.description !== undefined) {
            await repo.updateRole(trx, roleId, {
              ...(input.name !== undefined && { name: input.name }),
              ...(input.description !== undefined && { description: input.description }),
            });
          }
          if (grants) await repo.replaceGrants(trx, auth.tenantId, roleId, grants);
          await recordAudit(trx, auth.tenantId, {
            action: 'role.updated',
            actorUserId: auth.userId,
            entityType: 'role',
            entityId: roleId,
            oldValues: { name: role.name, grants: role.grants },
            newValues: { name: input.name ?? role.name, grants: grants ?? role.grants },
            meta,
          });
          return publicRole(await repo.getRole(trx, roleId));
        } catch (err) {
          return mapDbError(err, { duplicate: 'A role with this name already exists.' });
        }
      }),

    /** @param {AuthContext} auth @param {string} roleId @param {RequestMeta} meta */
    deleteRole: (auth, roleId, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const role = await repo.getRole(trx, roleId);
        if (!role) throw notFound('role');
        if (role.is_owner) throw conflict('The Owner role cannot be deleted.');
        if (role.user_count > 0) {
          throw conflict(
            `This role is given to ${role.user_count} people. Remove it from them first.`,
          );
        }
        await repo.deleteRole(trx, roleId);
        await recordAudit(trx, auth.tenantId, {
          action: 'role.deleted',
          actorUserId: auth.userId,
          entityType: 'role',
          entityId: roleId,
          oldValues: { name: role.name, grants: role.grants },
          meta,
        });
      }),

    /**
     * Replaces a person's roles.
     * @param {AuthContext} auth @param {string} userId @param {string[]} roleIds @param {RequestMeta} meta
     */
    setUserRoles: (auth, userId, roleIds, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const target = await repo.getUser(trx, userId);
        if (!target) throw notFound('person');
        const unique = [...new Set(roleIds)];
        const roles = await repo.rolesByIds(trx, unique);
        if (roles.length !== unique.length) throw notFound('role');

        const actor = await loadAccess(trx, auth.userId);
        const before = await repo.roleIdsOfUser(trx, userId);
        const added = unique.filter((id) => !before.includes(id));
        const removed = before.filter((id) => !unique.includes(id));
        const changedRoles = await repo.rolesByIds(trx, [...added, ...removed]);
        if (!actor.isOwner) {
          if (userId === auth.userId) {
            throw forbidden('You cannot change your own roles. Ask an owner or another admin.');
          }
          if (changedRoles.some((r) => r.is_owner)) {
            throw forbidden('Only an owner can give or remove the Owner role.');
          }
          // Only people the actor manages, and never an owner.
          const manageScope = actor.permissions['company.user.manage'];
          const manageable = manageScope ? await visibleUserIds(trx, auth, manageScope) : [];
          if (manageable && !manageable.includes(userId)) throw notFound('person');
          if (before.length && (await repo.rolesByIds(trx, before)).some((r) => r.is_owner)) {
            throw forbidden("Only an owner can change an owner's roles.");
          }
          // Roles given or taken away must not cover more than the actor has, and taking away a role
          // that blocks something must not unlock more than the actor has company-wide.
          const changedGrants = /** @type {Grant[]} */ (
            await repo.grantsForRoles(trx, [...added, ...removed])
          );
          checkGrants(
            changedGrants.filter((g) => g.effect === 'allow'),
            actor,
            { fromSeveralRoles: true },
          );
          checkDenyRemoval(denyKeys(await repo.grantsForRoles(trx, removed)), actor);
        }

        await repo.setUserRoles(trx, auth.tenantId, userId, unique);
        if ((await repo.activeOwnerIds(trx)).length === 0) {
          throw conflict('The company must always have at least one active owner.');
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'user.roles_changed',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          oldValues: { roleIds: before },
          newValues: { roleIds: unique },
          meta,
        });
        const [u] = await repo.listUsers(trx, [userId]);
        return publicUser(u);
      }),

    // ---- Levels, departments and reporting lines ------------------------------------------------------

    /** @param {AuthContext} auth */
    getStructure: (auth) =>
      inTenant(auth, async (trx) => ({
        levels: await repo.listLevels(trx),
        departments: (await repo.listDepartments(trx)).map((d) => ({ id: d.id, name: d.name })),
      })),

    /**
     * Replaces the list of levels (top first). Levels left out are removed if nobody is on them.
     * @param {AuthContext} auth @param {{ id?: string, name: string }[]} levels @param {RequestMeta} meta
     */
    setLevels: (auth, levels, meta) =>
      inTenant(auth, async (trx) => {
        const current = await repo.listLevels(trx);
        const keep = new Set(levels.filter((l) => l.id).map((l) => l.id));
        for (const l of levels) {
          if (l.id && !current.some((c) => c.id === l.id)) throw notFound('level');
        }
        try {
          for (const c of current) {
            if (!keep.has(c.id)) await trx('hierarchy_levels').where({ id: c.id }).del();
          }
          for (const [i, l] of levels.entries()) {
            if (l.id) {
              await trx('hierarchy_levels')
                .where({ id: l.id })
                .update({ name: l.name, rank: i + 1, updated_at: trx.fn.now() });
            } else {
              await trx('hierarchy_levels').insert({
                tenant_id: auth.tenantId,
                name: l.name,
                rank: i + 1,
              });
            }
          }
          await trx.raw('set constraints hierarchy_levels_tenant_rank_key immediate');
        } catch (err) {
          return mapDbError(err, {
            duplicate: 'Two levels have the same name.',
            inUse: 'A level you removed still has people on it. Move them to another level first.',
          });
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'hierarchy.levels_changed',
          actorUserId: auth.userId,
          entityType: 'hierarchy',
          oldValues: { levels: current.map((c) => c.name) },
          newValues: { levels: levels.map((l) => l.name) },
          meta,
        });
        return repo.listLevels(trx);
      }),

    /** @param {AuthContext} auth @param {string} name @param {RequestMeta} meta */
    createDepartment: (auth, name, meta) =>
      inTenant(auth, async (trx) => {
        try {
          const [row] = await trx('departments')
            .insert({ tenant_id: auth.tenantId, name, sort_order: 100 })
            .returning(['id', 'name']);
          await recordAudit(trx, auth.tenantId, {
            action: 'department.created',
            actorUserId: auth.userId,
            entityType: 'department',
            entityId: row.id,
            newValues: { name },
            meta,
          });
          return row;
        } catch (err) {
          return mapDbError(err, { duplicate: 'A department with this name already exists.' });
        }
      }),

    /** @param {AuthContext} auth @param {string} id @param {string} name @param {RequestMeta} meta */
    renameDepartment: (auth, id, name, meta) =>
      inTenant(auth, async (trx) => {
        const dep = await repo.getDepartment(trx, id);
        if (!dep) throw notFound('department');
        try {
          await trx('departments').where({ id }).update({ name, updated_at: trx.fn.now() });
        } catch (err) {
          return mapDbError(err, { duplicate: 'A department with this name already exists.' });
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'department.renamed',
          actorUserId: auth.userId,
          entityType: 'department',
          entityId: id,
          oldValues: { name: dep.name },
          newValues: { name },
          meta,
        });
        return { id, name };
      }),

    /** People in the department are kept, just without a department. @param {AuthContext} auth @param {string} id @param {RequestMeta} meta */
    deleteDepartment: (auth, id, meta) =>
      inTenant(auth, async (trx) => {
        const dep = await repo.getDepartment(trx, id);
        if (!dep) throw notFound('department');
        await trx('users').where({ department_id: id }).update({ department_id: null });
        await trx('departments').where({ id }).del();
        await recordAudit(trx, auth.tenantId, {
          action: 'department.deleted',
          actorUserId: auth.userId,
          entityType: 'department',
          entityId: id,
          oldValues: { name: dep.name },
          meta,
        });
      }),

    /**
     * Level, department and manager of one person. Fields left out stay as they are; null clears them.
     * @param {AuthContext} auth @param {string} userId
     * @param {{ levelId?: string | null, departmentId?: string | null, reportsToId?: string | null }} input
     * @param {RequestMeta} meta
     */
    setPosition: (auth, userId, input, meta) =>
      inTenant(auth, async (trx) => {
        await repo.lockAccess(trx, auth.tenantId);
        const target = await repo.getUser(trx, userId);
        if (!target) throw notFound('person');
        const actor = await loadAccess(trx, auth.userId);
        if (!hasCompanyWideAccess(actor)) {
          throw forbidden(
            'Only people with company-wide access can change who reports to whom or departments.',
          );
        }
        if (!actor.isOwner) {
          const targetRoles = await repo.rolesByIds(trx, await repo.roleIdsOfUser(trx, userId));
          if (targetRoles.some((r) => r.is_owner)) {
            throw forbidden("Only an owner can change an owner's position.");
          }
        }
        const next = {
          level_id: input.levelId === undefined ? target.level_id : input.levelId,
          department_id:
            input.departmentId === undefined ? target.department_id : input.departmentId,
          reports_to: input.reportsToId === undefined ? target.reports_to : input.reportsToId,
        };
        if (next.level_id && !(await repo.getLevel(trx, next.level_id))) throw notFound('level');
        if (next.department_id && !(await repo.getDepartment(trx, next.department_id)))
          throw notFound('department');
        if (next.reports_to && !(await repo.getUser(trx, next.reports_to)))
          throw notFound('manager');
        if (next.level_id && next.reports_to) {
          const level = await repo.getLevel(trx, next.level_id);
          if (level?.rank === 1) throw conflict('People on the top level do not report to anyone.');
        }
        try {
          await repo.updateUserPosition(trx, userId, next);
        } catch (err) {
          return mapDbError(err, {});
        }
        await recordAudit(trx, auth.tenantId, {
          action: 'user.position_changed',
          actorUserId: auth.userId,
          entityType: 'user',
          entityId: userId,
          oldValues: {
            levelId: target.level_id,
            departmentId: target.department_id,
            reportsToId: target.reports_to,
          },
          newValues: {
            levelId: next.level_id,
            departmentId: next.department_id,
            reportsToId: next.reports_to,
          },
          meta,
        });
        const [u] = await repo.listUsers(trx, [userId]);
        return publicUser(u);
      }),
  };
}

/** @typedef {ReturnType<typeof createAccessService>} AccessService */

// @ts-check
// Customers (CRM accounts) and their contact people (goal 13). Contract: docs/planning/goal-13-plan.md.
// Rules:
// - Data scope uses the customer's owner. Records outside the view scope answer 404 so ids cannot be probed.
// - Duplicates are searched in the whole company, but only id, name, owner name, status and reasons are shown.
// - Customers are archived, never deleted. An archived customer is read-only until it is restored.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { customerNameKey, phoneKey } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { createRateLimiter, rateKey } from '../auth/rate-limit.js';
import * as repo from './repository.js';

// The live duplicate check searches the whole company, so it is limited and needs real input.
const DUPLICATE_CHECK_LIMIT = { max: 120, window: 15 * 60, block: 15 * 60 };
/** @param {string | null | undefined} v @param {number} min */
const atLeast = (v, min) => (v && v.length >= min ? v : null);

/** @typedef {import('@salesnergy/permissions').Scope} Scope */
/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {Record<string, Scope[] | undefined>} Permissions */
/** @typedef {import('knex').Knex.Transaction} Trx */

const notFound = () => new AppError('NOT_FOUND', 404, 'This customer was not found.');
const contactNotFound = () => new AppError('NOT_FOUND', 404, 'This contact person was not found.');
const forbidden = (msg = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', 403, msg);
const archivedConflict = () =>
  new AppError('CUSTOMER_ARCHIVED', 409, 'This customer is archived. Restore it first.');
const versionConflict = () =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    'Someone else changed this customer. Reload it and try again.',
  );
const ntnTaken = (matches = []) =>
  new AppError('NTN_TAKEN', 409, 'Another customer already has this NTN.', { matches });

/** Customer fields the API accepts, mapped to columns. */
const FIELD_COLUMNS = /** @type {const} */ ({
  name: 'name',
  ntn: 'ntn',
  strn: 'strn',
  phone: 'phone',
  email: 'email',
  website: 'website',
  industry: 'industry',
  city: 'city',
  address: 'address',
  notes: 'notes',
});

const CONTACT_COLUMNS = /** @type {const} */ ({
  fullName: 'full_name',
  designation: 'designation',
  email: 'email',
  phone: 'phone',
  notes: 'notes',
});

/** @param {any} c */
const publicCustomer = (c) => ({
  id: c.id,
  name: c.name,
  ntn: c.ntn,
  strn: c.strn,
  phone: c.phone,
  email: c.email,
  website: c.website,
  industry: c.industry,
  city: c.city,
  address: c.address,
  notes: c.notes,
  status: c.status,
  ownerId: c.owner_id,
  ownerName: c.owner_name,
  primaryContact: c.pc_id
    ? { id: c.pc_id, fullName: c.pc_full_name, phone: c.pc_phone, email: c.pc_email }
    : null,
  createdAt: c.created_at,
  updatedAt: c.updated_at,
  version: c.version,
});

/** @param {any} c */
const publicContact = (c) => ({
  id: c.id,
  customerId: c.customer_id,
  fullName: c.full_name,
  designation: c.designation,
  email: c.email,
  phone: c.phone,
  isPrimary: c.is_primary,
  notes: c.notes,
});

/**
 * Only what may be shown about a match the user might not be allowed to see.
 * @param {any} row @param {{ nameKey?: string | null, phoneKey?: string | null, email?: string | null, ntn?: string | null }} q
 */
function publicMatch(row, q) {
  /** @type {string[]} */
  const reasons = [];
  if (q.nameKey && row.name_key === q.nameKey) reasons.push('name');
  if (q.phoneKey && row.phone_key === q.phoneKey) reasons.push('phone');
  if (q.email && row.email?.toLowerCase() === q.email.toLowerCase()) reasons.push('email');
  if (q.ntn && row.ntn === q.ntn) reasons.push('ntn');
  return { id: row.id, name: row.name, ownerName: row.owner_name, status: row.status, reasons };
}

/** Friendly answer for a unique constraint that a concurrent request hit first. @param {any} err */
function mapUniqueViolation(err) {
  // The new owner was removed at the same moment.
  if (err?.code === '23503' && err.constraint === 'customers_owner_fkey') {
    return new AppError('INVALID_OWNER', 400, 'Choose an active person as the owner.');
  }
  if (err?.code !== '23505') return err;
  if (err.constraint === 'customers_tenant_ntn_key') return ntnTaken();
  if (err.constraint === 'customer_contacts_one_primary_key') {
    return new AppError('CONFLICT', 409, 'Someone else changed the contact people. Try again.');
  }
  return new AppError('CONFLICT', 409, 'This record already exists.');
}

/**
 * @param {{
 *   db: import('knex').Knex,
 *   accessService: import('../access/service.js').AccessService,
 * }} deps
 */
export function createCustomerService({ db, accessService, transaction = null }) {
  const limiter = createRateLimiter(db);
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: Trx) => Promise<T>} fn
   */
  const inTenant = async (auth, fn) => {
    try {
      if (transaction) return await transaction.transaction(fn);
      return await runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
        withTenant(db, fn),
      );
    } catch (err) {
      throw mapUniqueViolation(err);
    }
  };

  /** @param {Trx} trx @param {AuthContext} auth @param {Scope[] | undefined} scopes @param {string} ownerId */
  const covers = async (trx, auth, scopes, ownerId) => {
    if (!scopes?.length) return false;
    const ids = await accessService.visibleUserIds(trx, auth, scopes);
    return ids === null || ids.includes(ownerId);
  };

  /**
   * A customer the user may see under `scopes`; 404 otherwise.
   * @param {Trx} trx @param {AuthContext} auth @param {Scope[]} scopes @param {string} id
   */
  async function visibleCustomer(trx, auth, scopes, id) {
    const c = await repo.getCustomer(trx, id);
    if (!c || !(await covers(trx, auth, scopes, c.owner_id))) throw notFound();
    return c;
  }

  /**
   * A customer the user may change: locked, inside `scopes`. Outside the scope it is 404 when the user
   * cannot even see it, and 403 when they can see it but not change it.
   * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {Scope[]} scopes
   * @param {string} id @param {{ allowArchived?: boolean }} [opts]
   */
  async function writableCustomer(trx, auth, perms, scopes, id, opts = {}) {
    const locked = await repo.lockCustomer(trx, id);
    if (!locked) throw notFound();
    if (!(await covers(trx, auth, scopes, locked.owner_id))) {
      if (await covers(trx, auth, perms['crm.customer.view'], locked.owner_id)) throw forbidden();
      throw notFound();
    }
    if (locked.status === 'archived' && !opts.allowArchived) throw archivedConflict();
    return locked;
  }

  /**
   * The owner a user may give a customer to: an active person inside the assign scope.
   * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} ownerId
   */
  async function assignableOwner(trx, auth, perms, ownerId) {
    const assign = perms['crm.customer.assign'];
    if (!assign?.length) throw forbidden('You cannot give customers to other people.');
    const user = await repo.getActiveUser(trx, ownerId);
    if (!user) {
      throw new AppError('INVALID_OWNER', 400, 'Choose an active person as the owner.');
    }
    if (!(await covers(trx, auth, assign, ownerId))) {
      throw forbidden('You can only give customers to people in your team.');
    }
    return user;
  }

  /**
   * Refuses a taken NTN; reports possible duplicates (name, phone, email) unless allowed.
   * @param {Trx} trx
   * @param {{ name?: string, phone?: string | null, email?: string | null, ntn?: string | null }} fields
   *   only the fields that are new or changed
   * @param {{ allowDuplicate: boolean, excludeId?: string }} opts
   */
  async function checkDuplicates(trx, fields, opts) {
    const q = {
      nameKey: fields.name !== undefined ? customerNameKey(fields.name) || null : null,
      phoneKey: fields.phone ? phoneKey(fields.phone) : null,
      email: fields.email ?? null,
      ntn: fields.ntn ?? null,
      excludeId: opts.excludeId,
    };
    const matches = (await repo.findDuplicates(trx, q)).map((r) => publicMatch(r, q));
    const ntnMatches = matches.filter((m) => m.reasons.includes('ntn'));
    if (ntnMatches.length) throw ntnTaken(ntnMatches);
    if (matches.length && !opts.allowDuplicate) {
      throw new AppError(
        'POSSIBLE_DUPLICATE',
        409,
        'A customer with the same name, phone or email already exists. Check it, or save anyway.',
        { matches },
      );
    }
  }

  /** @param {Trx} trx @param {string} id */
  const loadPublic = async (trx, id) => publicCustomer(await repo.getCustomer(trx, id));

  return {
    /**
     * @param {AuthContext} auth @param {Scope[]} scopes
     * @param {{ search?: string, status: 'active' | 'archived', ownerId?: string, page: number, pageSize: number }} q
     */
    list: (auth, scopes, q) =>
      inTenant(auth, async (trx) => {
        const ownerIds = await accessService.visibleUserIds(trx, auth, scopes);
        const { rows, total } = await repo.listCustomers(trx, {
          ...q,
          ownerIds,
          searchPhoneKey: q.search ? phoneKey(q.search) : null,
        });
        return {
          data: rows.map(publicCustomer),
          page: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /**
     * Possible duplicates for the add and edit forms (whole company, minimal details).
     * @param {AuthContext} auth
     * @param {{ name?: string, phone?: string, email?: string, ntn?: string, excludeId?: string }} q
     */
    checkDuplicates: async (auth, q) => {
      const wait = await limiter.hit(
        rateKey('customer:dupcheck', auth.userId),
        DUPLICATE_CHECK_LIMIT,
      );
      if (wait > 0) {
        throw new AppError('TOO_MANY_ATTEMPTS', 429, 'Too many checks. Please try again later.', {
          retryAfterSeconds: wait,
        });
      }
      return inTenant(auth, async (trx) => {
        const query = {
          nameKey: atLeast(q.name ? customerNameKey(q.name) : null, 3),
          phoneKey: q.phone ? phoneKey(q.phone) : null,
          email: atLeast(q.email ? q.email.toLowerCase() : null, 5),
          ntn: atLeast(q.ntn?.trim() || null, 5),
          excludeId: q.excludeId,
        };
        return (await repo.findDuplicates(trx, query)).map((r) => publicMatch(r, query));
      });
    },

    /** @param {AuthContext} auth @param {Scope[]} scopes @param {string} id */
    get: (auth, scopes, id) =>
      inTenant(auth, async (trx) => {
        const c = await visibleCustomer(trx, auth, scopes, id);
        return {
          ...publicCustomer(c),
          contacts: (await repo.listContacts(trx, id)).map(publicContact),
        };
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms
     * @param {import('zod').infer<typeof import('@salesnergy/shared').createCustomerSchema>} input
     * @param {RequestMeta} meta
     */
    create: (auth, perms, input, meta) =>
      inTenant(auth, async (trx) => {
        const ownerId = input.ownerId ?? auth.userId;
        if (ownerId !== auth.userId) await assignableOwner(trx, auth, perms, ownerId);
        await checkDuplicates(trx, input, { allowDuplicate: input.allowDuplicate });
        /** @type {Record<string, unknown>} */
        const row = {
          tenant_id: auth.tenantId,
          owner_id: ownerId,
          name_key: customerNameKey(input.name),
          phone_key: phoneKey(input.phone),
          created_by: auth.userId,
        };
        for (const [field, col] of Object.entries(FIELD_COLUMNS)) {
          row[col] = /** @type {any} */ (input)[field] ?? null;
        }
        const id = await repo.insertCustomer(trx, row);
        await recordAudit(trx, auth.tenantId, {
          action: 'customer.created',
          actorUserId: auth.userId,
          entityType: 'customer',
          entityId: id,
          newValues: { name: input.name, ownerId, allowDuplicate: input.allowDuplicate },
          meta,
        });
        return loadPublic(trx, id);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {Scope[]} scopes @param {string} id
     * @param {import('zod').infer<typeof import('@salesnergy/shared').updateCustomerSchema>} input
     * @param {RequestMeta} meta
     */
    update: (auth, perms, scopes, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const locked = await writableCustomer(trx, auth, perms, scopes, id);
        if (locked.version !== input.version) throw versionConflict();
        const current = await repo.getCustomer(trx, id);
        /** @type {Record<string, unknown>} */
        const patch = {};
        /** @type {Record<string, unknown>} */
        const oldValues = {};
        /** @type {Record<string, unknown>} */
        const changed = {};
        for (const [field, col] of Object.entries(FIELD_COLUMNS)) {
          const value = /** @type {any} */ (input)[field];
          if (value === undefined || value === current[col]) continue;
          patch[col] = value;
          oldValues[field] = current[col];
          changed[field] = value;
        }
        if (Object.keys(patch).length === 0) return publicCustomer(current);
        // Only new or changed values are checked, so an accepted duplicate does not block later edits.
        await checkDuplicates(trx, changed, {
          allowDuplicate: input.allowDuplicate,
          excludeId: id,
        });
        if ('name' in patch) patch.name_key = customerNameKey(/** @type {string} */ (patch.name));
        if ('phone' in patch)
          patch.phone_key = phoneKey(/** @type {string | null} */ (patch.phone));
        if (!(await repo.updateCustomer(trx, id, input.version, patch))) throw versionConflict();
        await recordAudit(trx, auth.tenantId, {
          action: 'customer.updated',
          actorUserId: auth.userId,
          entityType: 'customer',
          entityId: id,
          oldValues,
          newValues: changed,
          meta,
        });
        return loadPublic(trx, id);
      }),

    /**
     * Gives the customer to another person. Both the customer and the new owner must be in the assign scope.
     * @param {AuthContext} auth @param {Permissions} perms @param {Scope[]} scopes @param {string} id
     * @param {string} ownerId @param {RequestMeta} meta
     */
    changeOwner: (auth, perms, scopes, id, ownerId, meta) =>
      inTenant(auth, async (trx) => {
        const locked = await writableCustomer(trx, auth, perms, scopes, id);
        await assignableOwner(trx, auth, perms, ownerId);
        if (locked.owner_id !== ownerId) {
          await repo.updateCustomer(trx, id, locked.version, { owner_id: ownerId });
          await recordAudit(trx, auth.tenantId, {
            action: 'customer.owner_changed',
            actorUserId: auth.userId,
            entityType: 'customer',
            entityId: id,
            oldValues: { ownerId: locked.owner_id },
            newValues: { ownerId },
            meta,
          });
        }
        return loadPublic(trx, id);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {Scope[]} scopes @param {string} id
     * @param {'archived' | 'active'} status @param {RequestMeta} meta
     */
    setStatus: (auth, perms, scopes, id, status, meta) =>
      inTenant(auth, async (trx) => {
        const locked = await writableCustomer(trx, auth, perms, scopes, id, {
          allowArchived: true,
        });
        if (locked.status === status) {
          throw new AppError(
            status === 'archived' ? 'CUSTOMER_ARCHIVED' : 'CUSTOMER_ACTIVE',
            409,
            status === 'archived'
              ? 'This customer is already archived.'
              : 'This customer is not archived.',
          );
        }
        await repo.updateCustomer(trx, id, locked.version, { status });
        await recordAudit(trx, auth.tenantId, {
          action: status === 'archived' ? 'customer.archived' : 'customer.restored',
          actorUserId: auth.userId,
          entityType: 'customer',
          entityId: id,
          meta,
        });
        return loadPublic(trx, id);
      }),

    // ---- Contact people ----------------------------------------------------------------------------

    /** @param {AuthContext} auth @param {Scope[]} scopes @param {string} customerId */
    listContacts: (auth, scopes, customerId) =>
      inTenant(auth, async (trx) => {
        await visibleCustomer(trx, auth, scopes, customerId);
        return (await repo.listContacts(trx, customerId)).map(publicContact);
      }),

    /**
     * The first contact of a customer becomes primary; `isPrimary: true` moves the mark.
     * @param {AuthContext} auth @param {Permissions} perms @param {Scope[]} scopes @param {string} customerId
     * @param {import('zod').infer<typeof import('@salesnergy/shared').createContactSchema>} input
     * @param {RequestMeta} meta
     */
    createContact: (auth, perms, scopes, customerId, input, meta) =>
      inTenant(auth, async (trx) => {
        await writableCustomer(trx, auth, perms, scopes, customerId);
        const isPrimary =
          input.isPrimary === true || (await repo.countContacts(trx, customerId)) === 0;
        if (isPrimary) await repo.clearPrimary(trx, customerId);
        /** @type {Record<string, unknown>} */
        const row = {
          tenant_id: auth.tenantId,
          customer_id: customerId,
          is_primary: isPrimary,
          created_by: auth.userId,
        };
        for (const [field, col] of Object.entries(CONTACT_COLUMNS)) {
          row[col] = /** @type {any} */ (input)[field] ?? null;
        }
        const created = await repo.insertContact(trx, row);
        await recordAudit(trx, auth.tenantId, {
          action: 'contact.created',
          actorUserId: auth.userId,
          entityType: 'customer_contact',
          entityId: created.id,
          newValues: { customerId, fullName: created.full_name, isPrimary },
          meta,
        });
        return publicContact(created);
      }),

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {Scope[]} scopes @param {string} customerId
     * @param {string} contactId
     * @param {import('zod').infer<typeof import('@salesnergy/shared').updateContactSchema>} input
     * @param {RequestMeta} meta
     */
    updateContact: (auth, perms, scopes, customerId, contactId, input, meta) =>
      inTenant(auth, async (trx) => {
        await writableCustomer(trx, auth, perms, scopes, customerId);
        const current = await repo.getContact(trx, customerId, contactId);
        if (!current) throw contactNotFound();
        /** @type {Record<string, unknown>} */
        const patch = {};
        /** @type {Record<string, unknown>} */
        const oldValues = {};
        /** @type {Record<string, unknown>} */
        const newValues = {};
        for (const [field, col] of Object.entries(CONTACT_COLUMNS)) {
          const value = /** @type {any} */ (input)[field];
          if (value === undefined || value === current[col]) continue;
          patch[col] = value;
          oldValues[field] = current[col];
          newValues[field] = value;
        }
        if (input.isPrimary && !current.is_primary) {
          await repo.clearPrimary(trx, customerId);
          patch.is_primary = true;
          oldValues.isPrimary = false;
          newValues.isPrimary = true;
        }
        if (Object.keys(patch).length === 0) return publicContact(current);
        const updated = await repo.updateContact(trx, contactId, patch);
        await recordAudit(trx, auth.tenantId, {
          action: 'contact.updated',
          actorUserId: auth.userId,
          entityType: 'customer_contact',
          entityId: contactId,
          oldValues: { customerId, ...oldValues },
          newValues: { customerId, ...newValues },
          meta,
        });
        return publicContact(updated);
      }),

    /**
     * Deletes a contact person. If it was the primary one, the oldest remaining contact becomes primary.
     * @param {AuthContext} auth @param {Permissions} perms @param {Scope[]} scopes @param {string} customerId
     * @param {string} contactId @param {RequestMeta} meta
     */
    deleteContact: (auth, perms, scopes, customerId, contactId, meta) =>
      inTenant(auth, async (trx) => {
        await writableCustomer(trx, auth, perms, scopes, customerId);
        const current = await repo.getContact(trx, customerId, contactId);
        if (!current) throw contactNotFound();
        await repo.deleteContact(trx, contactId);
        if (current.is_primary) await repo.promoteOldestContact(trx, customerId);
        await recordAudit(trx, auth.tenantId, {
          action: 'contact.deleted',
          actorUserId: auth.userId,
          entityType: 'customer_contact',
          entityId: contactId,
          oldValues: { customerId, fullName: current.full_name },
          meta,
        });
      }),
  };
}

/** @typedef {ReturnType<typeof createCustomerService>} CustomerService */

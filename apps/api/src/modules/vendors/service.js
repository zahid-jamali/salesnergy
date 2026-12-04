// @ts-check
// Vendors and vendor contacts (goal 17). Vendors are a shared company list: ops.vendor.view and
// ops.vendor.manage are unscoped. Duplicate check: the same NTN is refused; a similar name, phone or
// email is a warning the user can confirm. Reuses customerNameKey and phoneKey from goal 13.
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { customerNameKey, phoneKey } from '@salesnergy/shared';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */

const notFound = () => new AppError('NOT_FOUND', 404, 'This vendor was not found.');
const contactNotFound = () => new AppError('NOT_FOUND', 404, 'This contact was not found.');
const conflict = () =>
  new AppError('VERSION_CONFLICT', 409, 'Someone else changed this vendor. Reload and try again.');
const archived = (what = 'changing it') =>
  new AppError('ARCHIVED', 409, `Restore this vendor before ${what}.`);

/** Fields a vendor update may change: API name -> column. */
const FIELDS = /** @type {const} */ ({
  name: 'name',
  ntn: 'ntn',
  strn: 'strn',
  phone: 'phone',
  email: 'email',
  website: 'website',
  city: 'city',
  address: 'address',
  paymentTermsDays: 'payment_terms_days',
  notes: 'notes',
});

/** @param {any} row */
function publicVendor(row) {
  return {
    id: row.id,
    name: row.name,
    ntn: row.ntn,
    strn: row.strn,
    phone: row.phone,
    email: row.email,
    website: row.website,
    city: row.city,
    address: row.address,
    paymentTermsDays: row.payment_terms_days,
    notes: row.notes,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** @param {any} row */
function publicContact(row) {
  return {
    id: row.id,
    vendorId: row.vendor_id,
    fullName: row.full_name,
    designation: row.designation,
    email: row.email,
    phone: row.phone,
    isPrimary: row.is_primary,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Friendly answers for constraints a concurrent request hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '23505') {
    if (err.constraint === 'vendors_tenant_ntn_key') {
      return new AppError('NTN_TAKEN', 409, 'Another vendor already has this NTN.');
    }
    if (err.constraint === 'vendor_contacts_one_primary_key') {
      return new AppError('CONFLICT', 409, 'Someone else changed the main contact. Reload it.');
    }
    return conflict();
  }
  return err;
}

/** @param {{ db: import('knex').Knex }} deps */
export function createVendorService({ db, transaction = null }) {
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
      throw mapDbError(err);
    }
  };

  /**
   * @param {Trx} trx
   * @param {{ nameKey?: string | null, phoneKey?: string | null, email?: string | null, ntn?: string | null }} f
   * @param {{ excludeId?: string | null, confirmDuplicate?: boolean }} opts
   */
  async function checkDuplicates(trx, f, { excludeId = null, confirmDuplicate = false } = {}) {
    if (f.ntn) {
      const match = await repo.findByNtn(trx, f.ntn, excludeId);
      if (match) {
        throw new AppError('NTN_TAKEN', 409, `Vendor "${match.name}" already has this NTN.`);
      }
    }
    if (confirmDuplicate || !(f.nameKey || f.phoneKey || f.email)) return;
    const matches = await repo.findSimilar(trx, f, excludeId);
    if (matches.length > 0) {
      throw new AppError('DUPLICATE_WARNING', 409, 'A similar vendor already exists.', {
        matches: matches.map((m) => ({ id: m.id, name: m.name, status: m.status })),
      });
    }
  }

  /** @param {Trx} trx @param {AuthContext} auth @param {string} action @param {string} id @param {RequestMeta} meta @param {{ oldValues?: object, newValues?: object }} [values] */
  const audit = (trx, auth, action, id, meta, values = {}) =>
    recordAudit(trx, auth.tenantId, {
      actorUserId: auth.userId,
      action,
      entityType: 'vendor',
      entityId: id,
      meta,
      ...values,
    });

  /** A vendor that exists and is active, locked. @param {Trx} trx @param {string} id @param {string} what */
  async function activeVendor(trx, id, what) {
    const v = await repo.lockVendor(trx, id);
    if (!v) throw notFound();
    if (v.status === 'archived') throw archived(what);
    return v;
  }

  return {
    /** @param {AuthContext} auth @param {any} q */
    list: (auth, q) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listVendors(trx, q);
        return {
          data: rows.map(publicVendor),
          meta: { page: q.page, pageSize: q.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) =>
      inTenant(auth, async (trx) => {
        const row = await repo.getVendor(trx, id);
        if (!row) throw notFound();
        const contacts = await repo.getContacts(trx, id);
        return { ...publicVendor(row), contacts: contacts.map(publicContact) };
      }),

    /** @param {AuthContext} auth @param {any} input @param {RequestMeta} meta */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        const nameKey = customerNameKey(input.name);
        const pKey = phoneKey(input.phone) ?? null;
        await checkDuplicates(
          trx,
          { nameKey, phoneKey: pKey, email: input.email, ntn: input.ntn },
          { confirmDuplicate: input.confirmDuplicate },
        );
        const row = await repo.insertVendor(trx, {
          tenant_id: auth.tenantId,
          name: input.name,
          name_key: nameKey,
          ntn: input.ntn ?? null,
          strn: input.strn ?? null,
          phone: input.phone ?? null,
          phone_key: pKey,
          email: input.email ?? null,
          website: input.website ?? null,
          city: input.city ?? null,
          address: input.address ?? null,
          payment_terms_days: input.paymentTermsDays ?? 0,
          notes: input.notes ?? null,
          created_by: auth.userId,
        });
        await audit(trx, auth, 'vendor.created', row.id, meta, {
          newValues: { name: row.name, ntn: row.ntn },
        });
        return { ...publicVendor(row), contacts: [] };
      }),

    /** @param {AuthContext} auth @param {string} id @param {any} input @param {RequestMeta} meta */
    update: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const existing = await activeVendor(trx, id, 'editing it');
        if (existing.version !== input.version) throw conflict();

        /** @type {Record<string, unknown>} */
        const patch = {};
        /** @type {Record<string, unknown>} */
        const oldValues = {};
        /** @type {Record<string, unknown>} */
        const newValues = {};
        for (const [field, column] of Object.entries(FIELDS)) {
          if (input[field] === undefined || input[field] === existing[column]) continue;
          patch[column] = input[field];
          oldValues[field] = existing[column];
          newValues[field] = input[field];
        }
        /** @type {{ nameKey?: string, phoneKey?: string | null, email?: string | null, ntn?: string | null }} */
        const dup = {};
        if ('name' in patch) {
          patch.name_key = customerNameKey(input.name);
          if (patch.name_key !== existing.name_key)
            dup.nameKey = /** @type {string} */ (patch.name_key);
        }
        if ('phone' in patch) {
          patch.phone_key = phoneKey(input.phone) ?? null;
          if (patch.phone_key !== existing.phone_key) {
            dup.phoneKey = /** @type {string | null} */ (patch.phone_key);
          }
        }
        if ('email' in patch) dup.email = input.email;
        if ('ntn' in patch) dup.ntn = input.ntn;
        await checkDuplicates(trx, dup, {
          excludeId: id,
          confirmDuplicate: input.confirmDuplicate,
        });

        const updated = await repo.updateVendor(trx, id, input.version, patch);
        if (!updated) throw conflict();
        await audit(trx, auth, 'vendor.updated', id, meta, { oldValues, newValues });
        return publicVendor(updated);
      }),

    /**
     * Archives or restores a vendor at the expected version.
     * @param {AuthContext} auth @param {string} id @param {'active' | 'archived'} status
     * @param {number} version @param {RequestMeta} meta
     */
    setStatus: (auth, id, status, version, meta) =>
      inTenant(auth, async (trx) => {
        const existing = await repo.lockVendor(trx, id);
        if (!existing) throw notFound();
        if (existing.version !== version) throw conflict();
        if (existing.status === status) return publicVendor(existing);
        const updated = await repo.updateVendor(trx, id, version, { status });
        if (!updated) throw conflict();
        await audit(
          trx,
          auth,
          status === 'archived' ? 'vendor.archived' : 'vendor.restored',
          id,
          meta,
          { oldValues: { status: existing.status }, newValues: { status } },
        );
        return publicVendor(updated);
      }),

    /** @param {AuthContext} auth @param {string} vendorId @param {any} input @param {RequestMeta} meta */
    addContact: (auth, vendorId, input, meta) =>
      inTenant(auth, async (trx) => {
        await activeVendor(trx, vendorId, 'adding contacts');
        if (input.isPrimary) await repo.clearPrimary(trx, vendorId);
        const row = await repo.insertContact(trx, {
          tenant_id: auth.tenantId,
          vendor_id: vendorId,
          full_name: input.fullName,
          designation: input.designation ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          is_primary: Boolean(input.isPrimary),
          notes: input.notes ?? null,
          created_by: auth.userId,
        });
        await audit(trx, auth, 'vendor_contact.created', vendorId, meta, {
          newValues: { contactId: row.id, fullName: row.full_name, isPrimary: row.is_primary },
        });
        return publicContact(row);
      }),

    /** @param {AuthContext} auth @param {string} vendorId @param {string} contactId @param {any} input @param {RequestMeta} meta */
    updateContact: (auth, vendorId, contactId, input, meta) =>
      inTenant(auth, async (trx) => {
        await activeVendor(trx, vendorId, 'changing contacts');
        const existing = await repo.getContact(trx, vendorId, contactId);
        if (!existing) throw contactNotFound();
        if (input.isPrimary && !existing.is_primary) await repo.clearPrimary(trx, vendorId);
        const updated = await repo.updateContact(trx, vendorId, contactId, {
          full_name: input.fullName,
          designation: input.designation ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          is_primary: Boolean(input.isPrimary),
          notes: input.notes ?? null,
        });
        if (!updated) throw contactNotFound();
        await audit(trx, auth, 'vendor_contact.updated', vendorId, meta, {
          oldValues: { contactId, fullName: existing.full_name, isPrimary: existing.is_primary },
          newValues: { contactId, fullName: updated.full_name, isPrimary: updated.is_primary },
        });
        return publicContact(updated);
      }),

    /** @param {AuthContext} auth @param {string} vendorId @param {string} contactId @param {RequestMeta} meta */
    deleteContact: (auth, vendorId, contactId, meta) =>
      inTenant(auth, async (trx) => {
        const existing = await repo.getContact(trx, vendorId, contactId);
        if (!existing) throw contactNotFound();
        await repo.deleteContact(trx, vendorId, contactId);
        await audit(trx, auth, 'vendor_contact.deleted', vendorId, meta, {
          oldValues: { contactId, fullName: existing.full_name },
        });
      }),
  };
}

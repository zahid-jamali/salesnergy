// @ts-check
// SQL for vendors and vendor contacts (goal 17). Always called inside withTenant, so RLS keeps every
// query inside one company. Vendors are a shared company list (ops.vendor.* is unscoped).

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * @param {Trx} trx
 * @param {{ search?: string, status: string, page: number, pageSize: number }} q
 */
export async function listVendors(trx, q) {
  const qb = trx('vendors');
  if (q.status !== 'all') qb.where({ status: q.status });
  if (q.search) {
    const pattern = likeText(q.search);
    qb.where((w) => {
      w.whereILike('name', pattern)
        .orWhereILike('ntn', pattern)
        .orWhereILike('email', pattern)
        .orWhereILike('phone', pattern);
    });
  }
  const [{ n }] = await qb.clone().count('* as n');
  const rows = await qb
    .select('*')
    .orderBy([
      { column: 'name', order: 'asc' },
      { column: 'id', order: 'asc' },
    ])
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(n) };
}

/** @param {Trx} trx @param {string} id */
export const getVendor = (trx, id) =>
  trx('vendors')
    .where({ id })
    .first()
    .then((r) => r ?? null);

/** The vendor row, locked for this transaction. @param {Trx} trx @param {string} id */
export const lockVendor = (trx, id) =>
  trx('vendors')
    .where({ id })
    .forUpdate()
    .first()
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} vendorId */
export const getContacts = (trx, vendorId) =>
  trx('vendor_contacts')
    .where({ vendor_id: vendorId })
    .orderBy([
      { column: 'is_primary', order: 'desc' },
      { column: 'full_name', order: 'asc' },
    ]);

/** Another vendor with this NTN. @param {Trx} trx @param {string} ntn @param {string | null} excludeId */
export function findByNtn(trx, ntn, excludeId) {
  const qb = trx('vendors').where({ ntn });
  if (excludeId) qb.whereNot({ id: excludeId });
  return qb.first('id', 'name').then((r) => r ?? null);
}

/**
 * Up to 5 vendors with the same name key, phone key or email.
 * @param {Trx} trx
 * @param {{ nameKey?: string | null, phoneKey?: string | null, email?: string | null }} f
 * @param {string | null} excludeId
 */
export function findSimilar(trx, f, excludeId) {
  const qb = trx('vendors')
    .where((w) => {
      if (f.nameKey) w.orWhere('name_key', f.nameKey);
      if (f.phoneKey) w.orWhere('phone_key', f.phoneKey);
      if (f.email) w.orWhereRaw('lower(email) = ?', [f.email.toLowerCase()]);
    })
    .select('id', 'name', 'status')
    .limit(5);
  if (excludeId) qb.whereNot({ id: excludeId });
  return qb;
}

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertVendor = async (trx, row) =>
  (await trx('vendors').insert(row).returning('*'))[0];

/**
 * Updates a vendor only when its version is still `version`, and bumps the version.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 */
export const updateVendor = async (trx, id, version, patch) =>
  (
    await trx('vendors')
      .where({ id, version })
      .update({ ...patch, version: version + 1, updated_at: trx.fn.now() })
      .returning('*')
  )[0] ?? null;

/** @param {Trx} trx @param {string} vendorId @param {string} contactId */
export const getContact = (trx, vendorId, contactId) =>
  trx('vendor_contacts')
    .where({ id: contactId, vendor_id: vendorId })
    .first()
    .then((r) => r ?? null);

/** @param {Trx} trx @param {string} vendorId */
export const clearPrimary = (trx, vendorId) =>
  trx('vendor_contacts')
    .where({ vendor_id: vendorId, is_primary: true })
    .update({ is_primary: false, updated_at: trx.fn.now() });

/** @param {Trx} trx @param {Record<string, unknown>} row */
export const insertContact = async (trx, row) =>
  (await trx('vendor_contacts').insert(row).returning('*'))[0];

/** @param {Trx} trx @param {string} vendorId @param {string} contactId @param {Record<string, unknown>} patch */
export const updateContact = async (trx, vendorId, contactId, patch) =>
  (
    await trx('vendor_contacts')
      .where({ id: contactId, vendor_id: vendorId })
      .update({ ...patch, updated_at: trx.fn.now() })
      .returning('*')
  )[0] ?? null;

/** @param {Trx} trx @param {string} vendorId @param {string} contactId */
export const deleteContact = (trx, vendorId, contactId) =>
  trx('vendor_contacts').where({ id: contactId, vendor_id: vendorId }).del();

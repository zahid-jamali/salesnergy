// @ts-check
// SQL for customers and their contact people (goal 13). Always called inside withTenant, so RLS keeps every
// query inside one company. Scope (which owners the user may see) is applied by the caller's ownerIds.

/** @typedef {import('knex').Knex.Transaction} Trx */

const CUSTOMER_FIELDS = [
  'c.id',
  'c.owner_id',
  'c.name',
  'c.ntn',
  'c.strn',
  'c.phone',
  'c.email',
  'c.website',
  'c.industry',
  'c.city',
  'c.address',
  'c.notes',
  'c.status',
  'c.version',
  'c.created_at',
  'c.updated_at',
  'o.full_name as owner_name',
  'pc.id as pc_id',
  'pc.full_name as pc_full_name',
  'pc.phone as pc_phone',
  'pc.email as pc_email',
];

const CONTACT_FIELDS = [
  'id',
  'customer_id',
  'full_name',
  'designation',
  'email',
  'phone',
  'is_primary',
  'notes',
];

/** Escapes LIKE wildcards so user input is matched literally. @param {string} s */
const likeText = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

/** @param {Trx} trx */
const customersWithOwner = (trx) =>
  trx('customers as c')
    .join('users as o', 'o.id', 'c.owner_id')
    .leftJoin('customer_contacts as pc', function () {
      this.on('pc.customer_id', 'c.id').andOnVal('pc.is_primary', true);
    });

/**
 * @param {Trx} trx
 * @param {{ ownerIds: string[] | null, search?: string, searchPhoneKey?: string | null, status: string,
 *   ownerId?: string, page: number, pageSize: number }} q
 */
export async function listCustomers(trx, q) {
  const base = trx('customers as c').where('c.status', q.status);
  if (q.ownerIds) base.whereIn('c.owner_id', q.ownerIds);
  if (q.ownerId) base.where('c.owner_id', q.ownerId);
  if (q.search) {
    const pattern = likeText(q.search);
    base.where((w) => {
      for (const col of ['c.name', 'c.ntn', 'c.phone', 'c.email', 'c.city']) {
        w.orWhereILike(col, pattern);
      }
      if (q.searchPhoneKey) w.orWhereLike('c.phone_key', likeText(q.searchPhoneKey));
    });
  }
  const total = Number((await base.clone().count({ n: '*' }).first())?.n ?? 0);
  const ids = base
    .clone()
    .select('c.id')
    .orderByRaw('lower(c.name), c.id')
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  const rows = await customersWithOwner(trx)
    .whereIn('c.id', ids)
    .select(CUSTOMER_FIELDS)
    .orderByRaw('lower(c.name), c.id');
  return { rows, total };
}

/** @param {Trx} trx @param {string} id */
export function getCustomer(trx, id) {
  return customersWithOwner(trx).where('c.id', id).first(CUSTOMER_FIELDS);
}

/** Locks the customer row so contact and owner changes of one customer run one after another. @param {Trx} trx @param {string} id */
export function lockCustomer(trx, id) {
  return trx('customers').where({ id }).forUpdate().first('id', 'owner_id', 'status', 'version');
}

/**
 * Possible duplicates in the whole company (all owners, active and archived).
 * @param {Trx} trx
 * @param {{ nameKey?: string | null, phoneKey?: string | null, email?: string | null, ntn?: string | null,
 *   excludeId?: string }} q
 */
export async function findDuplicates(trx, q) {
  if (!q.nameKey && !q.phoneKey && !q.email && !q.ntn) return [];
  const query = trx('customers as c')
    .join('users as o', 'o.id', 'c.owner_id')
    .where((w) => {
      if (q.nameKey) w.orWhere('c.name_key', q.nameKey);
      if (q.phoneKey) w.orWhere('c.phone_key', q.phoneKey);
      if (q.email) w.orWhereRaw('lower(c.email) = ?', [q.email.toLowerCase()]);
      if (q.ntn) w.orWhere('c.ntn', q.ntn);
    })
    .select(
      'c.id',
      'c.name',
      'c.name_key',
      'c.phone_key',
      'c.email',
      'c.ntn',
      'c.status',
      'o.full_name as owner_name',
    )
    .orderByRaw('lower(c.name), c.id')
    .limit(20);
  if (q.excludeId) query.whereNot('c.id', q.excludeId);
  return query;
}

/** @param {Trx} trx @param {Record<string, unknown>} row */
export async function insertCustomer(trx, row) {
  const [created] = await trx('customers').insert(row).returning('id');
  return /** @type {string} */ (created.id);
}

/**
 * Updates only when the version still matches; returns false if someone else changed it first.
 * @param {Trx} trx @param {string} id @param {number} version @param {Record<string, unknown>} patch
 */
export async function updateCustomer(trx, id, version, patch) {
  const n = await trx('customers')
    .where({ id, version })
    .update({ ...patch, version: version + 1, updated_at: trx.fn.now() });
  return n === 1;
}

/** An active person of the company (who can own customers). @param {Trx} trx @param {string} id */
export function getActiveUser(trx, id) {
  return trx('users')
    .where({ id, status: 'active' })
    .whereNull('deleted_at')
    .first('id', 'full_name');
}

// ---- Contact people ------------------------------------------------------------------------------

/** @param {Trx} trx @param {string} customerId */
export function listContacts(trx, customerId) {
  return trx('customer_contacts')
    .where({ customer_id: customerId })
    .select(CONTACT_FIELDS)
    .orderBy([
      { column: 'is_primary', order: 'desc' },
      { column: 'created_at', order: 'asc' },
      { column: 'id', order: 'asc' },
    ]);
}

/** @param {Trx} trx @param {string} customerId @param {string} contactId */
export function getContact(trx, customerId, contactId) {
  return trx('customer_contacts')
    .where({ id: contactId, customer_id: customerId })
    .first(CONTACT_FIELDS);
}

/** @param {Trx} trx @param {string} customerId */
export async function countContacts(trx, customerId) {
  return Number(
    (await trx('customer_contacts').where({ customer_id: customerId }).count({ n: '*' }).first())
      ?.n ?? 0,
  );
}

/** @param {Trx} trx @param {string} customerId */
export function clearPrimary(trx, customerId) {
  return trx('customer_contacts')
    .where({ customer_id: customerId, is_primary: true })
    .update({ is_primary: false, updated_at: trx.fn.now() });
}

/** @param {Trx} trx @param {Record<string, unknown>} row */
export async function insertContact(trx, row) {
  const [created] = await trx('customer_contacts').insert(row).returning(CONTACT_FIELDS);
  return created;
}

/** @param {Trx} trx @param {string} contactId @param {Record<string, unknown>} patch */
export async function updateContact(trx, contactId, patch) {
  const [row] = await trx('customer_contacts')
    .where({ id: contactId })
    .update({ ...patch, updated_at: trx.fn.now() })
    .returning(CONTACT_FIELDS);
  return row;
}

/** @param {Trx} trx @param {string} contactId */
export function deleteContact(trx, contactId) {
  return trx('customer_contacts').where({ id: contactId }).del();
}

/** The oldest remaining contact becomes primary when the primary one is removed. @param {Trx} trx @param {string} customerId */
export async function promoteOldestContact(trx, customerId) {
  const next = await trx('customer_contacts')
    .where({ customer_id: customerId })
    .orderBy([
      { column: 'created_at', order: 'asc' },
      { column: 'id', order: 'asc' },
    ])
    .first('id');
  if (next) await updateContact(trx, next.id, { is_primary: true });
}

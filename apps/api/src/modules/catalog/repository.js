// @ts-check
// SQL for brands and products (goal 13). Always called inside withTenant, so RLS limits every query to
// the signed-in company. Money columns come back from pg as exact text and are never parsed to numbers.

/** @typedef {import('knex').Knex.Transaction} Trx */

/** Escapes LIKE wildcards so a search for "50%" means the text "50%". @param {string} text */
export const likePattern = (text) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- Brands --------------------------------------------------------------------------------------

/** All brands with how many products use each, name order. @param {Trx} trx */
export function listBrands(trx) {
  return trx('brands')
    .leftJoin('products', 'products.brand_id', 'brands.id')
    .groupBy('brands.id')
    .select('brands.id', 'brands.name', 'brands.is_active')
    .count({ product_count: 'products.id' })
    .orderByRaw('lower(brands.name), brands.id');
}

/** @param {Trx} trx @param {string} id */
export async function getBrand(trx, id) {
  const row = await trx('brands')
    .leftJoin('products', 'products.brand_id', 'brands.id')
    .where('brands.id', id)
    .groupBy('brands.id')
    .select('brands.id', 'brands.name', 'brands.is_active')
    .count({ product_count: 'products.id' })
    .first();
  return row ?? null;
}

/** @param {Trx} trx @param {string} id */
export function lockBrand(trx, id) {
  return trx('brands').where({ id }).forUpdate().first();
}

/** @param {Trx} trx @param {string} name @param {string} [exceptId] */
export async function brandNameTaken(trx, name, exceptId) {
  const q = trx('brands').whereRaw('lower(btrim(name)) = lower(btrim(?))', [name]);
  if (exceptId) q.whereNot('id', exceptId);
  return Boolean(await q.first('id'));
}

/** @param {Trx} trx @param {{ tenant_id: string, name: string, created_by: string }} row */
export async function insertBrand(trx, row) {
  const [b] = await trx('brands').insert(row).returning('id');
  return b.id;
}

/** @param {Trx} trx @param {string} id @param {Record<string, unknown>} patch */
export function updateBrand(trx, id, patch) {
  return trx('brands')
    .where({ id })
    .update({ ...patch, updated_at: trx.fn.now() });
}

/** @param {Trx} trx @param {string} id */
export async function brandInUse(trx, id) {
  return Boolean(await trx('products').where({ brand_id: id }).first('id'));
}

/** @param {Trx} trx @param {string} id */
export function deleteBrand(trx, id) {
  return trx('brands').where({ id }).del();
}

// ---- Products ------------------------------------------------------------------------------------

const PRODUCT_FIELDS = [
  'products.id',
  'products.sku',
  'products.name',
  'products.description',
  'products.brand_id',
  'brands.name as brand_name',
  'products.unit',
  'products.sale_price',
  'products.cost_price',
  'products.currency',
  'products.tax_rate',
  'products.is_active',
  'products.created_at',
  'products.updated_at',
  'products.version',
];

/** @param {Trx} trx */
const productQuery = (trx) => trx('products').leftJoin('brands', 'brands.id', 'products.brand_id');

/**
 * @param {Trx} trx
 * @param {{ search?: string, brandId?: string, status: 'active' | 'inactive' | 'all', page: number, pageSize: number }} q
 */
export async function listProducts(trx, q) {
  const filtered = productQuery(trx);
  if (q.status !== 'all') filtered.where('products.is_active', q.status === 'active');
  if (q.brandId) filtered.where('products.brand_id', q.brandId);
  if (q.search) {
    const p = likePattern(q.search);
    filtered.where((w) =>
      w
        .whereRaw('products.name ilike ?', [p])
        .orWhereRaw('products.sku ilike ?', [p])
        .orWhereRaw('brands.name ilike ?', [p]),
    );
  }
  const [{ total }] = await filtered.clone().count({ total: '*' });
  const rows = await filtered
    .select(PRODUCT_FIELDS)
    .orderByRaw('lower(products.name), products.id')
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  return { rows, total: Number(total) };
}

/** @param {Trx} trx @param {string} id */
export async function getProduct(trx, id) {
  return (await productQuery(trx).where('products.id', id).first(PRODUCT_FIELDS)) ?? null;
}

/** @param {Trx} trx @param {string} id */
export function lockProduct(trx, id) {
  return trx('products').where({ id }).forUpdate().first();
}

/** @param {Trx} trx @param {string} sku @param {string} [exceptId] */
export async function skuTaken(trx, sku, exceptId) {
  const q = trx('products').whereRaw('lower(btrim(sku)) = lower(btrim(?))', [sku]);
  if (exceptId) q.whereNot('id', exceptId);
  return Boolean(await q.first('id'));
}

/** @param {Trx} trx @param {Record<string, unknown>} row */
export async function insertProduct(trx, row) {
  const [p] = await trx('products').insert(row).returning('id');
  return p.id;
}

/** @param {Trx} trx @param {string} id @param {Record<string, unknown>} patch */
export function updateProduct(trx, id, patch) {
  return trx('products')
    .where({ id })
    .update({ ...patch, version: trx.raw('version + 1'), updated_at: trx.fn.now() });
}

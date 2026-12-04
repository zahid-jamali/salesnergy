// @ts-check
// Brands and products with prices (goal 13). Contract: docs/planning/goal-13-plan.md.
// - Products are archived (isActive false), never deleted. A brand is deleted only when no product uses it.
// - Cost price is a field permission (catalog.product.cost): hidden without it, and sending it is 403.
// - Money stays exact decimal text end to end (validated by moneyText, stored as numeric(18,2)).
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { can, visibleFields } from '@salesnergy/permissions';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {Record<string, unknown>} Permissions effective permissions from res.locals.access */

const COST_KEY = 'catalog.product.cost';
const FIELD_RULES = Object.freeze({ costPrice: COST_KEY });

/** product field -> products column (costPrice handled separately for the audit log). */
const PRODUCT_COLUMNS = Object.freeze({
  sku: 'sku',
  name: 'name',
  description: 'description',
  brandId: 'brand_id',
  unit: 'unit',
  salePrice: 'sale_price',
  costPrice: 'cost_price',
  currency: 'currency',
  taxRate: 'tax_rate',
  isActive: 'is_active',
});

const notFound = (what) => new AppError('NOT_FOUND', 404, `This ${what} was not found.`);
const brandExists = () =>
  new AppError('BRAND_EXISTS', 409, 'A brand with this name already exists.');
const skuTaken = () =>
  new AppError('SKU_TAKEN', 409, 'Another product already uses this SKU. Use a different one.');
const brandInUse = () =>
  new AppError(
    'BRAND_IN_USE',
    409,
    'Products use this brand, so it cannot be deleted. Make it inactive instead.',
  );
const costForbidden = () =>
  new AppError('FORBIDDEN', 403, 'You do not have permission to see or change cost prices.');

/** Database rule violations that a race past the checks can still hit. @param {unknown} err */
function mapDbError(err) {
  const e = /** @type {{ code?: string, constraint?: string }} */ (err);
  if (e?.code === '23505' && e.constraint === 'brands_tenant_name_key') throw brandExists();
  if (e?.code === '23505' && e.constraint === 'products_tenant_sku_key') throw skuTaken();
  if (e?.code === '23503' && e.constraint === 'products_brand_fkey') throw brandInUse();
  throw err;
}

/** @param {any} b */
const publicBrand = (b) => ({
  id: b.id,
  name: b.name,
  isActive: b.is_active,
  productCount: Number(b.product_count ?? 0),
});

/** @param {any} p @param {Permissions} perms */
const publicProduct = (p, perms) =>
  visibleFields(
    {
      id: p.id,
      sku: p.sku,
      name: p.name,
      description: p.description,
      brandId: p.brand_id,
      brandName: p.brand_name ?? null,
      unit: p.unit,
      salePrice: p.sale_price,
      costPrice: p.cost_price,
      currency: p.currency,
      taxRate: p.tax_rate,
      isActive: p.is_active,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
      version: p.version,
    },
    /** @type {any} */ (perms),
    FIELD_RULES,
  );

/** Audit values never carry the cost price. @param {any} row */
const auditValues = (row) => ({
  sku: row.sku,
  name: row.name,
  description: row.description,
  brandId: row.brand_id,
  unit: row.unit,
  salePrice: row.sale_price,
  currency: row.currency,
  taxRate: row.tax_rate,
  isActive: row.is_active,
});

/** @param {{ db: import('knex').Knex }} deps */
export function createCatalogService({ db, transaction = null }) {
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: import('knex').Knex.Transaction) => Promise<T>} fn
   */
  const inTenant = async (auth, fn) => {
    try {
      if (transaction) return await transaction.transaction(fn);
      return await runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
        withTenant(db, fn),
      );
    } catch (err) {
      return mapDbError(err);
    }
  };

  /** RLS hides other companies' brands, so a foreign id is simply not found. @param {import('knex').Knex.Transaction} trx @param {string | null} brandId */
  async function checkBrand(trx, brandId) {
    if (brandId && !(await repo.getBrand(trx, brandId))) throw notFound('brand');
  }

  /** @param {import('knex').Knex.Transaction} trx @param {string} id */
  async function loadProduct(trx, id) {
    const row = await repo.getProduct(trx, id);
    if (!row) throw notFound('product');
    return row;
  }

  return {
    // ---- Brands ----------------------------------------------------------------------------------

    /** @param {AuthContext} auth */
    listBrands: (auth) =>
      inTenant(auth, async (trx) => (await repo.listBrands(trx)).map(publicBrand)),

    /** @param {AuthContext} auth @param {{ name: string }} input @param {RequestMeta} meta */
    createBrand: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        if (await repo.brandNameTaken(trx, input.name)) throw brandExists();
        const id = await repo.insertBrand(trx, {
          tenant_id: auth.tenantId,
          name: input.name,
          created_by: auth.userId,
        });
        await recordAudit(trx, auth.tenantId, {
          action: 'brand.created',
          actorUserId: auth.userId,
          entityType: 'brand',
          entityId: id,
          newValues: { name: input.name },
          meta,
        });
        return publicBrand(await repo.getBrand(trx, id));
      }),

    /**
     * @param {AuthContext} auth @param {string} id
     * @param {{ name?: string, isActive?: boolean }} input @param {RequestMeta} meta
     */
    updateBrand: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const current = await repo.lockBrand(trx, id);
        if (!current) throw notFound('brand');
        if (input.name !== undefined && (await repo.brandNameTaken(trx, input.name, id))) {
          throw brandExists();
        }
        /** @type {Record<string, unknown>} */
        const patch = {};
        if (input.name !== undefined) patch.name = input.name;
        if (input.isActive !== undefined) patch.is_active = input.isActive;
        await repo.updateBrand(trx, id, patch);
        await recordAudit(trx, auth.tenantId, {
          action: 'brand.updated',
          actorUserId: auth.userId,
          entityType: 'brand',
          entityId: id,
          oldValues: { name: current.name, isActive: current.is_active },
          newValues: {
            name: input.name ?? current.name,
            isActive: input.isActive ?? current.is_active,
          },
          meta,
        });
        return publicBrand(await repo.getBrand(trx, id));
      }),

    /** @param {AuthContext} auth @param {string} id @param {RequestMeta} meta */
    deleteBrand: (auth, id, meta) =>
      inTenant(auth, async (trx) => {
        const current = await repo.lockBrand(trx, id);
        if (!current) throw notFound('brand');
        if (await repo.brandInUse(trx, id)) throw brandInUse();
        await repo.deleteBrand(trx, id);
        await recordAudit(trx, auth.tenantId, {
          action: 'brand.deleted',
          actorUserId: auth.userId,
          entityType: 'brand',
          entityId: id,
          oldValues: { name: current.name, isActive: current.is_active },
          meta,
        });
      }),

    // ---- Products --------------------------------------------------------------------------------

    /**
     * @param {AuthContext} auth @param {Permissions} perms
     * @param {{ search?: string, brandId?: string, status: 'active' | 'inactive' | 'all', page: number, pageSize: number }} query
     */
    listProducts: (auth, perms, query) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listProducts(trx, query);
        return {
          data: rows.map((r) => publicProduct(r, perms)),
          page: { page: query.page, pageSize: query.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {Permissions} perms @param {string} id */
    getProduct: (auth, perms, id) =>
      inTenant(auth, async (trx) => publicProduct(await loadProduct(trx, id), perms)),

    /**
     * @param {AuthContext} auth @param {Permissions} perms
     * @param {Record<string, any>} input validated by createProductSchema
     * @param {{ costSent: boolean }} options costSent: the request body named costPrice (even null)
     * @param {RequestMeta} meta
     */
    createProduct: (auth, perms, input, { costSent }, meta) => {
      if (costSent && !can(/** @type {any} */ (perms), COST_KEY)) throw costForbidden();
      return inTenant(auth, async (trx) => {
        await checkBrand(trx, input.brandId);
        if (input.sku && (await repo.skuTaken(trx, input.sku))) throw skuTaken();
        /** @type {Record<string, unknown>} */
        const row = { tenant_id: auth.tenantId, created_by: auth.userId };
        for (const [field, column] of Object.entries(PRODUCT_COLUMNS)) {
          if (field === 'isActive') continue;
          if (field === 'costPrice' && !costSent) continue;
          row[column] = input[field];
        }
        const id = await repo.insertProduct(trx, row);
        const saved = await loadProduct(trx, id);
        await recordAudit(trx, auth.tenantId, {
          action: 'product.created',
          actorUserId: auth.userId,
          entityType: 'product',
          entityId: id,
          // The cost itself stays out of the log; only whether one was set.
          newValues: { ...auditValues(saved), costPriceSet: saved.cost_price !== null },
          meta,
        });
        return publicProduct(saved, perms);
      });
    },

    /**
     * @param {AuthContext} auth @param {Permissions} perms @param {string} id
     * @param {Record<string, any> & { version: number }} input validated by updateProductSchema
     * @param {RequestMeta} meta
     */
    updateProduct: (auth, perms, id, input, meta) => {
      if ('costPrice' in input && !can(/** @type {any} */ (perms), COST_KEY)) {
        throw costForbidden();
      }
      return inTenant(auth, async (trx) => {
        const locked = await repo.lockProduct(trx, id);
        if (!locked) throw notFound('product');
        if (locked.version !== input.version) {
          throw new AppError(
            'VERSION_CONFLICT',
            409,
            'Someone else changed this product just now. Reload and try again.',
          );
        }
        if (input.brandId !== undefined) await checkBrand(trx, input.brandId);
        if (input.sku && (await repo.skuTaken(trx, input.sku, id))) throw skuTaken();
        const before = await loadProduct(trx, id);
        /** @type {Record<string, unknown>} */
        const patch = {};
        for (const [field, column] of Object.entries(PRODUCT_COLUMNS)) {
          if (input[field] !== undefined) patch[column] = input[field];
        }
        await repo.updateProduct(trx, id, patch);
        const after = await loadProduct(trx, id);

        const oldValues = auditValues(before);
        const newValues = auditValues(after);
        const changed = Object.keys(newValues).filter(
          (k) => String(oldValues[k]) !== String(newValues[k]),
        );
        let action = 'product.updated';
        if (before.is_active !== after.is_active) {
          action = after.is_active ? 'product.restored' : 'product.archived';
        }
        await recordAudit(trx, auth.tenantId, {
          action,
          actorUserId: auth.userId,
          entityType: 'product',
          entityId: id,
          oldValues: Object.fromEntries(changed.map((k) => [k, oldValues[k]])),
          newValues: {
            ...Object.fromEntries(changed.map((k) => [k, newValues[k]])),
            ...(before.cost_price !== after.cost_price ? { costPriceChanged: true } : {}),
          },
          meta,
        });
        return publicProduct(after, perms);
      });
    },
  };
}

/** @typedef {ReturnType<typeof createCatalogService>} CatalogService */

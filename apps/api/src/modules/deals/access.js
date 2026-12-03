// @ts-check
// Who may see and change a deal (goal 14). Shared by the deals module and the pipeline/timeline module
// so both apply the same rules: data scope follows the deal's owner; outside the view scope a deal is
// 404, inside view but outside manage it is 403. All functions run inside a tenant transaction.
import { AppError } from '../../lib/errors.js';

/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {Record<string, string[] | null>} Permissions */

export const dealNotFound = () => new AppError('NOT_FOUND', 404, 'This deal was not found.');
export const forbidden = (msg = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', 403, msg);

/**
 * @param {{ accessService: Pick<import('../access/service.js').AccessService, 'visibleUserIds'> }} deps
 */
export function createDealAccess({ accessService }) {
  /** True when the scopes cover records owned by ownerId. @param {Trx} trx @param {AuthContext} auth @param {string[] | null | undefined} scopes @param {string} ownerId */
  async function covers(trx, auth, scopes, ownerId) {
    if (!scopes?.length) return false;
    const ids = await accessService.visibleUserIds(trx, auth, /** @type {any} */ (scopes));
    return ids === null || ids.includes(ownerId);
  }

  return {
    covers,

    /** Owner ids the scopes cover; null = whole company. @param {Trx} trx @param {AuthContext} auth @param {string[]} scopes */
    visibleOwnerIds: (trx, auth, scopes) =>
      accessService.visibleUserIds(trx, auth, /** @type {any} */ (scopes)),

    /**
     * A deal the user may see with crm.deal.view; 404 otherwise.
     * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} id
     */
    async visibleDeal(trx, auth, perms, id) {
      const deal = await trx('deals').where({ id }).first();
      if (!deal || !(await covers(trx, auth, perms['crm.deal.view'], deal.owner_id))) {
        throw dealNotFound();
      }
      return deal;
    },

    /**
     * A deal the user may change with crm.deal.manage, locked for this transaction.
     * 404 when the user cannot even see it, 403 when they can see but not change it.
     * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} id
     */
    async writableDeal(trx, auth, perms, id) {
      const deal = await trx('deals').where({ id }).forUpdate().first();
      if (!deal) throw dealNotFound();
      if (!(await covers(trx, auth, perms['crm.deal.manage'], deal.owner_id))) {
        if (await covers(trx, auth, perms['crm.deal.view'], deal.owner_id)) throw forbidden();
        throw dealNotFound();
      }
      return deal;
    },

    /**
     * A customer the user may see with crm.customer.view (deals can only be made for those); 404 otherwise.
     * @param {Trx} trx @param {AuthContext} auth @param {Permissions} perms @param {string} customerId
     */
    async visibleCustomer(trx, auth, perms, customerId) {
      const c = await trx('customers').where({ id: customerId }).first();
      if (!c || !(await covers(trx, auth, perms['crm.customer.view'], c.owner_id))) {
        throw new AppError('NOT_FOUND', 404, 'This customer was not found.');
      }
      return c;
    },

    /**
     * The contact must belong to the customer (RLS keeps it inside the company).
     * @param {Trx} trx @param {string} customerId @param {string | null | undefined} contactId
     */
    async checkContact(trx, customerId, contactId) {
      if (!contactId) return null;
      const contact = await trx('customer_contacts')
        .where({ id: contactId, customer_id: customerId })
        .first();
      if (!contact) {
        throw new AppError('VALIDATION_FAILED', 400, 'Choose a contact person of this customer.');
      }
      return contact;
    },
  };
}

/** @typedef {ReturnType<typeof createDealAccess>} DealAccess */

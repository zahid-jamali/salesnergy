// @ts-check

/**
 * @param {import('knex').Knex} platformDb
 */
export function createPlatformPackagesRepo(platformDb) {
  return {
    async listPackages() {
      return platformDb('packages').select('*').orderBy('price_monthly', 'asc');
    },

    /** @param {string} code */
    async getPackageByCode(code) {
      return platformDb('packages').where({ code }).first();
    },

    /**
     * @param {{
     *   code: string,
     *   name: string,
     *   description?: string,
     *   priceMonthly: number | string,
     *   priceYearly: number | string,
     *   trialDays?: number,
     *   extraSeatPrice?: number | string,
     *   limits?: any,
     *   features?: any,
     *   actorId: string,
     * }} params
     */
    async createPackage({
      code,
      name,
      description,
      priceMonthly,
      priceYearly,
      trialDays,
      extraSeatPrice,
      limits,
      features,
      actorId,
    }) {
      return platformDb.transaction(async (trx) => {
        const [pkg] = await trx('packages')
          .insert({
            code,
            name,
            description: description ?? '',
            price_monthly: priceMonthly,
            price_yearly: priceYearly,
            trial_days: trialDays ?? 0,
            extra_seat_price: extraSeatPrice ?? 0,
            limits: limits ?? {},
            features: features ?? {},
          })
          .returning('*');

        await trx('platform_audit_log').insert({
          actor_platform_id: actorId,
          action: 'package.created',
          entity_type: 'package',
          entity_id: pkg.id,
          new_values: { code, name, priceMonthly, priceYearly },
        });

        return pkg;
      });
    },

    /**
     * @param {string} code
     * @param {{
     *   name?: string,
     *   description?: string,
     *   priceMonthly?: number | string,
     *   priceYearly?: number | string,
     *   trialDays?: number,
     *   extraSeatPrice?: number | string,
     *   limits?: any,
     *   features?: any,
     *   actorId: string,
     * }} params
     */
    async updatePackage(
      code,
      {
        name,
        description,
        priceMonthly,
        priceYearly,
        trialDays,
        extraSeatPrice,
        limits,
        features,
        actorId,
      },
    ) {
      return platformDb.transaction(async (trx) => {
        const current = await trx('packages').where({ code }).first();
        if (!current) return null;

        const updates = {};
        if (name !== undefined) updates.name = name;
        if (description !== undefined) updates.description = description;
        if (priceMonthly !== undefined) updates.price_monthly = priceMonthly;
        if (priceYearly !== undefined) updates.price_yearly = priceYearly;
        if (trialDays !== undefined) updates.trial_days = trialDays;
        if (extraSeatPrice !== undefined) updates.extra_seat_price = extraSeatPrice;
        if (limits !== undefined) updates.limits = limits;
        if (features !== undefined) updates.features = features;
        updates.updated_at = trx.raw('now()');

        const [updated] = await trx('packages').where({ code }).update(updates).returning('*');

        const auditUpdates = { ...updates };
        delete auditUpdates.updated_at;

        await trx('platform_audit_log').insert({
          actor_platform_id: actorId,
          action: 'package.updated',
          entity_type: 'package',
          entity_id: current.id,
          old_values: { name: current.name, price_monthly: current.price_monthly },
          new_values: auditUpdates,
        });

        return updated;
      });
    },
  };
}

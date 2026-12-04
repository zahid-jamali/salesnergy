// @ts-check
// Goal 18: delivery notes, proof of delivery, returns, serials and sales order status sync.
// Contract: docs/planning/goal-18-plan.md. Rules:
// - Locks are always taken in the same order: delivery note, sales order, products (sorted by id, through
//   stock-lock.js), then serial numbers. So parallel requests wait for each other instead of deadlocking.
// - Stock never goes below zero: a delivery uses checkStockChange; returns and cancellations take the
//   product's stock lock before writing the movement.
// - A product with any serial number is serial-tracked: every delivered unit names one in-stock serial of
//   that product, and every returned unit names one serial that was on that delivery line. Returned and
//   cancelled serials go back to in_stock.
// - A sales order counts as delivered as soon as goods are sent. Each status change from deliveries bumps
//   the order's version and is audited (sales_order.status_changed).
// - Delivery and return dates are not in the future (Asia/Karachi); a return is not before the delivery.
import Decimal from 'decimal.js';
import { runInTenantContext, withTenant } from '@salesnergy/db';
import { AppError } from '../../lib/errors.js';
import { recordAudit } from '../audit/service.js';
import { checkStockChange, lockProductStock } from '../stock/stock-lock.js';
import * as repo from './repository.js';

/** @typedef {{ userId: string, tenantId: string }} AuthContext */
/** @typedef {{ ip?: string, userAgent?: string, requestId?: string }} RequestMeta */
/** @typedef {import('knex').Knex.Transaction} Trx */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').dnListQuerySchema>} ListQuery */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').dnCreateSchema>} CreateInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').dnDeliverSchema>} DeliverInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').dnCancelSchema>} CancelInput */
/** @typedef {import('zod').infer<typeof import('@salesnergy/shared').dnReturnSchema>} ReturnInput */

/**
 * Sales order statuses that can take a new delivery note. An invoiced order (invoiced before delivery)
 * still takes deliveries for what is left; its status stays invoiced (it is not in SYNCED).
 */
const DELIVERABLE = ['confirmed', 'in_fulfilment', 'partially_delivered', 'invoiced'];
/** Sales order statuses whose status follows its deliveries. */
const SYNCED = ['confirmed', 'in_fulfilment', 'partially_delivered', 'delivered'];

const notFound = () => new AppError('NOT_FOUND', 404, 'This delivery note was not found.');
const orderNotFound = () => new AppError('NOT_FOUND', 404, 'This sales order was not found.');
const conflict = () =>
  new AppError(
    'VERSION_CONFLICT',
    409,
    'Someone else changed this delivery note. Reload it and try again.',
  );
const fileNotFound = () => new AppError('FILE_NOT_FOUND', 404, 'This file was not found.');

/** Friendly answers for constraints a concurrent or unusual request hit first. @param {any} err */
function mapDbError(err) {
  if (err?.code === '22003') {
    return new AppError('AMOUNT_TOO_LARGE', 400, 'A quantity is too large.');
  }
  if (err?.code === '23505') {
    if (err.constraint === 'delivery_notes_proof_file_key') {
      return new AppError(
        'FILE_ALREADY_LINKED',
        409,
        'This file is already the proof of another delivery.',
      );
    }
    return new AppError('CONFLICT', 409, 'Someone else changed this delivery note. Reload it.');
  }
  if (err?.code === '23503') {
    if (err.constraint === 'delivery_notes_file_fkey') return fileNotFound();
    return new AppError('NOT_FOUND', 404, 'Something on this delivery note was not found.');
  }
  if (err?.code === '23514') {
    return new AppError('CONFLICT', 409, 'Someone else changed this delivery note. Reload it.');
  }
  return err;
}

/** Exact decimal text with 3 places. @param {Decimal.Value} v */
const qty = (v) => new Decimal(v).toFixed(3);

/** List row: no receiver details (the detail shows them). @param {any} row */
const publicListRow = (row) => ({
  id: row.id,
  number: row.number,
  salesOrderId: row.sales_order_id,
  salesOrderNumber: row.sales_order_number ?? null,
  customerName: row.customer_name ?? null,
  status: row.status,
  deliveryDate: row.delivery_date,
  deliveryAddress: row.delivery_address,
  driverName: row.driver_name,
  vehicleNo: row.vehicle_no,
  notes: row.notes,
  deliveredAt: row.delivered_at,
  cancelledAt: row.cancelled_at,
  cancelReason: row.cancel_reason,
  version: row.version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * Checks that the serial numbers given for `quantity` units are exactly one per unit.
 * @param {string} quantity @param {string[]} serials @param {string} description
 */
function requireOneSerialPerUnit(quantity, serials, description) {
  const q = new Decimal(quantity);
  if (!q.isInteger() || serials.length !== q.toNumber()) {
    throw new AppError(
      'SERIAL_COUNT_MISMATCH',
      400,
      `Enter exactly one serial number for each unit of "${description}".`,
    );
  }
}

/** @param {string} description */
const serialsNotTracked = (description) =>
  new AppError(
    'SERIALS_NOT_TRACKED',
    400,
    `"${description}" has no serial numbers. Leave the serial numbers empty.`,
  );

/** @param {{ db: import('knex').Knex }} deps */
export function createDeliveryNoteService({ db }) {
  /**
   * @template T
   * @param {AuthContext} auth @param {(trx: Trx) => Promise<T>} fn
   */
  const inTenant = async (auth, fn) => {
    try {
      return await runInTenantContext({ tenantId: auth.tenantId, userId: auth.userId }, () =>
        withTenant(db, fn),
      );
    } catch (err) {
      throw mapDbError(err);
    }
  };

  /** @param {Trx} trx @param {AuthContext} auth @param {string} action @param {string} entityType @param {string} entityId @param {Record<string, unknown> | undefined} oldValues @param {Record<string, unknown>} newValues @param {RequestMeta} [meta] */
  const audit = (trx, auth, action, entityType, entityId, oldValues, newValues, meta) =>
    recordAudit(trx, auth.tenantId, {
      action,
      actorUserId: auth.userId,
      entityType,
      entityId,
      oldValues,
      newValues,
      meta,
    });

  /** The detail object (lines, serials, returns). @param {Trx} trx @param {string} id */
  async function loadDetail(trx, id) {
    const row = await repo.getNote(trx, id);
    if (!row) throw notFound();
    const lines = await repo.getNoteLines(trx, id);
    const serials = await repo.getLineSerials(
      trx,
      lines.map((l) => l.id),
    );
    /** @type {Map<string, Array<{ serialNumber: string, returned: boolean }>>} */
    const serialsByLine = new Map();
    for (const s of serials) {
      const list = serialsByLine.get(s.delivery_note_line_id) ?? [];
      list.push({ serialNumber: s.serial_number, returned: s.returned });
      serialsByLine.set(s.delivery_note_line_id, list);
    }
    const returns = await repo.getReturns(trx, id);
    return {
      ...publicListRow(row),
      receiverName: row.receiver_name,
      receiverPhone: row.receiver_phone,
      proofNotes: row.proof_notes,
      proofFileId: row.proof_file_id,
      proofFileName: row.proof_file_name ?? null,
      lines: lines.map((l) => ({
        id: l.id,
        salesOrderLineId: l.sales_order_line_id,
        productId: l.product_id,
        productName: l.product_name,
        sku: l.sku,
        description: l.description,
        quantity: l.quantity,
        returnedQuantity: l.returned_quantity,
        unit: l.unit,
        serials: serialsByLine.get(l.id) ?? [],
      })),
      returns: returns.map((r) => ({
        id: r.id,
        returnDate: r.return_date,
        reason: r.reason,
        createdByName: r.created_by_name,
        createdAt: r.created_at,
      })),
    };
  }

  /**
   * Moves the sales order's status after its deliveries changed. Delivered as soon as everything is sent;
   * partly delivered when something is; with nothing out it goes back to in_fulfilment when a purchase
   * order is linked, otherwise to confirmed. Bumps the version and writes an audit row on each change.
   * The order is already locked by the caller.
   * @param {Trx} trx @param {AuthContext} auth @param {string} orderId @param {RequestMeta} meta
   */
  async function syncOrderStatus(trx, auth, orderId, meta) {
    const so = await repo.lockOrder(trx, orderId);
    if (!so || !SYNCED.includes(so.status)) return;
    const lines = await repo.getOrderLines(trx, orderId);
    const net = await repo.netDeliveredByLine(trx, orderId);
    let anyOut = false;
    let allOut = lines.length > 0;
    for (const l of lines) {
      const out = new Decimal(net.get(l.id) ?? 0);
      if (out.gt(0)) anyOut = true;
      if (out.lt(l.quantity)) allOut = false;
    }
    let next = so.status;
    if (allOut) next = 'delivered';
    else if (anyOut) next = 'partially_delivered';
    else if (so.status === 'partially_delivered' || so.status === 'delivered') {
      next = (await repo.hasOpenPurchaseOrder(trx, orderId)) ? 'in_fulfilment' : 'confirmed';
    }
    if (next === so.status) return;
    if ((await repo.setOrderStatus(trx, orderId, so.version, next)) !== 1) {
      throw new AppError('CONFLICT', 409, 'Someone else changed this sales order. Reload it.');
    }
    await audit(
      trx,
      auth,
      'sales_order.status_changed',
      'sales_order',
      orderId,
      { status: so.status, version: so.version },
      { number: so.number, status: next, version: so.version + 1, cause: 'delivery' },
      meta,
    );
  }

  /**
   * Takes each product's stock lock in id order (so parallel requests cannot deadlock).
   * @param {Trx} trx @param {AuthContext} auth @param {Iterable<string>} productIds
   */
  async function lockProducts(trx, auth, productIds) {
    for (const productId of [...new Set(productIds)].sort()) {
      await lockProductStock(trx, auth.tenantId, productId);
    }
  }

  /**
   * A note locked for this transaction with its sales order locked next (always in this order), in one
   * of `statuses` and at `version` when given.
   * @param {Trx} trx @param {string} id @param {string[]} statuses @param {string} wrongStatus
   * @param {number} [version]
   */
  async function lockedNote(trx, id, statuses, wrongStatus, version) {
    const dn = await repo.lockNote(trx, id);
    if (!dn) throw notFound();
    await repo.lockOrder(trx, dn.sales_order_id);
    if (!statuses.includes(dn.status)) throw new AppError('INVALID_STATE', 409, wrongStatus);
    if (version !== undefined && dn.version !== version) throw conflict();
    return dn;
  }

  /**
   * The proof file, checked and tagged as this note's private file. Uploader only (403); a missing or
   * deleted file is 404; a file of another record is 409.
   * @param {Trx} trx @param {AuthContext} auth @param {string} fileId @param {string} noteId
   */
  async function attachProofFile(trx, auth, fileId, noteId) {
    const file = await repo.lockFile(trx, fileId);
    if (!file || file.deleted_at) throw fileNotFound();
    if (file.user_id !== auth.userId) {
      throw new AppError('FORBIDDEN', 403, 'You can only add files you uploaded yourself.');
    }
    const ownRecord = file.module === 'delivery_note' && file.record_id === noteId;
    if (
      (file.module !== null && !ownRecord) ||
      (await repo.fileProvesOtherNote(trx, fileId, noteId))
    ) {
      throw new AppError(
        'FILE_BELONGS_ELSEWHERE',
        409,
        'This file belongs to something else. Upload it again for this delivery.',
      );
    }
    await repo.tagFileForNote(trx, fileId, noteId);
  }

  /** Refuses a date after today in Pakistan. @param {Trx} trx @param {string} date @param {string} what */
  async function notInFuture(trx, date, what) {
    if (date > (await repo.today(trx))) {
      throw new AppError('DATE_IN_FUTURE', 400, `The ${what} date cannot be in the future.`);
    }
  }

  return {
    /** @param {AuthContext} auth @param {ListQuery} query */
    list: (auth, query) =>
      inTenant(auth, async (trx) => {
        const { rows, total } = await repo.listNotes(trx, query);
        return {
          data: rows.map(publicListRow),
          meta: { page: query.page, pageSize: query.pageSize, total },
        };
      }),

    /** @param {AuthContext} auth @param {string} id */
    get: (auth, id) => inTenant(auth, (trx) => loadDetail(trx, id)),

    /** @param {AuthContext} auth @param {CreateInput} input @param {RequestMeta} meta */
    create: (auth, input, meta) =>
      inTenant(auth, async (trx) => {
        await notInFuture(trx, input.deliveryDate, 'delivery');
        const so = await repo.lockOrder(trx, input.salesOrderId);
        if (!so) throw orderNotFound();
        if (!DELIVERABLE.includes(so.status)) {
          throw new AppError(
            'INVALID_STATE',
            409,
            'Only confirmed sales orders that are not fully delivered can be delivered.',
          );
        }
        const lineMap = new Map((await repo.getOrderLines(trx, so.id)).map((l) => [l.id, l]));
        const net = await repo.netDeliveredByLine(trx, so.id);
        const items = input.lines.map((item) => {
          const soLine = lineMap.get(item.salesOrderLineId);
          if (!soLine) throw new AppError('INVALID_LINE', 400, 'Sales order line not found.');
          const already = new Decimal(net.get(soLine.id) ?? 0);
          if (already.plus(item.quantity).gt(soLine.quantity)) {
            throw new AppError(
              'OVER_DELIVERY',
              400,
              `Cannot deliver ${item.quantity} of "${soLine.description}": ${qty(new Decimal(soLine.quantity).minus(already))} left to deliver.`,
            );
          }
          return { item, soLine };
        });

        const productIds = items.flatMap(({ soLine }) => soLine.product_id ?? []);
        const tracked = await repo.serialTrackedProducts(trx, [...new Set(productIds)]);
        for (const { item, soLine } of items) {
          if (soLine.product_id && tracked.has(soLine.product_id)) {
            requireOneSerialPerUnit(item.quantity, item.serialNumbers, soLine.description);
          } else if (item.serialNumbers.length) {
            throw serialsNotTracked(soLine.description);
          }
        }

        // Stock check per product (lines of the same product add up), in product id order.
        /** @type {Map<string, { total: Decimal, name: string }>} */
        const outByProduct = new Map();
        for (const { item, soLine } of items) {
          if (!soLine.product_id) continue;
          const cur = outByProduct.get(soLine.product_id);
          outByProduct.set(soLine.product_id, {
            total: (cur?.total ?? new Decimal(0)).plus(item.quantity),
            name: cur?.name ?? soLine.description,
          });
        }
        for (const productId of [...outByProduct.keys()].sort()) {
          const { total, name } = /** @type {{ total: Decimal, name: string }} */ (
            outByProduct.get(productId)
          );
          await checkStockChange(trx, auth.tenantId, productId, `-${qty(total)}`, name);
        }

        const number = await repo.nextNumber(trx);
        const noteId = await repo.insertNote(trx, {
          tenant_id: auth.tenantId,
          number,
          sales_order_id: so.id,
          status: 'dispatched',
          delivery_date: input.deliveryDate,
          delivery_address: input.deliveryAddress ?? so.delivery_address ?? null,
          driver_name: input.driverName,
          vehicle_no: input.vehicleNo,
          notes: input.notes,
          created_by: auth.userId,
        });

        for (const { item, soLine } of items) {
          const lineId = await repo.insertNoteLine(trx, {
            tenant_id: auth.tenantId,
            delivery_note_id: noteId,
            sales_order_line_id: soLine.id,
            product_id: soLine.product_id,
            description: soLine.description,
            quantity: item.quantity,
            unit: soLine.unit,
          });
          if (!soLine.product_id) continue;
          await repo.insertMovement(trx, {
            tenant_id: auth.tenantId,
            product_id: soLine.product_id,
            movement_type: 'delivery',
            quantity_delta: `-${item.quantity}`,
            reference_type: 'delivery_note',
            reference_id: noteId,
            notes: `Delivered on ${number} (${so.number})`,
            created_by: auth.userId,
          });
          if (!item.serialNumbers.length) continue;
          const found = await repo.lockInStockSerials(trx, soLine.product_id, item.serialNumbers);
          const foundNumbers = new Set(found.map((s) => s.serial_number.trim().toUpperCase()));
          const missing = item.serialNumbers.filter((s) => !foundNumbers.has(s));
          if (missing.length || found.length !== item.serialNumbers.length) {
            throw new AppError(
              'SERIAL_NOT_AVAILABLE',
              409,
              `These serial numbers are not in stock for "${soLine.description}": ${missing.join(', ') || 'check the list'}.`,
              { serialNumbers: missing },
            );
          }
          await repo.setSerialStatus(
            trx,
            found.map((s) => s.id),
            'delivered',
          );
          await repo.insertNoteSerials(
            trx,
            found.map((s) => ({
              tenant_id: auth.tenantId,
              delivery_note_line_id: lineId,
              stock_serial_id: s.id,
              serial_number: s.serial_number,
            })),
          );
        }

        await syncOrderStatus(trx, auth, so.id, meta);
        await audit(
          trx,
          auth,
          'delivery_note.created',
          'delivery_note',
          noteId,
          undefined,
          {
            number,
            status: 'dispatched',
            salesOrderId: so.id,
            salesOrderNumber: so.number,
            deliveryDate: input.deliveryDate,
            lines: items.map(({ item, soLine }) => ({
              salesOrderLineId: soLine.id,
              productId: soLine.product_id,
              quantity: item.quantity,
              serialCount: item.serialNumbers.length,
            })),
          },
          meta,
        );
        return loadDetail(trx, noteId);
      }),

    /** @param {AuthContext} auth @param {string} id @param {DeliverInput} input @param {RequestMeta} meta */
    deliver: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        await lockedNote(
          trx,
          id,
          ['dispatched'],
          'Only dispatched delivery notes can be marked delivered.',
          input.version,
        );
        if (input.proofFileId) await attachProofFile(trx, auth, input.proofFileId, id);
        const changed = await repo.updateNote(trx, id, input.version, {
          status: 'delivered',
          delivered_at: trx.fn.now(),
          receiver_name: input.receiverName,
          receiver_phone: input.receiverPhone,
          proof_notes: input.proofNotes,
          proof_file_id: input.proofFileId,
        });
        if (changed !== 1) throw conflict();
        await audit(
          trx,
          auth,
          'delivery_note.delivered',
          'delivery_note',
          id,
          { status: 'dispatched', version: input.version },
          {
            status: 'delivered',
            version: input.version + 1,
            receiverRecorded: true,
            receiverPhoneRecorded: input.receiverPhone !== null,
            proofNotesRecorded: input.proofNotes !== null,
            proofFileId: input.proofFileId,
          },
          meta,
        );
        return loadDetail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {CancelInput} input @param {RequestMeta} meta */
    cancel: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const dn = await lockedNote(
          trx,
          id,
          ['dispatched'],
          'Only dispatched delivery notes can be cancelled. Record a return for delivered goods.',
          input.version,
        );
        const lines = await repo.lockNoteLines(trx, id);
        await lockProducts(
          trx,
          auth,
          lines.flatMap((l) => l.product_id ?? []),
        );
        const serials = await repo.getLineSerials(
          trx,
          lines.map((l) => l.id),
        );
        for (const l of lines) {
          if (!l.product_id) continue;
          await repo.insertMovement(trx, {
            tenant_id: auth.tenantId,
            product_id: l.product_id,
            movement_type: 'return',
            quantity_delta: l.quantity,
            reference_type: 'delivery_note_cancel',
            reference_id: id,
            notes: `Cancelled ${dn.number}`,
            created_by: auth.userId,
          });
        }
        await repo.setSerialStatus(
          trx,
          serials.filter((s) => !s.returned).map((s) => s.stock_serial_id),
          'in_stock',
        );
        const changed = await repo.updateNote(trx, id, input.version, {
          status: 'cancelled',
          cancelled_at: trx.fn.now(),
          cancel_reason: input.reason,
        });
        if (changed !== 1) throw conflict();
        await syncOrderStatus(trx, auth, dn.sales_order_id, meta);
        await audit(
          trx,
          auth,
          'delivery_note.cancelled',
          'delivery_note',
          id,
          { status: 'dispatched', version: input.version },
          {
            number: dn.number,
            status: 'cancelled',
            version: input.version + 1,
            reason: input.reason,
            lines: lines.map((l) => ({
              deliveryNoteLineId: l.id,
              productId: l.product_id,
              quantity: l.quantity,
            })),
            serialCount: serials.filter((s) => !s.returned).length,
          },
          meta,
        );
        return loadDetail(trx, id);
      }),

    /** @param {AuthContext} auth @param {string} id @param {ReturnInput} input @param {RequestMeta} meta */
    recordReturn: (auth, id, input, meta) =>
      inTenant(auth, async (trx) => {
        const dn = await lockedNote(
          trx,
          id,
          ['delivered'],
          'Returns can only be recorded on delivered notes.',
        );
        await notInFuture(trx, input.returnDate, 'return');
        if (input.returnDate < dn.delivery_date) {
          throw new AppError(
            'RETURN_BEFORE_DELIVERY',
            400,
            'The return date cannot be before the delivery date.',
          );
        }
        const lineMap = new Map((await repo.lockNoteLines(trx, id)).map((l) => [l.id, l]));

        // Running totals per line, so the same line can never be counted twice (the schema refuses
        // repeated lines too).
        /** @type {Map<string, Decimal>} */
        const returned = new Map();
        /** @type {Array<{ item: ReturnInput['lines'][number], line: any, serials: any[] }>} */
        const items = [];
        for (const item of input.lines) {
          const line = lineMap.get(item.deliveryNoteLineId);
          if (!line) throw new AppError('INVALID_LINE', 400, 'Delivery note line not found.');
          if (returned.has(line.id)) {
            throw new AppError('DUPLICATE_LINE', 400, 'Each delivered line can appear once.');
          }
          const next = new Decimal(line.returned_quantity).plus(item.quantity);
          if (next.gt(line.quantity)) {
            throw new AppError(
              'OVER_RETURN',
              400,
              `Cannot return more than was delivered of "${line.description}".`,
            );
          }
          returned.set(line.id, next);
          items.push({ item, line, serials: [] });
        }

        await lockProducts(
          trx,
          auth,
          items.flatMap(({ line }) => line.product_id ?? []),
        );
        // A line that went out with serial numbers needs one of them back for each returned unit.
        for (const entry of items) {
          const { item, line } = entry;
          const all = await repo.getLineSerials(trx, [line.id]);
          if (!all.length) {
            if (item.serialNumbers.length) throw serialsNotTracked(line.description);
            continue;
          }
          requireOneSerialPerUnit(item.quantity, item.serialNumbers, line.description);
          const open = await repo.lockOpenLineSerials(trx, line.id);
          const byNumber = new Map(open.map((s) => [s.serial_number.trim().toUpperCase(), s]));
          const missing = item.serialNumbers.filter((s) => !byNumber.has(s));
          if (missing.length) {
            throw new AppError(
              'INVALID_SERIAL',
              400,
              `These serial numbers were not delivered on this line or are already returned: ${missing.join(', ')}.`,
              { serialNumbers: missing },
            );
          }
          entry.serials = item.serialNumbers.map((s) => byNumber.get(s));
        }

        const returnId = await repo.insertReturn(trx, {
          tenant_id: auth.tenantId,
          delivery_note_id: id,
          return_date: input.returnDate,
          reason: input.reason,
          created_by: auth.userId,
        });
        for (const { item, line, serials } of items) {
          await repo.setReturnedQuantity(
            trx,
            line.id,
            qty(/** @type {Decimal} */ (returned.get(line.id))),
          );
          await repo.insertReturnLine(trx, {
            tenant_id: auth.tenantId,
            delivery_return_id: returnId,
            delivery_note_line_id: line.id,
            product_id: line.product_id,
            quantity: item.quantity,
          });
          if (line.product_id) {
            await repo.insertMovement(trx, {
              tenant_id: auth.tenantId,
              product_id: line.product_id,
              movement_type: 'return',
              quantity_delta: item.quantity,
              reference_type: 'delivery_return',
              reference_id: returnId,
              notes: `Returned from ${dn.number}`,
              created_by: auth.userId,
            });
          }
          await repo.markNoteSerialsReturned(
            trx,
            serials.map((s) => s.id),
          );
          await repo.setSerialStatus(
            trx,
            serials.map((s) => s.stock_serial_id),
            'in_stock',
          );
        }

        await syncOrderStatus(trx, auth, dn.sales_order_id, meta);
        await audit(
          trx,
          auth,
          'delivery_return.created',
          'delivery_note',
          id,
          undefined,
          {
            number: dn.number,
            returnId,
            returnDate: input.returnDate,
            reason: input.reason,
            lines: items.map(({ item, line }) => ({
              deliveryNoteLineId: line.id,
              productId: line.product_id,
              quantity: item.quantity,
              serialCount: item.serialNumbers.length,
            })),
          },
          meta,
        );
        return loadDetail(trx, id);
      }),
  };
}

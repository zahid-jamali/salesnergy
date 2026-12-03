# Goal 18 plan: Delivery notes

Covers: partial/full delivery notes from sales orders, proof of delivery (POD), returns, serial tracking, and sales order status sync.

## What the user can do
- Create a delivery note (`DN-YYYY-NNNN` via `next_document_number('delivery_note')`) from a `confirmed`, `in_fulfilment`, or `partially_delivered` sales order.
- Deliver full or partial line quantities (over-delivery blocked). Deducts `stock_movements` (`delivery`) for catalog products and marks selected `stock_serials` as `delivered`.
- Record proof of delivery (`dispatched` -> `delivered`) with `receiverName`, `receiverPhone`, `proofNotes`, and optional `proofFileId`.
- Cancel a `dispatched` (not yet `delivered`) delivery note with a reason, restoring stock and serials.
- Record customer returns on a `delivered` delivery note (cannot exceed delivered quantity), restoring stock (`return`) and serials (`in_stock`).
- Automatically sync `sales_orders.status` (`partially_delivered` or `delivered`).

## Permissions
- `ops.delivery.view`, `ops.delivery.manage` (unscoped).

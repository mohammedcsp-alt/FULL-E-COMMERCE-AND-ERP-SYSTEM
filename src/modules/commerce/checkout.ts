import 'server-only';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db, type Tx } from '@/lib/db';
import { errors } from '@/lib/errors';
import { writeAudit } from '@/lib/audit';
import { consumeRateLimit } from '@/lib/rate-limit';
import { getNumberSetting } from '@/lib/settings';
import { addHours } from '@/lib/time';
import { toApiAmount } from '@/lib/money';
import { reserveLines } from '@/modules/inventory/inventory';
import { notify } from '@/modules/notifications/notify';
import { buildQuote, presentQuote, type Quote } from './quote';
import { ensureFulfillmentJob } from '@/modules/fulfillment/service';
import { newPublicId } from '@/lib/public-id';

/**
 * Idempotent order placement (ORD-01, CHECKOUT, P03, T024/T025, ACX-02).
 *
 * One database transaction performs: idempotency claim → quote re-validation (price/stock/fee consent check) →
 * stock reservation (row locks, no oversell) → order + item snapshots → event → cart clear → idempotency completion.
 * A duplicate request with the same key replays the stored order; a key reused with different content is rejected.
 */

export type PlaceOrderInput = {
  customerId: string;
  idempotencyKey: string;
  addressId: string;
  quoteHash: string;
  note?: string | null;
  ip?: string | null;
};

function requestHashOf(input: PlaceOrderInput): string {
  return createHash('sha256').update(JSON.stringify({ a: input.addressId, q: input.quoteHash })).digest('hex');
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** Manual and quotation-converted orders use the sales numbering (SO-YYYY-NNNNNN); storefront orders keep ORD-. */
export async function nextSalesOrderNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('sales_order_number_seq') AS n`;
  return `SO-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
}

export async function nextOrderNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('order_number_seq') AS n`;
  const d = new Date();
  const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `ORD-${stamp}-${String(rows[0].n).padStart(6, '0')}`;
}

/** Returns the order for a completed idempotency record, or rejects/409s for mismatches and in-flight requests. */
async function replayOrResolve(existing: { requestHash: string; status: string; orderId: string | null }, requestHash: string) {
  if (existing.requestHash !== requestHash) {
    throw errors.conflict('This Idempotency-Key was already used for a different order request');
  }
  if (existing.status !== 'COMPLETED' || !existing.orderId) {
    throw errors.conflict('An identical order request is still being processed. Wait a moment and retry.');
  }
  const order = await db.order.findUniqueOrThrow({ where: { id: existing.orderId }, include: { items: true } });
  return { order, replayed: true as const };
}

export type OrderDraft = {
  lines: Array<{ skuId: string; sku: string; nameAr: string; nameEn: string; qualityCode: string | null; qty: number; unitPrice: Prisma.Decimal; lineTotal: Prisma.Decimal }>;
  subtotal: Prisma.Decimal;
  shippingFee: Prisma.Decimal;
  total: Prisma.Decimal;
  governorateId: string;
  areaId: string | null;
  address: unknown;
  priceLevelCode: string;
};

/**
 * Shared order creation (V3.4): order and item snapshots, stock reservation, fulfillment job, event, audit and in-app
 * notice. Used by storefront checkout and by quotation conversion, so both reserve stock the same way.
 * Callers own the idempotency record and any cart changes.
 */
export async function insertOrderInTx(
  tx: Tx,
  input: {
    customerId: string;
    idempotencyKey: string;
    draft: OrderDraft;
    note: string | null;
    ip: string | null;
    quoteHash: string;
    auditAction: 'order.submit' | 'order.submit.quotation';
    source?: 'STOREFRONT' | 'QUOTATION' | 'MANUAL';
    salesChannel?: string;
    eventMetadata?: Record<string, unknown>;
  },
) {
  const source = input.source ?? 'STOREFRONT';
  const orderNumber = source === 'STOREFRONT' ? await nextOrderNumber(tx) : await nextSalesOrderNumber(tx);
  const now = new Date();
  const order = await tx.order.create({
    data: {
      orderNumber,
      publicId: newPublicId(),
      source,
      salesChannel: input.salesChannel ?? 'WHOLESALE',
      issueDate: new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(now)}T00:00:00.000Z`),
      issuedAt: now,
      customerId: input.customerId,
      status: 'SUBMITTED',
      subtotal: input.draft.subtotal,
      shippingFee: input.draft.shippingFee,
      totalCod: input.draft.total,
      currency: 'IQD',
      governorateId: input.draft.governorateId,
      areaId: input.draft.areaId,
      addressSnapshot: input.draft.address as unknown as Prisma.InputJsonValue,
      priceLevelCode: input.draft.priceLevelCode,
      customerNote: input.note ?? null,
      idempotencyKey: input.idempotencyKey,
      version: 1,
      items: {
        create: input.draft.lines.map((l) => ({
          skuId: l.skuId,
          skuSnapshot: l.sku,
          titleSnapshot: l.nameEn || l.nameAr,
          qualitySnapshot: l.qualityCode,
          qty: l.qty,
          unitPrice: l.unitPrice,
          lineTotal: l.lineTotal,
          priceLevelCode: input.draft.priceLevelCode,
        })),
      },
    },
  });

  const hours = await getNumberSetting(tx, 'reservation.hours', 24);
  await reserveLines(tx, {
    orderId: order.id,
    lines: input.draft.lines.map((l) => ({ skuId: l.skuId, qty: l.qty })),
    expiresAt: addHours(new Date(), Math.min(168, Math.max(1, hours))),
    actorId: input.customerId,
  });

  // Preparation queue entry (fulfillment module, temporary/replaceable). Created in the same transaction.
  await ensureFulfillmentJob(tx, order.id);

  await tx.orderEvent.create({
    data: { orderId: order.id, eventType: 'SUBMITTED', fromStatus: null, toStatus: 'SUBMITTED', actorId: input.customerId, metadata: { quoteHash: input.quoteHash, ...(input.eventMetadata ?? {}) } },
  });
  await writeAudit(tx, {
    actorId: input.customerId,
    action: input.auditAction,
    entityType: 'order',
    entityId: order.id,
    after: { orderNumber, total: toApiAmount(input.draft.total), lines: input.draft.lines.length },
    ip: input.ip ?? null,
  });
      await notify(tx, input.customerId, 'order.submitted', { orderNumber });
    return order;
}

export async function placeOrder(input: PlaceOrderInput) {
  const requestHash = requestHashOf(input);

  const existing = await db.idempotencyRecord.findUnique({ where: { customerId_key: { customerId: input.customerId, key: input.idempotencyKey } } });
  if (existing) return replayOrResolve(existing, requestHash);

  await consumeRateLimit({ action: 'checkout', subject: input.customerId, limit: 10, windowSeconds: 3600 });

  try {
    const result = await db.$transaction(async (tx) => {
      await tx.idempotencyRecord.create({
        data: { customerId: input.customerId, key: input.idempotencyKey, requestHash, status: 'IN_PROGRESS' },
      });

      const quote: Quote = await buildQuote(tx, { customerId: input.customerId, addressId: input.addressId });
      if (quote.quoteHash !== input.quoteHash) {
        throw errors.priceChanged('Prices, stock, or delivery fees changed. Review the updated quote and confirm again.', {
          quote: presentQuote(quote),
        });
      }
      if (quote.blocking) {
        const stock = quote.warnings.some((w) => w.code === 'INSUFFICIENT_STOCK');
        const msg = quote.warnings[0]?.message ?? 'Your cart is empty';
        if (stock) throw errors.stockChanged(msg, { warnings: quote.warnings });
        throw errors.conflict(msg, { warnings: quote.warnings });
      }

      const maxLines = await getNumberSetting(tx, 'order.maxLinesPerOrder', 200);
      if (quote.lines.length > maxLines) throw errors.validation(`An order may have at most ${maxLines} lines`);

      const order = await insertOrderInTx(tx, {
        customerId: input.customerId,
        idempotencyKey: input.idempotencyKey,
        draft: quote,
        note: input.note ?? null,
        ip: input.ip ?? null,
        quoteHash: quote.quoteHash,
        auditAction: 'order.submit',
      });
      const cart = await tx.cart.findUnique({ where: { customerId: input.customerId } });
      if (cart) await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.idempotencyRecord.update({
        where: { customerId_key: { customerId: input.customerId, key: input.idempotencyKey } },
        data: { status: 'COMPLETED', orderId: order.id },
      });
      return { order, replayed: false as const };
    });
    return { order: await db.order.findUniqueOrThrow({ where: { id: result.order.id }, include: { items: true } }), replayed: result.replayed };
  } catch (err) {
    if (isUniqueViolation(err)) {
      // A concurrent identical request committed first: return its order (T024).
      const winner = await db.idempotencyRecord.findUnique({ where: { customerId_key: { customerId: input.customerId, key: input.idempotencyKey } } });
      if (winner) return replayOrResolve(winner, requestHash);
    }
    throw err;
  }
}

import { z } from 'zod';

export const discountSchema = z.object({
  kind: z.enum(['PERCENT', 'AMOUNT']),
  value: z.number().int().min(0).max(1000000000),
}).nullable().optional();

export const lineSchema = z.object({
  skuId: z.string().uuid(),
  qty: z.number().int().min(1).max(100000),
  note: z.string().trim().max(300).nullable().optional(),
  discount: discountSchema,
});

export const draftSchema = z.object({
  customerId: z.string().uuid(),
  salesChannel: z.string().trim().min(1).max(20),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  shippingRequested: z.boolean().optional(),
  generalNote: z.string().trim().max(1000).nullable().optional(),
  orderDiscount: discountSchema,
  lines: z.array(lineSchema).min(1).max(200),
});

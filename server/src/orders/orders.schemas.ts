import { z } from 'zod';

export const placeOrderShape = {
  confirmation_id: z
    .string()
    .min(8)
    .max(100)
    .describe('The confirmation_id returned by preview_order. Only valid for the exact cart that was previewed, for a few minutes, once.'),
  extra_confirmation: z
    .boolean()
    .optional()
    .describe('Required (true) only when preview_order said requires_extra_confirmation, and only after the user has explicitly confirmed the high total a second time.'),
};
export const placeOrderSchema = z.object(placeOrderShape);
export type PlaceOrderInput = z.infer<typeof placeOrderSchema>;

export const trackOrderShape = {
  order_id: z.string().max(40).optional().describe('Order id like "TWG-7K2M9QXA". Omit to get the user\'s most recent orders.'),
};
export const trackOrderSchema = z.object(trackOrderShape);

export const cancelOrderShape = {
  order_id: z.string().min(4).max(40).describe('Order id to cancel. Only orders that are PLACED or ACCEPTED can be cancelled.'),
  reason: z.string().max(200).optional().describe('Why the user is cancelling, in their words.'),
};
export const cancelOrderSchema = z.object(cancelOrderShape);

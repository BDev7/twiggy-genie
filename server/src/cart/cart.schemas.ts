import { z } from 'zod';

export const addToCartShape = {
  dish_id: z.string().regex(/^D\d{4,}$/, 'Dish ids look like D0001').describe('Dish id from search_restaurants or get_menu, e.g. "D0001".'),
  quantity: z
    .number()
    .int()
    .min(0)
    .max(20)
    .optional()
    .describe('How many. With mode "add" (default) this many are added; with mode "set" the line is set to exactly this (0 removes it). Default 1.'),
  mode: z
    .enum(['add', 'set'])
    .optional()
    .describe('"add" (default) adds to the existing quantity. "set" sets the exact quantity: use it for "make it two" or to remove a dish (quantity 0) when swapping.'),
  replace_cart: z
    .boolean()
    .optional()
    .describe('A cart holds dishes from one restaurant. Set true only after the user agreed to empty the current cart and start one from this dish\'s restaurant.'),
};
export const addToCartSchema = z.object(addToCartShape);
export type AddToCartInput = z.infer<typeof addToCartSchema>;

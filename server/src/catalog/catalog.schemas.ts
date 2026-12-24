import { z } from 'zod';

/**
 * Shared by the REST API and the MCP tools, so both enforce the same input rules.
 * Descriptions are written for the model: they are what an LLM reads to pick arguments.
 */
export const searchShape = {
  query: z
    .string()
    .max(100)
    .optional()
    .describe('Dish, cuisine or restaurant name to look for, e.g. "paneer biryani", "chinese", "Dosa Junction 7". Do not put diet or allergy words here; the profile handles those.'),
  cuisine: z
    .string()
    .max(40)
    .optional()
    .describe('One of: South Indian, North Indian, Chinese, Street Food, Healthy, Seafood, Biryani, Desserts.'),
  veg_only: z.boolean().optional().describe('Only vegetarian dishes (the profile diet is always applied anyway).'),
  max_price: z.number().int().positive().optional().describe('Maximum price of a single dish, in rupees.'),
  min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating (0-5).'),
  max_eta_minutes: z.number().int().positive().optional().describe('Only dishes that can arrive within this many minutes (prep + travel).'),
  min_spice_level: z.number().int().min(0).max(5).optional().describe('0 = not spicy, 5 = very spicy. "Spicy" usually means 3 or more.'),
  max_spice_level: z.number().int().min(0).max(5).optional().describe('"Mild" or "less spicy" usually means 2 or less.'),
  exclude_allergens: z
    .array(z.string().max(40))
    .max(10)
    .optional()
    .describe('Extra allergens to avoid for this request, on top of the profile (e.g. ["peanut"]).'),
  sort_by: z.enum(['relevance', 'rating', 'eta', 'price']).optional().describe('Default: relevance.'),
  include_closed: z.boolean().optional().describe('Also list restaurants that are closed (they cannot take orders). Default false.'),
  limit: z.number().int().min(1).max(20).optional().describe('Max restaurants to return. Default 8.'),
};
export const searchSchema = z.object(searchShape);
export type SearchParams = z.infer<typeof searchSchema>;

export const menuShape = {
  restaurant_id: z.string().regex(/^R\d{3,}$/, 'Restaurant ids look like R001').describe('Restaurant id, e.g. "R001".'),
  veg_only: z.boolean().optional().describe('Only vegetarian dishes (the profile diet is always applied anyway).'),
  max_price: z.number().int().positive().optional().describe('Maximum dish price in rupees.'),
  min_spice_level: z.number().int().min(0).max(5).optional().describe('0 = not spicy, 5 = very spicy.'),
  max_spice_level: z.number().int().min(0).max(5).optional().describe('"Mild" usually means 2 or less.'),
  include_unavailable: z
    .boolean()
    .optional()
    .describe('Also list dishes that conflict with the user\'s diet or allergens, marked available_to_you=false. Default false.'),
};
export const menuSchema = z.object(menuShape);
export type MenuParams = z.infer<typeof menuSchema>;

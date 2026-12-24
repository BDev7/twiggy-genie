import { z } from 'zod';
import { normalizeCity } from '../catalog/geo';
import { normalizeAllergens, normalizeDiet } from '../guardrails/policy';

const diet = z.string().transform((v, ctx) => {
  try {
    return normalizeDiet(v);
  } catch (e) {
    ctx.addIssue({ code: 'custom', message: (e as Error).message });
    return z.NEVER;
  }
});

const city = z.string().transform((v, ctx) => {
  try {
    return normalizeCity(v);
  } catch (e) {
    ctx.addIssue({ code: 'custom', message: (e as Error).message });
    return z.NEVER;
  }
});

const allergens = z.array(z.string().max(40)).max(20).default([]).transform((a) => normalizeAllergens(a));
const budget = z.number().int().positive().max(100_000).nullable().optional();

export const profileFields = {
  diet,
  allergens,
  city,
  locality: z.string().max(60).nullable().optional(),
  address_line: z.string().trim().min(3).max(200).optional(),
  budget,
};

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  name: z.string().trim().min(1).max(80),
  ...profileFields,
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase(),
  password: z.string().min(1),
});

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    diet: diet.optional(),
    allergens: z.array(z.string().max(40)).max(20).transform((a) => normalizeAllergens(a)).optional(),
    city: city.optional(),
    locality: z.string().max(60).nullable().optional(),
    address_line: z.string().trim().min(3).max(200).optional(),
    budget,
  })
  .strict();
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** The graders' contract: POST /api/eval/token. Extra fields are tolerated. */
export const evalTokenSchema = z.object({
  diet,
  allergens,
  city,
  budget,
  locality: z.string().max(60).nullable().optional(),
  name: z.string().max(80).optional(),
});
export type EvalTokenInput = z.infer<typeof evalTokenSchema>;

export const createTokenSchema = z.object({ label: z.string().trim().min(1).max(60).default('MCP client') });

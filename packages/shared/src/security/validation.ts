import { z } from 'zod';
import { CANONICAL_GRADES } from '../pricing/grades';

export const uuidSchema = z.string().uuid();

export function isUuid(value: string): boolean {
  return uuidSchema.safeParse(value).success;
}

/**
 * Strict positive price string parser for user reports.
 * Rejects negative numbers (`"-50"`), ranges (`"$10-$20"`), NaN, zero, and malformed strings.
 */
export function parsePositivePriceCents(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > 10_000_000) return null;
    return Math.round(raw * 100);
  }
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim().replace(/^\$\s*/, '').replace(/,/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 10_000_000) return null;
  return Math.round(parsed * 100);
}

export function clampIntParam(
  raw: string | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export const createCollectionSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  type: z.enum(['personal', 'investment', 'for-sale', 'wishlist', 'custom']).default('personal'),
  description: z.string().trim().max(500).nullable().optional(),
  is_public: z.boolean().default(false),
  anonymous_share: z.boolean().default(false),
});

export const patchCollectionSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  type: z.enum(['personal', 'investment', 'for-sale', 'wishlist', 'custom']).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  is_public: z.boolean().optional(),
  anonymous_share: z.boolean().optional(),
});

export const addCollectionItemSchema = z.object({
  card_id: uuidSchema,
  variant_id: uuidSchema.nullable().optional(),
  grade: z.string().max(20).default('raw'),
  grading_company_id: uuidSchema.nullable().optional(),
  cert_number: z.string().trim().max(40).nullable().optional(),
  cost_basis: z.number().finite().min(0).max(10_000_000).nullable().optional(),
  acquisition_date: z.string().max(32).nullable().optional(),
  acquisition_type: z.enum(['purchase', 'trade', 'gift', 'pack-pull', 'other']).default('purchase'),
  notes: z.string().max(1000).nullable().optional(),
});

export const createAlertSchema = z.object({
  cardId: uuidSchema,
  variantId: uuidSchema.optional(),
  grade: z.enum(CANONICAL_GRADES).or(z.string().max(20)).default('raw'),
  gradingCompanyId: uuidSchema.optional(),
  thresholdPercent: z.number().finite().gt(0).lte(100),
  direction: z.enum(['up', 'down', 'both']).default('both'),
  deliveryMethod: z.enum(['email', 'push', 'both']).default('email'),
});

export const cardReportSchema = z.object({
  cardId: uuidSchema,
  category: z
    .enum(['wrong_price', 'variant_mismatch', 'incorrect_link', 'grade_confusion', 'metadata_error', 'other'])
    .default('wrong_price'),
  expectedPrice: z.union([z.string(), z.number()]).nullable().optional(),
  suggestedUrl: z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), 'Must be http(s) URL')
    .nullable()
    .optional()
    .or(z.literal('')),
  description: z.string().trim().max(1000).nullable().optional(),
});

export const revalidateCardSchema = z.object({
  gameSlug: z.string().trim().min(1).max(64).regex(/^[a-z0-9-]+$/),
  setSlug: z.string().trim().min(1).max(128).regex(/^[a-z0-9-_]+$/i),
  cardSlug: z.string().trim().min(1).max(160).regex(/^[a-z0-9-_]+$/i),
});

export const contactFormSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().trim().email('Please enter a valid email address'),
  subject: z.string().trim().min(3, 'Subject must be at least 3 characters').max(150),
  message: z.string().trim().min(10, 'Message must be at least 10 characters').max(5000),
});

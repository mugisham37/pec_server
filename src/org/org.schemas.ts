import { z } from 'zod';
import { DepartmentId, IsoDate } from '../domain/common.js';
import { NumberFormat, SETUP_STEPS } from '../domain/settings.js';

const tin = z
  .string()
  .transform((v) => v.replace(/\s/g, ''))
  .pipe(z.string().regex(/^\d{9}$/, 'TIN must be 9 digits'));

const fields = {
  legalName: z.string().trim().min(1, 'Enter the legal name as registered with RDB').max(200),
  tradingName: z.string().trim().max(200),
  tin,
  rdbCode: z.string().trim().max(32),
  vatRegistered: z.boolean(),
  email: z.email('Enter an email like finance@pec.rw'),
  phone: z.string().regex(/^\+250 ?7\d{2} ?\d{3} ?\d{3}$/, 'Phone must be +250 7XX XXX XXX'),
  address: z.string().trim().min(1, 'Enter the street address').max(300),
  /** A verified upload from `POST /company/logo/upload`; null removes the logo. */
  logoUploadKey: z.string().max(300).nullable().optional(),
};

export const companyProfileSchema = z.strictObject(fields);
export type CompanyProfileInput = z.infer<typeof companyProfileSchema>;

export const setupCompanySchema = z
  .strictObject({
    ...fields,
    name: z.string().trim().min(1).max(200),
    vatSince: IsoDate,
    booksStart: IsoDate,
    fiscalYearStart: z.number().int().min(1).max(12),
  })
  .partial();
export type SetupCompanyInput = z.infer<typeof setupCompanySchema>;

export const logoUploadSchema = z.strictObject({
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  sizeBytes: z.number().int().positive().max(1024 * 1024, 'Logo must be under 1 MB'),
});

export const tinParam = z.string().max(20);
export const departmentKey = DepartmentId;
export const departmentSchema = z.strictObject({
  name: z.string().trim().min(2, 'Enter a department name').max(80),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2,4}$/, 'Code must be 2–4 letters'),
  headId: z.uuid().nullable().optional(),
  colour: z.string().max(32).nullable().optional(),
});
export type DepartmentInput = z.infer<typeof departmentSchema>;
export const archiveSchema = z.strictObject({ archived: z.boolean() });

export const docTypeParam = NumberFormat.shape.docType;
export const numberFormatSchema = z
  .strictObject({
    prefix: z.string().regex(/^[A-Z]{2,4}$/, 'Prefix must be 2–4 capital letters'),
    sep: NumberFormat.shape.sep,
    year: NumberFormat.shape.year,
    pad: z.number().int().min(1, 'Digits must be 1 to 8').max(8, 'Digits must be 1 to 8'),
    reset: NumberFormat.shape.reset,
    next: z.number().int().min(1, 'Next number must be 1 or more').max(2_000_000_000),
  })
  // Restarting every year without a year in the number would issue the same ref twice.
  .refine((v) => v.year !== 'none' || v.reset === 'never', { path: ['reset'], message: 'Without a year in the number, set reset to never' });
export type NumberFormatInput = z.infer<typeof numberFormatSchema>;

const rate = z.number().min(0, 'Rates must be between 0% and 100%').max(1, 'Rates must be between 0% and 100%');

/** Start above 0, contiguous and ascending, only the last open-ended. */
export function bandsError(bands: readonly { upTo: number | null }[]): string | undefined {
  if (!bands.length) return 'Add at least one band';
  let floor = 0;
  for (const [i, b] of bands.entries()) {
    if (b.upTo === null && i < bands.length - 1) return 'Only the last band can be open-ended';
    if (b.upTo !== null && b.upTo <= floor) return `Band ${i + 1} must end above ${floor.toLocaleString('en-US')}`;
    floor = b.upTo ?? floor;
  }
  return bands.at(-1)!.upTo === null ? undefined : 'The last band must be open-ended';
}

export const taxRateSchema = z.strictObject({
  effectiveFrom: IsoDate,
  payeBands: z
    .array(z.strictObject({ upTo: z.number().int().positive().nullable(), rate }))
    .max(20)
    .superRefine((bands, ctx) => {
      const message = bandsError(bands);
      if (message) ctx.addIssue({ code: 'custom', message });
    }),
  pensionEE: rate,
  pensionER: rate,
  maternityEE: rate,
  maternityER: rate,
  cbhi: rate,
  hazardsER: rate,
  vat: rate,
  wht: rate,
  latePenalty: rate,
  interestMonthly: rate,
  note: z.string().max(500).optional(),
});
export type TaxRateInput = z.infer<typeof taxRateSchema>;

export const setupStepParam = z.enum(SETUP_STEPS);
export const setupStepSchema = z.strictObject({ state: z.enum(['todo', 'done', 'skipped']) });
export const taxSetupSchema = z.strictObject({
  vatRegistered: z.boolean(),
  paye: z.boolean(),
  wht: z.boolean(),
  vatFiling: z.enum(['monthly', 'quarterly']).optional(),
  rssbNumber: z
    .string()
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^(\d{6,10})?$/, 'RSSB employer numbers are 6–10 digits'))
    .optional(),
});
export type TaxSetupInput = z.infer<typeof taxSetupSchema>;
export const presetSchema = z.strictObject({ preset: z.enum(['simple', 'managers']) });

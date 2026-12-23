import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { TxService } from '../database/tx.service.js';
import { companyProfile } from '../database/schema/index.js';
import { TinLookupAdapter } from '../shared/adapters/adapters.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { StorageService } from '../shared/storage/storage.service.js';
import type { SetupCompanyInput } from './org.schemas.js';

type Row = typeof companyProfile.$inferSelect;
const HIGH_RISK = ['tin', 'vatRegistered', 'legalName'];

export function assertVersion(current: number, expected?: number) {
  if (expected !== undefined && expected !== current) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
}

@Injectable()
export class CompanyService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly tins: TinLookupAdapter,
    private readonly clock: Clock,
  ) {}

  async view({ logo, companyId: _companyId, createdBy: _createdBy, ...row }: Row) {
    return { ...row, logoUrl: logo ? await this.storage.presignDownload(logo, 'logo') : null };
  }

  async get() {
    const [row] = await this.tx.withTx((tx) => tx.select().from(companyProfile));
    if (!row) throw new AppError('not-found', 'Company profile not found.');
    return this.view(row);
  }

  logoUpload(file: { mime: string; sizeBytes: number }) {
    return this.storage.presignUpload(file);
  }

  async verifyTin(tin: string) {
    const clean = tin.replace(/\s/g, '');
    const found = /^\d{9}$/.test(clean) ? await this.tins.lookup(clean) : null;
    return found ? { registered: true, name: found.name } : { registered: false };
  }

  /** Saves only the fields given (`PUT /company` sends them all, the setup wizard a few). */
  async save({ logoUploadKey, ...input }: SetupCompanyInput, ifMatch?: number) {
    let logo: string | null | undefined = logoUploadKey === null ? null : undefined;
    if (logoUploadKey) {
      // Talks to storage, so before the transaction.
      const upload = await this.storage.verifyUpload(logoUploadKey);
      if (!upload.mime.startsWith('image/') || upload.sizeBytes > 1024 * 1024) throw new AppError('invalid', 'Logo must be an image under 1 MB.');
      logo = upload.storageKey;
    }
    const row = await this.tx.withTx(async (tx) => {
      const [before] = await tx.select().from(companyProfile).for('update');
      if (!before) throw new AppError('not-found', 'Company profile not found.');
      assertVersion(before.version, ifMatch);
      const next: Partial<Row> = { ...input, ...(logo !== undefined && { logo }) };
      const changed = (Object.keys(next) as (keyof Row)[]).filter((k) => next[k] !== undefined && before[k] !== next[k]);
      if (!changed.length) return before;
      if (next.vatRegistered && !before.vatRegistered) next.vatSince ??= this.clock.today();
      const [saved] = await tx
        .update(companyProfile)
        .set({ ...next, version: before.version + 1 })
        .where(eq(companyProfile.id, before.id))
        .returning();
      const show = (k: keyof Row, v: unknown) => (k === 'logo' ? (v ? 'logo' : 'none') : v);
      await this.audit.record({
        action: 'update',
        module: 'settings.company',
        risk: changed.some((k) => HIGH_RISK.includes(k)) ? 'high' : 'medium',
        entity: 'company',
        entityId: before.id,
        entityRef: before.name,
        summary: `Updated the company profile (${changed.length} field${changed.length === 1 ? '' : 's'})`,
        diff: Object.fromEntries(changed.map((k) => [k, [show(k, before[k]), show(k, saved[k])]])),
      });
      return saved;
    });
    return this.view(row);
  }
}

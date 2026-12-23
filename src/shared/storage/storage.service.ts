import { Injectable } from '@nestjs/common';
import { detectContentType, S3Disk } from '@nestjs/storage';
import { buffer } from 'node:stream/consumers';
import type { Tx } from '../../database/database.module.js';
import { documentLinks, documents } from '../../database/schema/index.js';
import type { z } from 'zod';
import type { DocumentFolder } from '../../domain/compliance.js';
import { AppError } from '../errors.js';
import { uuidv7 } from '../ids.js';
import { CompanyContext } from '../tenancy.js';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Types whose first bytes are checked; the office and text types can't be told apart that way. */
const SNIFFED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'];
export const ALLOWED_MIME = [
  ...SNIFFED,
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];
const URL_TTL = '5m';

export type VerifiedUpload = { storageKey: string; mime: string; sizeBytes: number };

function assertAllowed(mime: string, size: number) {
  if (!ALLOWED_MIME.includes(mime)) throw new AppError('invalid', 'That file type is not allowed.');
  if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES) throw new AppError('invalid', 'Files must be 20 MB or less.');
}

/** Keys start with the company id, so no company can presign or attach another's object. */
function assertOwn(key: string) {
  if (!key.startsWith(`${CompanyContext.require().companyId}/`)) throw new AppError('not-found', 'File not found.');
}

@Injectable()
export class StorageService {
  constructor(private readonly disk: S3Disk) {}

  async presignUpload(file: { mime: string; sizeBytes: number }) {
    assertAllowed(file.mime, file.sizeBytes);
    const uploadKey = `${CompanyContext.require().companyId}/uploads/${uuidv7()}`;
    const signed = await this.disk.signedUpload(uploadKey, { contentType: file.mime, contentLength: file.sizeBytes, expiresIn: URL_TTL });
    return { uploadKey, ...signed };
  }

  /** Call BEFORE opening the transaction (it talks to S3). Checks what was really uploaded. */
  async verifyUpload(uploadKey: string): Promise<VerifiedUpload> {
    assertOwn(uploadKey);
    if (!(await this.disk.exists(uploadKey))) throw new AppError('invalid', 'The file was not uploaded.');
    const { size, contentType } = await this.disk.stat(uploadKey);
    assertAllowed(contentType, size);
    if (SNIFFED.includes(contentType)) {
      const { body } = await this.disk.get(uploadKey, { range: { start: 0, end: 15 } });
      if (detectContentType(await buffer(body)) !== contentType) throw new AppError('invalid', 'The file does not match its type.');
    }
    return { storageKey: uploadKey, mime: contentType, sizeBytes: size };
  }

  /** Server-generated files (certificates). Call BEFORE opening the transaction. */
  async put(body: Buffer, mime: string): Promise<VerifiedUpload> {
    // HTML is only ever generated here, never uploaded; downloads are served as attachments.
    if (mime !== 'text/html') assertAllowed(mime, body.length);
    const storageKey = `${CompanyContext.require().companyId}/generated/${uuidv7()}`;
    await this.disk.put(storageKey, body, { contentType: mime });
    return { storageKey, mime, sizeBytes: body.length };
  }

  /** The documents record (and its link to a record) for a verified upload. */
  async createDocument(
    tx: Tx,
    upload: VerifiedUpload,
    meta: {
      name: string;
      folder: z.infer<typeof DocumentFolder>;
      confidential?: boolean;
      tags?: string[];
      docVersion?: number;
      link?: { entityType: string; entityId: string };
    },
  ) {
    assertOwn(upload.storageKey);
    const { companyId, userId } = CompanyContext.require();
    if (!userId) throw new AppError('forbidden', 'Sign in to upload.');
    const { link, ...fields } = meta;
    const [document] = await tx
      .insert(documents)
      .values({ ...fields, ...upload, companyId, uploaderId: userId, createdBy: userId })
      .returning();
    if (link) await tx.insert(documentLinks).values({ ...link, companyId, documentId: document.id, createdBy: userId });
    return document;
  }

  /** The caller authorizes access to the document first. */
  presignDownload(storageKey: string, filename?: string) {
    assertOwn(storageKey);
    return this.disk.signedUrl(storageKey, { expiresIn: URL_TTL, filename, disposition: 'attachment' });
  }

  /** Raw bytes for server-side readers (OCR, imports). */
  read(storageKey: string) {
    assertOwn(storageKey);
    return this.disk.getBuffer(storageKey);
  }
}

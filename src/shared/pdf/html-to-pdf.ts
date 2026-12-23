import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AppError } from '../errors.js';

const run = promisify(execFile);
const CANDIDATES = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
/** Template authors write the HTML: no scripts, no requests, only inline styles and data images. */
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`;
const STYLE = `<style>body{font:12px/1.45 sans-serif;margin:0}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:4px 8px;text-align:left}@page{size:A4;margin:16mm}</style>`;

/** The system Chromium prints the page; no library is needed. CHROMIUM_PATH overrides the lookup. */
export async function htmlToPdf(html: string): Promise<Buffer> {
  const bin = process.env.CHROMIUM_PATH ?? CANDIDATES.find((p) => existsSync(p));
  if (!bin) throw new AppError('network', 'No Chromium is installed to make PDFs.');
  const dir = await mkdtemp(join(tmpdir(), 'pec-pdf-'));
  try {
    const head = `<head>${CSP}${STYLE}`;
    await writeFile(join(dir, 'in.html'), html.includes('<head>') ? html.replace('<head>', head) : head + html);
    await run(
      bin,
      // --no-sandbox: containers have no user namespaces; the CSP and resolver rule keep the page inert.
      ['--headless', '--disable-gpu', '--no-sandbox', '--no-pdf-header-footer', `--user-data-dir=${join(dir, 'profile')}`, '--host-resolver-rules=MAP * ~NOTFOUND', `--print-to-pdf=${join(dir, 'out.pdf')}`, `file://${join(dir, 'in.html')}`],
      { timeout: 30_000 },
    );
    return await readFile(join(dir, 'out.pdf'));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

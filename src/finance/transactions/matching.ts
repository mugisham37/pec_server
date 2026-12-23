import { invoiceTotals } from '../../domain/rules.js';

type Line = { quantity: number; unitPrice: bigint; vat: 'standard' | 'zero' | 'exempt' };

/** Net, VAT and total of invoice lines, by the shared domain rounding. */
export function totalsOf(lines: Line[]) {
  const t = invoiceTotals(lines.map((l) => ({ quantity: l.quantity, unitPrice: Number(l.unitPrice), vat: l.vat })));
  return { subtotal: BigInt(t.subtotal), vat: BigInt(t.vat), total: BigInt(t.total) };
}

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length > 2 && !['ltd', 'the', 'deposit', 'momo'].includes(w)),
  );

export type OpenInvoice = { id: string; ref: string; customerName: string; issueDate: string; dueDate: string; total: bigint; departmentId?: string; lines?: { description: string }[] };

/** Open invoices that could explain a money-in line, best first. */
export function matchCandidates(
  tx: { direction: 'in' | 'out'; amount: bigint; counterparty: string; description: string; reference: string; date: string },
  open: OpenInvoice[],
) {
  if (tx.direction !== 'in') return [];
  const counterparty = words(`${tx.counterparty} ${tx.description}`);
  return open
    .map((invoice) => {
      const sameAmount = invoice.total === tx.amount;
      const nameHit = [...words(invoice.customerName)].some((w) => counterparty.has(w));
      const refHit = `${tx.reference} ${tx.description}`.includes(invoice.ref);
      const before = invoice.issueDate <= tx.date;
      const confidence = Math.min(99, (sameAmount ? 60 : 0) + (nameHit ? 25 : 0) + (refHit ? 10 : 0) + (before ? 5 : 0) + (sameAmount && nameHit ? 6 : 0));
      const diff = invoice.total > tx.amount ? invoice.total - tx.amount : tx.amount - invoice.total;
      return {
        invoice,
        total: invoice.total,
        confidence,
        reasons: [
          { label: sameAmount ? 'Same amount' : `Amount differs by ${diff.toLocaleString('en-US')}`, ok: sameAmount },
          { label: nameHit ? 'Name matches' : 'Different name', ok: nameHit },
          { label: before ? 'Issued before payment' : 'Issued after payment', ok: before },
        ],
      };
    })
    .filter((c) => c.confidence >= 30)
    .sort((a, b) => b.confidence - a.confidence || a.invoice.dueDate.localeCompare(b.invoice.dueDate))
    .slice(0, 4);
}

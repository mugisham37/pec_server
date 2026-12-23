import { AppError } from '../shared/errors.js';
import { call, json, need } from './http.js';
import type { Credentials, FiscalDocument, FiscalProvider, FiscalReceipt, TinLookup } from './provider.types.js';

/**
 * BEST-EFFORT, NOT CERTIFIED: RRA EBM 2.x VSDC, written from the public specification.
 * Field codes, item classification and tax types must be confirmed with RRA during certification
 * before going live. The VSDC is a service the company runs; credentials: baseUrl, tin, bhfId.
 */
export class RraProvider implements FiscalProvider, TinLookup {
  constructor(private readonly c: Credentials) {}

  private async post(path: string, body: object) {
    const { data } = await call(`${need(this.c, 'baseUrl')}/${path}`, json({ tin: need(this.c, 'tin'), bhfId: this.c.bhfId ?? '00', ...body }));
    if (data.resultCd !== '000' && data.resultCd !== '001') throw new AppError('network', `EBM refused the request (${data.resultCd}).`);
    return data.data;
  }

  private async save(doc: FiscalDocument, type: 'S' | 'R', original?: string): Promise<FiscalReceipt> {
    const total = Number(doc.total);
    const vat = Number(doc.vat);
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    const data = await this.post('trnsSales/saveSales', {
      invcNo: doc.reference,
      orgInvcNo: original ?? 0,
      custTin: doc.buyerTin,
      salesTyCd: 'N',
      rcptTyCd: type,
      pmtTyCd: '01',
      salesSttsCd: '02',
      cfmDt: stamp,
      salesDt: stamp.slice(0, 8),
      totItemCnt: 1,
      taxblAmtB: vat ? total : 0,
      taxAmtB: vat,
      taxblAmtA: vat ? 0 : total,
      totTaxblAmt: total,
      totTaxAmt: vat,
      totAmt: total,
      itemList: [{ itemSeq: 1, itemNm: doc.reference, qty: 1, prc: total, splyAmt: total, taxTyCd: vat ? 'B' : 'A', taxblAmt: total, taxAmt: vat, totAmt: total }],
    });
    return { ebmNumber: `${data.sdcId}/${data.rcptNo}`, issuedAt: new Date(), signature: data.rcptSign };
  }

  signReceipt(doc: FiscalDocument) {
    return this.save(doc, 'S');
  }
  creditNote(doc: FiscalDocument & { originalEbmNumber: string }) {
    return this.save(doc, 'R', doc.originalEbmNumber);
  }
  // The VSDC has no enquiry for one receipt: check the shape only.
  async verifyReceipt(ebmNumber: string) {
    return { valid: /^[A-Z0-9]+\/\d+$/i.test(ebmNumber) };
  }
  async lookup(tin: string) {
    const data = await this.post('customers/selectCustomer', { custmTin: tin });
    const found = data?.custList?.[0];
    return found ? { name: found.taxprNm as string, vatRegistered: found.taxprSttsCd === 'A' } : null;
  }
  async ping() {
    await this.post('code/selectCodes', { lastReqDt: '20200101000000' });
  }
}

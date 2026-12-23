import { call, json } from '../../providers/http.js';
import { AppError } from '../../shared/errors.js';

/** Courier adapter (plan §4). The simulator is used until a company enters a courier API in Shop settings. */
export type CourierJob = { orderRef: string; address: string; phone: string; cod: bigint };
export interface Courier {
  readonly name: string;
  book(job: CourierJob): Promise<{ courierRef: string }>;
}

export class SimulatorCourier implements Courier {
  readonly name = 'Courier (simulator)';
  async book({ orderRef }: CourierJob) {
    return { courierRef: `SIM-${orderRef}` };
  }
}

/**
 * Plain REST courier: `POST {base}/shipments` with a bearer key answers `{ id }` (or `trackingNumber`).
 * The order ref is the idempotency key, so booking twice is one shipment. A courier with another shape
 * gets its own class.
 */
export class HttpCourier implements Courier {
  readonly name = 'Courier';
  constructor(
    private readonly baseUrl: string,
    private readonly key: string,
  ) {}

  async book(job: CourierJob) {
    const { data } = await call<{ id?: string | number; trackingNumber?: string }>(
      `${this.baseUrl.replace(/\/+$/, '')}/shipments`,
      json(
        { reference: job.orderRef, recipient: { phone: job.phone, address: job.address }, cashOnDelivery: { amount: Number(job.cod), currency: 'RWF' } },
        { authorization: `Bearer ${this.key}`, 'idempotency-key': job.orderRef },
      ),
    );
    const courierRef = data.trackingNumber ?? data.id;
    if (!courierRef) throw new AppError('network', 'The courier did not return a shipment number.');
    return { courierRef: String(courierRef).slice(0, 120) };
  }
}

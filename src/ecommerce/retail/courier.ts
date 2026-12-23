/** Courier adapter (plan §4). Riders are the default; a real courier implements this once one is chosen. */
export interface Courier {
  readonly name: string;
  book(job: { orderRef: string; address: string; phone: string }): Promise<{ courierRef: string }>;
}

export class SimulatorCourier implements Courier {
  readonly name = 'Courier (simulator)';
  async book({ orderRef }: { orderRef: string }) {
    return { courierRef: `SIM-${orderRef}` };
  }
}

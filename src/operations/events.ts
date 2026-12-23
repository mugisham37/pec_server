declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    'requisition.receipts-due': { requisitionId: string; attempt: number };
  }
}
export const RECEIPTS_DUE = 'requisition.receipts-due';
/** After the due date, chase every 3 days, this many times at most. */
export const MAX_CHASES = 5;
export const CHASE_EVERY_DAYS = 3;

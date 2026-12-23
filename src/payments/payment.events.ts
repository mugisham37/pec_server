declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    'payment.send': { intentId: string; attemptId: string };
    'payment.poll': { attemptId: string; n: number };
    'payment.webhook': { eventId: string; attemptId: string };
    'payment.sim-webhook': { provider: string; reference: string };
  }
}
export {};

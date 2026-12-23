import { inferResponses } from './openapi-infer.js';

it('reads a response schema from a controller return type', { timeout: 120_000 }, () => {
  const all = inferResponses('tsconfig.build.json', (f) => f.endsWith('shared/approvals/approvals.controller.ts'));
  expect(all.get('ApprovalsController_inbox')).toMatchObject({ type: 'object', properties: { items: { type: 'array' } } });
});

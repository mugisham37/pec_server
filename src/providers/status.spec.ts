import { outagesOf } from './status.rules.js';

it('reports a provider only after three failures in a row', () => {
  const fail = { provider: 'momo', ok: false };
  expect(outagesOf([fail, fail])).toEqual([]);
  expect(outagesOf([fail, fail, fail])).toEqual([{ provider: 'momo', label: 'MTN MoMo' }]);
  expect(outagesOf([{ provider: 'momo', ok: true }, fail, fail, fail])).toEqual([]);
});

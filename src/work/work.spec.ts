import { describe, expect, it } from 'vitest';
import { slaDue, transitionError } from './work.rules.js';

describe('work item transitions', () => {
  it('allows the normal path and reopening', () => {
    expect(transitionError('assigned', 'in-progress', true)).toBeNull();
    expect(transitionError('done', 'open', false)).toBeNull();
  });

  it('refuses skips and unassigned starts', () => {
    expect(transitionError('cancelled', 'done', true)).not.toBeNull();
    expect(transitionError('open', 'in-progress', false)).toBe('Assign someone first.');
  });

  it('dates the SLA by priority', () => {
    expect(slaDue(new Date(0), 'urgent').getTime()).toBe(4 * 3_600_000);
  });
});

import { describe, expect, it } from 'vitest';
import { escapeHtml, renderTemplate } from './template.js';

describe('renderTemplate', () => {
  it('fills variables, blocks and lists', () => {
    const t = 'Hi {{tenant.name}}{{#if late}} (late){{/if}}: {{#each rows}}[{{this.a}}]{{/each}} {{missing}}';
    expect(renderTemplate(t, { tenant: { name: 'Ann' }, late: false, rows: [{ a: 1 }, { a: 2 }] })).toBe('Hi Ann: [1][2] ');
  });

  it('escapes values and never re-renders them', () => {
    expect(renderTemplate('{{a}} {{b}}', { a: '<b>{{b}}</b>', b: 'x' }, escapeHtml)).toBe('&lt;b&gt;{{b}}&lt;/b&gt; x');
  });

  it('does not reach prototype properties', () => {
    expect(renderTemplate('{{constructor.name}}', {})).toBe('');
  });
});

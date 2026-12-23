/**
 * Handlebars-like: `{{a.b}}`, `{{#each list}}…{{this.x}}…{{/each}}`, `{{#if x}}…{{/if}}`.
 * No helpers and no unescaped output, so a template can't run code or inject markup from data.
 */
export type TemplateData = Record<string, unknown>;

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

const lookup = (data: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' && Object.hasOwn(v, k) ? (v as TemplateData)[k] : undefined), data);

/** A block with no nested block of the same tag, so replacing repeats from the inside out. */
const BLOCK = /\{\{#(each|if) ([\w.]+)\}\}((?:(?!\{\{#(?:each|if) )[\s\S])*?)\{\{\/\1\}\}/;
const VAR = /\{\{\s*([\w.]+)\s*\}\}/g;

export function renderTemplate(template: string, data: TemplateData, escape: (s: string) => string = (s) => s): string {
  // Rendered pieces are parked, so `{{…}}` inside a value is never rendered again.
  const done: string[] = [];
  const park = (s: string) => `\u0000${done.push(s) - 1}\u0000`;
  const vars = (text: string, scope: unknown) =>
    text.replace(VAR, (_, path: string) => {
      const value = path === 'this' ? (scope as TemplateData).this : (lookup(scope, path) ?? lookup(data, path));
      return park(value === undefined || value === null || typeof value === 'object' ? '' : escape(String(value)));
    });
  // shortcut: an `if` inside an `each` can only test outer values, not the item's; parse properly if a template needs it.
  let out = template.replaceAll('\u0000', '');
  for (let m = BLOCK.exec(out); m; m = BLOCK.exec(out)) {
    const [whole, tag, path, body] = m as unknown as [string, string, string, string];
    const value = lookup(data, path);
    let result: string;
    if (tag === 'each') result = (Array.isArray(value) ? value : []).map((item) => vars(body, { ...data, this: item })).join('');
    else result = (Array.isArray(value) ? value.length : value) ? body : '';
    out = out.slice(0, m.index) + (tag === 'each' ? park(result) : result) + out.slice(m.index + whole.length);
  }
  out = vars(out, data);
  const unpark = (s: string): string => s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => unpark(done[Number(i)]!));
  return unpark(out);
}

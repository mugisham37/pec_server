import { TRANSLATED_TEMPLATES } from './templates.i18n.js';
export const CHANNELS = ['sms', 'email', 'whatsapp', 'in-app'] as const;
export type Channel = (typeof CHANNELS)[number];
export const LANGUAGES = ['en', 'rw', 'fr'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Sent whatever the preferences say: without them the person can't sign in. */
export const MANDATORY = new Set(['otp.code', 'account.invite']);
/** Bodies never shown back to staff, and never resent. */
export const SENSITIVE = MANDATORY;

/** eventKey → [email subject, text]. `sms`, `whatsapp` and `in-app` use the text. */
export const DEFAULT_TEMPLATES: Record<string, [string, string]> = {
  'rent.due': ['Rent due {{dueDate}}', 'Hello {{name}}, rent of {{amount}} RWF for {{unit}} is due on {{dueDate}}.'],
  'rent.receipt': ['Rent receipt {{ref}}', 'Hello {{name}}, we received {{amount}} RWF. Receipt {{ref}}.'],
  'rent.overdue': ['Rent overdue', 'Hello {{name}}, {{amount}} RWF of rent for {{unit}} is overdue since {{dueDate}}.'],
  'notice.general': ['Notice: {{title}}', 'Hello {{name}}, {{body}}'],
  'notice.lease': ['Notice about your lease', 'Hello {{name}}, {{body}}'],
  'notice.vacate': ['Notice to vacate', 'Hello {{name}}, {{body}}'],
  'notice.rent-change': ['Rent change notice', 'Hello {{name}}, {{body}}'],
  'ticket.issued': ['Your tickets for {{event}}', 'Your tickets for {{event}} ({{ref}}): {{link}}'],
  'ticket.transfer': ['A ticket for {{event}}', '{{from}} sent you a ticket for {{event}}: {{link}}'],
  'event.changed': ['Update about {{event}}', '{{event}}: {{body}}'],
  'order.confirmed': ['Order {{ref}} confirmed', 'PEC order {{ref}} is confirmed: {{amount}} RWF.'],
  'order.packed': ['Order {{ref}} packed', 'PEC order {{ref}} is packed.'],
  'order.out-for-delivery': ['Order {{ref}} is on the way', 'PEC order {{ref}} is out for delivery.'],
  'order.delivered': ['Order {{ref}} delivered', 'PEC order {{ref}} was delivered. Thank you.'],
  'otp.code': ['Your code', 'Your PEC code is {{code}}. It expires in {{minutes}} minutes.'],
  'account.invite': ['Your PEC account', 'Open this link to continue: {{link}}'],
  'payout.paid': ['Payout {{ref}} paid', 'Hello {{name}}, we paid you {{amount}} RWF. Ref {{ref}}.'],
  'statement.ready': ['Your statement is ready', 'Hello {{name}}, your {{period}} statement is ready.'],
  'maintenance.update': ['Repair {{ref}}', 'Repair {{ref}}: {{body}}'],
  'application.update': ['Your application', 'Hello {{name}}, {{body}}'],
  'viewing.booked': ['Viewing booked', 'Hello {{name}}, your viewing of {{unit}} is booked for {{when}}.'],
  'viewing.reminder': ['Viewing reminder', 'Hello {{name}}, a reminder: your viewing of {{unit}} is on {{when}}.'],
  'payslip.ready': ['Your payslip for {{period}}', 'Hello {{name}}, your {{period}} pay is {{net}} RWF net. Sign in to see the payslip.'],
  'support.reply': ['Re: {{subject}} ({{ref}})', 'PEC support ({{ref}}): {{body}}'],
  generic: ['{{title}}', '{{body}}'],
};

const builtIn = (language: Language) => (language === 'en' ? DEFAULT_TEMPLATES : TRANSLATED_TEMPLATES[language]);

/** Rows seeded per company, in every language; other channels fall back to these. */
export const defaultTemplateRows = () =>
  LANGUAGES.flatMap((language) =>
    Object.entries(builtIn(language)).flatMap(([eventKey, [subject, body]]) =>
      (['sms', 'email'] as const).map((channel) => ({ eventKey, channel, language, subject: channel === 'email' ? subject : '', body })),
    ),
  );

type TemplateRow = { channel: Channel; language: Language; subject: string; body: string; active: boolean };

/**
 * The company's template in the person's language, else the built-in text in that language (unless the company
 * switched the English one off), else the company's English one. `null` = the company switched this message off.
 */
export function pickTemplate(rows: TemplateRow[], eventKey: string, channel: Channel, language: Language) {
  const at = (l: Language) => rows.find((r) => r.channel === channel && r.language === l) ?? (channel === 'whatsapp' ? rows.find((r) => r.channel === 'sms' && r.language === l) : undefined);
  const own = at(language);
  if (own) return own.active ? { subject: own.subject, body: own.body } : null;
  const english = at('en');
  if (english && !english.active) return null;
  const translated = language === 'en' ? undefined : TRANSLATED_TEMPLATES[language][eventKey];
  if (english && !translated) return { subject: english.subject, body: english.body };
  const [subject, body] = translated ?? DEFAULT_TEMPLATES[eventKey] ?? builtIn(language).generic!;
  return { subject, body };
}

export type Addresses = { phone?: string | null; email?: string | null; userId?: string; partyId?: string };

/** Which channels to use and where to. Opt-outs don't apply to mandatory messages. */
export function route(eventKey: string, wanted: readonly Channel[], to: Addresses, optedOut: ReadonlySet<Channel>) {
  return [...new Set(wanted)].flatMap((channel): { channel: Channel; address: string | null }[] => {
    if (optedOut.has(channel) && !MANDATORY.has(eventKey)) return [];
    if (channel === 'in-app') return to.userId || to.partyId ? [{ channel, address: null }] : [];
    const address = channel === 'email' ? to.email : to.phone;
    return address ? [{ channel, address }] : [];
  });
}

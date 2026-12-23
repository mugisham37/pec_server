import { timingSafeEqual } from 'node:crypto';
import { AppError } from '../shared/errors.js';
import type { Credentials, Hook } from './provider.types.js';

export async function call<T = any>(url: string, init: RequestInit = {}, accept: number[] = []): Promise<{ status: number; data: T }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
  const text = await res.text();
  // The body can echo payer details: only the status goes into errors and logs.
  if (!res.ok && !accept.includes(res.status)) throw new AppError('network', `Provider answered ${res.status}.`);
  return { status: res.status, data: (text ? JSON.parse(text) : {}) as T };
}

export const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

export function need(c: Credentials, key: string): string {
  const value = c[key];
  if (!value) throw new AppError('invalid', `Provider setting "${key}" is missing.`);
  return value;
}

export const same = (a: unknown, b: string) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const header = (hook: Hook, name: string) => [hook.headers[name]].flat()[0];
/** 250XXXXXXXXX */
export const msisdn = (phone: string) => `250${phone.replace(/\D/g, '').slice(-9)}`;
export const noPayout = () => Promise.reject(new AppError('invalid', 'This provider cannot send money.'));

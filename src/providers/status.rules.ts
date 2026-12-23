const LABELS: Record<string, string> = { momo: 'MTN MoMo', airtel: 'Airtel Money', flutterwave: 'Card payments', rra: 'RRA (EBM and TIN)' };

/** Down = the last three calls all failed. Calls come newest first; one success clears it. */
export function outagesOf(calls: { provider: string; ok: boolean }[]) {
  return Object.entries(LABELS).flatMap(([provider, label]) => {
    const last = calls.filter((c) => c.provider === provider).slice(0, 3);
    return last.length === 3 && last.every((c) => !c.ok) ? [{ provider, label }] : [];
  });
}

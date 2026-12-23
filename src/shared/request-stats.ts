/** Requests and server errors of the last five minutes, in memory (per process). */
const WINDOW = 300;
const slots = Array.from({ length: WINDOW }, () => ({ second: -1, requests: 0, errors: 0 }));

export function countRequest(status: number, now = Date.now()) {
  const second = Math.floor(now / 1000);
  const slot = slots[second % WINDOW]!;
  if (slot.second !== second) Object.assign(slot, { second, requests: 0, errors: 0 });
  slot.requests++;
  if (status >= 500) slot.errors++;
}

export function requestStats(now = Date.now()) {
  const oldest = Math.floor(now / 1000) - WINDOW;
  let requests = 0;
  let errors = 0;
  for (const s of slots) {
    if (s.second <= oldest) continue;
    requests += s.requests;
    errors += s.errors;
  }
  return { windowSeconds: WINDOW, requests, errors, errorRate: requests ? errors / requests : 0 };
}

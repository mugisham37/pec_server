// Front door for one PEC host (site or admin) until the custom domain exists: forwards to the Railway web
// service and tells it which host the visitor used (x-pec-host, read by pec_web src/proxy.ts).
// Deployed as pec-site and pec-admin with ORIGIN = the Railway web URL.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = new URL(env.ORIGIN);
    const target = new URL(url.pathname + url.search, origin);
    const headers = new Headers(request.headers);
    headers.set("x-pec-host", url.host);
    headers.set("x-forwarded-proto", "https");
    const immutable = url.pathname.startsWith("/_next/static/");
    const res = await fetch(target, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
      cf: immutable ? { cacheEverything: true, cacheTtl: 31536000 } : undefined,
    });
    const out = new Response(res.body, res);
    const loc = out.headers.get("location");
    if (loc) out.headers.set("location", loc.replace(origin.origin, url.origin));
    return out;
  },
};

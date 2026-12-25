// Relay for Earshot (Pocket Casts) and Bedside (Hoopla) — a Cloudflare Worker (free plan is plenty).
// It forwards requests from your own site to these services and adds the headers browsers need.
// It stores nothing and refuses requests from any other site.
//   <relay>/api/...     -> https://api.pocketcasts.com/...
//   <relay>/podcast/... -> https://podcast-api.pocketcasts.com/...
//   <relay>/hoopla/...  -> https://patron-api-gateway.hoopladigital.com/...

const ALLOWED_ORIGIN = "https://meander7.github.io";
const HOSTS = {
  api: "https://api.pocketcasts.com",
  podcast: "https://podcast-api.pocketcasts.com",
  hoopla: "https://patron-api-gateway.hoopladigital.com",
};
// Hoopla's servers expect to be talking to their own website.
const EXTRA_HEADERS = {
  hoopla: {
    "Origin": "https://www.hoopladigital.com",
    "Referer": "https://www.hoopladigital.com/",
    "apollographql-client-name": "hoopla-www",
    "apollographql-client-version": "5.3.5",
  },
};

export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.headers.get("Origin") !== ALLOWED_ORIGIN) return new Response("Forbidden", { status: 403 });

    const url = new URL(request.url);
    const [, host, ...rest] = url.pathname.split("/");
    if (!HOSTS[host]) return new Response("Not found", { status: 404, headers: cors });

    const headers = { "Content-Type": request.headers.get("Content-Type") || "application/json", ...(EXTRA_HEADERS[host] || {}) };
    const auth = request.headers.get("Authorization");
    if (auth) headers.Authorization = auth;

    const upstream = await fetch(`${HOSTS[host]}/${rest.join("/")}${url.search}`, {
      method: request.method,
      headers,
      body: request.method === "POST" ? await request.text() : undefined,
    });
    const response = new Response(upstream.body, upstream);
    for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
    return response;
  },
};

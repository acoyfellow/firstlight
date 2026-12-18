import { AttestorDO, type Env } from "./attestor-do.ts";

export { AttestorDO };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type",
        },
      });
    }
    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "firstlight",
        domain: "firstlight.customer0.dev",
        loaderBound: Boolean(env.LOADER && typeof env.LOADER.get === "function"),
      });
    }
    if (url.pathname.startsWith("/api/")) {
      const rawLedger = url.searchParams.get("ledger") || "primary";
      const ledgerName = rawLedger.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "primary";
      const stub = env.ATTESTOR.get(env.ATTESTOR.idFromName(ledgerName));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

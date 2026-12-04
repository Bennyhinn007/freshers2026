/**
 * Minimal local stand-in for the Supabase API gateway, for end-to-end tests
 * without Docker: forwards /rest/v1/* to a local PostgREST server.
 * (Supabase Auth is not emulated, so admin sign-in cannot be tested this way.)
 *
 *   node tests/e2e/local-gateway.mjs            # gateway on :54400 -> PostgREST on :54401
 *   node tests/e2e/local-gateway.mjs --jwt      # print anon/service_role JWTs for LOCAL_JWT_SECRET
 */
import http from "node:http";
import { createHmac } from "node:crypto";

const secret = process.env.LOCAL_JWT_SECRET ?? "local-e2e-jwt-secret-local-e2e-jwt-secret";

function jwt(role) {
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const head = enc({ alg: "HS256", typ: "JWT" });
  const body = enc({ role, iss: "local-e2e", iat: 1700000000, exp: 4102444800 });
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

if (process.argv.includes("--jwt")) {
  console.log(JSON.stringify({ anon: jwt("anon"), service_role: jwt("service_role") }));
  process.exit(0);
}

const port = Number(process.env.GATEWAY_PORT ?? 54400);
const upstream = Number(process.env.POSTGREST_PORT ?? 54401);
// No upstream keep-alive: reused sockets closed by PostgREST caused intermittent "socket hang up".
const agent = new http.Agent({ keepAlive: false, maxSockets: 256 });

http
  .createServer((req, res) => {
    if (!req.url?.startsWith("/rest/v1")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Only /rest/v1 is emulated" }));
      return;
    }
    const headers = { ...req.headers, host: `localhost:${upstream}` };
    const proxied = http.request(
      { host: "localhost", port: upstream, path: req.url.slice("/rest/v1".length) || "/", method: req.method, headers, agent },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    proxied.on("error", (e) => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: e.message }));
    });
    req.pipe(proxied);
  })
  .listen(port, () => console.log(`gateway :${port} -> postgrest :${upstream}`));

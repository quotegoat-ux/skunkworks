import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";

export type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;

export interface Running {
  url: string;
  close(): Promise<void>;
}

export function listen(port: number, handler: Handler): Promise<Running> {
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    handler(req, res, url).catch((err) => {
      console.error(err);
      if (!res.headersSent) json(res, 500, { error: "server_error" });
    });
  });
  return new Promise((resolve) => {
    server.listen(port, () =>
      resolve({
        url: `http://localhost:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      }),
    );
  });
}

export async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new URLSearchParams(await readBody(req));
}

export function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

/** RFC 6749 §5.2 token error. */
export function oauthError(res: ServerResponse, status: number, error: string, description: string): void {
  json(res, status, { error, error_description: description });
}

/** client_secret_basic or client_secret_post. Returns the client_id the caller proved, or null. */
export function authenticateClient(
  req: IncomingMessage,
  form: URLSearchParams,
  secrets: Record<string, string>,
): string | null {
  let id = form.get("client_id");
  let secret = form.get("client_secret");
  const auth = req.headers.authorization;
  if (auth?.startsWith("Basic ")) {
    const [u, p] = Buffer.from(auth.slice(6), "base64").toString().split(":");
    id = decodeURIComponent(u ?? "");
    secret = decodeURIComponent(p ?? "");
  }
  if (!id || !secret || secrets[id] !== secret) return null;
  return id;
}

export function scopeSet(s: string | null | undefined): Set<string> {
  return new Set((s ?? "").split(" ").filter(Boolean));
}

export function intersect(a: Set<string>, b: Set<string>): Set<string> {
  return new Set([...a].filter((x) => b.has(x)));
}

export function scopeString(s: Iterable<string>): string {
  return [...s].sort().join(" ");
}

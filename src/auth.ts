export type UserRole = "admin" | "member" | "viewer";

export interface AuthUser {
  sub: string;
  email: string;
  name: string;
  tenantId: string;
  role: UserRole;
}

interface DemoAccount extends AuthUser {
  password: string;
}

/**
 * Synthetic non-production demo accounts for Playwright UI & API+UI hybrid labs.
 */
export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  {
    sub: "usr_admin",
    email: "admin@acme.test",
    name: "Alex Chen (Admin)",
    password: "demo-admin-pass",
    tenantId: "acme",
    role: "admin",
  },
  {
    sub: "usr_alice",
    email: "alice@acme.test",
    name: "Alice Rivera (Member)",
    password: "demo-alice-pass",
    tenantId: "acme",
    role: "member",
  },
  {
    sub: "usr_viewer",
    email: "viewer@acme.test",
    name: "Sam Patel (Viewer)",
    password: "demo-viewer-pass",
    tenantId: "acme",
    role: "viewer",
  },
  {
    sub: "usr_bob",
    email: "bob@globex.test",
    name: "Bob Novak (Globex Member)",
    password: "demo-bob-pass",
    tenantId: "globex",
    role: "member",
  },
];

export const SESSION_COOKIE_NAME = "tf_session";
const TOKEN_TTL_SECONDS = 7200; // 2 hours
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> | null {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  if (mod === 1) return null;
  const normalized = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  try {
    const binary = atob(normalized);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

export async function authenticateDemoUser(
  email: string,
  password: string,
): Promise<AuthUser | null> {
  if (email.length > 120 || password.length > 128) return null;
  const normalizedEmail = email.trim().toLowerCase();
  let matched: DemoAccount | null = null;

  for (const account of DEMO_ACCOUNTS) {
    const emailMatches = account.email === normalizedEmail;
    const passMatches = await timingSafeStringEqual(password, account.password);
    if (emailMatches && passMatches) {
      matched = account;
    }
  }

  if (!matched) return null;
  return {
    sub: matched.sub,
    email: matched.email,
    name: matched.name,
    tenantId: matched.tenantId,
    role: matched.role,
  };
}

export async function signToken(
  user: AuthUser,
  secret: string,
): Promise<{ token: string; expiresIn: number }> {
  const now = Math.floor(Date.now() / 1000);
  const headerPart = toBase64Url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payloadPart = toBase64Url(
    encoder.encode(
      JSON.stringify({
        sub: user.sub,
        email: user.email,
        name: user.name,
        tenantId: user.tenantId,
        role: user.role,
        iat: now,
        exp: now + TOKEN_TTL_SECONDS,
      }),
    ),
  );
  const signingInput = `${headerPart}.${payloadPart}`;
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  const sigPart = toBase64Url(new Uint8Array(signature));
  return { token: `${signingInput}.${sigPart}`, expiresIn: TOKEN_TTL_SECONDS };
}

export async function verifyToken(token: string, secret: string): Promise<AuthUser | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [headerPart, payloadPart, sigPart] = parts;
  const sigBytes = fromBase64Url(sigPart);
  const payloadBytes = fromBase64Url(payloadPart);
  if (!sigBytes || !payloadBytes) return null;

  const key = await importHmacKey(secret);
  const validSig = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes,
    encoder.encode(`${headerPart}.${payloadPart}`),
  );
  if (!validSig) return null;

  try {
    const payload = JSON.parse(decoder.decode(payloadBytes)) as Record<string, unknown>;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof payload.sub !== "string" ||
      typeof payload.email !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.tenantId !== "string" ||
      (payload.role !== "admin" && payload.role !== "member" && payload.role !== "viewer") ||
      typeof payload.exp !== "number" ||
      payload.exp <= now
    ) {
      return null;
    }
    return {
      sub: payload.sub,
      email: payload.email,
      name: payload.name,
      tenantId: payload.tenantId,
      role: payload.role,
    };
  } catch {
    return null;
  }
}

export function extractSessionToken(request: Request): string | null {
  const authHeader = request.headers.get("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookieHeader = request.headers.get("Cookie");
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === SESSION_COOKIE_NAME && val) {
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

export function buildSessionCookie(token: string, requestUrl: string, maxAge = TOKEN_TTL_SECONDS): string {
  const isHttps = requestUrl.startsWith("https://");
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

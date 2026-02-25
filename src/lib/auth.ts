import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { getEnv } from "./env";

const COOKIE_NAME = "cashbridge_token";
const TOKEN_ISSUER = "cashbridge";
const TOKEN_AUDIENCE = "cashbridge-web";

export type Role = "ADMIN" | "USER";
export type AuthToken = { uid: number; role: Role; phone: string };

function secretKey() {
  const env = getEnv();
  return new TextEncoder().encode(env.JWT_SECRET);
}

export async function createToken(payload: AuthToken): Promise<string> {
  return await new SignJWT(payload as any)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(TOKEN_ISSUER)
    .setAudience(TOKEN_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secretKey());
}

export async function verifyToken(token: string): Promise<AuthToken> {
  const { payload } = await jwtVerify(token, secretKey(), {
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
  });
  return {
    uid: Number(payload.uid),
    role: payload.role as Role,
    phone: String(payload.phone),
  };
}

export function setAuthCookie(token: string) {
  cookies().set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
}

export function clearAuthCookie() {
  cookies().set(COOKIE_NAME, "", { httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 0 }); // maxAge:0 expires immediately
}

export function getAuthCookie(): string | undefined {
  return cookies().get(COOKIE_NAME)?.value;
}

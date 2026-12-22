import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { SignJWT, decodeProtectedHeader, jwtVerify } from "jose";
import { AppError } from "../../errors/app-error.js";
import type { KeyPairMap } from "../auth/jwt.js";

export interface PlatformTokenClaims {
  sub: string;
  email: string;
  kind: "platform_admin";
}

export class PlatformJwtService {
  private readonly privateKeys = new Map<string, KeyObject>();
  private readonly publicKeys = new Map<string, KeyObject>();

  constructor(
    private readonly activeKid: string,
    keys: KeyPairMap,
    private readonly ttlSeconds = 900,
  ) {
    for (const [kid, pair] of Object.entries(keys)) {
      if (pair.publicKey) {
        this.publicKeys.set(kid, createPublicKey(pair.publicKey));
      }
      if (pair.privateKey) {
        this.privateKeys.set(kid, createPrivateKey(pair.privateKey));
      }
    }
  }

  async sign(claims: PlatformTokenClaims): Promise<string> {
    const key = this.privateKeys.get(this.activeKid);
    if (!key) {
      throw new AppError(500, "INTERNAL", "Platform signing key unavailable");
    }
    return new SignJWT({ ...claims })
      .setProtectedHeader({ alg: "EdDSA", kid: this.activeKid })
      .setIssuer("dynamic-crm-platform")
      .setAudience("platform-admin")
      .setSubject(claims.sub)
      .setIssuedAt()
      .setExpirationTime(`${this.ttlSeconds}s`)
      .sign(key);
  }

  async verify(token: string): Promise<PlatformTokenClaims> {
    let header: { kid?: string };
    try {
      header = decodeProtectedHeader(token);
    } catch {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid platform token");
    }
    const pub = header.kid ? this.publicKeys.get(header.kid) : undefined;
    if (!pub) {
      throw new AppError(401, "UNAUTHENTICATED", "Unknown platform signing key");
    }
    try {
      const { payload } = await jwtVerify(token, pub, {
        issuer: "dynamic-crm-platform",
        audience: "platform-admin",
      });
      if (payload.kind !== "platform_admin" || typeof payload.sub !== "string" || typeof payload.email !== "string") {
        throw new AppError(401, "UNAUTHENTICATED", "Invalid platform token claims");
      }
      return {
        sub: payload.sub,
        email: payload.email,
        kind: "platform_admin",
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(401, "UNAUTHENTICATED", "Platform token expired or invalid");
    }
  }
}

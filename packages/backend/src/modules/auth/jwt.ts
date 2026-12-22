import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { SignJWT, decodeProtectedHeader, jwtVerify } from "jose";
import { AppError } from "../../errors/app-error.js";

export interface KeyPairMap {
  [kid: string]: {
    privateKey?: string | undefined;
    publicKey: string;
  };
}

export type AccessTokenKind = "access" | "mfa_pending" | "mfa_enroll";

export interface AccessTokenClaims {
  sub: string;
  tid: string;
  cid: string | null;
  ver: number;
  kind: AccessTokenKind;
  mfaAt?: number;
}

export class JwtService {
  private readonly privateKeys = new Map<string, KeyObject>();
  private readonly publicKeys = new Map<string, KeyObject>();

  constructor(
    private readonly activeKid: string,
    keys: KeyPairMap,
    private readonly accessTtlSeconds: number,
    private readonly issuer = "dynamic-crm",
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

  async signAccessToken(claims: AccessTokenClaims, ttlSeconds?: number): Promise<string> {
    const priv = this.privateKeys.get(this.activeKid);
    if (!priv) {
      throw new AppError(500, "INTERNAL", "Active signing key not configured");
    }

    const ttl = ttlSeconds ?? this.accessTtlSeconds;
    const payload: Record<string, unknown> = {
      tid: claims.tid,
      cid: claims.cid,
      ver: claims.ver,
      kind: claims.kind,
      ...(claims.mfaAt !== undefined ? { mfaAt: claims.mfaAt } : {}),
    };

    return new SignJWT(payload)
      .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: this.activeKid })
      .setSubject(claims.sub)
      .setIssuer(this.issuer)
      .setIssuedAt()
      .setExpirationTime(`${ttl}s`)
      .sign(priv);
  }

  async verifyAccessToken(
    token: string,
    expectedKind: AccessTokenKind | readonly AccessTokenKind[] = "access",
  ): Promise<AccessTokenClaims> {
    let kid: string | undefined;
    try {
      const header = decodeProtectedHeader(token);
      kid = typeof header.kid === "string" ? header.kid : undefined;
    } catch {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid token");
    }

    if (!kid) {
      throw new AppError(401, "UNAUTHENTICATED", "Missing token key id");
    }

    const pub = this.publicKeys.get(kid);
    if (!pub) {
      throw new AppError(401, "UNAUTHENTICATED", "Unknown signing key");
    }

    try {
      const { payload } = await jwtVerify(token, pub, {
        algorithms: ["EdDSA"],
        issuer: this.issuer,
      });

      const sub = payload.sub;
      const tid = payload["tid"];
      const cid = payload["cid"];
      const ver = payload["ver"];
      const kind = payload["kind"];
      const mfaAt = payload["mfaAt"];

      const allowedKinds = Array.isArray(expectedKind) ? expectedKind : [expectedKind];
      if (
        typeof sub !== "string" ||
        typeof tid !== "string" ||
        (cid !== null && typeof cid !== "string") ||
        typeof ver !== "number" ||
        typeof kind !== "string" ||
        !allowedKinds.includes(kind as AccessTokenKind)
      ) {
        throw new AppError(401, "UNAUTHENTICATED", "Invalid token claims");
      }

      return {
        sub,
        tid,
        cid,
        ver,
        kind: kind as AccessTokenKind,
        ...(typeof mfaAt === "number" ? { mfaAt } : {}),
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(401, "UNAUTHENTICATED", "Invalid or expired token");
    }
  }
}

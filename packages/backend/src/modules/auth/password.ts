import argon2 from "argon2";

// FR-AUTH-01: Argon2id with 19 MiB memory, time cost 2, parallelism 1
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

let cachedDummyHash: string | null = null;

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

/**
 * Constant-time mitigation so unknown emails execute an Argon2id check just like known emails.
 */
export async function verifyDummyPassword(plain: string): Promise<void> {
  if (!cachedDummyHash) {
    cachedDummyHash = await hashPassword("dummy-timing-parity-secret-value");
  }
  await verifyPassword(cachedDummyHash, plain);
}

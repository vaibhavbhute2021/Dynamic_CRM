import { z } from "zod";

const keyPairSchema = z
  .object({
    privateKey: z.string().optional(),
    publicKey: z.string(),
  })
  .strict();

const keysJsonSchema = z.string().transform((raw, ctx) => {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = z.record(z.string().min(1), keyPairSchema).safeParse(parsed);
    if (!result.success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid key map structure" });
      return z.NEVER;
    }
    return result.data;
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Must be valid JSON key map" });
    return z.NEVER;
  }
});

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  DATABASE_URL: z.string().url(),
  DIRECT_DATABASE_URL: z.string().url().optional(),
  DATABASE_MIGRATION_URL: z.string().url().optional(),
  JWT_ED25519_ACTIVE_KID: z.string().min(1).default("dev-2026-12"),
  JWT_ED25519_KEYS: keysJsonSchema.default("{}"),
  PLATFORM_JWT_ACTIVE_KID: z.string().min(1).default("plat-2026-12"),
  PLATFORM_JWT_KEYS: keysJsonSchema.default("{}"),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3600).max(2592000).default(1209600),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:4200")
    .transform((s) =>
      s
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  MFA_ENCRYPTION_KEY: z.string().min(32).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1).default("dev-razorpay-webhook-secret"),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).default("dev-stripe-webhook-secret"),
  EMAIL_PROVIDER: z.enum(["console", "ses", "postmark", "resend"]).default("console"),
  EMAIL_FROM: z.string().email().default("noreply@example.com"),
});

export type AppEnv = z.infer<typeof envSchema>;

export function parseEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return result.data;
}

import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  // JWT_SECRET must be at least 32 chars to ensure ≥256 bits of effective entropy.
  JWT_SECRET: z.string().min(32),
  ADMIN_SETUP_KEY: z.string().min(12),
  BLOCKFROST_PROJECT_ID: z.string().min(1),
  BLOCKFROST_BASE_URL: z.string().url(),
  LYBI_ASSET_UNIT: z.string().min(10),
  ADASTAT_BASE_URL: z.string().url().optional(),
  APP_NAME: z.string().optional(),
  // Backward-compatible: dedicated secrets are optional at env schema level.
  // Runtime helpers will prefer these dedicated secrets and otherwise fall back
  // to JWT_SECRET when available (>=32 chars).
  SEED_BACKUP_SECRET: z.string().min(32).optional(),
  PASSKEY_CHALLENGE_SECRET: z.string().min(32).optional(),
  // CRON_SECRET protects the hourly LYBI price refresh endpoint.
  CRON_SECRET: z.string().min(16).optional(),
  // APP_ORIGIN is the canonical HTTPS origin of the deployment (e.g. https://cashbridge.app).
  // Used to derive whether secure cookies should be enabled regardless of NODE_ENV.
  // Optional — falls back to NODE_ENV === "production" when absent.
  APP_ORIGIN: z.string().url().optional(),
  // Optional Web Push (VAPID) keys for browser notifications.
  PUSH_VAPID_PUBLIC_KEY: z.string().min(20).optional(),
  PUSH_VAPID_PRIVATE_KEY: z.string().min(20).optional(),
  PUSH_VAPID_SUBJECT: z.string().min(8).optional(),
  // Agent API key for machine-to-machine tool access.
  AGENT_API_KEY: z.string().min(24).optional(),
  // Production safety switch for admin bootstrap endpoint.
  ADMIN_BOOTSTRAP_ENABLED: z.enum(["0", "1"]).optional(),
  // Optional runtime switches for sensitive operational endpoints.
  DEBUG_API_ENABLED: z.enum(["0", "1"]).optional(),
  CRON_ALLOW_GET: z.enum(["0", "1"]).optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export function getEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment variables:\n${issues}`);
  }
  return parsed.data;
}

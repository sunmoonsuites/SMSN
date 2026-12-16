import express from 'express';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import dns from 'dns/promises';
import net from 'net';
import nodemailer from 'nodemailer';
import { GoogleGenAI, Type } from '@google/genai';

function getCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHeaderInjection(raw: unknown, maxLen = 200): string {
  return String(raw ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isValidSingleEmail(raw: unknown): boolean {
  const email = String(raw ?? '').trim();
  if (!email || email.length > 254 || /[\r\n\0<>]/.test(email)) return false;
  return /^[^\s@,;:"()[\]\\]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email);
}

function timingSafeCompare(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(String(a)).digest();
  const digestB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function hashSecretScrypt(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifySecretScrypt(secret: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  const derived = crypto.scryptSync(secret, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function isPrivateIp(ip: string): boolean {
  let cleanIp = ip.trim().toLowerCase();
  if (cleanIp.startsWith('::ffff:')) {
    cleanIp = cleanIp.slice(7);
  }
  const version = net.isIP(cleanIp);
  if (version === 4) {
    const octets = cleanIp.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    if (cleanIp === '::' || cleanIp === '::1') return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true;
    if (cleanIp.startsWith('fe80') || cleanIp.startsWith('fec0')) return true;
    return false;
  }
  return true;
}

async function isSafePublicUrl(
  rawUrl: string,
  allowedDomains?: string[]
): Promise<{ safe: boolean; url?: URL; error?: string }> {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:') {
      return { safe: false, error: 'Only HTTPS URLs are permitted.' };
    }
    if (parsed.username || parsed.password) {
      return { safe: false, error: 'Embedded URL credentials are not permitted.' };
    }
    if (parsed.port && parsed.port !== '443') {
      return { safe: false, error: 'Non-standard ports are not permitted.' };
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal'
    ) {
      return { safe: false, error: 'Local or internal hostnames are not permitted.' };
    }
    if (allowedDomains && allowedDomains.length > 0) {
      const matched = allowedDomains.some((d) => host === d || host.endsWith(`.${d}`));
      if (!matched) {
        return { safe: false, error: `Host "${host}" is not on the approved domain allowlist.` };
      }
    }
    if (net.isIP(host)) {
      if (isPrivateIp(host)) {
        return { safe: false, error: 'Private or loopback IP addresses are not permitted.' };
      }
      return { safe: true, url: parsed };
    }
    const resolved = await dns.lookup(host, { all: true }).catch(() => []);
    if (!resolved.length) {
      return { safe: false, error: 'Unable to resolve destination host.' };
    }
    for (const addr of resolved) {
      if (isPrivateIp(addr.address)) {
        return { safe: false, error: 'Destination resolves to a private network IP address.' };
      }
    }
    return { safe: true, url: parsed };
  } catch {
    return { safe: false, error: 'Invalid URL format.' };
  }
}

const DEFAULT_PUBLIC_SUPABASE_URL = 'https://uaagbjoxehxmyhngyomv.supabase.co';
const DEFAULT_PUBLIC_SUPABASE_ANON_KEY = 'sb_publishable_kQKQZaeaYhXZi1htiDjbgA_9oEMnW2t';

function getServerSupabaseConfig() {
  const url = String(
    process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_PUBLIC_SUPABASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
  const anonKey = String(
    process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || DEFAULT_PUBLIC_SUPABASE_ANON_KEY
  ).trim();
  const serviceKey = String(
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || ''
  ).trim();
  return { url, anonKey, serviceKey };
}

function isValidSupabaseTargetBase(rawBase: string): { valid: boolean; cleanBase?: string; error?: string } {
  const raw = String(rawBase || '').trim().replace(/\/+$/, '');
  if (!raw) return { valid: false, error: 'Supabase URL not configured on server' };

  const configuredBase = String(
    process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_PUBLIC_SUPABASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
  if (configuredBase && raw.toLowerCase() === configuredBase.toLowerCase()) {
    return { valid: true, cleanBase: configuredBase };
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
      return { valid: false, error: 'Invalid Supabase target URL scheme or authority.' };
    }
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
      return { valid: false, error: 'Supabase base URL must not include paths.' };
    }
    if (!/^[a-z0-9-]{4,64}\.supabase\.co$/i.test(parsed.hostname)) {
      return { valid: false, error: 'Only verified *.supabase.co HTTPS project URLs are allowed.' };
    }
    return { valid: true, cleanBase: parsed.origin };
  } catch {
    return { valid: false, error: 'Invalid Supabase target base URL.' };
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Safe HTTP security headers (preserve iframe compatibility for AI Studio preview)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // In-memory sliding-window rate limiter
  const rateLimitBuckets = new Map<string, number[]>();
  function getClientIp(req: express.Request): string {
    const cfIp = req.headers['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }
  function checkRateLimit(bucket: string, key: string, maxRequests: number, windowMs: number): boolean {
    const mapKey = `${bucket}:${key}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = (rateLimitBuckets.get(mapKey) || []).filter((ts) => ts > cutoff);
    if (prev.length >= maxRequests) {
      rateLimitBuckets.set(mapKey, prev);
      return false;
    }
    prev.push(now);
    rateLimitBuckets.set(mapKey, prev);
    if (rateLimitBuckets.size > 10000) {
      const oldestKey = rateLimitBuckets.keys().next().value;
      if (oldestKey) rateLimitBuckets.delete(oldestKey);
    }
    return true;
  }

  const cliPort = getCliArg('--port') || getCliArg('-p');
  const cliHost = getCliArg('--host') || '0.0.0.0';

  const isDevMode =
    process.env.npm_lifecycle_event === 'dev' ||
    process.env.NODE_ENV !== 'production';
  const PORT = Number(cliPort) || (isDevMode ? 3000 : Number(process.env.PORT) || 3000);

  const EPHEMERAL_OTP_SECRET = crypto.randomBytes(32).toString('hex');
  const EPHEMERAL_AUTH_SECRET = crypto.randomBytes(32).toString('hex');
  const OTP_SECRET = process.env.OTP_SIGNING_SECRET || EPHEMERAL_OTP_SECRET;
  const AUTH_SECRET = process.env.ADMIN_AUTH_SECRET || process.env.OTP_SIGNING_SECRET || EPHEMERAL_AUTH_SECRET;

  // Integration secrets runtime cache (hydrated from encrypted Supabase Vault / local encrypted store / env)
  const integrationSecrets = {
    razorpayKeyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
    yanoljaApiKey: (process.env.YANOLJA_API_KEY || '').trim(),
    gmailUser: (process.env.GMAIL_USER || '').trim(),
    gmailAppPassword: (process.env.GMAIL_APP_PASSWORD || '').trim().replace(/\s+/g, ''),
    brevoApiKey: (process.env.BREVO_API_KEY || '').trim(),
    resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
    senderName: 'Sun Moon Suites',
    crmWorkerUrl: (process.env.CRM_WORKER_URL || '').trim(),
    crmWorkerSecret: (process.env.CRM_WORKER_SECRET || '').trim(),
  };

  const LOCAL_SECRETS_FILE = path.join(process.cwd(), '.integration_secrets.enc.json');
  let localFallbackVaultKey = '';

  function getEnvVaultSeed(): string {
    return String(
      process.env.VAULT_ENCRYPTION_KEY ||
        process.env.ADMIN_AUTH_SECRET ||
        process.env.ADMIN_PASSCODE ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_SECRET_KEY ||
        ''
    ).trim();
  }

  function getVaultAccessHash(seed: string): string {
    return crypto.createHash('sha256').update(`sms-vault-access-v1:${seed}`).digest('hex');
  }

  function getVaultAesKey(seed: string): Buffer {
    return crypto.createHash('sha256').update(`sms-vault-aes-v1:${seed}`).digest();
  }

  function encryptVaultPayload(data: Record<string, any>, seed: string): string {
    const iv = crypto.randomBytes(12);
    const key = getVaultAesKey(seed);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plain = JSON.stringify(data);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('hex')}:${encrypted.toString('hex')}:${tag.toString('hex')}`;
  }

  function decryptVaultPayload(token: string, seed: string): Record<string, any> | null {
    try {
      if (!token || typeof token !== 'string' || !token.startsWith('v1:')) return null;
      const parts = token.split(':');
      if (parts.length !== 4) return null;
      const [, ivHex, cipherHex, tagHex] = parts;
      const iv = Buffer.from(ivHex, 'hex');
      const encrypted = Buffer.from(cipherHex, 'hex');
      const tag = Buffer.from(tagHex, 'hex');
      const key = getVaultAesKey(seed);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(decrypted);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function applyDecryptedSecrets(parsed: Record<string, any> | null) {
    if (!parsed) return;
    if (typeof parsed.razorpayKeyId === 'string' && parsed.razorpayKeyId.trim()) {
      integrationSecrets.razorpayKeyId = parsed.razorpayKeyId.trim();
    }
    if (typeof parsed.razorpayKeySecret === 'string' && parsed.razorpayKeySecret.trim()) {
      integrationSecrets.razorpayKeySecret = parsed.razorpayKeySecret.trim();
    }
    if (typeof parsed.yanoljaApiKey === 'string' && parsed.yanoljaApiKey.trim()) {
      integrationSecrets.yanoljaApiKey = parsed.yanoljaApiKey.trim();
    }
    if (typeof parsed.gmailUser === 'string' && parsed.gmailUser.trim()) {
      integrationSecrets.gmailUser = parsed.gmailUser.trim();
    }
    if (typeof parsed.gmailAppPassword === 'string' && parsed.gmailAppPassword.trim()) {
      integrationSecrets.gmailAppPassword = parsed.gmailAppPassword.trim().replace(/\s+/g, '');
    }
    if (typeof parsed.brevoApiKey === 'string' && parsed.brevoApiKey.trim()) {
      integrationSecrets.brevoApiKey = parsed.brevoApiKey.trim();
    }
    if (typeof parsed.resendApiKey === 'string' && parsed.resendApiKey.trim()) {
      integrationSecrets.resendApiKey = parsed.resendApiKey.trim();
    }
    if (typeof parsed.senderName === 'string' && parsed.senderName.trim()) {
      integrationSecrets.senderName = parsed.senderName.trim();
    }
    if (typeof parsed.crmWorkerUrl === 'string') {
      integrationSecrets.crmWorkerUrl = parsed.crmWorkerUrl.trim();
    }
    if (typeof parsed.crmWorkerSecret === 'string' && parsed.crmWorkerSecret.trim()) {
      integrationSecrets.crmWorkerSecret = parsed.crmWorkerSecret.trim();
    }
  }

  let lastVaultHydrateAt = 0;
  let activeHydratePromise: Promise<void> | null = null;
  let dbVaultReady = false;

  async function persistIntegrationSecrets(): Promise<{ persistedToDatabase: boolean; persistedLocally: boolean }> {
    const seed = getEnvVaultSeed() || localFallbackVaultKey;
    let persistedLocally = false;
    let persistedToDatabase = false;

    if (seed) {
      const encryptedPayload = encryptVaultPayload(integrationSecrets, seed);
      try {
        fs.writeFileSync(LOCAL_SECRETS_FILE, JSON.stringify({ encryptedPayload, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
        persistedLocally = true;
      } catch {
        // Ignore local write error
      }

      const { url: sbUrl, anonKey, serviceKey } = getServerSupabaseConfig();
      const envSeed = getEnvVaultSeed();
      if (sbUrl && (serviceKey || (anonKey && envSeed))) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        try {
          const accessHash = getVaultAccessHash(envSeed || seed);
          if (serviceKey) {
            const resp = await fetch(`${sbUrl}/rest/v1/private_integration_secrets?on_conflict=id`, {
              method: 'POST',
              signal: controller.signal,
              headers: {
                'Content-Type': 'application/json',
                apikey: serviceKey,
                Authorization: `Bearer ${serviceKey}`,
                Prefer: 'resolution=merge-duplicates,return=minimal',
              },
              body: JSON.stringify({
                id: 'primary',
                access_key_hash: accessHash,
                encrypted_payload: encryptedPayload,
                updated_at: new Date().toISOString(),
              }),
            });
            if (resp.ok) persistedToDatabase = true;
          } else {
            const resp = await fetch(`${sbUrl}/rest/v1/rpc/upsert_integration_secrets_vault`, {
              method: 'POST',
              signal: controller.signal,
              headers: {
                'Content-Type': 'application/json',
                apikey: anonKey,
                Authorization: `Bearer ${anonKey}`,
              },
              body: JSON.stringify({
                p_id: 'primary',
                p_access_hash: accessHash,
                p_encrypted_payload: encryptedPayload,
              }),
            });
            if (resp.ok) {
              const okFlag = await resp.json().catch(() => false);
              if (okFlag === true) persistedToDatabase = true;
            }
          }
        } catch {
          // Database vault table may not be created yet; local encrypted store remains active
        } finally {
          clearTimeout(timer);
        }
      }
    }

    if (persistedToDatabase) {
      dbVaultReady = true;
      lastVaultHydrateAt = Date.now();
    }
    return { persistedToDatabase, persistedLocally };
  }

  async function ensureSecretsHydrated(force = false): Promise<void> {
    if (!force && Date.now() - lastVaultHydrateAt < 60_000 && lastVaultHydrateAt > 0) {
      return;
    }
    if (activeHydratePromise) return activeHydratePromise;

    activeHydratePromise = (async () => {
      try {
        const envSeed = getEnvVaultSeed();
        const seed = envSeed || localFallbackVaultKey;

        // 1. Local encrypted fallback file
        if (seed && fs.existsSync(LOCAL_SECRETS_FILE)) {
          try {
            const raw = JSON.parse(fs.readFileSync(LOCAL_SECRETS_FILE, 'utf8'));
            if (raw?.encryptedPayload) {
              applyDecryptedSecrets(decryptVaultPayload(raw.encryptedPayload, seed));
            }
          } catch {
            // ignore corrupted local cache
          }
        }

        // 2. Supabase encrypted vault (survives restarts, redeploys & Cloudflare edge cold starts)
        const { url: sbUrl, anonKey, serviceKey } = getServerSupabaseConfig();
        let foundInVault = false;
        if (sbUrl && (serviceKey || (anonKey && envSeed))) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3000);
          try {
            let ciphertext: string | null = null;
            if (serviceKey) {
              const resp = await fetch(
                `${sbUrl}/rest/v1/private_integration_secrets?id=eq.primary&select=encrypted_payload&limit=1`,
                {
                  signal: controller.signal,
                  headers: {
                    apikey: serviceKey,
                    Authorization: `Bearer ${serviceKey}`,
                  },
                }
              );
              if (resp.ok) {
                dbVaultReady = true;
                const rows = await resp.json().catch(() => []);
                if (Array.isArray(rows) && rows[0]?.encrypted_payload) {
                  ciphertext = String(rows[0].encrypted_payload);
                }
              }
            } else if (envSeed) {
              const resp = await fetch(`${sbUrl}/rest/v1/rpc/get_integration_secrets_vault`, {
                method: 'POST',
                signal: controller.signal,
                headers: {
                  'Content-Type': 'application/json',
                  apikey: anonKey,
                  Authorization: `Bearer ${anonKey}`,
                },
                body: JSON.stringify({
                  p_id: 'primary',
                  p_access_hash: getVaultAccessHash(envSeed),
                }),
              });
              if (resp.ok) {
                dbVaultReady = true;
                const data = await resp.json().catch(() => null);
                if (typeof data === 'string' && data.startsWith('v1:')) {
                  ciphertext = data;
                }
              }
            }

            if (ciphertext && (envSeed || seed)) {
              const decrypted = decryptVaultPayload(ciphertext, envSeed || seed);
              if (decrypted) {
                applyDecryptedSecrets(decrypted);
                foundInVault = true;
              }
            }
          } catch {
            // Ignore transient fetch failure
          } finally {
            clearTimeout(timer);
          }
        }

        // 3. One-time seamless bootstrap from legacy hotels row if vault is not yet populated
        if (!foundInVault && (!integrationSecrets.razorpayKeySecret || !integrationSecrets.gmailAppPassword)) {
          if (sbUrl && (serviceKey || anonKey)) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3000);
            try {
              const authKey = serviceKey || anonKey;
              const hResp = await fetch(
                `${sbUrl}/rest/v1/hotels?select=id,logo_url&limit=1`,
                {
                  signal: controller.signal,
                  headers: {
                    apikey: authKey,
                    Authorization: `Bearer ${authKey}`,
                  },
                }
              );
              if (hResp.ok) {
                const rows = await hResp.json().catch(() => []);
                const row = Array.isArray(rows) ? rows[0] : null;
                const rawLogoUrl = typeof row?.logo_url === 'string' ? row.logo_url : '';
                if (rawLogoUrl.startsWith('CMS_JSON::')) {
                  try {
                    const cms = JSON.parse(rawLogoUrl.slice('CMS_JSON::'.length));
                    const bec = cms?.booking_engine_config || {};
                    const evc = cms?.email_verification_config || {};
                    let importedLegacy = false;
                    if (!integrationSecrets.razorpayKeyId && typeof bec.razorpay_key_id === 'string' && bec.razorpay_key_id.trim()) {
                      integrationSecrets.razorpayKeyId = bec.razorpay_key_id.trim();
                      importedLegacy = true;
                    }
                    if (!integrationSecrets.razorpayKeySecret && typeof bec.razorpay_key_secret === 'string' && bec.razorpay_key_secret.trim()) {
                      integrationSecrets.razorpayKeySecret = bec.razorpay_key_secret.trim();
                      importedLegacy = true;
                    }
                    if (!integrationSecrets.yanoljaApiKey && typeof bec.yanolja_api_key === 'string' && bec.yanolja_api_key.trim()) {
                      integrationSecrets.yanoljaApiKey = bec.yanolja_api_key.trim();
                      importedLegacy = true;
                    }
                    if (!integrationSecrets.gmailUser && typeof evc.sender_email === 'string' && evc.sender_email.trim()) {
                      integrationSecrets.gmailUser = evc.sender_email.trim();
                    }
                    if (!integrationSecrets.senderName && typeof evc.sender_name === 'string' && evc.sender_name.trim()) {
                      integrationSecrets.senderName = evc.sender_name.trim();
                    }
                    if (!integrationSecrets.gmailAppPassword && typeof evc.gmail_app_password === 'string' && evc.gmail_app_password.trim()) {
                      integrationSecrets.gmailAppPassword = evc.gmail_app_password.trim().replace(/\s+/g, '');
                      importedLegacy = true;
                    }
                    if (!integrationSecrets.brevoApiKey && typeof evc.brevo_api_key === 'string' && evc.brevo_api_key.trim()) {
                      integrationSecrets.brevoApiKey = evc.brevo_api_key.trim();
                      importedLegacy = true;
                    }
                    if (!integrationSecrets.resendApiKey && typeof evc.resend_api_key === 'string' && evc.resend_api_key.trim()) {
                      integrationSecrets.resendApiKey = evc.resend_api_key.trim();
                      importedLegacy = true;
                    }
                    if (importedLegacy && dbVaultReady) {
                      await persistIntegrationSecrets().catch(() => {});
                    }
                  } catch {
                    // ignore malformed CMS JSON
                  }
                }
              }
            } catch {
              // ignore
            } finally {
              clearTimeout(timer);
            }
          }
        }

        lastVaultHydrateAt = Date.now();
      } finally {
        activeHydratePromise = null;
      }
    })();

    return activeHydratePromise;
  }

  // Staff / CRM / Tracker persistent salted scrypt hash store (gitignored)
  interface StoredStaffRecord {
    id: string;
    hotel_id: string;
    full_name: string;
    email: string;
    phone?: string;
    designation?: string;
    role: 'SUPER ADMIN' | 'ADMIN' | 'FRONT DESK' | 'HOUSEKEEPING' | 'ACCOUNTS';
    crm_role?: 'ADMIN' | 'MANAGER' | 'AGENT';
    crm_permissions?: Record<string, boolean>;
    is_active: boolean;
    created_at: string;
    passwordHash?: string;
  }

  interface StaffAuthFile {
    users: StoredStaffRecord[];
    trackerPinHash?: string;
    vaultKey?: string;
  }

  const STAFF_AUTH_FILE = path.join(process.cwd(), '.staff_auth_hashes.json');
  const DEFAULT_STAFF_ROSTER: StoredStaffRecord[] = [
    {
      id: 'staff-superadmin-1',
      hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
      full_name: 'Rajesh Kumar',
      email: 'sunmoonsuites@gmail.com',
      phone: '+91 8586868442',
      designation: 'Managing Director & Owner',
      role: 'SUPER ADMIN',
      crm_role: 'ADMIN',
      crm_permissions: { viewLeads: true, addLeads: true, editLeads: true, deleteLeads: true, leadsSettings: true },
      is_active: true,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'staff-admin-2',
      hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
      full_name: 'Amit Sharma',
      email: 'manager@sunmoonsuites.in',
      phone: '+91 98110 22334',
      designation: 'Reservations Manager',
      role: 'ADMIN',
      crm_role: 'MANAGER',
      crm_permissions: { viewLeads: true, addLeads: true, editLeads: true, deleteLeads: false, leadsSettings: true },
      is_active: true,
      created_at: '2026-01-02T00:00:00.000Z',
    },
    {
      id: 'staff-frontdesk-3',
      hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
      full_name: 'Priya Verma',
      email: 'frontdesk@sunmoonsuites.in',
      role: 'FRONT DESK',
      is_active: true,
      created_at: '2026-01-03T00:00:00.000Z',
    },
    {
      id: 'staff-hk-4',
      hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
      full_name: 'Suresh Yadav',
      email: 'housekeeping@sunmoonsuites.in',
      role: 'HOUSEKEEPING',
      is_active: true,
      created_at: '2026-01-04T00:00:00.000Z',
    },
    {
      id: 'staff-accounts-5',
      hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
      full_name: 'Neha Gupta',
      email: 'accounts@sunmoonsuites.in',
      role: 'ACCOUNTS',
      is_active: true,
      created_at: '2026-01-05T00:00:00.000Z',
    },
    {
      id: 'crm-agent-3',
      hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
      full_name: 'Aarav Kapoor',
      email: 'sales1@sunmoonsuites.in',
      phone: '+91 99581 77889',
      designation: 'Senior Sales Specialist',
      role: 'FRONT DESK',
      crm_role: 'AGENT',
      crm_permissions: { viewLeads: true, addLeads: true, editLeads: true, deleteLeads: false, leadsSettings: false },
      is_active: true,
      created_at: '2026-01-06T00:00:00.000Z',
    },
  ];

  let staffAuthState: StaffAuthFile = {
    users: DEFAULT_STAFF_ROSTER.map((u) => ({ ...u })),
  };

  try {
    if (fs.existsSync(STAFF_AUTH_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STAFF_AUTH_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.users) && parsed.users.length > 0) {
        staffAuthState = parsed;
      } else if (parsed && typeof parsed.trackerPinHash === 'string') {
        staffAuthState.trackerPinHash = parsed.trackerPinHash;
      }
      if (parsed && typeof parsed.vaultKey === 'string' && parsed.vaultKey.trim()) {
        localFallbackVaultKey = parsed.vaultKey.trim();
      }
    }
  } catch {
    // Use clean defaults
  }

  if (!localFallbackVaultKey) {
    localFallbackVaultKey = crypto.randomBytes(32).toString('hex');
  }

  let lastStaffHydrateAt = 0;
  let activeStaffHydratePromise: Promise<void> | null = null;

  async function persistStaffAuthToVault(): Promise<void> {
    const envSeed = getEnvVaultSeed();
    const seed = envSeed || localFallbackVaultKey;
    if (!seed) return;
    const { url: sbUrl, anonKey, serviceKey } = getServerSupabaseConfig();
    if (!sbUrl || (!serviceKey && !(anonKey && envSeed))) return;
    const encryptedPayload = encryptVaultPayload(
      {
        users: staffAuthState.users,
        trackerPinHash: staffAuthState.trackerPinHash || '',
      },
      seed
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const accessHash = getVaultAccessHash(envSeed || seed);
      if (serviceKey) {
        await fetch(`${sbUrl}/rest/v1/private_integration_secrets?on_conflict=id`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify({
            id: 'staff_auth',
            access_key_hash: accessHash,
            encrypted_payload: encryptedPayload,
            updated_at: new Date().toISOString(),
          }),
        });
      } else if (anonKey && envSeed) {
        await fetch(`${sbUrl}/rest/v1/rpc/upsert_integration_secrets_vault`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
          },
          body: JSON.stringify({
            p_id: 'staff_auth',
            p_access_hash: accessHash,
            p_encrypted_payload: encryptedPayload,
          }),
        });
      }
    } catch {
      // Non-blocking fallback to local file
    } finally {
      clearTimeout(timer);
    }
  }

  async function ensureStaffAuthHydrated(force = false): Promise<void> {
    if (!force && Date.now() - lastStaffHydrateAt < 60_000 && lastStaffHydrateAt > 0) {
      return;
    }
    if (activeStaffHydratePromise) return activeStaffHydratePromise;
    activeStaffHydratePromise = (async () => {
      try {
        const envSeed = getEnvVaultSeed();
        const seed = envSeed || localFallbackVaultKey;
        const { url: sbUrl, anonKey, serviceKey } = getServerSupabaseConfig();
        if (!seed || !sbUrl || (!serviceKey && !(anonKey && envSeed))) return;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          let ciphertext: string | null = null;
          if (serviceKey) {
            const resp = await fetch(
              `${sbUrl}/rest/v1/private_integration_secrets?id=eq.staff_auth&select=encrypted_payload&limit=1`,
              {
                signal: controller.signal,
                headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
              }
            );
            if (resp.ok) {
              const rows = await resp.json().catch(() => []);
              if (Array.isArray(rows) && rows[0]?.encrypted_payload) {
                ciphertext = String(rows[0].encrypted_payload);
              }
            }
          } else if (envSeed) {
            const resp = await fetch(`${sbUrl}/rest/v1/rpc/get_integration_secrets_vault`, {
              method: 'POST',
              signal: controller.signal,
              headers: {
                'Content-Type': 'application/json',
                apikey: anonKey,
                Authorization: `Bearer ${anonKey}`,
              },
              body: JSON.stringify({
                p_id: 'staff_auth',
                p_access_hash: getVaultAccessHash(envSeed),
              }),
            });
            if (resp.ok) {
              const data = await resp.json().catch(() => null);
              if (typeof data === 'string' && data.startsWith('v1:')) {
                ciphertext = data;
              }
            }
          }
          if (ciphertext) {
            const decrypted = decryptVaultPayload(ciphertext, envSeed || seed);
            if (decrypted) {
              if (Array.isArray(decrypted.users) && decrypted.users.length > 0) {
                staffAuthState.users = decrypted.users;
              }
              if (typeof decrypted.trackerPinHash === 'string' && decrypted.trackerPinHash) {
                staffAuthState.trackerPinHash = decrypted.trackerPinHash;
              }
              lastStaffHydrateAt = Date.now();
            }
          }
        } catch {
          // Ignore vault hydration errors
        } finally {
          clearTimeout(timer);
        }
      } finally {
        activeStaffHydratePromise = null;
      }
    })();
    return activeStaffHydratePromise;
  }

  function saveStaffAuthState() {
    try {
      staffAuthState.vaultKey = localFallbackVaultKey;
      fs.writeFileSync(STAFF_AUTH_FILE, JSON.stringify(staffAuthState, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[StaffAuth] Failed saving auth store:', e);
    }
    persistStaffAuthToVault().catch(() => {});
  }

  function sanitizeStaffForClient(u: StoredStaffRecord) {
    const { passwordHash: _ignored, ...safe } = u;
    return safe;
  }

  function isStaffAuthInitialized(): boolean {
    if (Boolean(process.env.ADMIN_PASSCODE?.trim())) return true;
    return staffAuthState.users.some((u) => Boolean(u.passwordHash));
  }

  function signSessionToken(payload: Record<string, any>, ttlMs = 12 * 60 * 60 * 1000): string {
    const body = {
      ...payload,
      jti: payload.jti || crypto.randomBytes(12).toString('hex'),
      iat: Date.now(),
      exp: payload.exp || Date.now() + ttlMs,
    };
    const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  const revokedTokenIds = new Set<string>();

  function verifySessionToken(token?: string | null): any | null {
    try {
      if (!token || typeof token !== 'string') return null;
      const parts = token.trim().split('.');
      if (parts.length !== 2) return null;
      const [encoded, sig] = parts;
      if (!encoded || !sig) return null;
      const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
      if (!timingSafeCompare(sig, expectedSig)) return null;
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
      if (parsed.jti && revokedTokenIds.has(parsed.jti)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function extractBearerToken(req: express.Request): string | null {
    const authHeader = req.headers.authorization || '';
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return null;
  }

  const requireStaffAuth: express.RequestHandler = (req, res, next) => {
    const token = extractBearerToken(req);
    const payload = verifySessionToken(token);
    if (!payload || payload.scope !== 'staff') {
      return res.status(401).json({
        success: false,
        error: 'Authentication required. Please sign in through the Staff Portal or CRM.',
      });
    }
    (req as any).staffUser = payload.user;
    (req as any).staffTokenPayload = payload;
    next();
  };

  app.use(express.json({ limit: '10mb' }));

  // 1. Health check endpoint
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'Hotel Management System API',
      version: '1.0.0',
    });
  });

  // 2. System Status check (Checks server-side environment secrets without revealing them)
  app.get('/api/system-status', async (_req, res) => {
    await ensureSecretsHydrated().catch(() => {});
    const { url: sbUrl, anonKey, serviceKey } = getServerSupabaseConfig();
    const hasSupabaseUrl = Boolean(sbUrl);
    const hasSupabaseAnonKey = Boolean(anonKey);
    const hasSupabaseServiceKey = Boolean(serviceKey);
    const hasRazorpayKeyId = Boolean(integrationSecrets.razorpayKeyId || process.env.RAZORPAY_KEY_ID);
    const hasRazorpaySecret = Boolean(integrationSecrets.razorpayKeySecret || process.env.RAZORPAY_KEY_SECRET);

    res.json({
      supabase: {
        hasUrl: hasSupabaseUrl,
        hasAnonKey: hasSupabaseAnonKey,
        hasServiceKey: hasSupabaseServiceKey,
      },
      paymentGateway: {
        provider: 'Razorpay',
        hasKeyId: hasRazorpayKeyId,
        hasSecret: hasRazorpaySecret,
      },
      property: {
        targetRooms: 30,
        location: 'Sector 117, Noida, Uttar Pradesh, India',
      },
    });
  });

  // 2b. Staff, CRM & Footfall Tracker Server-Side Authentication Routes
  app.get('/api/staff/setup-status', async (_req, res) => {
    await ensureStaffAuthHydrated().catch(() => {});
    return res.json({
      initialized: isStaffAuthInitialized(),
      envPasscodeConfigured: Boolean(process.env.ADMIN_PASSCODE?.trim()),
    });
  });

  app.post('/api/staff/claim-admin', async (req, res) => {
    await ensureStaffAuthHydrated().catch(() => {});
    if (isStaffAuthInitialized()) {
      return res.status(403).json({
        success: false,
        error: 'Admin access is already initialized. Please sign in with your password.',
      });
    }
    const { email, fullName, password } = req.body || {};
    const cleanPass = String(password || '').trim();
    if (cleanPass.length < 8) {
      return res.status(400).json({
        success: false,
        error: 'Please choose an Admin password of at least 8 characters.',
      });
    }

    const targetEmail = String(email || 'sunmoonsuites@gmail.com').toLowerCase().trim();
    if (!isValidSingleEmail(targetEmail)) {
      return res.status(400).json({ success: false, error: 'Valid work email is required.' });
    }

    let user = staffAuthState.users.find((u) => u.email.toLowerCase() === targetEmail);
    if (!user) {
      user = {
        id: `staff-${Date.now()}`,
        hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
        full_name: String(fullName || 'Property Administrator').trim(),
        email: targetEmail,
        role: 'SUPER ADMIN',
        crm_role: 'ADMIN',
        crm_permissions: { viewLeads: true, addLeads: true, editLeads: true, deleteLeads: true, leadsSettings: true },
        is_active: true,
        created_at: new Date().toISOString(),
      };
      staffAuthState.users.unshift(user);
    } else if (fullName && String(fullName).trim()) {
      user.full_name = String(fullName).trim();
    }

    user.passwordHash = hashSecretScrypt(cleanPass);
    user.is_active = true;
    saveStaffAuthState();

    const safeUser = sanitizeStaffForClient(user);
    const token = signSessionToken({ scope: 'staff', user: safeUser });
    return res.json({ success: true, token, user: safeUser });
  });

  app.post('/api/staff/login', async (req, res) => {
    try {
      const clientIp = getClientIp(req);
      if (!checkRateLimit('staff_login', clientIp, 15, 10 * 60 * 1000)) {
        return res.status(429).json({
          success: false,
          error: 'Too many sign-in attempts. Please wait a few minutes and try again.',
        });
      }
      await ensureStaffAuthHydrated().catch(() => {});
      const { email, password, supabaseAccessToken } = req.body || {};

      // Option A: Exchange verified Supabase Auth JWT for a staff session token
      if (supabaseAccessToken && typeof supabaseAccessToken === 'string') {
        const sbUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
        const sbAnon = (process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
        if (!sbUrl || !sbAnon) {
          return res.status(503).json({
            success: false,
            error: 'Supabase authentication exchange is not configured on server.',
          });
        }
        const userResp = await fetch(`${sbUrl}/auth/v1/user`, {
          headers: {
            apikey: sbAnon,
            Authorization: `Bearer ${supabaseAccessToken}`,
          },
        });
        if (!userResp.ok) {
          return res.status(401).json({ success: false, error: 'Invalid or expired Supabase session.' });
        }
        const sbUser: any = await userResp.json().catch(() => null);
        const sbEmail = String(sbUser?.email || '').toLowerCase().trim();
        if (!sbEmail) {
          return res.status(401).json({ success: false, error: 'Verified email missing in session.' });
        }
        const matched = staffAuthState.users.find(
          (u) => u.email.toLowerCase() === sbEmail && u.is_active
        );
        if (!matched) {
          return res.status(403).json({
            success: false,
            error: `Account ${sbEmail} is not authorized on the active staff roster.`,
          });
        }
        const safeUser = sanitizeStaffForClient(matched);
        const token = signSessionToken({ scope: 'staff', user: safeUser });
        return res.json({ success: true, token, user: safeUser });
      }

      // Option B: Email + Password verification against salted scrypt hash or ADMIN_PASSCODE/STAFF_PASSCODE
      const cleanEmail = String(email || '').toLowerCase().trim();
      const cleanPass = String(password || '');
      if (!cleanEmail || !cleanPass) {
        return res.status(400).json({ success: false, error: 'Work email and password are required.' });
      }

      const staffUser = staffAuthState.users.find((u) => u.email.toLowerCase() === cleanEmail);
      if (!staffUser) {
        return res.status(401).json({ success: false, error: 'Invalid email or password.' });
      }
      if (!staffUser.is_active) {
        return res.status(403).json({ success: false, error: 'This account is suspended. Contact Super Admin.' });
      }

      let valid = false;
      if (staffUser.passwordHash && verifySecretScrypt(cleanPass, staffUser.passwordHash)) {
        valid = true;
      } else if (
        (staffUser.role === 'SUPER ADMIN' || staffUser.role === 'ADMIN') &&
        process.env.ADMIN_PASSCODE?.trim() &&
        timingSafeCompare(cleanPass, process.env.ADMIN_PASSCODE.trim())
      ) {
        valid = true;
      } else if (
        process.env.STAFF_PASSCODE?.trim() &&
        timingSafeCompare(cleanPass, process.env.STAFF_PASSCODE.trim())
      ) {
        valid = true;
      }

      if (!valid) {
        return res.status(401).json({
          success: false,
          error: isStaffAuthInitialized()
            ? 'Invalid email or password.'
            : 'No admin password configured yet. Please complete first-run setup.',
        });
      }

      const safeUser = sanitizeStaffForClient(staffUser);
      const token = signSessionToken({ scope: 'staff', user: safeUser });
      return res.json({ success: true, token, user: safeUser });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Sign-in error.' });
    }
  });

  app.get('/api/staff/session', requireStaffAuth, (req, res) => {
    return res.json({ authenticated: true, user: (req as any).staffUser });
  });

  app.post('/api/staff/logout', (req, res) => {
    const token = extractBearerToken(req);
    const payload = verifySessionToken(token);
    if (payload?.jti) {
      revokedTokenIds.add(payload.jti);
      if (revokedTokenIds.size > 5000) {
        const first = revokedTokenIds.values().next().value;
        if (first) revokedTokenIds.delete(first);
      }
    }
    return res.json({ success: true });
  });

  app.get('/api/staff/users', requireStaffAuth, (_req, res) => {
    return res.json({
      success: true,
      users: staffAuthState.users.map(sanitizeStaffForClient),
    });
  });

  app.post('/api/staff/users', requireStaffAuth, (req, res) => {
    const actor = (req as any).staffUser;
    if (!actor || !['SUPER ADMIN', 'ADMIN'].includes(actor.role)) {
      return res.status(403).json({ success: false, error: 'Only administrators can create staff accounts.' });
    }
    const { full_name, email, phone, designation, role, crm_role, crm_permissions, password, is_active } = req.body || {};
    const cleanEmail = String(email || '').toLowerCase().trim();
    if (!full_name || !isValidSingleEmail(cleanEmail)) {
      return res.status(400).json({ success: false, error: 'Full name and valid work email are required.' });
    }
    if (staffAuthState.users.some((u) => u.email.toLowerCase() === cleanEmail)) {
      return res.status(409).json({ success: false, error: 'A user with this email already exists.' });
    }
    const cleanPass = String(password || '').trim();
    if (cleanPass.length < 6) {
      return res.status(400).json({ success: false, error: 'Password must be at least 6 characters.' });
    }
    const validRoles = ['SUPER ADMIN', 'ADMIN', 'FRONT DESK', 'HOUSEKEEPING', 'ACCOUNTS'];
    const targetRole = validRoles.includes(role) ? role : 'FRONT DESK';
    const created: StoredStaffRecord = {
      id: `staff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
      full_name: String(full_name).trim(),
      email: cleanEmail,
      phone: phone ? String(phone).trim() : undefined,
      designation: designation ? String(designation).trim() : undefined,
      role: targetRole,
      crm_role: ['ADMIN', 'MANAGER', 'AGENT'].includes(crm_role) ? crm_role : undefined,
      crm_permissions: crm_permissions && typeof crm_permissions === 'object' ? crm_permissions : undefined,
      is_active: is_active !== false,
      created_at: new Date().toISOString(),
      passwordHash: hashSecretScrypt(cleanPass),
    };
    staffAuthState.users.push(created);
    saveStaffAuthState();
    return res.status(201).json({ success: true, user: sanitizeStaffForClient(created) });
  });

  app.patch('/api/staff/users/:id', requireStaffAuth, (req, res) => {
    const actor = (req as any).staffUser;
    if (!actor || !['SUPER ADMIN', 'ADMIN'].includes(actor.role)) {
      return res.status(403).json({ success: false, error: 'Only administrators can update staff accounts.' });
    }
    const idx = staffAuthState.users.findIndex((u) => u.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Staff member not found.' });
    }
    const target = staffAuthState.users[idx];
    const { full_name, phone, designation, role, crm_role, crm_permissions, is_active, password } = req.body || {};
    if (full_name) target.full_name = String(full_name).trim();
    if (phone !== undefined) target.phone = String(phone).trim() || undefined;
    if (designation !== undefined) target.designation = String(designation).trim() || undefined;
    if (role && ['SUPER ADMIN', 'ADMIN', 'FRONT DESK', 'HOUSEKEEPING', 'ACCOUNTS'].includes(role)) {
      target.role = role;
    }
    if (crm_role && ['ADMIN', 'MANAGER', 'AGENT'].includes(crm_role)) {
      target.crm_role = crm_role;
    }
    if (crm_permissions && typeof crm_permissions === 'object') {
      target.crm_permissions = crm_permissions;
    }
    if (typeof is_active === 'boolean' && target.email.toLowerCase() !== 'sunmoonsuites@gmail.com') {
      target.is_active = is_active;
    }
    if (password && String(password).trim()) {
      const cleanPass = String(password).trim();
      if (cleanPass.length < 6) {
        return res.status(400).json({ success: false, error: 'Password must be at least 6 characters.' });
      }
      target.passwordHash = hashSecretScrypt(cleanPass);
    }
    saveStaffAuthState();
    return res.json({ success: true, user: sanitizeStaffForClient(target) });
  });

  app.delete('/api/staff/users/:id', requireStaffAuth, (req, res) => {
    const actor = (req as any).staffUser;
    if (!actor || !['SUPER ADMIN', 'ADMIN'].includes(actor.role)) {
      return res.status(403).json({ success: false, error: 'Only administrators can remove staff accounts.' });
    }
    const target = staffAuthState.users.find((u) => u.id === req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, error: 'Staff member not found.' });
    }
    if (target.email.toLowerCase() === 'sunmoonsuites@gmail.com') {
      return res.status(403).json({ success: false, error: 'Cannot delete the primary Super Admin account.' });
    }
    staffAuthState.users = staffAuthState.users.filter((u) => u.id !== req.params.id);
    saveStaffAuthState();
    return res.json({ success: true });
  });

  // Footfall Tracker PIN Authentication Routes
  app.get('/api/tracker/status', async (_req, res) => {
    await ensureStaffAuthHydrated().catch(() => {});
    const configured = Boolean(process.env.TRACKER_PIN?.trim() || staffAuthState.trackerPinHash);
    return res.json({ configured });
  });

  app.post('/api/tracker/claim-pin', async (req, res) => {
    await ensureStaffAuthHydrated().catch(() => {});
    const configured = Boolean(process.env.TRACKER_PIN?.trim() || staffAuthState.trackerPinHash);
    if (configured) {
      return res.status(403).json({ success: false, error: 'Tracker PIN is already configured.' });
    }
    const pin = String(req.body?.pin || '').trim();
    if (pin.length < 4) {
      return res.status(400).json({ success: false, error: 'Tracker PIN must be at least 4 characters.' });
    }
    staffAuthState.trackerPinHash = hashSecretScrypt(pin);
    saveStaffAuthState();
    const token = signSessionToken({ scope: 'tracker' });
    return res.json({ success: true, token });
  });

  app.post('/api/tracker/verify', async (req, res) => {
    const clientIp = getClientIp(req);
    if (!checkRateLimit('tracker_verify', clientIp, 15, 10 * 60 * 1000)) {
      return res.status(429).json({
        success: false,
        error: 'Too many PIN attempts. Please wait a few minutes and try again.',
      });
    }
    await ensureStaffAuthHydrated().catch(() => {});
    const pin = String(req.body?.pin || '').trim();
    if (!pin) {
      return res.status(400).json({ success: false, error: 'Access PIN is required.' });
    }
    const envPin = process.env.TRACKER_PIN?.trim();
    const validEnv = Boolean(envPin && timingSafeCompare(pin, envPin));
    const validHash = Boolean(
      staffAuthState.trackerPinHash && verifySecretScrypt(pin, staffAuthState.trackerPinHash)
    );
    if (!validEnv && !validHash) {
      return res.status(401).json({ success: false, error: 'Incorrect PIN. Please try again.' });
    }
    const token = signSessionToken({ scope: 'tracker' });
    return res.json({ success: true, token });
  });

  // Integration Secrets Endpoints (Public safe ID vs Protected admin secrets backed by Supabase Vault)
  app.get('/api/payments/public-config', async (_req, res) => {
    await ensureSecretsHydrated().catch(() => {});
    const keyId = (integrationSecrets.razorpayKeyId || process.env.RAZORPAY_KEY_ID || '').trim();
    const hasSecret = Boolean(integrationSecrets.razorpayKeySecret || process.env.RAZORPAY_KEY_SECRET);
    return res.json({
      razorpayEnabled: Boolean(keyId && hasSecret),
      razorpayKeyId: keyId,
    });
  });

  app.get('/api/admin/integration-secrets', requireStaffAuth, async (_req, res) => {
    await ensureSecretsHydrated().catch(() => {});
    return res.json({
      success: true,
      dbVaultReady,
      hasRazorpayKeyId: Boolean(integrationSecrets.razorpayKeyId),
      razorpayKeyId: integrationSecrets.razorpayKeyId,
      hasRazorpaySecret: Boolean(integrationSecrets.razorpayKeySecret),
      hasYanoljaApiKey: Boolean(integrationSecrets.yanoljaApiKey),
      senderEmail: integrationSecrets.gmailUser || 'sunmoonsuites@gmail.com',
      senderName: integrationSecrets.senderName || 'Sun Moon Suites',
      hasGmailAppPassword: Boolean(integrationSecrets.gmailAppPassword),
      hasBrevoApiKey: Boolean(integrationSecrets.brevoApiKey),
      hasResendApiKey: Boolean(integrationSecrets.resendApiKey),
      crmWorkerUrl: integrationSecrets.crmWorkerUrl || '',
      hasCrmWorkerSecret: Boolean(integrationSecrets.crmWorkerSecret),
    });
  });

  app.post('/api/admin/integration-secrets', requireStaffAuth, async (req, res) => {
    const actor = (req as any).staffUser;
    if (!actor || !['SUPER ADMIN', 'ADMIN'].includes(actor.role)) {
      return res.status(403).json({ success: false, error: 'Only administrators can update integration secrets.' });
    }
    await ensureSecretsHydrated().catch(() => {});
    const body = req.body || {};
    if (typeof body.razorpayKeyId === 'string' && body.razorpayKeyId.trim()) {
      integrationSecrets.razorpayKeyId = body.razorpayKeyId.trim();
    }
    if (typeof body.razorpayKeySecret === 'string' && body.razorpayKeySecret.trim()) {
      integrationSecrets.razorpayKeySecret = body.razorpayKeySecret.trim();
    }
    if (typeof body.yanoljaApiKey === 'string' && body.yanoljaApiKey.trim()) {
      integrationSecrets.yanoljaApiKey = body.yanoljaApiKey.trim();
    }
    if (typeof body.senderEmail === 'string' && body.senderEmail.trim()) {
      integrationSecrets.gmailUser = body.senderEmail.trim();
    }
    if (typeof body.senderName === 'string' && body.senderName.trim()) {
      integrationSecrets.senderName = body.senderName.trim();
    }
    if (typeof body.gmailAppPassword === 'string' && body.gmailAppPassword.trim()) {
      integrationSecrets.gmailAppPassword = body.gmailAppPassword.trim().replace(/\s+/g, '');
    }
    if (typeof body.brevoApiKey === 'string' && body.brevoApiKey.trim()) {
      integrationSecrets.brevoApiKey = body.brevoApiKey.trim();
    }
    if (typeof body.resendApiKey === 'string' && body.resendApiKey.trim()) {
      integrationSecrets.resendApiKey = body.resendApiKey.trim();
    }
    if (typeof body.crmWorkerUrl === 'string') {
      integrationSecrets.crmWorkerUrl = body.crmWorkerUrl.trim();
    }
    if (typeof body.crmWorkerSecret === 'string' && body.crmWorkerSecret.trim()) {
      integrationSecrets.crmWorkerSecret = body.crmWorkerSecret.trim();
    }

    const persistStatus = await persistIntegrationSecrets();
    return res.json({
      success: true,
      persistedToDatabase: persistStatus.persistedToDatabase,
      persistedLocally: persistStatus.persistedLocally,
    });
  });

  app.post('/api/admin/hotel-config', requireStaffAuth, async (req, res) => {
    const actor = (req as any).staffUser;
    if (!actor || !['SUPER ADMIN', 'ADMIN'].includes(actor.role)) {
      return res.status(403).json({ success: false, error: 'Only administrators can update hotel settings.' });
    }
    const { hotelId, hotelUpdates, settingsPayload } = req.body || {};
    if (!hotelId || !hotelUpdates || typeof hotelUpdates !== 'object') {
      return res.status(400).json({ success: false, error: 'Invalid hotel configuration payload.' });
    }
    const { url: sbUrl, serviceKey } = getServerSupabaseConfig();
    if (!sbUrl || !serviceKey) {
      return res.status(503).json({ success: false, error: 'Server database service key not configured.' });
    }
    try {
      const hResp = await fetch(`${sbUrl}/rest/v1/hotels?id=eq.${encodeURIComponent(String(hotelId))}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify(hotelUpdates),
      });
      if (!hResp.ok) {
        const errText = await hResp.text().catch(() => '');
        return res.status(hResp.status).json({ success: false, error: errText || 'Failed to update hotel config.' });
      }
      if (settingsPayload && typeof settingsPayload === 'object') {
        await fetch(`${sbUrl}/rest/v1/hotel_settings?on_conflict=hotel_id`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify(settingsPayload),
        }).catch(() => {});
      }
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to persist hotel configuration.' });
    }
  });

  app.post('/api/admin/offers', requireStaffAuth, async (req, res) => {
    const actor = (req as any).staffUser;
    if (!actor || !['SUPER ADMIN', 'ADMIN'].includes(actor.role)) {
      return res.status(403).json({ success: false, error: 'Only administrators can manage offers.' });
    }
    const { action, id, hotelId, promoCode, payload } = req.body || {};
    if (!['create', 'update', 'delete'].includes(String(action || ''))) {
      return res.status(400).json({ success: false, error: 'Invalid offer action.' });
    }
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(String(hotelId || ''))) {
      return res.status(400).json({ success: false, error: 'Invalid hotel ID.' });
    }
    const { url: sbUrl, serviceKey } = getServerSupabaseConfig();
    if (!sbUrl || !serviceKey) {
      return res.status(503).json({ success: false, error: 'Server database service key not configured.' });
    }
    try {
      const headers = {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Prefer: 'return=representation',
      };
      if (action === 'create') {
        const cleanPayload = {
          hotel_id: hotelId,
          title: String(payload?.title || '').trim(),
          description: payload?.description ? String(payload.description).trim() : '',
          promo_code: String(payload?.promo_code || promoCode || '').trim().toUpperCase(),
          discount_type: payload?.discount_type === 'flat' ? 'flat' : 'percentage',
          discount_value: Number(payload?.discount_value || 0),
          min_booking_amount: Number(payload?.min_booking_amount || 0),
          start_date: String(payload?.start_date || '2025-01-01'),
          end_date: String(payload?.end_date || '2028-12-31'),
          is_active: payload?.is_active !== false,
        };
        const resp = await fetch(`${sbUrl}/rest/v1/offers?on_conflict=hotel_id,promo_code`, {
          method: 'POST',
          headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify([cleanPayload]),
        });
        const rows = await resp.json().catch(() => []);
        if (!resp.ok) {
          return res.status(resp.status).json({ success: false, error: 'Failed to create offer.' });
        }
        return res.json({ success: true, data: Array.isArray(rows) ? rows[0] : rows });
      }
      if (action === 'update') {
        const cleanUpdates: Record<string, any> = {};
        if (typeof payload?.is_active === 'boolean') cleanUpdates.is_active = payload.is_active;
        if (typeof payload?.title === 'string') cleanUpdates.title = payload.title.trim();
        if (typeof payload?.description === 'string') cleanUpdates.description = payload.description.trim();
        if (payload?.discount_value !== undefined) cleanUpdates.discount_value = Number(payload.discount_value);
        if (payload?.min_booking_amount !== undefined) cleanUpdates.min_booking_amount = Number(payload.min_booking_amount);
        if (typeof payload?.start_date === 'string') cleanUpdates.start_date = payload.start_date;
        if (typeof payload?.end_date === 'string') cleanUpdates.end_date = payload.end_date;

        const targetUrl = uuidRe.test(String(id || ''))
          ? `${sbUrl}/rest/v1/offers?id=eq.${encodeURIComponent(String(id))}`
          : `${sbUrl}/rest/v1/offers?hotel_id=eq.${encodeURIComponent(hotelId)}&promo_code=eq.${encodeURIComponent(String(promoCode || '').toUpperCase())}`;
        const resp = await fetch(targetUrl, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(cleanUpdates),
        });
        if (!resp.ok) {
          return res.status(resp.status).json({ success: false, error: 'Failed to update offer.' });
        }
        return res.json({ success: true });
      }
      const targetUrl = uuidRe.test(String(id || ''))
        ? `${sbUrl}/rest/v1/offers?id=eq.${encodeURIComponent(String(id))}`
        : `${sbUrl}/rest/v1/offers?hotel_id=eq.${encodeURIComponent(hotelId)}&promo_code=eq.${encodeURIComponent(String(promoCode || '').toUpperCase())}`;
      const resp = await fetch(targetUrl, { method: 'DELETE', headers });
      if (!resp.ok) {
        return res.status(resp.status).json({ success: false, error: 'Failed to delete offer.' });
      }
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to manage offers.' });
    }
  });

  // 2c. Authenticated Server-Side Admin Database Proxy (Bypasses client anon RLS safely via serviceKey)
  const ALLOWED_ADMIN_DB_TABLES = new Set([
    'hotels',
    'hotel_settings',
    'room_categories',
    'rooms',
    'gallery',
    'insights',
    'offers',
    'guests',
    'bookings',
    'booking_rooms',
    'enquiries',
    'invoices',
    'invoice_items',
    'payments',
    'expense_categories',
    'expenses',
    'housekeeping_tasks',
    'audit_logs',
    'crm_leads',
    'crm_lead_activities',
    'crm_settings',
    'crm_email_templates',
    'crm_email_logs',
  ]);
  const ADMIN_ONLY_WRITE_TABLES = new Set([
    'hotels',
    'hotel_settings',
    'room_categories',
    'offers',
    'crm_settings',
  ]);

  app.post('/api/admin/db', requireStaffAuth, async (req, res) => {
    const actor = (req as any).staffUser;
    const {
      table,
      action,
      select,
      filters,
      order,
      limit,
      payload,
      onConflict,
      single,
      maybeSingle,
    } = req.body || {};

    const tableName = String(table || '').trim();
    const opAction = String(action || '').trim();
    if (!ALLOWED_ADMIN_DB_TABLES.has(tableName)) {
      return res.status(403).json({ success: false, error: 'Table access not permitted.' });
    }
    if (!['select', 'insert', 'upsert', 'update', 'delete'].includes(opAction)) {
      return res.status(400).json({ success: false, error: 'Invalid database action.' });
    }
    if (
      opAction !== 'select' &&
      ADMIN_ONLY_WRITE_TABLES.has(tableName) &&
      (!actor || !['SUPER ADMIN', 'ADMIN'].includes(String(actor.role || '').toUpperCase()))
    ) {
      return res.status(403).json({ success: false, error: 'Administrator role required for this configuration table.' });
    }
    if (
      opAction === 'delete' &&
      ['expenses', 'bookings', 'guests', 'invoices'].includes(tableName) &&
      (!actor || !['SUPER ADMIN', 'ADMIN', 'ACCOUNTS'].includes(String(actor.role || '').toUpperCase()))
    ) {
      return res.status(403).json({ success: false, error: 'Insufficient role privileges for deletion.' });
    }

    const { url: sbUrl, serviceKey } = getServerSupabaseConfig();
    if (!sbUrl || !serviceKey) {
      return res.status(503).json({
        success: false,
        fallbackClientAllowed: true,
        error: 'Server database service key not configured.',
      });
    }

    try {
      const colRe = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
      const params = new URLSearchParams();
      if (select && typeof select === 'string') {
        const cleanSelect = select.replace(/\s+/g, '');
        if (/^[a-zA-Z0-9_,.*():!-]+$/.test(cleanSelect)) {
          params.set('select', cleanSelect);
        }
      } else if (opAction !== 'delete') {
        params.set('select', '*');
      }

      if (Array.isArray(filters)) {
        for (const f of filters) {
          const col = String(f?.col || '').trim();
          const op = String(f?.op || 'eq').trim();
          if (!colRe.test(col)) continue;
          if (!['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is', 'in'].includes(op)) continue;
          if (op === 'in' && Array.isArray(f.val)) {
            const safeList = f.val.map((v: any) => String(v).replace(/[(),]/g, '')).join(',');
            params.append(col, `in.(${safeList})`);
          } else {
            params.append(col, `${op}.${String(f?.val ?? '')}`);
          }
        }
      }

      if (Array.isArray(order)) {
        const parts: string[] = [];
        for (const o of order) {
          const col = String(o?.col || '').trim();
          if (colRe.test(col)) {
            parts.push(`${col}.${o?.ascending === false ? 'desc' : 'asc'}`);
          }
        }
        if (parts.length > 0) params.set('order', parts.join(','));
      } else if (order && typeof order === 'object' && colRe.test(String(order.col || ''))) {
        params.set('order', `${order.col}.${order.ascending === false ? 'desc' : 'asc'}`);
      }

      if (typeof limit === 'number' && limit > 0 && limit <= 1000) {
        params.set('limit', String(Math.floor(limit)));
      }
      if (opAction === 'upsert' && typeof onConflict === 'string' && /^[a-zA-Z0-9_,]+$/.test(onConflict)) {
        params.set('on_conflict', onConflict);
      }

      const methodMap: Record<string, string> = {
        select: 'GET',
        insert: 'POST',
        upsert: 'POST',
        update: 'PATCH',
        delete: 'DELETE',
      };
      const preferParts: string[] = [];
      if (opAction === 'upsert') preferParts.push('resolution=merge-duplicates');
      if (opAction !== 'select') preferParts.push('return=representation');

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      };
      if (preferParts.length > 0) headers.Prefer = preferParts.join(',');
      if (single) headers.Accept = 'application/vnd.pgrst.object+json';

      const qs = params.toString();
      const targetUrl = `${sbUrl}/rest/v1/${tableName}${qs ? `?${qs}` : ''}`;
      const resp = await fetch(targetUrl, {
        method: methodMap[opAction],
        headers,
        body: opAction === 'select' || opAction === 'delete' ? undefined : JSON.stringify(payload),
      });

      const rawText = await resp.text();
      let parsed: any = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = rawText;
      }

      if (!resp.ok) {
        return res.status(resp.status).json({
          success: false,
          error: parsed?.message || parsed?.error || `Database ${opAction} failed (${resp.status})`,
          details: parsed,
        });
      }

      let finalData = parsed;
      if (maybeSingle && Array.isArray(parsed)) {
        finalData = parsed[0] || null;
      }
      return res.json({ success: true, data: finalData });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Admin DB proxy failed.' });
    }
  });

  // 2d. Server-Verified Booking Creation Endpoint
  app.post('/api/bookings/create', async (req, res) => {
    try {
      const { url: sbUrl, serviceKey } = getServerSupabaseConfig();
      if (!sbUrl || !serviceKey) {
        return res.status(503).json({
          success: false,
          fallbackClientAllowed: true,
          error: 'Server database service key not configured.',
        });
      }

      const staffPayload = verifySessionToken(extractBearerToken(req));
      const isStaffActor = Boolean(staffPayload && staffPayload.scope === 'staff');

      const {
        hotelId,
        guestName,
        guestEmail,
        guestPhone,
        checkInDate,
        checkOutDate,
        adults,
        children,
        categoryId,
        roomId,
        ratePerNight,
        source,
        promoCode,
        discountAmount,
        specialRequests,
        paymentStatus,
        paidAmount,
        paymentReference,
        paymentProofToken,
      } = req.body || {};

      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRe.test(String(hotelId || ''))) {
        return res.status(400).json({ success: false, error: 'Valid hotel ID is required.' });
      }
      const cleanName = String(guestName || '').trim();
      const cleanEmail = String(guestEmail || '').trim();
      const cleanPhone = String(guestPhone || '').trim();
      if (!cleanName || cleanName.length < 2 || !cleanPhone) {
        return res.status(400).json({ success: false, error: 'Guest name and phone number are required.' });
      }
      if (cleanEmail && !isValidSingleEmail(cleanEmail)) {
        return res.status(400).json({ success: false, error: 'Valid email address is required.' });
      }

      const inDate = new Date(String(checkInDate || ''));
      const outDate = new Date(String(checkOutDate || ''));
      if (Number.isNaN(inDate.getTime()) || Number.isNaN(outDate.getTime()) || outDate <= inDate) {
        return res.status(400).json({ success: false, error: 'Check-out date must be after check-in date.' });
      }
      const nights = Math.max(1, Math.round((outDate.getTime() - inDate.getTime()) / (1000 * 60 * 60 * 24)));
      if (nights > 90) {
        return res.status(400).json({ success: false, error: 'Stay duration cannot exceed 90 nights.' });
      }

      const requestedPaid = Number(paidAmount || 0);
      const requestedStatus = String(paymentStatus || 'Pending');
      if (!isStaffActor && (requestedStatus === 'Paid' || requestedPaid > 0)) {
        const proofPayload = verifySessionToken(paymentProofToken);
        if (
          !proofPayload ||
          proofPayload.scope !== 'payment_proof' ||
          (paymentReference && proofPayload.paymentId !== paymentReference) ||
          Number(proofPayload.amountPaise || 0) < Math.round(requestedPaid * 100) - 100
        ) {
          return res.status(400).json({
            success: false,
            error: 'Verified online payment proof is required before confirming a Paid booking.',
          });
        }
      }

      const cleanRate = Number(ratePerNight || 0);
      if (!Number.isFinite(cleanRate) || cleanRate <= 0) {
        return res.status(400).json({ success: false, error: 'Valid room rate is required.' });
      }

      const sbHeaders = {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      };

      // Validate discount if promoCode used by unauthenticated public guest
      let verifiedDiscount = Math.max(0, Number(discountAmount || 0));
      if (!isStaffActor && verifiedDiscount > 0 && promoCode) {
        const offerResp = await fetch(
          `${sbUrl}/rest/v1/offers?hotel_id=eq.${encodeURIComponent(hotelId)}&promo_code=eq.${encodeURIComponent(
            String(promoCode).trim().toUpperCase()
          )}&is_active=eq.true&limit=1`,
          { headers: sbHeaders }
        );
        const offers = offerResp.ok ? await offerResp.json().catch(() => []) : [];
        const matchedOffer = Array.isArray(offers) ? offers[0] : null;
        if (!matchedOffer) {
          verifiedDiscount = 0;
        }
      }

      const roomCharges = Math.round(cleanRate * nights);
      verifiedDiscount = Math.min(roomCharges, verifiedDiscount);
      const taxableAmount = Math.max(0, roomCharges - verifiedDiscount);
      const netPerNight = nights > 0 ? taxableAmount / nights : cleanRate;

      // Compute GST slab using hotel settings / default Indian GST hotel tariff rule
      let gstRate = netPerNight > 7500 ? 18 : 5;
      if (taxableAmount <= 0) gstRate = 0;
      const taxAmount = Math.round((taxableAmount * gstRate) / 100);
      const totalAmount = taxableAmount + taxAmount;

      // 1. Find or create guest record
      const nameParts = cleanName.split(/\s+/);
      const firstName = nameParts[0] || 'Guest';
      const lastName = nameParts.slice(1).join(' ');
      let guestId: string | null = null;

      const existingGuestResp = await fetch(
        `${sbUrl}/rest/v1/guests?hotel_id=eq.${encodeURIComponent(hotelId)}&phone=eq.${encodeURIComponent(
          cleanPhone
        )}&select=id&limit=1`,
        { headers: sbHeaders }
      );
      const existingGuests = existingGuestResp.ok ? await existingGuestResp.json().catch(() => []) : [];
      if (Array.isArray(existingGuests) && existingGuests[0]?.id) {
        guestId = existingGuests[0].id;
      } else {
        const newGuestResp = await fetch(`${sbUrl}/rest/v1/guests`, {
          method: 'POST',
          headers: { ...sbHeaders, Prefer: 'return=representation' },
          body: JSON.stringify([
            {
              hotel_id: hotelId,
              first_name: firstName,
              last_name: lastName,
              phone: cleanPhone,
              email: cleanEmail || null,
            },
          ]),
        });
        const newGuests = newGuestResp.ok ? await newGuestResp.json().catch(() => []) : [];
        if (Array.isArray(newGuests) && newGuests[0]?.id) {
          guestId = newGuests[0].id;
        }
      }

      // 2. Pick an available room if categoryId given and no explicit roomId
      let assignedRoomId = uuidRe.test(String(roomId || '')) ? String(roomId) : null;
      if (!assignedRoomId && uuidRe.test(String(categoryId || ''))) {
        const overlapResp = await fetch(
          `${sbUrl}/rest/v1/bookings?hotel_id=eq.${encodeURIComponent(
            hotelId
          )}&status=in.(Confirmed,Checked-In)&check_in_date=lt.${encodeURIComponent(
            checkOutDate
          )}&check_out_date=gt.${encodeURIComponent(checkInDate)}&select=booking_rooms(room_id)`,
          { headers: sbHeaders }
        );
        const overlaps = overlapResp.ok ? await overlapResp.json().catch(() => []) : [];
        const bookedIds = new Set<string>();
        if (Array.isArray(overlaps)) {
          overlaps.forEach((b: any) => {
            b?.booking_rooms?.forEach((br: any) => {
              if (br?.room_id) bookedIds.add(br.room_id);
            });
          });
        }

        const availResp = await fetch(
          `${sbUrl}/rest/v1/rooms?hotel_id=eq.${encodeURIComponent(hotelId)}&category_id=eq.${encodeURIComponent(
            String(categoryId)
          )}&status=not.in.(%22Out%20of%20Order%22,%22Maintenance%22)&select=id`,
          { headers: sbHeaders }
        );
        const availRooms = availResp.ok ? await availResp.json().catch(() => []) : [];
        const freeRoom = Array.isArray(availRooms) ? availRooms.find((r: any) => !bookedIds.has(r.id)) : null;
        if (freeRoom?.id) assignedRoomId = freeRoom.id;
      }

      const bookingRef = `SM-${Math.floor(100000 + crypto.randomInt(0, 900000))}`;
      const finalSpecialRequests = paymentReference
        ? `${specialRequests ? `${String(specialRequests).trim()} | ` : ''}Razorpay Payment ID: ${paymentReference}`
        : specialRequests
        ? String(specialRequests).trim()
        : null;

      const bookingResp = await fetch(`${sbUrl}/rest/v1/bookings`, {
        method: 'POST',
        headers: { ...sbHeaders, Prefer: 'return=representation' },
        body: JSON.stringify([
          {
            hotel_id: hotelId,
            booking_reference: bookingRef,
            guest_id: guestId,
            guest_name: cleanName,
            guest_email: cleanEmail || null,
            guest_phone: cleanPhone,
            check_in_date: String(checkInDate),
            check_out_date: String(checkOutDate),
            adults: Math.max(1, Number(adults || 2)),
            children: Math.max(0, Number(children || 0)),
            status: 'Confirmed',
            source: isStaffActor && source ? source : 'Website',
            total_room_charges: roomCharges,
            tax_amount: taxAmount,
            discount_amount: verifiedDiscount,
            total_amount: totalAmount,
            paid_amount: Math.max(0, requestedPaid),
            payment_status: ['Pending', 'Partial', 'Paid'].includes(requestedStatus) ? requestedStatus : 'Pending',
            promo_code: promoCode ? String(promoCode).trim().toUpperCase() : null,
            special_requests: finalSpecialRequests,
          },
        ]),
      });

      const createdBookings = await bookingResp.json().catch(() => []);
      if (!bookingResp.ok || !Array.isArray(createdBookings) || !createdBookings[0]) {
        return res.status(bookingResp.status || 500).json({
          success: false,
          error: (createdBookings as any)?.message || 'Failed to save booking record.',
        });
      }
      const booking = createdBookings[0];

      await fetch(`${sbUrl}/rest/v1/booking_rooms`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify([
          {
            booking_id: booking.id,
            room_id: assignedRoomId,
            category_id: uuidRe.test(String(categoryId || '')) ? String(categoryId) : null,
            rate_per_night: cleanRate,
          },
        ]),
      }).catch(() => {});

      await fetch(`${sbUrl}/rest/v1/audit_logs`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify([
          {
            hotel_id: hotelId,
            action: `New Booking Created (${bookingRef}) for ${cleanName}`,
            entity: 'Booking',
            entity_id: booking.id,
            details: { ref: bookingRef, total: totalAmount },
            user_name: isStaffActor ? staffPayload?.user?.full_name || 'Staff' : 'Website Guest',
          },
        ]),
      }).catch(() => {});

      return res.json({ success: true, booking });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Booking creation failed.' });
    }
  });

  // Helper to resolve Razorpay credentials exclusively from server environment / encrypted DB vault
  function resolveRazorpayCredentials(body?: any): { keyId: string; keySecret: string } {
    const keyId = (
      integrationSecrets.razorpayKeyId ||
      process.env.RAZORPAY_KEY_ID ||
      body?.keyId?.trim() ||
      ''
    ).trim();
    const keySecret = (
      integrationSecrets.razorpayKeySecret ||
      process.env.RAZORPAY_KEY_SECRET ||
      ''
    ).trim();
    return { keyId, keySecret };
  }

  // 3a. Razorpay Order Creation with Automatic Capture flag (payment_capture: 1)
  app.post('/api/payments/create-order', async (req, res) => {
    try {
      await ensureSecretsHydrated().catch(() => {});
      const { amount, currency, receipt, notes } = req.body || {};
      const { keyId, keySecret } = resolveRazorpayCredentials(req.body);

      if (!keyId || !keySecret) {
        return res.status(503).json({
          success: false,
          error: 'Razorpay Key ID and Key Secret must be configured on the server before accepting online payments.',
        });
      }

      const amountInPaise = Math.round(Number(amount));
      if (!amountInPaise || amountInPaise <= 0) {
        return res.status(400).json({
          success: false,
          error: 'Invalid order amount.',
        });
      }

      const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${auth}`,
        },
        body: JSON.stringify({
          amount: amountInPaise,
          currency: currency || 'INR',
          receipt: receipt || `rcpt_${Date.now()}`,
          payment_capture: 1,
          notes: notes || {},
        }),
      });

      const data = await rzpRes.json();
      if (!rzpRes.ok) {
        return res.status(rzpRes.status).json({
          success: false,
          error: data?.error?.description || 'Failed to create Razorpay order',
        });
      }

      return res.json({
        success: true,
        orderId: data.id,
        amount: data.amount,
        currency: data.currency,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Server error creating Razorpay order',
      });
    }
  });

  // 3b. Strict Verify Payment & Auto-Capture on Razorpay API
  app.post('/api/payments/verify-and-capture', async (req, res) => {
    try {
      await ensureSecretsHydrated().catch(() => {});
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature, amount } = req.body || {};
      const { keyId, keySecret } = resolveRazorpayCredentials(req.body);

      if (!keyId || !keySecret) {
        return res.status(503).json({
          success: false,
          verified: false,
          error: 'Razorpay credentials are not configured on the server.',
        });
      }

      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return res.status(400).json({
          success: false,
          verified: false,
          error: 'Missing required payment verification parameters (order ID, payment ID, and signature).',
        });
      }

      const generatedSignature = crypto
        .createHmac('sha256', keySecret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest('hex');

      if (!timingSafeCompare(generatedSignature.toLowerCase(), String(razorpay_signature).toLowerCase())) {
        return res.status(400).json({
          success: false,
          verified: false,
          error: 'Invalid payment signature. Verification failed.',
        });
      }

      const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const statusRes = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(String(razorpay_payment_id))}`,
        { headers: { Authorization: `Basic ${auth}` } }
      );

      if (!statusRes.ok) {
        return res.status(502).json({
          success: false,
          verified: false,
          captured: false,
          error: 'Unable to confirm payment status with Razorpay API.',
        });
      }

      const paymentInfo: any = await statusRes.json();
      let paymentStatus = String(paymentInfo.status || '');
      let captured = Boolean(paymentInfo.captured);
      const paidPaise = Number(paymentInfo.amount || 0);

      if (paymentStatus === 'authorized') {
        const captureAmount = amount ? Math.round(Number(amount)) : paidPaise;
        const captureRes = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(String(razorpay_payment_id))}/capture`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Basic ${auth}`,
            },
            body: JSON.stringify({
              amount: captureAmount,
              currency: paymentInfo.currency || 'INR',
            }),
          }
        );

        if (captureRes.ok) {
          const capData: any = await captureRes.json();
          captured = Boolean(capData.captured);
          paymentStatus = String(capData.status || paymentStatus);
        }
      }

      const expectedPaise = amount ? Math.round(Number(amount)) : 0;
      if (!captured || (expectedPaise > 0 && paidPaise < expectedPaise)) {
        return res.status(400).json({
          success: false,
          verified: true,
          captured,
          status: paymentStatus,
          error: 'Payment has not been captured or amount is below the expected order total.',
        });
      }

      const paymentProofToken = signSessionToken(
        {
          scope: 'payment_proof',
          paymentId: razorpay_payment_id,
          orderId: razorpay_order_id,
          amountPaise: paidPaise,
        },
        15 * 60 * 1000
      );

      return res.json({
        success: true,
        verified: true,
        paymentId: razorpay_payment_id,
        captured: true,
        status: paymentStatus,
        paymentProofToken,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        verified: false,
        error: err?.message || 'Error processing payment capture',
      });
    }
  });

  // 3c. Secure Server-Side Payment Verification (Razorpay HMAC-SHA256 + Status Check)
  app.post('/api/payments/verify', async (req, res) => {
    await ensureSecretsHydrated().catch(() => {});
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, amount } = req.body || {};
    const { keyId, keySecret } = resolveRazorpayCredentials(req.body);

    if (!keySecret) {
      return res.status(503).json({
        verified: false,
        error: 'Online payment configuration required on server (RAZORPAY_KEY_SECRET missing).',
      });
    }

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({
        verified: false,
        error: 'Missing payment signature verification parameters.',
      });
    }

    try {
      const generatedSignature = crypto
        .createHmac('sha256', keySecret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest('hex');

      const isMatch = timingSafeCompare(
        generatedSignature.toLowerCase(),
        String(razorpay_signature).toLowerCase()
      );

      if (!isMatch) {
        return res.status(400).json({ verified: false, error: 'Invalid payment signature. Verification failed.' });
      }

      if (keyId) {
        const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
        const statusRes = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(String(razorpay_payment_id))}`,
          { headers: { Authorization: `Basic ${auth}` } }
        );
        if (!statusRes.ok) {
          return res.status(502).json({
            verified: false,
            error: 'Unable to confirm payment status with Razorpay API.',
          });
        }
        const paymentInfo: any = await statusRes.json().catch(() => ({}));
        const paidPaise = Number(paymentInfo?.amount || 0);
        const expectedPaise = amount ? Math.round(Number(amount)) : 0;
        if (!['captured', 'authorized'].includes(String(paymentInfo?.status || '')) || (expectedPaise > 0 && paidPaise < expectedPaise)) {
          return res.status(400).json({
            verified: false,
            error: 'Payment not captured/authorized or amount mismatch.',
          });
        }
      }

      return res.json({ verified: true, paymentId: razorpay_payment_id });
    } catch (err: any) {
      return res.status(500).json({ verified: false, error: err.message || 'Signature verification failed' });
    }
  });

  // 3a. Email Verification Service (Single-Use Cryptographic OTP + Replay/Brute-Force Guard)
  interface OtpRecord {
    code: string;
    expiresAt: number;
    attempts: number;
    guestName?: string;
    jti: string;
  }
  const otpCache = new Map<string, OtpRecord>();
  const spentOtpNonces = new Set<string>();
  const failedOtpTokenAttempts = new Map<string, number>();

  function signOtpTokenNode(email: string, code: string, expiresAt: number, jti: string): string {
    const cleanEmail = email.toLowerCase().trim();
    const cleanCode = code.trim().replace(/\s+/g, '');
    const sig = crypto
      .createHmac('sha256', OTP_SECRET)
      .update(`${cleanEmail}:${cleanCode}:${expiresAt}:${jti}`)
      .digest('hex');
    return Buffer.from(
      JSON.stringify({
        e: cleanEmail,
        exp: expiresAt,
        jti,
        sig,
      })
    ).toString('base64');
  }

  function verifyOtpTokenNode(email: string, code: string, token: string): { valid: boolean; jti?: string; error?: string } {
    try {
      const raw = Buffer.from(token, 'base64').toString('utf-8');
      const parsed = JSON.parse(raw);
      const cleanEmail = email.toLowerCase().trim();
      const cleanCode = code.trim().replace(/\s+/g, '');
      const jti = String(parsed.jti || '');

      if (!jti || spentOtpNonces.has(jti)) {
        return { valid: false, error: 'This verification code has already been used. Please request a new code.' };
      }
      if (parsed.e !== cleanEmail) {
        return { valid: false, error: 'Token email mismatch.' };
      }
      if (Date.now() > parsed.exp) {
        return { valid: false, error: 'Verification code has expired. Please request a new code.' };
      }

      const priorFailures = failedOtpTokenAttempts.get(jti) || 0;
      if (priorFailures >= 5) {
        return { valid: false, error: 'Too many incorrect attempts. Please request a new code.' };
      }

      const expectedSig = crypto
        .createHmac('sha256', OTP_SECRET)
        .update(`${cleanEmail}:${cleanCode}:${parsed.exp}:${jti}`)
        .digest('hex');

      if (timingSafeCompare(String(parsed.sig || ''), expectedSig)) {
        spentOtpNonces.add(jti);
        failedOtpTokenAttempts.delete(jti);
        if (spentOtpNonces.size > 10000) {
          const first = spentOtpNonces.values().next().value;
          if (first) spentOtpNonces.delete(first);
        }
        return { valid: true, jti };
      }

      failedOtpTokenAttempts.set(jti, priorFailures + 1);
      return { valid: false, error: 'Incorrect verification code. Please try again.' };
    } catch {
      return { valid: false, error: 'Invalid verification token.' };
    }
  }

  // Send Verification OTP to Guest Email (never returns OTP in response)
  app.post('/api/auth/send-verification-otp', async (req, res) => {
    try {
      const clientIp = getClientIp(req);
      if (!checkRateLimit('otp_send_ip', clientIp, 8, 10 * 60 * 1000)) {
        return res.status(429).json({
          success: false,
          emailSent: false,
          error: 'Too many OTP requests from this network. Please wait a few minutes or use Google Sign-In.',
        });
      }

      await ensureSecretsHydrated().catch(() => {});
      const { email, guestName } = req.body || {};
      if (!isValidSingleEmail(email)) {
        return res.status(400).json({ success: false, error: 'Valid email address is required.' });
      }

      const cleanEmail = String(email).toLowerCase().trim();
      if (!checkRateLimit('otp_send_email', cleanEmail, 4, 10 * 60 * 1000)) {
        return res.status(429).json({
          success: false,
          emailSent: false,
          error: 'Verification codes were recently sent to this email. Please check your inbox or wait a few minutes.',
        });
      }

      const otpCode = crypto.randomInt(100000, 1000000).toString();
      const expiresAt = Date.now() + 10 * 60 * 1000;
      const jti = crypto.randomBytes(12).toString('hex');
      const otpToken = signOtpTokenNode(cleanEmail, otpCode, expiresAt, jti);

      otpCache.set(cleanEmail, {
        code: otpCode,
        expiresAt,
        attempts: 0,
        guestName: guestName ? stripHeaderInjection(guestName, 80) : 'Guest',
        jti,
      });

      const rawSender =
        integrationSecrets.gmailUser || process.env.GMAIL_USER || 'sunmoonsuites@gmail.com';
      const senderEmail = isValidSingleEmail(rawSender) ? String(rawSender).trim() : 'sunmoonsuites@gmail.com';
      const cleanPassword = (
        integrationSecrets.gmailAppPassword ||
        process.env.GMAIL_APP_PASSWORD ||
        ''
      )
        .trim()
        .replace(/\s+/g, '');
      const senderName = stripHeaderInjection(
        integrationSecrets.senderName || 'Sun Moon Suites',
        80
      ) || 'Sun Moon Suites';
      const brevoKey = (integrationSecrets.brevoApiKey || process.env.BREVO_API_KEY || '').trim();
      const resendKey = (integrationSecrets.resendApiKey || process.env.RESEND_API_KEY || '').trim();

      const safeSenderNameHtml = escapeHtml(senderName);
      const safeGuestNameHtml = escapeHtml(guestName ? String(guestName).trim().slice(0, 80) : 'Guest');
      const subjectLine = stripHeaderInjection(`${otpCode} is your ${senderName} Booking Verification Code`, 140);

      const mailHtml = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #e7e5e4; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
          <div style="background: #78350f; padding: 26px 20px; text-align: center; color: #ffffff;">
            <h1 style="margin: 0; font-size: 22px; font-family: Georgia, serif; font-weight: 700; letter-spacing: 0.5px;">${safeSenderNameHtml}</h1>
            <p style="margin: 6px 0 0 0; font-size: 13px; opacity: 0.9; color: #fef3c7;">Sector 117, Noida &bull; Guest Booking Verification</p>
          </div>
          <div style="padding: 28px 24px; color: #292524;">
            <p style="font-size: 15px; margin: 0 0 16px 0;">Dear <strong>${safeGuestNameHtml}</strong>,</p>
            <p style="font-size: 14px; line-height: 1.6; margin: 0 0 20px 0; color: #44403c;">
              Thank you for choosing <strong>${safeSenderNameHtml}</strong> for your stay. To ensure the security of your reservation, please verify your email address using the one-time verification code below:
            </p>
            <div style="background: #fef3c7; border: 2px dashed #d97706; border-radius: 10px; padding: 20px; text-align: center; margin: 24px 0;">
              <span style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.5px; color: #92400e; display: block; margin-bottom: 6px;">Your 6-Digit Verification Code</span>
              <span style="font-size: 38px; font-weight: 900; letter-spacing: 8px; color: #78350f; font-family: monospace; display: inline-block;">${otpCode}</span>
              <span style="font-size: 12px; color: #b45309; display: block; margin-top: 8px; font-weight: 500;">Valid for 10 minutes &bull; Do not share with anyone</span>
            </div>
            <p style="font-size: 13px; color: #78716c; line-height: 1.5; margin: 0 0 16px 0;">
              Enter this code on the hotel booking screen to confirm your reservation. If you did not make this request, please disregard this email.
            </p>
            <div style="background: #fafaf9; border-radius: 8px; padding: 12px 16px; font-size: 12px; color: #57534e; margin-top: 20px; border: 1px solid #f5f5f4;">
              <strong>Property Front Desk:</strong> GT-20, Sector 117, Noida, UP &bull; Call: +91 8586868442
            </div>
          </div>
          <div style="background: #f5f5f4; padding: 14px 24px; text-align: center; font-size: 11px; color: #a8a29e; border-top: 1px solid #e7e5e4;">
            &copy; ${new Date().getFullYear()} ${safeSenderNameHtml}. Direct Official Booking Engine.
          </div>
        </div>
      `;

      // 1. Try Brevo REST API if configured
      if (brevoKey) {
        try {
          const brevoResp = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
              'accept': 'application/json',
              'api-key': brevoKey,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              sender: { name: senderName, email: senderEmail },
              to: [{ email: cleanEmail }],
              subject: subjectLine,
              htmlContent: mailHtml,
            }),
          });
          if (brevoResp.ok) {
            return res.json({
              success: true,
              emailSent: true,
              token: otpToken,
              message: `Verification code sent to ${cleanEmail}. Please check your inbox or spam folder.`,
            });
          }
        } catch (bErr: any) {
          console.warn('[OTP] Brevo dispatch error in server.ts:', bErr?.message);
        }
      }

      // 2. Try Resend REST API if configured
      if (resendKey) {
        try {
          const resendResp = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${resendKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: `${senderName} <${senderEmail.includes('@') ? senderEmail : 'onboarding@resend.dev'}>`,
              to: [cleanEmail],
              subject: subjectLine,
              html: mailHtml,
            }),
          });
          if (resendResp.ok) {
            return res.json({
              success: true,
              emailSent: true,
              token: otpToken,
              message: `Verification code sent to ${cleanEmail}. Please check your inbox or spam folder.`,
            });
          }
        } catch (rErr: any) {
          console.warn('[OTP] Resend dispatch error in server.ts:', rErr?.message);
        }
      }

      // 3. Try Gmail SMTP if password is configured
      if (!cleanPassword) {
        return res.status(503).json({
          success: false,
          emailSent: false,
          error:
            'Email verification service is not configured yet on the server. Please continue with Google Sign-In or contact the front desk.',
        });
      }

      const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
          user: senderEmail,
          pass: cleanPassword,
        },
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
      });

      try {
        await transporter.sendMail({
          from: `"${senderName.replace(/"/g, '')}" <${senderEmail}>`,
          to: cleanEmail,
          subject: subjectLine,
          text: `Your ${senderName} verification code is: ${otpCode}. It is valid for 10 minutes.`,
          html: mailHtml,
        });

        return res.json({
          success: true,
          emailSent: true,
          token: otpToken,
          message: `Verification code sent to ${cleanEmail}. Please check your inbox or spam folder.`,
        });
      } catch (sendErr: any) {
        console.warn('[OTP] Nodemailer sendMail error:', sendErr?.message || sendErr);
        return res.status(502).json({
          success: false,
          emailSent: false,
          error: 'Unable to dispatch verification email right now. Please try Google Sign-In or try again shortly.',
        });
      }
    } catch (err: any) {
      console.error('[OTP] Top-level handler error:', err);
      return res.status(500).json({
        success: false,
        emailSent: false,
        error: 'Unable to dispatch verification email right now.',
      });
    }
  });

  // Verify OTP (Single-use)
  app.post('/api/auth/verify-otp', (req, res) => {
    try {
      const { email, code, token } = req.body || {};
      if (!isValidSingleEmail(email) || !code) {
        return res.status(400).json({ verified: false, error: 'Email and verification code are required.' });
      }

      const cleanEmail = String(email).toLowerCase().trim();
      const cleanCode = String(code).trim().replace(/\s+/g, '');

      if (token && typeof token === 'string') {
        const tokenCheck = verifyOtpTokenNode(cleanEmail, cleanCode, token);
        if (tokenCheck.valid) {
          otpCache.delete(cleanEmail);
          return res.json({
            verified: true,
            message: 'Email verified successfully!',
          });
        } else if (tokenCheck.error && !otpCache.has(cleanEmail)) {
          return res.status(400).json({
            verified: false,
            error: tokenCheck.error,
          });
        }
      }

      const record = otpCache.get(cleanEmail);
      if (!record) {
        return res.status(400).json({
          verified: false,
          error: 'No active verification code found for this email. Please request a new code.',
        });
      }

      if (spentOtpNonces.has(record.jti)) {
        otpCache.delete(cleanEmail);
        return res.status(400).json({
          verified: false,
          error: 'This verification code has already been used. Please request a new code.',
        });
      }

      if (Date.now() > record.expiresAt) {
        otpCache.delete(cleanEmail);
        return res.status(400).json({
          verified: false,
          error: 'Verification code has expired. Please request a new code.',
        });
      }

      if (record.attempts >= 5) {
        otpCache.delete(cleanEmail);
        return res.status(400).json({
          verified: false,
          error: 'Too many incorrect attempts. Please request a new code.',
        });
      }

      if (!timingSafeCompare(record.code, cleanCode)) {
        record.attempts += 1;
        const remaining = 5 - record.attempts;
        return res.status(400).json({
          verified: false,
          error: `Incorrect code. ${remaining} ${remaining === 1 ? 'attempt' : 'attempts'} remaining.`,
        });
      }

      spentOtpNonces.add(record.jti);
      otpCache.delete(cleanEmail);
      return res.json({
        verified: true,
        message: 'Email verified successfully!',
      });
    } catch (err: any) {
      return res.status(500).json({ verified: false, error: err.message || 'OTP verification failed' });
    }
  });

  // Test Gmail / Email Configuration endpoint (Protected Admin Route)
  app.post('/api/auth/test-email-config', requireStaffAuth, async (req, res) => {
    try {
      await ensureSecretsHydrated().catch(() => {});
      const { senderEmail, gmailAppPassword, testRecipientEmail, senderName, brevoApiKey, resendApiKey } = req.body || {};
      const cleanSender = String(senderEmail || integrationSecrets.gmailUser || 'sunmoonsuites@gmail.com').trim();
      const cleanPass = String(
        gmailAppPassword || integrationSecrets.gmailAppPassword || process.env.GMAIL_APP_PASSWORD || ''
      )
        .trim()
        .replace(/\s+/g, '');
      const cleanRecipient = String(testRecipientEmail || cleanSender).trim();
      const cleanName = stripHeaderInjection(senderName || integrationSecrets.senderName || 'Sun Moon Suites', 80) || 'Sun Moon Suites';
      const cleanBrevo = String(brevoApiKey || integrationSecrets.brevoApiKey || process.env.BREVO_API_KEY || '').trim();
      const cleanResend = String(resendApiKey || integrationSecrets.resendApiKey || process.env.RESEND_API_KEY || '').trim();

      if (!isValidSingleEmail(cleanSender) || !isValidSingleEmail(cleanRecipient)) {
        return res.status(400).json({ success: false, error: 'Valid sender and recipient emails are required.' });
      }

      const testHtml = `
        <div style="font-family: Arial, sans-serif; padding: 20px; border: 1px solid #d1fae5; border-radius: 8px; background: #ecfdf5; color: #065f46;">
          <h2 style="margin-top: 0; color: #047857;">&#10003; Email Configuration Test Successful!</h2>
          <p>Your email provider credentials for <strong>${escapeHtml(cleanSender)}</strong> are verified and active.</p>
          <p>Guests booking rooms on Sun Moon Suites website will receive instantaneous 6-digit verification codes straight to their email inbox.</p>
          <hr style="border: 0; border-top: 1px solid #a7f3d0; margin: 15px 0;" />
          <small style="color: #059669;">Sun Moon Suites Sector 117 Noida &bull; Test Message sent at ${escapeHtml(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))} IST</small>
        </div>
      `;
      const subjectLine = stripHeaderInjection(`[TEST] ${cleanName} Email Integration Verified!`, 140);

      if (cleanBrevo) {
        const brevoResp = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            'accept': 'application/json',
            'api-key': cleanBrevo,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sender: { name: cleanName, email: cleanSender },
            to: [{ email: cleanRecipient }],
            subject: subjectLine,
            htmlContent: testHtml,
          }),
        });
        if (brevoResp.ok) {
          return res.json({
            success: true,
            message: `Connection successful! A test email was sent to ${cleanRecipient} via Brevo API.`,
          });
        }
        const errData = await brevoResp.json().catch(() => ({}));
        return res.status(400).json({
          success: false,
          error: `Brevo API Error: ${errData.message || brevoResp.statusText}`,
        });
      }

      if (cleanResend) {
        const resendResp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${cleanResend}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: `${cleanName} <${cleanSender.includes('@') ? cleanSender : 'onboarding@resend.dev'}>`,
            to: [cleanRecipient],
            subject: subjectLine,
            html: testHtml,
          }),
        });
        if (resendResp.ok) {
          return res.json({
            success: true,
            message: `Connection successful! A test email was sent to ${cleanRecipient} via Resend API.`,
          });
        }
        const errData = await resendResp.json().catch(() => ({}));
        return res.status(400).json({
          success: false,
          error: `Resend API Error: ${errData.message || resendResp.statusText}`,
        });
      }

      if (!cleanPass) {
        return res.status(400).json({
          success: false,
          error: 'Please enter a 16-character Google App Password or Brevo/Resend API Key first.',
        });
      }

      const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
          user: cleanSender,
          pass: cleanPass,
        },
      });

      await transporter.verify();
      await transporter.sendMail({
        from: `"${cleanName.replace(/"/g, '')}" <${cleanSender}>`,
        to: cleanRecipient,
        subject: subjectLine,
        text: `Congratulations! Your Google App Password for ${cleanSender} is active and ready to send booking verification OTPs.`,
        html: testHtml,
      });

      return res.json({
        success: true,
        message: `Connection successful! A test email was sent to ${cleanRecipient} via Gmail SMTP.`,
      });
    } catch (err: any) {
      console.error('[Email Test Error]:', err);
      let advice = '';
      const msg = err.message || '';
      if (msg.includes('535-5.7.8') || msg.includes('Username and Password not accepted')) {
        advice = ' Invalid Google App Password. Please ensure 2-Step Verification is turned ON in Google Account, and generate a 16-letter App Password at https://myaccount.google.com/apppasswords.';
      }
      return res.status(400).json({
        success: false,
        error: `Gmail Connection Failed: ${msg}.${advice}`,
      });
    }
  });

  // 3b. Unique Visitor Counter Endpoints
  // Anti-refresh rule: keeps track of counted visitor IDs so page refreshes never increment count
  const VISITOR_STORE_FILE = path.join(process.cwd(), '.visitor_counter.json');
  const CANONICAL_HOTEL_ID = 'ca8ca4c4-d493-490f-8d30-774e8fca42b6';
  let currentVisitorCount = 3480;
  let visitorsHydratedFromDb = false;
  const countedVisitorIds = new Set<string>();

  try {
    if (fs.existsSync(VISITOR_STORE_FILE)) {
      const stored = JSON.parse(fs.readFileSync(VISITOR_STORE_FILE, 'utf-8'));
      if (typeof stored.count === 'number') currentVisitorCount = stored.count;
      if (Array.isArray(stored.visitors)) {
        stored.visitors.forEach((id: string) => countedVisitorIds.add(id));
      }
    }
  } catch (e) {
    console.warn('[VisitorCounter] Error reading store file:', e);
  }

  function saveVisitorStore() {
    try {
      const payload = {
        count: currentVisitorCount,
        visitors: Array.from(countedVisitorIds).slice(-10000),
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(VISITOR_STORE_FILE, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[VisitorCounter] Error saving store file:', e);
    }
  }

  async function hydrateVisitorsFromSupabase(): Promise<void> {
    if (visitorsHydratedFromDb) return;
    visitorsHydratedFromDb = true;
    const { url: sbUrl, anonKey, serviceKey } = getServerSupabaseConfig();
    const readKey = serviceKey || anonKey;
    if (!sbUrl || !readKey) return;
    try {
      const resp = await fetch(
        `${sbUrl}/rest/v1/hotel_settings?hotel_id=eq.${CANONICAL_HOTEL_ID}&select=social_links&limit=1`,
        { headers: { apikey: readKey, Authorization: `Bearer ${readKey}` } }
      );
      if (resp.ok) {
        const rows = await resp.json().catch(() => []);
        const dbCount = Number(rows?.[0]?.social_links?.visitor_stats?.count || 0);
        if (dbCount > currentVisitorCount) {
          currentVisitorCount = dbCount;
          saveVisitorStore();
        }
      }
    } catch {
      // ignore
    }
  }

  async function persistVisitorCountToSupabase(count: number): Promise<void> {
    const { url: sbUrl, serviceKey } = getServerSupabaseConfig();
    if (!sbUrl || !serviceKey) return;
    try {
      const resp = await fetch(
        `${sbUrl}/rest/v1/hotel_settings?hotel_id=eq.${CANONICAL_HOTEL_ID}&select=id,social_links&limit=1`,
        { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
      );
      if (!resp.ok) return;
      const rows = await resp.json().catch(() => []);
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row?.id) return;
      const soc = row.social_links && typeof row.social_links === 'object' ? { ...row.social_links } : {};
      soc.visitor_stats = {
        baseline: 3480,
        count,
        updated_at: new Date().toISOString(),
      };
      await fetch(`${sbUrl}/rest/v1/hotel_settings?id=eq.${encodeURIComponent(row.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ social_links: soc, updated_at: new Date().toISOString() }),
      });
    } catch {
      // ignore
    }
  }

  app.get('/api/visitors/count', async (_req, res) => {
    await hydrateVisitorsFromSupabase().catch(() => {});
    return res.json({ count: currentVisitorCount });
  });

  app.post('/api/visitors/record', async (req, res) => {
    await hydrateVisitorsFromSupabase().catch(() => {});
    const { visitorId } = req.body || {};
    if (visitorId && typeof visitorId === 'string' && visitorId.length > 3) {
      const cleanId = visitorId.trim();
      if (!countedVisitorIds.has(cleanId)) {
        countedVisitorIds.add(cleanId);
        currentVisitorCount += 1;
        saveVisitorStore();
        persistVisitorCountToSupabase(currentVisitorCount).catch(() => {});
      }
    }
    return res.json({ count: currentVisitorCount });
  });

  // 3c. 1-Click Cloudflare Media Asset Mirroring & Zero-Egress Storage
  // Downloads images from Supabase Storage or external CDNs and stores them
  // permanently in public/assets/mirrored so Cloudflare serves them with 100% free unlimited bandwidth.
  const MIRRORED_MEDIA_DIR = path.resolve(process.cwd(), 'public', 'assets', 'mirrored');
  if (!fs.existsSync(MIRRORED_MEDIA_DIR)) {
    fs.mkdirSync(MIRRORED_MEDIA_DIR, { recursive: true });
  }

  app.post('/api/media/mirror-to-cloudflare', requireStaffAuth, async (req, res) => {
    try {
      const { imageUrl, customName, category } = req.body || {};
      if (!imageUrl || typeof imageUrl !== 'string') {
        return res.status(400).json({ error: 'Missing imageUrl' });
      }

      if (imageUrl.startsWith('/assets/')) {
        return res.json({ success: true, localUrl: imageUrl, alreadyLocal: true });
      }

      const safePrefix = (category || 'photo').toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, 20) || 'photo';
      const safeName = (customName || 'img').toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, 30) || 'img';
      const fileName = `${safePrefix}-${safeName}-${Date.now().toString(36)}.webp`;
      const targetFilePath = path.resolve(MIRRORED_MEDIA_DIR, fileName);

      if (!targetFilePath.startsWith(MIRRORED_MEDIA_DIR + path.sep)) {
        return res.status(400).json({ error: 'Invalid target file path.' });
      }

      const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
      let buffer: Buffer;

      if (imageUrl.startsWith('data:image/')) {
        const mimeMatch = imageUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
        if (!mimeMatch) {
          return res.status(400).json({ error: 'Unsupported base64 image format.' });
        }
        buffer = Buffer.from(mimeMatch[2], 'base64');
      } else {
        const urlCheck = await isSafePublicUrl(imageUrl);
        if (!urlCheck.safe || !urlCheck.url) {
          return res.status(400).json({ error: urlCheck.error || 'Unsafe image URL.' });
        }
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        const fetchRes = await fetch(urlCheck.url.toString(), {
          signal: controller.signal,
          redirect: 'manual',
        });
        clearTimeout(timeout);
        if (!fetchRes.ok) {
          throw new Error(`Failed to download image: HTTP ${fetchRes.status}`);
        }
        const contentType = (fetchRes.headers.get('content-type') || '').toLowerCase();
        if (!contentType.startsWith('image/')) {
          return res.status(400).json({ error: 'Remote URL did not return a valid image content-type.' });
        }
        const arrayBuf = await fetchRes.arrayBuffer();
        buffer = Buffer.from(arrayBuf);
      }

      if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
        return res.status(400).json({ error: 'Image size must be between 1 byte and 10 MB.' });
      }

      fs.writeFileSync(targetFilePath, buffer);

      const distRoot = path.resolve(process.cwd(), 'dist');
      const distMirrorDir = path.resolve(distRoot, 'assets', 'mirrored');
      if (fs.existsSync(distRoot)) {
        if (!fs.existsSync(distMirrorDir)) fs.mkdirSync(distMirrorDir, { recursive: true });
        const distTarget = path.resolve(distMirrorDir, fileName);
        if (distTarget.startsWith(distMirrorDir + path.sep)) {
          fs.writeFileSync(distTarget, buffer);
        }
      }

      const localUrl = `/assets/mirrored/${fileName}`;
      return res.json({ success: true, localUrl, sizeBytes: buffer.length });
    } catch (err: any) {
      console.warn('[CloudflareMediaMirror] Error mirroring image:', err);
      return res.status(500).json({ error: err?.message || 'Failed to mirror image' });
    }
  });

  // 3d. Yanolja Cloud Solution (letsbook.me) Internal Link Bridge
  // Allows feeding the https://letsbook.me/booking/sunmoonsuites link directly into the system
  // so availability and booking creation happen internally on the hotel's own website without redirecting away.
  const YANOLJA_SERVICE_BASE = 'https://commonservice.ipms247.com/YCSAPIServices/booking';
  const YANOLJA_BROWSER_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

  const yanoljaSessionCache = new Map<
    string,
    {
      hotelCode: string;
      hotelName: string;
      bearerToken: string;
      rawDetails: any;
      expiresAt: number;
    }
  >();

  function extractPropertySlugFromUrl(bookingUrl?: string): string {
    const fallback = 'sunmoonsuites';
    if (!bookingUrl || typeof bookingUrl !== 'string') return fallback;
    const cleaned = bookingUrl.trim().split('?')[0].replace(/\/+$/, '');
    const match = cleaned.match(/\/booking\/([a-zA-Z0-9_-]+)/i);
    if (match && match[1]) return match[1];
    const parts = cleaned.split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && !last.includes('.')) return last;
    return fallback;
  }

  function decodeYanoljaXk(rawXk: string): string {
    const token = String(rawXk || '').trim();
    if (!token) return '';
    if (token.startsWith('xk1:')) {
      try {
        const payload = token.slice('xk1:'.length);
        const parts = payload.split(':');
        if (parts.length !== 2) return '';
        const [ivHex, cipherHex] = parts;
        const keyStr = 'h@4sGD$5#d%g'.padEnd(16, '\0').slice(0, 16);
        const key = Buffer.from(keyStr, 'utf8');
        const iv = Buffer.from(ivHex, 'hex');
        const ciphertext = Buffer.from(cipherHex, 'hex');
        const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
        let decrypted = decipher.update(ciphertext, undefined, 'utf8');
        decrypted += decipher.final('utf8');
        return decrypted;
      } catch {
        return '';
      }
    }
    return token.split('').reverse().join('');
  }

  function extractYanoljaPerNightRate(r: any): number {
    const nightValues = r?.pricePerNight && typeof r.pricePerNight === 'object'
      ? Object.values(r.pricePerNight)
      : [];
    if (nightValues.length > 0) {
      const sum = nightValues.reduce((acc: number, n: any) => {
        const val = Number(n?.discountedPrice ?? n?.regularPrice ?? 0);
        return acc + (Number.isFinite(val) ? val : 0);
      }, 0);
      if (sum > 0) return Math.round(sum / nightValues.length);
    }
    return Number(r?.price?.discountedStayPrice ?? r?.price?.stayPrice ?? 0);
  }

  function extractYanoljaRegularPerNightRate(r: any): number {
    const nightValues = r?.pricePerNight && typeof r.pricePerNight === 'object'
      ? Object.values(r.pricePerNight)
      : [];
    if (nightValues.length > 0) {
      const sum = nightValues.reduce((acc: number, n: any) => {
        const val = Number(n?.regularPrice ?? n?.discountedPrice ?? 0);
        return acc + (Number.isFinite(val) ? val : 0);
      }, 0);
      if (sum > 0) return Math.round(sum / nightValues.length);
    }
    return Number(r?.price?.stayPrice ?? r?.price?.discountedStayPrice ?? 0);
  }

  function extractYanoljaOfferTitle(r: any): string {
    const roomName = String(r?.roomName || '').trim();
    const desc = String(r?.description || '').trim();
    const specialDiscount = String(r?.specialDiscount || '').trim();
    const dashIdx = roomName.lastIndexOf(' - ');
    if (dashIdx > 0 && (specialDiscount || (desc && roomName.endsWith(desc)))) {
      return roomName.slice(0, dashIdx).trim();
    }
    return '';
  }

  async function getYanoljaLinkSession(bookingUrl?: string, forceRefresh = false) {
    const slug = extractPropertySlugFromUrl(bookingUrl);
    const cached = yanoljaSessionCache.get(slug);
    if (!forceRefresh && cached && cached.expiresAt > Date.now() && cached.bearerToken) {
      return { slug, ...cached };
    }

    const url = `${YANOLJA_SERVICE_BASE}/gethoteldetails?propertySlug=${encodeURIComponent(slug)}`;
    const resp = await fetch(url, {
      headers: {
        'User-Agent': YANOLJA_BROWSER_UA,
        Accept: 'application/json',
        Origin: 'https://letsbook.me',
        Referer: `https://letsbook.me/booking/${slug}`,
      },
    });

    if (!resp.ok) {
      throw new Error(`Yanolja link service returned HTTP ${resp.status}`);
    }

    const json: any = await resp.json();
    if (json?.status !== 'success' || !json?.data) {
      throw new Error(json?.errorMessage || json?.message || 'Could not resolve Yanolja property details from link.');
    }

    const hotelCode = String(json.data.hotelCode || '63594');
    const rawXk = String(json.data._xk || '');
    const bearerToken = decodeYanoljaXk(rawXk);
    const hotelName = String(json.data.hotelName || 'Sun Moon Suites');

    const sessionData = {
      hotelCode,
      hotelName,
      bearerToken,
      rawDetails: json.data,
      expiresAt: Date.now() + 20 * 60 * 1000, // 20 mins cache
    };
    yanoljaSessionCache.set(slug, sessionData);
    return { slug, ...sessionData };
  }

  app.get('/api/yanolja/link-status', async (req, res) => {
    try {
      const bookingUrl = (req.query.bookingUrl as string) || 'https://letsbook.me/booking/sunmoonsuites';
      const session = await getYanoljaLinkSession(bookingUrl, true);

      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const dayAfter = new Date();
      dayAfter.setDate(dayAfter.getDate() + 2);
      const checkIn = (req.query.checkIn as string) || tomorrow.toISOString().split('T')[0];
      const checkOut = (req.query.checkOut as string) || dayAfter.toISOString().split('T')[0];

      const availParams = new URLSearchParams({
        hotelCode: session.hotelCode,
        checkinDate: checkIn,
        checkoutDate: checkOut,
        adults: '2',
        child: '0',
        rooms: '1',
        refresh: 'false',
        languageCode: 'en',
      });

      const availResp = await fetch(`${YANOLJA_SERVICE_BASE}/getAvailability?${availParams.toString()}`, {
        headers: {
          'User-Agent': YANOLJA_BROWSER_UA,
          Accept: 'application/json',
          Authorization: `Bearer ${session.bearerToken}`,
          Origin: 'https://letsbook.me',
          Referer: `https://letsbook.me/booking/${session.slug}`,
        },
      });

      const availJson: any = availResp.ok ? await availResp.json() : null;
      const rooms = Array.isArray(availJson?.data)
        ? availJson.data.map((r: any) => ({
            roomName: r.roomName,
            roomType: r.roomType,
            roomTypeUnkid: String(r.roomTypeUnkid || ''),
            roomRateUnkid: String(r.roomRateUnkid || ''),
            availableRooms: Number(r.availableRooms ?? 0),
            stayPrice: Number(r.price?.stayPrice ?? 0),
            discountedStayPrice: Number(r.price?.discountedStayPrice ?? r.price?.stayPrice ?? 0),
            perNightRate: extractYanoljaPerNightRate(r),
            regularPerNightRate: extractYanoljaRegularPerNightRate(r),
            offerTitle: extractYanoljaOfferTitle(r),
            specialDiscount: String(r.specialDiscount || '').trim(),
            specialType: String(r.specialType || '').trim(),
            cancellationPolicy: String(
              r.cancellationPolicy?.cancellationPolicyName ||
                (r.prepaidNonCancelNonRefundable ? 'Non-refundable' : '')
            ).trim(),
            isNonRefundable: Boolean(r.prepaidNonCancelNonRefundable),
            mealPlan: {
              breakfast: Boolean(r.mealPlan?.breakfast),
              lunch: Boolean(r.mealPlan?.lunch),
              dinner: Boolean(r.mealPlan?.dinner),
            },
            stayPriceAfterTax: Number(r.price?.stayPriceAfterTax ?? 0),
            totalTaxes: Number(r.price?.totalTaxes ?? 0),
          }))
        : [];

      return res.json({
        success: true,
        slug: session.slug,
        hotelCode: session.hotelCode,
        hotelName: session.hotelName,
        roomsCount: rooms.length,
        rooms,
      });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        error: err?.message || 'Unable to connect to Yanolja booking link.',
      });
    }
  });

  app.get('/api/yanolja/link-availability', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const bookingUrl = (req.query.bookingUrl as string) || 'https://letsbook.me/booking/sunmoonsuites';
      const checkIn = (req.query.checkIn as string) || '';
      const checkOut = (req.query.checkOut as string) || '';
      const adults = String(req.query.adults || '2');
      const children = String(req.query.children || '0');

      if (!checkIn || !checkOut) {
        return res.status(400).json({ success: false, error: 'checkIn and checkOut are required.' });
      }

      let session = await getYanoljaLinkSession(bookingUrl, false);
      const buildAvailUrl = (hotelCode: string) =>
        `${YANOLJA_SERVICE_BASE}/getAvailability?${new URLSearchParams({
          hotelCode,
          checkinDate: checkIn,
          checkoutDate: checkOut,
          adults,
          child: children,
          rooms: '1',
          refresh: 'false',
          languageCode: 'en',
        }).toString()}`;

      let availResp = await fetch(buildAvailUrl(session.hotelCode), {
        headers: {
          'User-Agent': YANOLJA_BROWSER_UA,
          Accept: 'application/json',
          Authorization: `Bearer ${session.bearerToken}`,
          Origin: 'https://letsbook.me',
          Referer: `https://letsbook.me/booking/${session.slug}`,
        },
      });

      if (availResp.status === 401 || availResp.status === 403) {
        session = await getYanoljaLinkSession(bookingUrl, true);
        availResp = await fetch(buildAvailUrl(session.hotelCode), {
          headers: {
            'User-Agent': YANOLJA_BROWSER_UA,
            Accept: 'application/json',
            Authorization: `Bearer ${session.bearerToken}`,
            Origin: 'https://letsbook.me',
            Referer: `https://letsbook.me/booking/${session.slug}`,
          },
        });
      }

      const availJson: any = await availResp.json().catch(() => null);
      if (availJson?.status !== 'success' || !Array.isArray(availJson?.data)) {
        return res.status(502).json({
          success: false,
          error: availJson?.errorMessage || 'Yanolja availability returned non-success response.',
        });
      }

      const rooms = availJson.data.map((r: any) => ({
        roomName: String(r.roomName || ''),
        roomType: String(r.roomType || ''),
        roomTypeUnkid: String(r.roomTypeUnkid || ''),
        roomRateUnkid: String(r.roomRateUnkid || ''),
        availableRooms: Number(r.availableRooms ?? 0),
        stayPrice: Number(r.price?.stayPrice ?? 0),
        discountedStayPrice: Number(r.price?.discountedStayPrice ?? r.price?.stayPrice ?? 0),
        perNightRate: extractYanoljaPerNightRate(r),
        regularPerNightRate: extractYanoljaRegularPerNightRate(r),
        offerTitle: extractYanoljaOfferTitle(r),
        specialDiscount: String(r.specialDiscount || '').trim(),
        specialType: String(r.specialType || '').trim(),
        cancellationPolicy: String(
          r.cancellationPolicy?.cancellationPolicyName ||
            (r.prepaidNonCancelNonRefundable ? 'Non-refundable' : '')
        ).trim(),
        isNonRefundable: Boolean(r.prepaidNonCancelNonRefundable),
        mealPlan: {
          breakfast: Boolean(r.mealPlan?.breakfast),
          lunch: Boolean(r.mealPlan?.lunch),
          dinner: Boolean(r.mealPlan?.dinner),
        },
        stayPriceAfterTax: Number(r.price?.stayPriceAfterTax ?? 0),
        totalTaxes: Number(r.price?.totalTaxes ?? 0),
        maxAdults: Number(r.maxAdults ?? 2),
        maxChildren: Number(r.maxChildren ?? 1),
      }));

      return res.json({
        success: true,
        slug: session.slug,
        hotelCode: session.hotelCode,
        hotelName: session.hotelName,
        rooms,
      });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        error: err?.message || 'Failed to fetch live availability from Yanolja link.',
      });
    }
  });

  app.post('/api/yanolja/link-book', async (req, res) => {
    try {
      const {
        bookingUrl,
        checkInDate,
        checkOutDate,
        adults,
        children,
        guestName,
        guestEmail,
        guestPhone,
        specialRequests,
        categoryName,
        roomRateUnkid,
        roomTypeUnkid,
        ratePerNight,
        totalAmount,
        paidAmount,
        paymentStatus,
        paymentReference,
        paymentProofToken,
        promoCode,
        bookingReference,
      } = req.body || {};

      // Enforce server-verified Razorpay payment proof whenever marking booking Paid / Online
      const requestedPaid = Number(paidAmount || 0);
      let verifiedOnlinePayment = false;
      if (paymentStatus === 'Paid' || requestedPaid > 0) {
        const proofPayload = verifySessionToken(paymentProofToken);
        if (
          !proofPayload ||
          proofPayload.scope !== 'payment_proof' ||
          (paymentReference && proofPayload.paymentId !== paymentReference) ||
          Number(proofPayload.amountPaise || 0) < Math.round(requestedPaid * 100) - 100
        ) {
          return res.status(400).json({
            success: false,
            error: 'Verified online payment proof is required before confirming a Paid booking.',
          });
        }
        verifiedOnlinePayment = true;
      }

      const session = await getYanoljaLinkSession(
        bookingUrl || 'https://letsbook.me/booking/sunmoonsuites',
        true
      );

      let resolvedRoomRateUnkid = roomRateUnkid ? String(roomRateUnkid) : '';

      // If roomRateUnkid wasn't passed, resolve it dynamically from Yanolja availability by matching room category name
      if (!resolvedRoomRateUnkid) {
        const availParams = new URLSearchParams({
          hotelCode: session.hotelCode,
          checkinDate: String(checkInDate || ''),
          checkoutDate: String(checkOutDate || ''),
          adults: String(adults || 2),
          child: String(children || 0),
          rooms: '1',
          refresh: 'false',
          languageCode: 'en',
        });
        const availResp = await fetch(
          `${YANOLJA_SERVICE_BASE}/getAvailability?${availParams.toString()}`,
          {
            headers: {
              'User-Agent': YANOLJA_BROWSER_UA,
              Accept: 'application/json',
              Authorization: `Bearer ${session.bearerToken}`,
              Origin: 'https://letsbook.me',
              Referer: `https://letsbook.me/booking/${session.slug}`,
            },
          }
        );
        const availJson: any = availResp.ok ? await availResp.json() : null;
        if (Array.isArray(availJson?.data) && availJson.data.length > 0) {
          const normTarget = String(categoryName || '')
            .toLowerCase()
            .replace(/room/g, '')
            .trim();
          const matched =
            availJson.data.find((r: any) => {
              if (roomTypeUnkid && String(r.roomTypeUnkid) === String(roomTypeUnkid)) return true;
              const rt = String(r.roomType || '').toLowerCase().trim();
              const rn = String(r.roomName || '').toLowerCase().trim();
              return rt === normTarget || rn.startsWith(normTarget);
            }) || availJson.data[0];

          resolvedRoomRateUnkid = String(matched?.roomRateUnkid || '');
        }
      }

      if (!resolvedRoomRateUnkid) {
        return res.status(400).json({
          success: false,
          error: 'Could not match room category in Yanolja availability.',
        });
      }

      const rawDigits = String(guestPhone || '').replace(/\D/g, '');
      const cleanMobile =
        rawDigits.length > 10 ? rawDigits.slice(rawDigits.length - 10) : rawDigits || '9999999999';
      const formattedMobile = `+91-${cleanMobile}`;

      const rate = Number(ratePerNight || 0);
      const total = Number(totalAmount || 0);
      const paid = verifiedOnlinePayment ? requestedPaid : 0;
      const balance = Math.max(0, total - paid);

      let offerDescription = 'Direct Website Tariff';
      if (promoCode) {
        offerDescription = `Direct Website Offer (${String(promoCode).slice(0, 40)}) at ₹${rate}/night`;
      } else if (rate > 0) {
        offerDescription = `Direct Website Tariff at ₹${rate}/night`;
      }

      const paymentDetail =
        paid > 0
          ? `PAID ONLINE: ₹${paid}${paymentReference ? ` (Ref: ${paymentReference})` : ''} • Balance Due: ₹${balance}`
          : `PAY AT HOTEL • Balance Due: ₹${balance > 0 ? balance : total}`;

      const websiteTariffNote = `Booked via ${offerDescription} • Total: ₹${total} (GST Incl.) • ${paymentDetail}${
        bookingReference ? ` • Web Ref: ${bookingReference}` : ''
      }`;

      const finalRemark = specialRequests && String(specialRequests).trim()
        ? `${websiteTariffNote} | Special Requests: ${String(specialRequests).trim()}`
        : websiteTariffNote;

      const insertPayload = {
        hotelCode: session.hotelCode,
        guestName: String(guestName || 'Guest').trim(),
        mobile: formattedMobile,
        email: String(guestEmail || 'guest@sunmoonsuites.com').trim(),
        specialRequests: finalRemark,
        remark: finalRemark,
        checkInDate: String(checkInDate),
        checkOutDate: String(checkOutDate),
        bookingDetails: [
          {
            roomRateUnkId: resolvedRoomRateUnkid,
            adult: Number(adults || 2),
            child: Number(children || 0),
          },
        ],
        fromMobile: false,
        languageCode: 'en',
        skipPaymentGateway: true,
        directPaymentToHotel: true,
      };

      const insertResp = await fetch(
        `${YANOLJA_SERVICE_BASE}/insertbooking?hotelCode=${encodeURIComponent(session.hotelCode)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': YANOLJA_BROWSER_UA,
            Accept: 'application/json',
            Authorization: `Bearer ${session.bearerToken}`,
            Origin: 'https://letsbook.me',
            Referer: `https://letsbook.me/booking/${session.slug}`,
          },
          body: JSON.stringify(insertPayload),
        }
      );

      const insertJson: any = await insertResp.json().catch(() => ({}));
      if (insertJson?.status === 'success' && insertJson?.bookingId) {
        const yanoljaBookingId = String(insertJson.bookingId);
        // Also call processbooking to finalize status if supported
        try {
          await fetch(
            `${YANOLJA_SERVICE_BASE}/processbooking?hotelCode=${encodeURIComponent(session.hotelCode)}`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'User-Agent': YANOLJA_BROWSER_UA,
                Accept: 'application/json',
                Authorization: `Bearer ${session.bearerToken}`,
                Origin: 'https://letsbook.me',
                Referer: `https://letsbook.me/booking/${session.slug}`,
              },
              body: JSON.stringify({
                reservationNo: yanoljaBookingId,
                status: 'Confirmed',
                amount: Number(totalAmount || 0),
                remark: finalRemark,
              }),
            }
          );
        } catch {
          // Ignore secondary status update errors
        }

        return res.json({
          success: true,
          yanoljaBookingId,
          hotelCode: session.hotelCode,
          tranIds: insertJson.tranIds || null,
        });
      }

      return res.json({
        success: false,
        hotelCode: session.hotelCode,
        error:
          insertJson?.errorMessage ||
          insertJson?.message ||
          insertJson?.error ||
          'Yanolja booking endpoint requires gateway completion or returned an error.',
        raw: insertJson,
      });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        error: err?.message || 'Failed to push booking to Yanolja link service.',
      });
    }
  });

  // 4. Get SQL Migration Content (Admin Protected)
  app.get('/api/migrations/sql', requireStaffAuth, (req, res) => {
    try {
      const sqlPath = path.join(process.cwd(), 'supabase', 'migrations', '20260921000000_initial_schema.sql');
      if (fs.existsSync(sqlPath)) {
        const content = fs.readFileSync(sqlPath, 'utf8');
        res.setHeader('Content-Type', 'text/plain');
        return res.send(content);
      }
      return res.status(404).send('-- Migration file not found on server.');
    } catch (err: any) {
      return res.status(500).send(`-- Error reading migration file: ${err.message}`);
    }
  });

  // 5. Get Hardened RLS Fix SQL Content (Admin Protected)
  app.get('/api/migrations/rls-fix', requireStaffAuth, (req, res) => {
    try {
      const sqlPath = path.join(process.cwd(), 'supabase', 'migrations', '20261202000000_harden_rls_policies.sql');
      if (fs.existsSync(sqlPath)) {
        const content = fs.readFileSync(sqlPath, 'utf8');
        res.setHeader('Content-Type', 'text/plain');
        return res.send(content);
      }
      return res.status(404).send('-- RLS fix migration file not found on server.');
    } catch (err: any) {
      return res.status(500).send(`-- Error reading RLS fix migration file: ${err.message}`);
    }
  });

  // 5a. Get CRM & Leads SQL Migration Content (Admin Protected)
  app.get('/api/migrations/crm-sql', requireStaffAuth, (req, res) => {
    try {
      const sqlPath = path.join(
        process.cwd(),
        'supabase',
        'migrations',
        '20261001010000_create_crm_leads_tables.sql'
      );
      if (fs.existsSync(sqlPath)) {
        const content = fs.readFileSync(sqlPath, 'utf8');
        res.setHeader('Content-Type', 'text/plain');
        return res.send(content);
      }
      return res.status(404).send('-- CRM migration file not found on server.');
    } catch (err: any) {
      return res.status(500).send(`-- Error reading CRM migration file: ${err.message}`);
    }
  });

  // 5a-2. CRM Google Sheets CSV Proxy (Authenticated + Google Domain Allowlisted SSRF Guard)
  app.post('/api/crm/fetch-sheet-csv', requireStaffAuth, async (req, res) => {
    try {
      const { url } = req.body || {};
      if (!url || typeof url !== 'string') {
        return res.status(400).json({ success: false, error: 'Sheet URL is required.' });
      }

      const urlCheck = await isSafePublicUrl(url, [
        'docs.google.com',
        'sheets.googleapis.com',
        'googleusercontent.com',
      ]);
      if (!urlCheck.safe || !urlCheck.url) {
        return res.status(400).json({
          success: false,
          error: urlCheck.error || 'Only Google Sheets HTTPS URLs are allowed.',
        });
      }

      const resp = await fetch(urlCheck.url.toString(), {
        redirect: 'manual',
        headers: {
          'User-Agent': YANOLJA_BROWSER_UA,
          Accept: 'text/csv,text/plain,*/*',
        },
      });

      if (!resp.ok) {
        return res.status(resp.status).json({
          success: false,
          error: `Google Sheets returned HTTP ${resp.status}. Ensure the sheet is shared as "Anyone with the link" or Published to the web.`,
        });
      }

      const csvText = await resp.text();
      return res.json({ success: true, csvText });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        error: err?.message || 'Failed to fetch Google Sheet CSV.',
      });
    }
  });

  // 5a-3. Consolidated Authenticated CRM Gmail SMTP & Worker Relay Email Dispatch
  const handleCrmEmailSend = async (req: express.Request, res: express.Response) => {
    try {
      await ensureSecretsHydrated().catch(() => {});
      const {
        to,
        leadName,
        subject,
        message,
        body,
        gmailConfig,
        gmailUser,
        gmailPass,
        workerUrl,
        workerSecret,
        senderName,
      } = req.body || {};

      if (!isValidSingleEmail(to)) {
        return res.status(400).json({ success: false, error: 'Valid recipient email is required.' });
      }

      const cleanRecipient = String(to).trim();
      const resolvedLeadName = stripHeaderInjection(leadName || 'Valued Guest', 80) || 'Valued Guest';
      const resolvedSenderName =
        stripHeaderInjection(senderName || gmailConfig?.senderName || integrationSecrets.senderName || 'Sun Moon Suites CRM', 80) ||
        'Sun Moon Suites CRM';

      const rawSubject = String(subject || `Greetings from ${resolvedSenderName}`).replace(/\{name\}/gi, resolvedLeadName);
      const resolvedSubject = stripHeaderInjection(rawSubject, 200);
      const resolvedMessage = String(message ?? body ?? '').replace(/\{name\}/gi, resolvedLeadName);

      const cleanWorkerUrl = String(workerUrl || gmailConfig?.workerUrl || integrationSecrets.crmWorkerUrl || '').trim();
      const cleanWorkerSecret = String(
        workerSecret || gmailConfig?.workerSecret || integrationSecrets.crmWorkerSecret || ''
      ).trim();
      const rawSenderUser = String(
        gmailUser || gmailConfig?.user || integrationSecrets.gmailUser || process.env.GMAIL_USER || 'sunmoonsuites@gmail.com'
      ).trim();
      const cleanGmailUser = isValidSingleEmail(rawSenderUser) ? rawSenderUser : 'sunmoonsuites@gmail.com';
      const cleanGmailPass = String(
        gmailPass || gmailConfig?.pass || integrationSecrets.gmailAppPassword || process.env.GMAIL_APP_PASSWORD || ''
      )
        .trim()
        .replace(/\s+/g, '');

      const safeHtmlMessage = escapeHtml(resolvedMessage).replace(/\n/g, '<br/>');

      if (cleanWorkerUrl && !cleanGmailPass) {
        const wCheck = await isSafePublicUrl(cleanWorkerUrl);
        if (!wCheck.safe || !wCheck.url) {
          return res.status(400).json({
            success: false,
            error: wCheck.error || 'Unsafe worker relay URL.',
          });
        }

        const workerResp = await fetch(wCheck.url.toString(), {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            ...(cleanWorkerSecret
              ? { Authorization: `Bearer ${cleanWorkerSecret}`, 'X-Worker-Secret': cleanWorkerSecret }
              : {}),
          },
          body: JSON.stringify({
            to: cleanRecipient,
            subject: resolvedSubject,
            text: resolvedMessage,
            html: `<div style="font-family: Georgia, serif; line-height: 1.6; color: #1e293b;">${safeHtmlMessage}</div>`,
          }),
        });

        if (!workerResp.ok) {
          const errText = await workerResp.text().catch(() => '');
          return res.status(400).json({
            success: false,
            error: `Cloudflare Worker Relay returned HTTP ${workerResp.status}: ${errText}`,
          });
        }

        return res.json({
          success: true,
          mode: 'cloudflare_worker',
          message: `Email dispatched via Cloudflare Worker Relay to ${cleanRecipient}.`,
        });
      }

      if (!cleanGmailPass) {
        return res.status(400).json({
          success: false,
          error:
            'Gmail App Password (or Cloudflare Worker URL) is not configured yet. Please open CRM Settings > Gmail & Templates to save your credentials.',
        });
      }

      const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
          user: cleanGmailUser,
          pass: cleanGmailPass,
        },
      });

      const htmlBody = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Georgia, serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
          <div style="background: #0F172A; padding: 22px 24px; border-bottom: 3px solid #C8A45D;">
            <h2 style="margin: 0; color: #C8A45D; font-family: Georgia, serif; font-size: 20px; letter-spacing: 0.5px;">${escapeHtml(resolvedSenderName)}</h2>
            <p style="margin: 4px 0 0 0; color: #94a3b8; font-size: 12px;">Sector 117, Noida &bull; Guest Relations &amp; Reservations</p>
          </div>
          <div style="padding: 28px 24px; color: #1e293b; font-size: 14px; line-height: 1.7;">
            ${safeHtmlMessage}
          </div>
          <div style="background: #f8fafc; padding: 14px 24px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b; text-align: center;">
            Sun Moon Suites &bull; GT-20, Sector 117, Noida, Uttar Pradesh 201316 &bull; +91 8586868442
          </div>
        </div>
      `;

      await transporter.sendMail({
        from: `"${resolvedSenderName.replace(/"/g, '')}" <${cleanGmailUser}>`,
        to: cleanRecipient,
        subject: resolvedSubject,
        text: resolvedMessage,
        html: htmlBody,
      });

      return res.json({
        success: true,
        mode: 'gmail_smtp',
        message: `Email delivered to ${cleanRecipient} via Gmail SMTP.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to send CRM email.',
      });
    }
  };

  app.post('/api/crm/send-email', requireStaffAuth, handleCrmEmailSend);
  app.post('/api/communications/reply', requireStaffAuth, handleCrmEmailSend);

  app.post('/api/crm/test-email', requireStaffAuth, async (req, res) => {
    try {
      const { gmailUser, gmailPass, workerUrl, workerSecret, testRecipient } = req.body || {};
      const targetEmail = (testRecipient || gmailUser || integrationSecrets.gmailUser || 'sunmoonsuites@gmail.com').trim();
      req.body = {
        ...req.body,
        to: targetEmail,
        leadName: 'Admin Test',
        subject: '[CRM Test] Sun Moon Suites Luxury CRM Email Connected!',
        message:
          'Hello {name},\n\nYour Luxury CRM & Leads Dashboard email integration is active and verified.\n\nWarm Regards,\nSun Moon Suites CRM',
        gmailUser,
        gmailPass,
        workerUrl,
        workerSecret,
      };
      return handleCrmEmailSend(req, res);
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'CRM email connection test failed.',
      });
    }
  });

  // 5b. AI Vision SEO Photo Category, Name & Caption Optimizer for Hotel Gallery (Admin Protected + SSRF-safe)
  app.post('/api/gallery/ai-seo-optimize', requireStaffAuth, async (req, res) => {
    try {
      const { hotelName, address, city, items } = req.body || {};
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'No gallery items provided for optimization.' });
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY not configured on server; using built-in Local SEO engine.',
          useLocalFallback: true,
        });
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const cleanHotel = (hotelName || 'Sun Moon Suites').trim();
      const cleanAddress = (address || 'GT-20, Sector 117').trim();
      const cleanCity = (city || 'Noida').trim();

      const ALLOWED_CATEGORIES = new Set([
        'Standard Room',
        'Deluxe Room',
        'Super Deluxe Room',
        'Suite Room',
        'Rooms',
        'Banquet Hall',
        'Hotel & Lobby',
        'Dining',
        'Exterior & Facade',
      ]);

      const SPECIFIC_ROOM_CATS = new Set([
        'Standard Room',
        'Deluxe Room',
        'Super Deluxe Room',
        'Suite Room',
      ]);

      const fetchImageInlineData = async (
        imageUrl?: string,
        imageBase64?: string,
        mimeType?: string
      ): Promise<{ mimeType: string; data: string } | null> => {
        if (imageBase64 && typeof imageBase64 === 'string') {
          return {
            mimeType: mimeType || 'image/jpeg',
            data: imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, ''),
          };
        }
        if (!imageUrl || typeof imageUrl !== 'string') return null;

        if (imageUrl.startsWith('data:image/')) {
          const match = imageUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
          if (match) {
            return { mimeType: match[1], data: match[2] };
          }
          return null;
        }

        const urlCheck = await isSafePublicUrl(imageUrl);
        if (urlCheck.safe && urlCheck.url) {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 8000);
          try {
            const resp = await fetch(urlCheck.url.toString(), {
              signal: controller.signal,
              redirect: 'manual',
            });
            clearTimeout(timeout);
            if (!resp.ok) return null;
            const contentType = resp.headers.get('content-type') || 'image/jpeg';
            if (!contentType.toLowerCase().startsWith('image/')) return null;
            const buf = await resp.arrayBuffer();
            if (buf.byteLength > 8 * 1024 * 1024) return null;
            return {
              mimeType: contentType.split(';')[0].trim() || 'image/jpeg',
              data: Buffer.from(buf).toString('base64'),
            };
          } catch {
            clearTimeout(timeout);
            return null;
          }
        }
        return null;
      };

      const modelsToTry = [
        'gemini-3.1-flash-lite',
        'gemini-3-flash-preview',
        'gemini-3.8-flash',
        'gemini-flash-latest',
      ];

      const analyzeBatchChunk = async (chunk: any[], startIndex: number) => {
        const fetched = await Promise.all(
          chunk.map(async (item, idx) => ({
            item,
            seq: item?.index || startIndex + idx + 1,
            inlineData: await fetchImageInlineData(
              item?.image_url,
              item?.imageBase64,
              item?.mimeType
            ),
          }))
        );

        const parts: any[] = [
          {
            text: `You are a Hospitality Visual Inspector & Local Hotel SEO Expert for "${cleanHotel}", a boutique hotel at "${cleanAddress}, ${cleanCity}" (Sector 117 Noida).
Below are ${fetched.length} hotel photographs. Look carefully at EACH photograph and identify what is ACTUALLY visible inside that specific image.

For each photo, return an object with:
1. "id": The exact Photo ID provided before the image.
2. "category": Classify into EXACTLY ONE of these values based strictly on what is visible in that image:
   - "Exterior & Facade": Hotel building outside, front facade, exterior architecture, entrance ramp/gate from outside, balcony exterior, or parking area.
   - "Hotel & Lobby": Reception desk, front desk, hotel logo backdrop, lobby sofa/waiting lounge, glass entrance door, indoor staircase, elevator/lift, or guest floor corridor/hallway with room doors.
   - "Banquet Hall": Event hall, banquet space, party/wedding hall, stage, or conference room.
   - "Dining": Dining room, restaurant tables, breakfast buffet, kitchen, or food service area.
   - "Standard Room", "Deluxe Room", "Super Deluxe Room", or "Suite Room": Guest bedroom (bed, headboard, curtains, wardrobe, TV, work desk) OR attached guest bathroom/washroom (sink, mirror, shower, toilet, tiles).
3. "photoName": A short, accurate 3 to 6 word title describing the exact visual subject of that photo (e.g., "Hotel Front Facade & Exterior", "24x7 Reception Desk & Lobby", "Lobby Guest Waiting Sofa Lounge", "Reception & Wooden Staircase", "Guest Floor Corridor & Hallway", "Deluxe Room with Tufted Headboard", "Attached Modern Bathroom & Washroom").
4. "seoCaption": Format as "<photoName> — <specific visual details from the photo> at ${cleanHotel} Sector 117 Noida" (total 65 to 105 characters).
   - CRITICAL: Describe ONLY what is visually present in that exact photo.
   - NEVER call a building exterior, reception desk, sofa lounge, staircase, or corridor a "Room" or "Bed".
   - NEVER call a bedroom with a bed a "Bathroom", and NEVER call a bathroom with tiles/shower a "King Bed".`,
          },
        ];

        for (const entry of fetched) {
          const existingCat = (entry.item?.category || 'Rooms').trim();
          const preserveHint = SPECIFIC_ROOM_CATS.has(existingCat)
            ? ` (User assigned room type: "${existingCat}")`
            : '';
          parts.push({
            text: `\n--- PHOTO ID: "${entry.item.id}" (Photo #${entry.seq})${preserveHint} ---`,
          });
          if (entry.inlineData) {
            parts.push({ inlineData: entry.inlineData });
          }
        }

        for (const modelName of modelsToTry) {
          try {
            const response = await ai.models.generateContent({
              model: modelName,
              contents: { parts },
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.STRING },
                      category: { type: Type.STRING },
                      photoName: { type: Type.STRING },
                      seoCaption: { type: Type.STRING },
                    },
                    required: ['id', 'category', 'photoName', 'seoCaption'],
                  },
                },
              },
            });

            const parsed = JSON.parse(response.text || '[]');
            if (Array.isArray(parsed) && parsed.length > 0) {
              return parsed.map((p: any) => {
                const detectedCat = ALLOWED_CATEGORIES.has(p.category) ? p.category : 'Rooms';
                const cleanName = (p.photoName || '').trim();
                const rawCaption = (p.seoCaption || '').trim();
                const fullCaption =
                  cleanName && !rawCaption.toLowerCase().startsWith(cleanName.toLowerCase())
                    ? `${cleanName} — ${rawCaption}`
                    : rawCaption;
                return {
                  id: p.id,
                  category: detectedCat,
                  photoName: cleanName,
                  seoCaption: fullCaption,
                };
              });
            }
          } catch {
            // Try next model in fallback chain
          }
        }
        return [];
      };

      const results: Array<{
        id: string;
        category: string;
        photoName?: string;
        seoCaption: string;
      }> = [];
      const CHUNK_SIZE = 4;
      for (let i = 0; i < items.length; i += CHUNK_SIZE) {
        const chunk = items.slice(i, i + CHUNK_SIZE);
        const chunkRes = await analyzeBatchChunk(chunk, i);
        results.push(...chunkRes);
      }

      return res.json({ optimized: results });
    } catch (err: any) {
      return res.status(500).json({
        error: err.message || 'AI SEO optimization failed',
        useLocalFallback: true,
      });
    }
  });

  // 6. Real-Time PMS Notification Hub (Server-Authoritative State + SSE Broadcast)
  interface ServerNotification {
    id: string;
    type: 'checkin' | 'enquiry' | 'maintenance';
    title: string;
    message: string;
    targetTab: 'frontdesk' | 'enquiries' | 'housekeeping' | 'reservations';
    read: boolean;
    created_at: string;
    meta?: {
      roomNumber?: string;
      guestName?: string;
      bookingRef?: string;
      priority?: string;
      contact?: string;
    };
  }

  const notificationsStore: ServerNotification[] = [
    {
      id: 'seed-notif-checkin-1',
      type: 'checkin',
      title: 'Guest Checked In • Room 101',
      message: 'Rahul Sharma (Ref: SM-98421) checked into Deluxe Room 101 (2 Adults).',
      targetTab: 'frontdesk',
      read: false,
      created_at: new Date(Date.now() - 1000 * 60 * 18).toISOString(),
      meta: { roomNumber: '101', guestName: 'Rahul Sharma', bookingRef: 'SM-98421' },
    },
    {
      id: 'seed-notif-enquiry-1',
      type: 'enquiry',
      title: 'Incoming Website Enquiry',
      message: 'Vikram Malhotra (+91 98112 34091): "Looking for 4 Executive Rooms for corporate stay this Friday."',
      targetTab: 'enquiries',
      read: false,
      created_at: new Date(Date.now() - 1000 * 60 * 9).toISOString(),
      meta: { guestName: 'Vikram Malhotra', contact: '+91 98112 34091' },
    },
    {
      id: 'seed-notif-maint-1',
      type: 'maintenance',
      title: 'Urgent Maintenance Request • Room 204',
      message: 'AC cooling unit pressure drop reported in Room 204 prior to VIP arrival.',
      targetTab: 'housekeeping',
      read: false,
      created_at: new Date(Date.now() - 1000 * 60 * 4).toISOString(),
      meta: { roomNumber: '204', priority: 'Urgent' },
    },
  ];

  const sseClients = new Set<express.Response>();

  const broadcastSSE = (event: string, payload: unknown) => {
    const formatted = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    sseClients.forEach((client) => {
      try {
        client.write(formatted);
      } catch {
        sseClients.delete(client);
      }
    });
  };

  app.get('/api/notifications', requireStaffAuth, (req, res) => {
    res.json({ notifications: notificationsStore });
  });

  app.get('/api/notifications/stream', (req, res) => {
    const queryToken = typeof req.query.token === 'string' ? req.query.token : null;
    const token = extractBearerToken(req) || queryToken;
    const payload = verifySessionToken(token);
    if (!payload || payload.scope !== 'staff') {
      return res.status(401).json({ error: 'Authentication required for live alert stream.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: notifications:init\ndata: ${JSON.stringify(notificationsStore)}\n\n`);
    sseClients.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  app.post('/api/notifications', (req, res) => {
    const incoming = req.body as Partial<ServerNotification>;
    if (!incoming || !incoming.type || !incoming.title || !incoming.message) {
      return res.status(400).json({ error: 'Missing required notification fields' });
    }

    const allowedTypes = new Set(['checkin', 'enquiry', 'maintenance']);
    if (!allowedTypes.has(incoming.type)) {
      return res.status(400).json({ error: 'Invalid notification type' });
    }

    const staffPayload = verifySessionToken(extractBearerToken(req));
    const isStaffActor = Boolean(staffPayload && staffPayload.scope === 'staff');

    if ((incoming.type === 'checkin' || incoming.type === 'maintenance') && !isStaffActor) {
      return res.status(401).json({ error: 'Authentication required to emit staff operational alerts.' });
    }

    if (incoming.type === 'enquiry' && !isStaffActor) {
      const clientIp = getClientIp(req);
      if (!checkRateLimit('public_enquiry_notif', clientIp, 6, 10 * 60 * 1000)) {
        return res.status(429).json({ error: 'Too many enquiry notifications. Please wait a moment.' });
      }
      if (!incoming.meta?.guestName && !incoming.meta?.contact) {
        return res.status(400).json({ error: 'Guest contact information is required for enquiry alerts.' });
      }
    }

    const allowedTabs = new Set(['frontdesk', 'enquiries', 'housekeeping', 'reservations']);
    const defaultTab =
      incoming.type === 'checkin'
        ? 'frontdesk'
        : incoming.type === 'enquiry'
        ? 'enquiries'
        : 'housekeeping';
    const targetTab = incoming.targetTab && allowedTabs.has(incoming.targetTab)
      ? incoming.targetTab
      : defaultTab;

    const id = incoming.id ? String(incoming.id).slice(0, 80) : `notif-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const existing = notificationsStore.find((n) => n.id === id);
    if (existing) {
      return res.json({ notification: existing, duplicate: true });
    }

    const created: ServerNotification = {
      id,
      type: incoming.type,
      title: stripHeaderInjection(incoming.title, 160),
      message: String(incoming.message).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, 500),
      targetTab,
      read: false,
      created_at: new Date().toISOString(),
      meta: incoming.meta && typeof incoming.meta === 'object' ? incoming.meta : {},
    };

    notificationsStore.unshift(created);
    if (notificationsStore.length > 100) {
      notificationsStore.length = 100;
    }

    broadcastSSE('notification:created', created);
    return res.status(201).json({ notification: created });
  });

  app.patch('/api/notifications/:id/read', requireStaffAuth, (req, res) => {
    const { id } = req.params;
    const item = notificationsStore.find((n) => n.id === id);
    if (item) {
      item.read = true;
      broadcastSSE('notification:updated', item);
    }
    return res.json({ success: true });
  });

  app.post('/api/notifications/read-all', requireStaffAuth, (req, res) => {
    notificationsStore.forEach((n) => {
      n.read = true;
    });
    broadcastSSE('notifications:read-all', {});
    return res.json({ success: true });
  });

  app.delete('/api/notifications', requireStaffAuth, (req, res) => {
    notificationsStore.length = 0;
    broadcastSSE('notifications:cleared', {});
    return res.json({ success: true });
  });

  // 7. Hardened Server-Side Supabase Proxy (Strict *.supabase.co HTTPS target validation)
  app.use('/api/supabase-proxy', async (req, res) => {
    const rawTarget =
      (req.headers['x-supabase-target-base'] as string) ||
      process.env.VITE_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      DEFAULT_PUBLIC_SUPABASE_URL;

    const validation = isValidSupabaseTargetBase(rawTarget);
    if (!validation.valid || !validation.cleanBase) {
      const status = rawTarget ? 400 : 503;
      return res.status(status).json({ error: validation.error || 'Supabase URL not configured on server' });
    }

    const subPath = req.url || '/';
    if (!subPath.startsWith('/') || subPath.startsWith('//') || subPath.includes('..')) {
      return res.status(400).json({ error: 'Invalid Supabase proxy request path.' });
    }

    const targetUrl = `${validation.cleanBase}${subPath}`;

    try {
      const forwardHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        const lower = k.toLowerCase();
        if (
          ['apikey', 'authorization', 'content-type', 'prefer', 'accept', 'accept-profile', 'content-profile', 'x-client-info'].includes(lower) &&
          typeof v === 'string'
        ) {
          forwardHeaders[k] = v;
        }
      }

      const hasBody = !['GET', 'HEAD'].includes(req.method.toUpperCase());
      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        redirect: 'manual',
        body: hasBody && req.body ? JSON.stringify(req.body) : undefined,
      });

      res.status(upstream.status);
      upstream.headers.forEach((val, key) => {
        const lower = key.toLowerCase();
        if (['content-type', 'content-range', 'preference-applied'].includes(lower)) {
          res.setHeader(key, val);
        }
      });

      const text = await upstream.text();
      return res.send(text);
    } catch (err: any) {
      return res.status(502).json({ error: err?.message || 'Upstream Supabase proxy error' });
    }
  });

  const distPath = path.join(process.cwd(), 'dist');
  const publicPath = path.join(process.cwd(), 'public');
  const hasBuiltDist = fs.existsSync(path.join(distPath, 'index.html'));
  const isProduction =
    !isDevMode &&
    (process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start') &&
    hasBuiltDist;

  // Directly serve public and assets folder so all mirrored and static media
  // (e.g. /assets/mirrored/*.webp, /assets/*.webp) are served immediately with correct image MIME types
  app.use(
    '/assets',
    express.static(path.join(publicPath, 'assets'), {
      maxAge: '365d',
      immutable: true,
    })
  );
  app.use(express.static(publicPath));

  // Vite middleware for development vs static build for production
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        host: cliHost,
        port: PORT,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, cliHost, () => {
    console.log(`Hotel PMS Server running on http://${cliHost}:${PORT} (mode: ${isProduction ? 'production' : 'development'})`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[Server] Port ${PORT} is already in use.`);
    } else {
      console.error('[Server] Listen error:', err);
    }
  });
}

startServer();

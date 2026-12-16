/**
 * Cloudflare Worker & Pages Edge Handler for Sun Moon Suites
 * Supports:
 * - 100% Stateless HMAC-SHA256 OTP Verification Tokens (Cross-isolate & cold-start resilient)
 * - Multi-Provider Email Delivery: Brevo API, Resend API, and Gmail SMTPS (Port 465/587)
 * - Clean Guest Experience: Zero internal debug errors exposed to public guests
 * - Razorpay Web Crypto Payment Verification
 * - Yanolja Inbuilt Booking API Proxies
 * - Supabase Edge Proxy
 * - SPA Static Assets Fallback
 */

const YANOLJA_SERVICE_BASE = 'https://commonservice.ipms247.com/YCSAPIServices/booking';
const YANOLJA_BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

const sessionCache = new Map();
const spentOtpNonces = new Set();
const failedOtpTokenAttempts = new Map();
const revokedTokenIds = new Set();
const workerRateLimitBuckets = new Map();

function getWorkerClientIp(request) {
  return (
    request?.headers?.get('CF-Connecting-IP') ||
    request?.headers?.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function checkWorkerRateLimit(bucket, key, maxRequests, windowMs) {
  const mapKey = `${bucket}:${key}`;
  const now = Date.now();
  const cutoff = now - windowMs;
  const prev = (workerRateLimitBuckets.get(mapKey) || []).filter((ts) => ts > cutoff);
  if (prev.length >= maxRequests) {
    workerRateLimitBuckets.set(mapKey, prev);
    return false;
  }
  prev.push(now);
  workerRateLimitBuckets.set(mapKey, prev);
  if (workerRateLimitBuckets.size > 10000) {
    const oldest = workerRateLimitBuckets.keys().next().value;
    if (oldest) workerRateLimitBuckets.delete(oldest);
  }
  return true;
}

function withSecurityHeaders(response, request) {
  if (!response) return response;
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  try {
    const reqUrl = new URL(request.url);
    if (reqUrl.protocol === 'https:' || request.headers?.get('x-forwarded-proto') === 'https') {
      headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  } catch {
    // ignore URL parse error
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

let _ephemeralFallbackSecret = '';
function getEphemeralFallbackSecret() {
  if (!_ephemeralFallbackSecret) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    _ephemeralFallbackSecret = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return _ephemeralFallbackSecret;
}

const DEFAULT_PUBLIC_SUPABASE_URL = 'https://uaagbjoxehxmyhngyomv.supabase.co';
const DEFAULT_PUBLIC_SUPABASE_ANON_KEY = 'sb_publishable_kQKQZaeaYhXZi1htiDjbgA_9oEMnW2t';

function getWorkerSupabaseConfig(env) {
  const url = String(env?.VITE_SUPABASE_URL || env?.SUPABASE_URL || DEFAULT_PUBLIC_SUPABASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const anonKey = String(
    env?.VITE_SUPABASE_ANON_KEY || env?.SUPABASE_ANON_KEY || DEFAULT_PUBLIC_SUPABASE_ANON_KEY
  ).trim();
  const serviceKey = String(env?.SUPABASE_SERVICE_ROLE_KEY || env?.SUPABASE_SECRET_KEY || '').trim();
  return { url, anonKey, serviceKey };
}

function getOtpSecret(env) {
  const explicit = String(env?.OTP_SIGNING_SECRET || env?.ADMIN_AUTH_SECRET || '').trim();
  if (explicit) return explicit;
  const sharedEnv = String(
    env?.ADMIN_PASSCODE || env?.SUPABASE_SERVICE_ROLE_KEY || env?.SUPABASE_SECRET_KEY || ''
  ).trim();
  if (sharedEnv) return `sms-cf-otp-v1:${sharedEnv}`;
  return getEphemeralFallbackSecret();
}

function getAuthSecret(env) {
  const explicit = String(env?.ADMIN_AUTH_SECRET || env?.OTP_SIGNING_SECRET || '').trim();
  if (explicit) return explicit;
  const sharedEnv = String(
    env?.ADMIN_PASSCODE || env?.SUPABASE_SERVICE_ROLE_KEY || env?.SUPABASE_SECRET_KEY || ''
  ).trim();
  if (sharedEnv) return `sms-cf-auth-v1:${sharedEnv}`;
  return getEphemeralFallbackSecret();
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHeaderInjection(raw, maxLen = 200) {
  return String(raw ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isValidSingleEmail(raw) {
  const email = String(raw ?? '').trim();
  if (!email || email.length > 254 || /[\r\n\0<>]/.test(email)) return false;
  return /^[^\s@,;:"()[\]\\]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email);
}

async function timingSafeCompare(a, b) {
  const enc = new TextEncoder();
  const [digA, digB] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const bytesA = new Uint8Array(digA);
  const bytesB = new Uint8Array(digB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hashSecretPbkdf2(secret) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = toHex(saltBytes);
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
    keyMat,
    256
  );
  return `pbkdf2:${saltHex}:${toHex(bits)}`;
}

async function verifySecretPbkdf2(secret, storedHash) {
  if (!storedHash || !storedHash.startsWith('pbkdf2:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, saltHex, expectedHex] = parts;
  if (!saltHex || !expectedHex) return false;
  const saltBytes = new Uint8Array(saltHex.length / 2);
  for (let i = 0; i < saltBytes.length; i++) {
    saltBytes[i] = parseInt(saltHex.slice(i * 2, i * 2 + 2), 16);
  }
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
    keyMat,
    256
  );
  return await timingSafeCompare(toHex(bits), expectedHex);
}

function isPrivateIpLiteral(host) {
  const lower = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts.some((n) => n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (lower.includes(':')) {
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80') || lower.startsWith('fec0')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateIpLiteral(lower.slice(7));
    }
    return false;
  }
  return false;
}

function isSafePublicUrl(rawUrl, allowedDomains) {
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
      host === 'metadata.google.internal' ||
      isPrivateIpLiteral(host)
    ) {
      return { safe: false, error: 'Private, loopback, or internal hosts are not permitted.' };
    }
    if (allowedDomains && allowedDomains.length > 0) {
      const matched = allowedDomains.some((d) => host === d || host.endsWith(`.${d}`));
      if (!matched) {
        return { safe: false, error: `Host "${host}" is not on the approved domain allowlist.` };
      }
    }
    return { safe: true, url: parsed };
  } catch {
    return { safe: false, error: 'Invalid URL format.' };
  }
}

function isValidSupabaseTargetBase(rawBase, env) {
  const raw = String(rawBase || '').trim().replace(/\/+$/, '');
  if (!raw) return { valid: false, error: 'Supabase URL not configured' };

  const configuredBase = String(
    env?.VITE_SUPABASE_URL || env?.SUPABASE_URL || DEFAULT_PUBLIC_SUPABASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
  if (configuredBase && raw.toLowerCase() === configuredBase.toLowerCase()) {
    return { valid: true, cleanBase: configuredBase };
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
      return { valid: false, error: 'Invalid Supabase target URL.' };
    }
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
      return { valid: false, error: 'Supabase target base must not contain a path.' };
    }
    if (!/^[a-z0-9-]{4,64}\.supabase\.co$/i.test(parsed.hostname)) {
      return { valid: false, error: 'Only verified *.supabase.co HTTPS URLs are permitted.' };
    }
    return { valid: true, cleanBase: parsed.origin };
  } catch {
    return { valid: false, error: 'Invalid Supabase target URL.' };
  }
}

// ==========================================
// 1. STATELESS HMAC-SHA256 TOKEN HELPERS
// ==========================================

function base64UrlEncodeStr(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecodeStr(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return decodeURIComponent(escape(atob(padded)));
}

async function signWorkerToken(payload, env, ttlMs = 12 * 60 * 60 * 1000) {
  const body = {
    ...payload,
    jti: payload.jti || toHex(crypto.getRandomValues(new Uint8Array(12))),
    iat: Date.now(),
    exp: payload.exp || Date.now() + ttlMs,
  };
  const encoded = base64UrlEncodeStr(JSON.stringify(body));
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(getAuthSecret(env)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(encoded));
  const sigHex = toHex(sigBuf);
  return `${encoded}.${sigHex}`;
}

async function verifyWorkerToken(token, env) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.trim().split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(getAuthSecret(env)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(encoded));
    const expectedSig = toHex(sigBuf);
    if (!(await timingSafeCompare(sig, expectedSig))) return null;
    const parsed = JSON.parse(base64UrlDecodeStr(encoded));
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
    if (parsed.jti && revokedTokenIds.has(parsed.jti)) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function signOtpToken(email, code, expiresAt, jti, secret) {
  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const cleanEmail = email.toLowerCase().trim();
    const cleanCode = code.trim().replace(/\s+/g, '');
    const data = enc.encode(`${cleanEmail}:${cleanCode}:${expiresAt}:${jti}`);
    const sigBuf = await crypto.subtle.sign('HMAC', key, data);
    const sigHex = toHex(sigBuf);
    const tokenObj = { e: cleanEmail, exp: expiresAt, jti, sig: sigHex };
    return btoa(JSON.stringify(tokenObj));
  } catch {
    return '';
  }
}

async function verifyOtpToken(email, code, tokenStr, secret) {
  try {
    if (!tokenStr || typeof tokenStr !== 'string') return { valid: false };
    const raw = atob(tokenStr);
    const tokenObj = JSON.parse(raw);
    const cleanEmail = email.toLowerCase().trim();
    const cleanCode = code.trim().replace(/\s+/g, '');
    const jti = String(tokenObj.jti || '');

    if (!jti || spentOtpNonces.has(jti)) {
      return { valid: false, error: 'This verification code has already been used. Please request a new code.' };
    }
    if (tokenObj.e !== cleanEmail) {
      return { valid: false, error: 'Token email mismatch.' };
    }
    if (Date.now() > tokenObj.exp) {
      return { valid: false, error: 'Verification code has expired. Please request a new code.' };
    }

    const priorFails = failedOtpTokenAttempts.get(jti) || 0;
    if (priorFails >= 5) {
      return { valid: false, error: 'Too many incorrect attempts. Please request a new code.' };
    }

    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const data = enc.encode(`${cleanEmail}:${cleanCode}:${tokenObj.exp}:${jti}`);
    const sigBuf = await crypto.subtle.sign('HMAC', key, data);
    const expectedHex = toHex(sigBuf);

    if (await timingSafeCompare(String(tokenObj.sig || ''), expectedHex)) {
      spentOtpNonces.add(jti);
      failedOtpTokenAttempts.delete(jti);
      if (spentOtpNonces.size > 10000) {
        const first = spentOtpNonces.values().next().value;
        if (first) spentOtpNonces.delete(first);
      }
      return { valid: true, jti };
    }

    failedOtpTokenAttempts.set(jti, priorFails + 1);
    return { valid: false, error: 'Incorrect verification code. Please try again.' };
  } catch {
    return { valid: false, error: 'Invalid verification token.' };
  }
}

// ==========================================
// 2. MULTI-PROVIDER EMAIL DISPATCH
// ==========================================

async function sendViaBrevoApi({ apiKey, senderEmail, senderName, to, subject, htmlBody }) {
  const cleanName = stripHeaderInjection(senderName || 'Sun Moon Suites', 80) || 'Sun Moon Suites';
  const cleanSubject = stripHeaderInjection(subject, 200);
  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'api-key': apiKey.trim(),
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      sender: { name: cleanName, email: senderEmail || 'sunmoonsuites@gmail.com' },
      to: [{ email: to.toLowerCase().trim() }],
      subject: cleanSubject,
      htmlContent: htmlBody,
    }),
  });

  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.message || `Brevo API returned HTTP ${resp.status}`);
  }
  const data = await resp.json().catch(() => ({}));
  return { success: true, provider: 'brevo', messageId: data.messageId || 'brevo-sent' };
}

async function sendViaResendApi({ apiKey, senderEmail, senderName, to, subject, htmlBody }) {
  const cleanSender = (senderEmail || '').includes('@') ? senderEmail : 'onboarding@resend.dev';
  const cleanName = stripHeaderInjection(senderName || 'Sun Moon Suites', 80) || 'Sun Moon Suites';
  const cleanSubject = stripHeaderInjection(subject, 200);
  const fromField = `${cleanName} <${cleanSender}>`;
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromField,
      to: [to.toLowerCase().trim()],
      subject: cleanSubject,
      html: htmlBody,
    }),
  });

  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.message || `Resend API returned HTTP ${resp.status}`);
  }
  const data = await resp.json().catch(() => ({}));
  return { success: true, provider: 'resend', messageId: data.id || 'resend-sent' };
}

function safeBase64(str) {
  try {
    return btoa(str);
  } catch {
    return Buffer.from(str).toString('base64');
  }
}

async function sendViaPort465(params) {
  const { connectSocket, subject, htmlBody } = params;
  const cleanSender = (params.cleanSender || params.senderEmail || 'sunmoonsuites@gmail.com').trim();
  const cleanPass = String(params.cleanPass || params.appPassword || params.password || '').trim().replace(/\s+/g, '');
  const cleanName = (params.cleanName || params.senderName || 'Sun Moon Suites').trim();
  const cleanTo = (params.cleanTo || params.cleanRecipient || params.to || params.testRecipientEmail || '').trim();

  if (!cleanPass) {
    throw new Error('Google App Password is missing or empty.');
  }

  const socket = connectSocket(
    { hostname: 'smtp.gmail.com', port: 465 },
    { secureTransport: 'on' }
  );

  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = '';

  const readLine = async (timeoutMs = 12000) => {
    const startTime = Date.now();
    while (!buffer.includes('\n')) {
      if (Date.now() - startTime > timeoutMs) throw new Error('Timeout waiting for smtp.gmail.com:465');
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('SMTP read timeout')), timeoutMs)),
      ]);
      if (done) break;
      if (value) buffer += decoder.decode(value, { stream: true });
    }
    const idx = buffer.indexOf('\n');
    if (idx === -1) {
      const line = buffer;
      buffer = '';
      return line.trim();
    }
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    return line.replace(/\r$/, '');
  };

  const readResponse = async (timeoutMs = 12000) => {
    const lines = [];
    while (true) {
      const line = await readLine(timeoutMs);
      lines.push(line);
      if (/^\d{3}(\s|$)/.test(line)) break;
    }
    const lastLine = lines[lines.length - 1] || '';
    return { code: parseInt(lastLine.slice(0, 3), 10), lines, text: lines.join('\n') };
  };

  const sendCmd = async (cmd) => {
    await writer.write(encoder.encode(cmd + '\r\n'));
    return await readResponse();
  };

  try {
    const greeting = await readResponse();
    if (greeting.code !== 220) throw new Error(`Port 465 greeting failed: ${greeting.text}`);

    const ehlo = await sendCmd('EHLO sunmoonsuites.com');
    if (ehlo.code !== 250) throw new Error(`EHLO failed: ${ehlo.text}`);

    const authResp = await sendCmd('AUTH LOGIN');
    if (authResp.code !== 334) throw new Error(`AUTH LOGIN failed: ${authResp.text}`);

    const userResp = await sendCmd(safeBase64(cleanSender));
    if (userResp.code !== 334) throw new Error(`Username rejected: ${userResp.text}`);

    const passResp = await sendCmd(safeBase64(cleanPass));
    if (passResp.code !== 235) {
      if (passResp.text.includes('535') || passResp.text.includes('Username and Password not accepted')) {
        throw new Error('Google App Password authentication failed (535). Please verify that 2-Step Verification is ON and the 16-character App Password is correct.');
      }
      throw new Error(`Password rejected: ${passResp.text}`);
    }

    const mailFrom = await sendCmd(`MAIL FROM:<${cleanSender}>`);
    if (mailFrom.code !== 250) throw new Error(`MAIL FROM failed: ${mailFrom.text}`);

    const rcptTo = await sendCmd(`RCPT TO:<${cleanTo}>`);
    if (rcptTo.code !== 250) throw new Error(`RCPT TO failed: ${rcptTo.text}`);

    const dataResp = await sendCmd('DATA');
    if (dataResp.code !== 354) throw new Error(`DATA failed: ${dataResp.text}`);

    const domain = cleanSender.includes('@') ? cleanSender.split('@')[1] : 'sunmoonsuites.com';
    const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@${domain}>`;
    const dateStr = new Date().toUTCString();
    const safeFromName = stripHeaderInjection(cleanName, 80).replace(/"/g, '');
    const safeSubject = stripHeaderInjection(subject, 200);

    const headers = [
      `From: "${safeFromName}" <${cleanSender}>`,
      `To: <${cleanTo}>`,
      `Subject: ${safeSubject}`,
      `Date: ${dateStr}`,
      `Message-ID: ${messageId}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/html; charset=UTF-8`,
      `Content-Transfer-Encoding: 7bit`,
      `X-Mailer: SunMoonSuites-CloudflareEdge/1.0`,
    ].join('\r\n');

    await writer.write(encoder.encode(`${headers}\r\n\r\n${htmlBody}\r\n.\r\n`));
    const sendResp = await readResponse();
    if (sendResp.code !== 250) throw new Error(`Delivery rejected: ${sendResp.text}`);

    try { await writer.write(encoder.encode('QUIT\r\n')); } catch {}
    try { reader.releaseLock(); } catch {}
    try { writer.releaseLock(); } catch {}
    try { await socket.close(); } catch {}

    return { success: true, provider: 'gmail_smtp', messageId };
  } catch (err) {
    try { reader.releaseLock(); } catch {}
    try { writer.releaseLock(); } catch {}
    try { await socket.close(); } catch {}
    throw err;
  }
}

async function sendViaPort587(params) {
  const { connectSocket, subject, htmlBody } = params;
  const cleanSender = (params.cleanSender || params.senderEmail || 'sunmoonsuites@gmail.com').trim();
  const cleanPass = String(params.cleanPass || params.appPassword || params.password || '').trim().replace(/\s+/g, '');
  const cleanName = (params.cleanName || params.senderName || 'Sun Moon Suites').trim();
  const cleanTo = (params.cleanTo || params.cleanRecipient || params.to || params.testRecipientEmail || '').trim();

  if (!cleanPass) {
    throw new Error('Google App Password is missing or empty.');
  }

  const socket = connectSocket(
    { hostname: 'smtp.gmail.com', port: 587 },
    { secureTransport: 'starttls' }
  );

  let currentSocket = socket;
  let reader = currentSocket.readable.getReader();
  let writer = currentSocket.writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = '';

  const readLine = async (timeoutMs = 12000) => {
    const startTime = Date.now();
    while (!buffer.includes('\n')) {
      if (Date.now() - startTime > timeoutMs) throw new Error('Timeout waiting for smtp.gmail.com:587');
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('SMTP read timeout')), timeoutMs)),
      ]);
      if (done) break;
      if (value) buffer += decoder.decode(value, { stream: true });
    }
    const idx = buffer.indexOf('\n');
    if (idx === -1) {
      const line = buffer;
      buffer = '';
      return line.trim();
    }
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    return line.replace(/\r$/, '');
  };

  const readResponse = async (timeoutMs = 12000) => {
    const lines = [];
    while (true) {
      const line = await readLine(timeoutMs);
      lines.push(line);
      if (/^\d{3}(\s|$)/.test(line)) break;
    }
    const lastLine = lines[lines.length - 1] || '';
    return { code: parseInt(lastLine.slice(0, 3), 10), lines, text: lines.join('\n') };
  };

  const sendCmd = async (cmd) => {
    await writer.write(encoder.encode(cmd + '\r\n'));
    return await readResponse();
  };

  try {
    const greeting = await readResponse();
    if (greeting.code !== 220) throw new Error(`Port 587 greeting failed: ${greeting.text}`);

    await sendCmd('EHLO sunmoonsuites.com');
    const startTlsResp = await sendCmd('STARTTLS');
    if (startTlsResp.code !== 220) throw new Error(`STARTTLS command failed: ${startTlsResp.text}`);

    reader.releaseLock();
    writer.releaseLock();
    buffer = '';

    const secureSocket = currentSocket.startTls({ expectedServerHostname: 'smtp.gmail.com' });
    currentSocket = secureSocket;
    reader = currentSocket.readable.getReader();
    writer = currentSocket.writable.getWriter();

    const ehloSec = await sendCmd('EHLO sunmoonsuites.com');
    if (ehloSec.code !== 250) throw new Error(`Post-TLS EHLO failed: ${ehloSec.text}`);

    const authResp = await sendCmd('AUTH LOGIN');
    if (authResp.code !== 334) throw new Error(`AUTH LOGIN failed: ${authResp.text}`);

    const userResp = await sendCmd(safeBase64(cleanSender));
    if (userResp.code !== 334) throw new Error(`Username rejected: ${userResp.text}`);

    const passResp = await sendCmd(safeBase64(cleanPass));
    if (passResp.code !== 235) {
      if (passResp.text.includes('535') || passResp.text.includes('Username and Password not accepted')) {
        throw new Error('Google App Password authentication failed (535). Please verify that 2-Step Verification is ON and the 16-character App Password is correct.');
      }
      throw new Error(`Password rejected: ${passResp.text}`);
    }

    const mailFrom = await sendCmd(`MAIL FROM:<${cleanSender}>`);
    if (mailFrom.code !== 250) throw new Error(`MAIL FROM failed: ${mailFrom.text}`);

    const rcptTo = await sendCmd(`RCPT TO:<${cleanTo}>`);
    if (rcptTo.code !== 250) throw new Error(`RCPT TO failed: ${rcptTo.text}`);

    const dataResp = await sendCmd('DATA');
    if (dataResp.code !== 354) throw new Error(`DATA failed: ${dataResp.text}`);

    const domain = cleanSender.includes('@') ? cleanSender.split('@')[1] : 'sunmoonsuites.com';
    const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@${domain}>`;
    const dateStr = new Date().toUTCString();
    const safeFromName = stripHeaderInjection(cleanName, 80).replace(/"/g, '');
    const safeSubject = stripHeaderInjection(subject, 200);

    const headers = [
      `From: "${safeFromName}" <${cleanSender}>`,
      `To: <${cleanTo}>`,
      `Subject: ${safeSubject}`,
      `Date: ${dateStr}`,
      `Message-ID: ${messageId}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/html; charset=UTF-8`,
      `Content-Transfer-Encoding: 7bit`,
      `X-Mailer: SunMoonSuites-CloudflareEdge/1.0`,
    ].join('\r\n');

    await writer.write(encoder.encode(`${headers}\r\n\r\n${htmlBody}\r\n.\r\n`));
    const sendResp = await readResponse();
    if (sendResp.code !== 250) throw new Error(`Delivery rejected: ${sendResp.text}`);

    try { await writer.write(encoder.encode('QUIT\r\n')); } catch {}
    try { reader.releaseLock(); } catch {}
    try { writer.releaseLock(); } catch {}
    try { await currentSocket.close(); } catch {}

    return { success: true, provider: 'gmail_smtp', messageId };
  } catch (err) {
    try { reader.releaseLock(); } catch {}
    try { writer.releaseLock(); } catch {}
    try { await currentSocket.close(); } catch {}
    throw err;
  }
}

async function sendGmailSmtpSocket(params) {
  let connectSocket;
  try {
    const mod = await import('cloudflare:sockets');
    connectSocket = mod.connect;
  } catch (e) {
    throw new Error('Cloudflare Sockets API not available in this runtime');
  }

  if (typeof connectSocket !== 'function') {
    throw new Error('Cloudflare connect() is not a function');
  }

  const cleanSender = (params.cleanSender || params.senderEmail || 'sunmoonsuites@gmail.com').trim();
  const cleanPass = String(params.cleanPass || params.appPassword || params.password || '').trim().replace(/\s+/g, '');
  const cleanName = (params.cleanName || params.senderName || 'Sun Moon Suites').trim();
  const cleanTo = (params.cleanTo || params.cleanRecipient || params.to || params.testRecipientEmail || '').trim();

  const normalized = {
    connectSocket,
    cleanSender,
    cleanPass,
    cleanName,
    cleanTo,
    subject: params.subject,
    htmlBody: params.htmlBody,
  };

  try {
    return await sendViaPort465(normalized);
  } catch (port465Err) {
    console.warn('Port 465 attempt failed, trying Port 587 STARTTLS:', port465Err?.message || port465Err);
    if (port465Err?.message && port465Err.message.includes('535')) {
      throw port465Err;
    }
    return await sendViaPort587(normalized);
  }
}

async function dispatchEmailViaBestProvider({ env, emailConfig, to, subject, htmlBody }) {
  const brevoKey = (emailConfig?.brevo_api_key || env?.BREVO_API_KEY || '').trim();
  const resendKey = (emailConfig?.resend_api_key || env?.RESEND_API_KEY || '').trim();
  const rawPassword = (emailConfig?.gmail_app_password || env?.GMAIL_APP_PASSWORD || '').trim();
  const cleanPassword = rawPassword.replace(/\s+/g, '');
  const senderEmail = (emailConfig?.sender_email || env?.GMAIL_USER || 'sunmoonsuites@gmail.com').trim();
  const senderName = (emailConfig?.sender_name || 'Sun Moon Suites').trim();

  // 1. Try Brevo REST API (100% reliable on Cloudflare Workers, no socket handshake required)
  if (brevoKey) {
    try {
      return await sendViaBrevoApi({
        apiKey: brevoKey,
        senderEmail,
        senderName,
        to,
        subject,
        htmlBody,
      });
    } catch (err) {
      console.warn('[Brevo] Dispatch error:', err?.message || err);
      // Fall through to next provider
    }
  }

  // 2. Try Resend REST API
  if (resendKey) {
    try {
      return await sendViaResendApi({
        apiKey: resendKey,
        senderEmail,
        senderName,
        to,
        subject,
        htmlBody,
      });
    } catch (err) {
      console.warn('[Resend] Dispatch error:', err?.message || err);
      // Fall through to next provider
    }
  }

  // 3. Try Gmail SMTP Sockets
  if (cleanPassword) {
    return await sendGmailSmtpSocket({
      senderEmail,
      appPassword: cleanPassword,
      cleanSender: senderEmail,
      cleanPass: cleanPassword,
      senderName,
      cleanName: senderName,
      to,
      cleanTo: to,
      subject,
      htmlBody,
    });
  }

  throw new Error('No active email delivery credentials configured (Gmail App Password, Brevo, or Resend).');
}

function buildOtpHtml(senderName, otpCode, guestName) {
  const safeName = escapeHtml(guestName ? String(guestName).trim().slice(0, 80) : 'Guest');
  const hotelName = escapeHtml(stripHeaderInjection(senderName || 'Sun Moon Suites', 80));
  const year = new Date().getFullYear();

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(otpCode)} - ${hotelName} Verification</title>
</head>
<body style="margin: 0; padding: 0; background-color: #fafaf9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #fafaf9; padding: 24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 560px; background: #ffffff; border: 1px solid #e7e5e4; border-radius: 14px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
          <tr>
            <td style="background: #78350f; padding: 26px 20px; text-align: center;">
              <h1 style="margin: 0; font-size: 22px; font-family: Georgia, serif; font-weight: 700; letter-spacing: 0.5px; color: #ffffff;">${hotelName}</h1>
              <p style="margin: 6px 0 0 0; font-size: 13px; color: #fef3c7; font-weight: 500;">Sector 117, Noida &bull; Official Direct Booking</p>
            </td>
          </tr>
          <tr>
            <td style="padding: 28px 24px; color: #292524;">
              <p style="font-size: 15px; margin: 0 0 16px 0; color: #1c1917;">Dear <strong>${safeName}</strong>,</p>
              <p style="font-size: 14px; line-height: 1.6; margin: 0 0 20px 0; color: #44403c;">
                Thank you for choosing <strong>${hotelName}</strong> for your stay. To ensure the security of your reservation, please verify your email address using the one-time verification code below:
              </p>
              <div style="background: #fef3c7; border: 2px dashed #d97706; border-radius: 10px; padding: 20px; text-align: center; margin: 24px 0;">
                <span style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.5px; color: #92400e; display: block; margin-bottom: 6px;">Your 6-Digit Verification Code</span>
                <span style="font-size: 38px; font-weight: 900; letter-spacing: 8px; color: #78350f; font-family: monospace; display: inline-block;">${escapeHtml(otpCode)}</span>
                <span style="font-size: 12px; color: #b45309; display: block; margin-top: 8px; font-weight: 500;">Valid for 10 minutes &bull; Do not share with anyone</span>
              </div>
              <p style="font-size: 13px; color: #78716c; line-height: 1.5; margin: 0 0 16px 0;">
                Enter this code on the hotel booking screen to confirm your reservation. If you did not make this request, please disregard this email.
              </p>
              <div style="background: #fafaf9; border-radius: 8px; padding: 12px 16px; font-size: 12px; color: #57534e; margin-top: 20px; border: 1px solid #f5f5f4;">
                <strong>Property Front Desk:</strong> GT-20, Sector 117, Noida, UP &bull; Call: +91 8586868442
              </div>
            </td>
          </tr>
          <tr>
            <td style="background: #f5f5f4; padding: 14px 24px; text-align: center; font-size: 11px; color: #a8a29e; border-top: 1px solid #e7e5e4;">
              &copy; ${year} ${hotelName}. Direct Official Booking Engine.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ==========================================
// 3. RAZORPAY PAYMENT HMAC-SHA256
// ==========================================

async function verifyRazorpayHmac(orderId, paymentId, expectedSignature, secret) {
  try {
    const encoder = new TextEncoder();
    const keyData = encoder.encode(secret);
    const message = encoder.encode(`${orderId}|${paymentId}`);

    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyData,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const signatureBuffer = await crypto.subtle.sign('HMAC', cryptoKey, message);
    const hashArray = Array.from(new Uint8Array(signatureBuffer));
    const generatedHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');

    return generatedHex.toLowerCase() === expectedSignature.toLowerCase();
  } catch (e) {
    return false;
  }
}

// ==========================================
// 4. YANOLJA HELPERS
// ==========================================

function extractPropertySlugFromUrl(bookingUrl) {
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

function hexToUint8Array(hex) {
  const clean = String(hex || '').trim();
  const len = Math.floor(clean.length / 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function decodeYanoljaXk(rawXk) {
  const token = String(rawXk || '').trim();
  if (!token) return '';
  if (token.startsWith('xk1:')) {
    try {
      const payload = token.slice('xk1:'.length);
      const parts = payload.split(':');
      if (parts.length !== 2) return '';
      const [ivHex, cipherHex] = parts;
      const keyStr = 'h@4sGD$5#d%g'.padEnd(16, '\0').slice(0, 16);
      const keyBytes = new TextEncoder().encode(keyStr);
      const ivBytes = hexToUint8Array(ivHex);
      const cipherBytes = hexToUint8Array(cipherHex);
      const cryptoKey = await crypto.subtle.importKey(
        'raw',
        keyBytes,
        { name: 'AES-CBC' },
        false,
        ['decrypt']
      );
      const decryptedBuf = await crypto.subtle.decrypt(
        { name: 'AES-CBC', iv: ivBytes },
        cryptoKey,
        cipherBytes
      );
      return new TextDecoder().decode(decryptedBuf);
    } catch {
      return '';
    }
  }
  return token.split('').reverse().join('');
}

function extractYanoljaPerNightRate(r) {
  const nightValues =
    r?.pricePerNight && typeof r.pricePerNight === 'object'
      ? Object.values(r.pricePerNight)
      : [];
  if (nightValues.length > 0) {
    const sum = nightValues.reduce((acc, n) => {
      const val = Number(n?.discountedPrice ?? n?.regularPrice ?? 0);
      return acc + (Number.isFinite(val) ? val : 0);
    }, 0);
    if (sum > 0) return Math.round(sum / nightValues.length);
  }
  return Number(r?.price?.discountedStayPrice ?? r?.price?.stayPrice ?? 0);
}

function extractYanoljaRegularPerNightRate(r) {
  const nightValues =
    r?.pricePerNight && typeof r.pricePerNight === 'object'
      ? Object.values(r.pricePerNight)
      : [];
  if (nightValues.length > 0) {
    const sum = nightValues.reduce((acc, n) => {
      const val = Number(n?.regularPrice ?? n?.discountedPrice ?? 0);
      return acc + (Number.isFinite(val) ? val : 0);
    }, 0);
    if (sum > 0) return Math.round(sum / nightValues.length);
  }
  return Number(r?.price?.stayPrice ?? r?.price?.discountedStayPrice ?? 0);
}

function extractYanoljaOfferTitle(r) {
  const roomName = String(r?.roomName || '').trim();
  const desc = String(r?.description || '').trim();
  const specialDiscount = String(r?.specialDiscount || '').trim();
  const dashIdx = roomName.lastIndexOf(' - ');
  if (dashIdx > 0 && (specialDiscount || (desc && roomName.endsWith(desc)))) {
    return roomName.slice(0, dashIdx).trim();
  }
  return '';
}

async function getYanoljaLinkSession(bookingUrl, forceRefresh = false) {
  const slug = extractPropertySlugFromUrl(bookingUrl);
  const cached = sessionCache.get(slug);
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

  const json = await resp.json();
  if (json?.status !== 'success' || !json?.data) {
    throw new Error(
      json?.errorMessage || json?.message || 'Could not resolve Yanolja property details from link.'
    );
  }

  const hotelCode = String(json.data.hotelCode || '63594');
  const rawXk = String(json.data._xk || '');
  const bearerToken = await decodeYanoljaXk(rawXk);
  const hotelName = String(json.data.hotelName || 'Sun Moon Suites');

  const sessionData = {
    hotelCode,
    hotelName,
    bearerToken,
    rawDetails: json.data,
    expiresAt: Date.now() + 20 * 60 * 1000,
  };
  sessionCache.set(slug, sessionData);
  return { slug, ...sessionData };
}

function getCorsHeaders(request, requestUrl, env) {
  const origin = request?.headers?.get('Origin');
  const headers = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Supabase-Target-Base, apikey, prefer, accept, accept-profile, content-profile, x-client-info',
  };
  if (!origin) return headers;

  const allowedList = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (origin === requestUrl.origin || allowedList.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function getWorkerState() {
  if (!sessionCache.has('__worker_staff_users')) {
    sessionCache.set('__worker_staff_users', [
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
    ]);
  }
  if (!sessionCache.has('__worker_secrets')) {
    sessionCache.set('__worker_secrets', {
      razorpayKeyId: '',
      razorpayKeySecret: '',
      yanoljaApiKey: '',
      gmailUser: '',
      gmailAppPassword: '',
      brevoApiKey: '',
      resendApiKey: '',
      senderName: 'Sun Moon Suites',
      crmWorkerUrl: '',
      crmWorkerSecret: '',
    });
  }
  return {
    users: sessionCache.get('__worker_staff_users'),
    secrets: sessionCache.get('__worker_secrets'),
    trackerPinHash: sessionCache.get('__worker_tracker_pin_hash') || '',
  };
}

function getWorkerVaultSeed(env) {
  return String(
    env?.VAULT_ENCRYPTION_KEY ||
      env?.ADMIN_AUTH_SECRET ||
      env?.ADMIN_PASSCODE ||
      env?.SUPABASE_SERVICE_ROLE_KEY ||
      env?.SUPABASE_SECRET_KEY ||
      ''
  ).trim();
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(input)));
  return toHex(digest);
}

async function getWorkerVaultAesKey(seed) {
  const keyBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`sms-vault-aes-v1:${seed}`));
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptWorkerVaultPayload(data, seed) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await getWorkerVaultAesKey(seed);
  const plain = new TextEncoder().encode(JSON.stringify(data));
  const encryptedAndTag = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, plain)
  );
  const cipherBytes = encryptedAndTag.slice(0, encryptedAndTag.length - 16);
  const tagBytes = encryptedAndTag.slice(encryptedAndTag.length - 16);
  return `v1:${toHex(iv)}:${toHex(cipherBytes)}:${toHex(tagBytes)}`;
}

async function decryptWorkerVaultPayload(token, seed) {
  try {
    if (!token || typeof token !== 'string' || !token.startsWith('v1:')) return null;
    const parts = token.split(':');
    if (parts.length !== 4) return null;
    const [, ivHex, cipherHex, tagHex] = parts;
    const iv = hexToUint8Array(ivHex);
    const cipherBytes = hexToUint8Array(cipherHex);
    const tagBytes = hexToUint8Array(tagHex);
    const combined = new Uint8Array(cipherBytes.length + tagBytes.length);
    combined.set(cipherBytes, 0);
    combined.set(tagBytes, cipherBytes.length);
    const key = await getWorkerVaultAesKey(seed);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, combined);
    const parsed = JSON.parse(new TextDecoder().decode(decrypted));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function applyWorkerDecryptedSecrets(parsed) {
  if (!parsed) return;
  const { secrets } = getWorkerState();
  if (typeof parsed.razorpayKeyId === 'string' && parsed.razorpayKeyId.trim()) secrets.razorpayKeyId = parsed.razorpayKeyId.trim();
  if (typeof parsed.razorpayKeySecret === 'string' && parsed.razorpayKeySecret.trim()) secrets.razorpayKeySecret = parsed.razorpayKeySecret.trim();
  if (typeof parsed.yanoljaApiKey === 'string' && parsed.yanoljaApiKey.trim()) secrets.yanoljaApiKey = parsed.yanoljaApiKey.trim();
  if (typeof parsed.gmailUser === 'string' && parsed.gmailUser.trim()) secrets.gmailUser = parsed.gmailUser.trim();
  if (typeof parsed.gmailAppPassword === 'string' && parsed.gmailAppPassword.trim()) secrets.gmailAppPassword = parsed.gmailAppPassword.trim().replace(/\s+/g, '');
  if (typeof parsed.brevoApiKey === 'string' && parsed.brevoApiKey.trim()) secrets.brevoApiKey = parsed.brevoApiKey.trim();
  if (typeof parsed.resendApiKey === 'string' && parsed.resendApiKey.trim()) secrets.resendApiKey = parsed.resendApiKey.trim();
  if (typeof parsed.senderName === 'string' && parsed.senderName.trim()) secrets.senderName = parsed.senderName.trim();
  if (typeof parsed.crmWorkerUrl === 'string') secrets.crmWorkerUrl = parsed.crmWorkerUrl.trim();
  if (typeof parsed.crmWorkerSecret === 'string' && parsed.crmWorkerSecret.trim()) secrets.crmWorkerSecret = parsed.crmWorkerSecret.trim();
}

async function persistWorkerIntegrationSecrets(env) {
  const seed = getWorkerVaultSeed(env);
  if (!seed) return { persistedToDatabase: false };
  const { secrets } = getWorkerState();
  const { url: sbUrl, anonKey, serviceKey } = getWorkerSupabaseConfig(env);
  if (!sbUrl || (!serviceKey && !anonKey)) return { persistedToDatabase: false };

  let persistedToDatabase = false;
  try {
    const encryptedPayload = await encryptWorkerVaultPayload(secrets, seed);
    const accessHash = await sha256Hex(`sms-vault-access-v1:${seed}`);
    if (serviceKey) {
      const resp = await fetch(`${sbUrl}/rest/v1/private_integration_secrets?on_conflict=id`, {
        method: 'POST',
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
    // Ignore transient persistence errors
  }
  if (persistedToDatabase) {
    sessionCache.set('__worker_vault_db_ready', true);
    sessionCache.set('__worker_vault_sync_at', Date.now());
  }
  return { persistedToDatabase };
}

async function ensureWorkerSecretsHydrated(env, force = false) {
  const lastSync = sessionCache.get('__worker_vault_sync_at') || 0;
  if (!force && lastSync > 0 && Date.now() - lastSync < 60_000) {
    return;
  }
  const { secrets } = getWorkerState();
  const seed = getWorkerVaultSeed(env);
  const { url: sbUrl, anonKey, serviceKey } = getWorkerSupabaseConfig(env);
  let foundInVault = false;

  if (sbUrl && (serviceKey || (anonKey && seed))) {
    try {
      let ciphertext = null;
      if (serviceKey) {
        const resp = await fetch(
          `${sbUrl}/rest/v1/private_integration_secrets?id=eq.primary&select=encrypted_payload&limit=1`,
          { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
        );
        if (resp.ok) {
          sessionCache.set('__worker_vault_db_ready', true);
          const rows = await resp.json().catch(() => []);
          if (Array.isArray(rows) && rows[0]?.encrypted_payload) {
            ciphertext = String(rows[0].encrypted_payload);
          }
        }
      } else if (seed) {
        const accessHash = await sha256Hex(`sms-vault-access-v1:${seed}`);
        const resp = await fetch(`${sbUrl}/rest/v1/rpc/get_integration_secrets_vault`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
          },
          body: JSON.stringify({ p_id: 'primary', p_access_hash: accessHash }),
        });
        if (resp.ok) {
          sessionCache.set('__worker_vault_db_ready', true);
          const data = await resp.json().catch(() => null);
          if (typeof data === 'string' && data.startsWith('v1:')) {
            ciphertext = data;
          }
        }
      }

      if (ciphertext && seed) {
        const decrypted = await decryptWorkerVaultPayload(ciphertext, seed);
        if (decrypted) {
          applyWorkerDecryptedSecrets(decrypted);
          foundInVault = true;
        }
      }
    } catch {
      // ignore transient error
    }
  }

  // Seamless one-time bootstrap from legacy hotels row if vault not populated yet
  if (!foundInVault && (!secrets.razorpayKeySecret || !secrets.gmailAppPassword) && sbUrl && (serviceKey || anonKey)) {
    try {
      const authKey = serviceKey || anonKey;
      const hResp = await fetch(`${sbUrl}/rest/v1/hotels?select=id,logo_url&limit=1`, {
        headers: { apikey: authKey, Authorization: `Bearer ${authKey}` },
      });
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
            if (!secrets.razorpayKeyId && typeof bec.razorpay_key_id === 'string' && bec.razorpay_key_id.trim()) {
              secrets.razorpayKeyId = bec.razorpay_key_id.trim();
              importedLegacy = true;
            }
            if (!secrets.razorpayKeySecret && typeof bec.razorpay_key_secret === 'string' && bec.razorpay_key_secret.trim()) {
              secrets.razorpayKeySecret = bec.razorpay_key_secret.trim();
              importedLegacy = true;
            }
            if (!secrets.yanoljaApiKey && typeof bec.yanolja_api_key === 'string' && bec.yanolja_api_key.trim()) {
              secrets.yanoljaApiKey = bec.yanolja_api_key.trim();
              importedLegacy = true;
            }
            if (!secrets.gmailUser && typeof evc.sender_email === 'string' && evc.sender_email.trim()) {
              secrets.gmailUser = evc.sender_email.trim();
            }
            if (!secrets.senderName && typeof evc.sender_name === 'string' && evc.sender_name.trim()) {
              secrets.senderName = evc.sender_name.trim();
            }
            if (!secrets.gmailAppPassword && typeof evc.gmail_app_password === 'string' && evc.gmail_app_password.trim()) {
              secrets.gmailAppPassword = evc.gmail_app_password.trim().replace(/\s+/g, '');
              importedLegacy = true;
            }
            if (!secrets.brevoApiKey && typeof evc.brevo_api_key === 'string' && evc.brevo_api_key.trim()) {
              secrets.brevoApiKey = evc.brevo_api_key.trim();
              importedLegacy = true;
            }
            if (!secrets.resendApiKey && typeof evc.resend_api_key === 'string' && evc.resend_api_key.trim()) {
              secrets.resendApiKey = evc.resend_api_key.trim();
              importedLegacy = true;
            }
            if (importedLegacy && sessionCache.get('__worker_vault_db_ready')) {
              await persistWorkerIntegrationSecrets(env).catch(() => {});
            }
          } catch {
            // ignore malformed CMS JSON
          }
        }
      }
    } catch {
      // ignore
    }
  }

  sessionCache.set('__worker_vault_sync_at', Date.now());
}

function sanitizeWorkerUser(u) {
  const { passwordHash: _ignored, ...safe } = u;
  return safe;
}

function isWorkerAuthInitialized(env) {
  if (Boolean(env?.ADMIN_PASSCODE?.trim())) return true;
  const { users } = getWorkerState();
  return users.some((u) => Boolean(u.passwordHash));
}

async function persistWorkerStaffAuthToVault(env) {
  const seed = getWorkerVaultSeed(env);
  if (!seed) return;
  const state = getWorkerState();
  const { url: sbUrl, anonKey, serviceKey } = getWorkerSupabaseConfig(env);
  if (!sbUrl || (!serviceKey && !anonKey)) return;
  try {
    const encryptedPayload = await encryptWorkerVaultPayload(
      {
        users: state.users,
        trackerPinHash: state.trackerPinHash || '',
      },
      seed
    );
    const accessHash = await sha256Hex(`sms-vault-access-v1:${seed}`);
    if (serviceKey) {
      await fetch(`${sbUrl}/rest/v1/private_integration_secrets?on_conflict=id`, {
        method: 'POST',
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
    } else if (anonKey) {
      await fetch(`${sbUrl}/rest/v1/rpc/upsert_integration_secrets_vault`, {
        method: 'POST',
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
    // Non-blocking fallback
  }
}

async function ensureWorkerStaffAuthHydrated(env, force = false) {
  const lastSync = sessionCache.get('__worker_staff_sync_at') || 0;
  if (!force && lastSync > 0 && Date.now() - lastSync < 60_000) return;
  const seed = getWorkerVaultSeed(env);
  const { url: sbUrl, anonKey, serviceKey } = getWorkerSupabaseConfig(env);
  if (!seed || !sbUrl || (!serviceKey && !anonKey)) return;
  try {
    let ciphertext = null;
    if (serviceKey) {
      const resp = await fetch(
        `${sbUrl}/rest/v1/private_integration_secrets?id=eq.staff_auth&select=encrypted_payload&limit=1`,
        { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
      );
      if (resp.ok) {
        const rows = await resp.json().catch(() => []);
        if (Array.isArray(rows) && rows[0]?.encrypted_payload) {
          ciphertext = String(rows[0].encrypted_payload);
        }
      }
    } else {
      const accessHash = await sha256Hex(`sms-vault-access-v1:${seed}`);
      const resp = await fetch(`${sbUrl}/rest/v1/rpc/get_integration_secrets_vault`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
        },
        body: JSON.stringify({ p_id: 'staff_auth', p_access_hash: accessHash }),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (typeof data === 'string' && data.startsWith('v1:')) ciphertext = data;
      }
    }
    if (ciphertext) {
      const decrypted = await decryptWorkerVaultPayload(ciphertext, seed);
      if (decrypted) {
        if (Array.isArray(decrypted.users) && decrypted.users.length > 0) {
          sessionCache.set('__worker_staff_users', decrypted.users);
        }
        if (typeof decrypted.trackerPinHash === 'string' && decrypted.trackerPinHash) {
          sessionCache.set('__worker_tracker_pin_hash', decrypted.trackerPinHash);
        }
      }
    }
    sessionCache.set('__worker_staff_sync_at', Date.now());
  } catch {
    // ignore
  }
}

function resolveWorkerRazorpay(env, body) {
  const { secrets } = getWorkerState();
  const keyId = String(secrets.razorpayKeyId || env?.RAZORPAY_KEY_ID || body?.keyId || '').trim();
  const keySecret = String(secrets.razorpayKeySecret || env?.RAZORPAY_KEY_SECRET || '').trim();
  return { keyId, keySecret };
}

function jsonResponseForRequest(request, url, env, data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getCorsHeaders(request, url, env),
      ...extraHeaders,
    },
  });
}

async function requireWorkerStaffAuth(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  const token = auth.slice(7).trim();
  const payload = await verifyWorkerToken(token, env);
  if (!payload || payload.scope !== 'staff') return null;
  return payload;
}

// ==========================================
// 5. MASTER API REQUEST ROUTER
// ==========================================

export async function handleApiRequest(request, env) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const jsonResponse = (data, status = 200, extraHeaders = {}) =>
    jsonResponseForRequest(request, url, env, data, status, extraHeaders);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: getCorsHeaders(request, url, env),
    });
  }

  // 1. Health check
  if (pathname === '/api/health') {
    return jsonResponse({
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'Sun Moon Suites Cloudflare Edge API',
      version: '1.0.0',
    });
  }

  // 2. System Status
  if (pathname === '/api/system-status') {
    await ensureWorkerSecretsHydrated(env).catch(() => {});
    const { secrets } = getWorkerState();
    const { url: sbUrl, anonKey } = getWorkerSupabaseConfig(env);
    const hasSupabaseUrl = Boolean(sbUrl);
    const hasSupabaseAnonKey = Boolean(anonKey);
    const hasRazorpayKeyId = Boolean(secrets.razorpayKeyId || env?.RAZORPAY_KEY_ID);
    const hasRazorpaySecret = Boolean(secrets.razorpayKeySecret || env?.RAZORPAY_KEY_SECRET);

    return jsonResponse({
      runtime: 'Cloudflare Workers (Edge V8)',
      supabase: { hasUrl: hasSupabaseUrl, hasAnonKey: hasSupabaseAnonKey },
      paymentGateway: { provider: 'Razorpay', hasKeyId: hasRazorpayKeyId, hasSecret: hasRazorpaySecret },
      property: { name: 'Sun Moon Suites', location: 'Sector 117, Noida, Uttar Pradesh, India' },
    });
  }

  // 2a. Staff, CRM & Tracker Server-Side Authentication
  if (pathname === '/api/staff/setup-status' && request.method === 'GET') {
    await ensureWorkerStaffAuthHydrated(env).catch(() => {});
    return jsonResponse({
      initialized: isWorkerAuthInitialized(env),
      envPasscodeConfigured: Boolean(env?.ADMIN_PASSCODE?.trim()),
    });
  }

  if (pathname === '/api/staff/claim-admin' && request.method === 'POST') {
    await ensureWorkerStaffAuthHydrated(env).catch(() => {});
    if (isWorkerAuthInitialized(env)) {
      return jsonResponse({ success: false, error: 'Admin access is already initialized.' }, 403);
    }
    const body = await request.json().catch(() => ({}));
    const cleanPass = String(body?.password || '').trim();
    if (cleanPass.length < 8) {
      return jsonResponse({ success: false, error: 'Please choose an Admin password of at least 8 characters.' }, 400);
    }
    const targetEmail = String(body?.email || 'sunmoonsuites@gmail.com').toLowerCase().trim();
    if (!isValidSingleEmail(targetEmail)) {
      return jsonResponse({ success: false, error: 'Valid work email is required.' }, 400);
    }
    const state = getWorkerState();
    let user = state.users.find((u) => u.email.toLowerCase() === targetEmail);
    if (!user) {
      user = {
        id: `staff-${Date.now()}`,
        hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
        full_name: String(body?.fullName || 'Property Administrator').trim(),
        email: targetEmail,
        role: 'SUPER ADMIN',
        crm_role: 'ADMIN',
        crm_permissions: { viewLeads: true, addLeads: true, editLeads: true, deleteLeads: true, leadsSettings: true },
        is_active: true,
        created_at: new Date().toISOString(),
      };
      state.users.unshift(user);
    } else if (body?.fullName && String(body.fullName).trim()) {
      user.full_name = String(body.fullName).trim();
    }
    user.passwordHash = await hashSecretPbkdf2(cleanPass);
    user.is_active = true;
    await persistWorkerStaffAuthToVault(env).catch(() => {});
    const safeUser = sanitizeWorkerUser(user);
    const token = await signWorkerToken({ scope: 'staff', user: safeUser }, env);
    return jsonResponse({ success: true, token, user: safeUser });
  }

  if (pathname === '/api/staff/login' && request.method === 'POST') {
    try {
      const clientIp = getWorkerClientIp(request);
      if (!checkWorkerRateLimit('staff_login', clientIp, 15, 10 * 60 * 1000)) {
        return jsonResponse({ success: false, error: 'Too many sign-in attempts. Please wait a few minutes and try again.' }, 429);
      }
      await ensureWorkerStaffAuthHydrated(env).catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { email, password, supabaseAccessToken } = body || {};
      const state = getWorkerState();

      if (supabaseAccessToken && typeof supabaseAccessToken === 'string') {
        const { url: sbUrl, anonKey: sbAnon } = getWorkerSupabaseConfig(env);
        if (!sbUrl || !sbAnon) {
          return jsonResponse({ success: false, error: 'Supabase authentication exchange not configured.' }, 503);
        }
        const userResp = await fetch(`${sbUrl}/auth/v1/user`, {
          headers: { apikey: sbAnon, Authorization: `Bearer ${supabaseAccessToken}` },
        });
        if (!userResp.ok) {
          return jsonResponse({ success: false, error: 'Invalid or expired Supabase session.' }, 401);
        }
        const sbUser = await userResp.json().catch(() => null);
        const sbEmail = String(sbUser?.email || '').toLowerCase().trim();
        const matched = state.users.find((u) => u.email.toLowerCase() === sbEmail && u.is_active);
        if (!matched) {
          return jsonResponse({ success: false, error: 'Account is not authorized on active staff roster.' }, 403);
        }
        const safeUser = sanitizeWorkerUser(matched);
        const token = await signWorkerToken({ scope: 'staff', user: safeUser }, env);
        return jsonResponse({ success: true, token, user: safeUser });
      }

      const cleanEmail = String(email || '').toLowerCase().trim();
      const cleanPass = String(password || '');
      if (!cleanEmail || !cleanPass) {
        return jsonResponse({ success: false, error: 'Work email and password are required.' }, 400);
      }

      const staffUser = state.users.find((u) => u.email.toLowerCase() === cleanEmail);
      if (!staffUser) return jsonResponse({ success: false, error: 'Invalid email or password.' }, 401);
      if (!staffUser.is_active) return jsonResponse({ success: false, error: 'Account suspended.' }, 403);

      let valid = false;
      if (staffUser.passwordHash && (await verifySecretPbkdf2(cleanPass, staffUser.passwordHash))) {
        valid = true;
      } else if (
        (staffUser.role === 'SUPER ADMIN' || staffUser.role === 'ADMIN') &&
        env?.ADMIN_PASSCODE?.trim() &&
        (await timingSafeCompare(cleanPass, env.ADMIN_PASSCODE.trim()))
      ) {
        valid = true;
      } else if (env?.STAFF_PASSCODE?.trim() && (await timingSafeCompare(cleanPass, env.STAFF_PASSCODE.trim()))) {
        valid = true;
      }

      if (!valid) {
        return jsonResponse({
          success: false,
          error: isWorkerAuthInitialized(env) ? 'Invalid email or password.' : 'No admin password configured yet.',
        }, 401);
      }

      const safeUser = sanitizeWorkerUser(staffUser);
      const token = await signWorkerToken({ scope: 'staff', user: safeUser }, env);
      return jsonResponse({ success: true, token, user: safeUser });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'Sign-in error.' }, 500);
    }
  }

  if (pathname === '/api/staff/session' && request.method === 'GET') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    return jsonResponse({ authenticated: true, user: payload.user });
  }

  if (pathname === '/api/staff/logout' && request.method === 'POST') {
    const auth = request.headers.get('Authorization') || '';
    if (auth.toLowerCase().startsWith('bearer ')) {
      const payload = await verifyWorkerToken(auth.slice(7).trim(), env);
      if (payload?.jti) revokedTokenIds.add(payload.jti);
    }
    return jsonResponse({ success: true });
  }

  if (pathname === '/api/staff/users') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    await ensureWorkerStaffAuthHydrated(env).catch(() => {});
    const state = getWorkerState();

    if (request.method === 'GET') {
      return jsonResponse({ success: true, users: state.users.map(sanitizeWorkerUser) });
    }

    const actor = payload.user;
    if (!actor || !['SUPER ADMIN', 'ADMIN'].includes(actor.role)) {
      return jsonResponse({ success: false, error: 'Administrator role required.' }, 403);
    }

    if (request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const cleanEmail = String(body?.email || '').toLowerCase().trim();
      const cleanPass = String(body?.password || '').trim();
      if (!body?.full_name || !isValidSingleEmail(cleanEmail)) {
        return jsonResponse({ success: false, error: 'Full name and valid work email are required.' }, 400);
      }
      if (cleanPass.length < 6) {
        return jsonResponse({ success: false, error: 'Password must be at least 6 characters.' }, 400);
      }
      if (state.users.some((u) => u.email.toLowerCase() === cleanEmail)) {
        return jsonResponse({ success: false, error: 'User with this email already exists.' }, 409);
      }
      const created = {
        id: `staff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        hotel_id: 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
        full_name: String(body.full_name).trim(),
        email: cleanEmail,
        phone: body.phone ? String(body.phone).trim() : undefined,
        designation: body.designation ? String(body.designation).trim() : undefined,
        role: ['SUPER ADMIN', 'ADMIN', 'FRONT DESK', 'HOUSEKEEPING', 'ACCOUNTS'].includes(body.role) ? body.role : 'FRONT DESK',
        crm_role: ['ADMIN', 'MANAGER', 'AGENT'].includes(body.crm_role) ? body.crm_role : undefined,
        crm_permissions: body.crm_permissions && typeof body.crm_permissions === 'object' ? body.crm_permissions : undefined,
        is_active: body.is_active !== false,
        created_at: new Date().toISOString(),
        passwordHash: await hashSecretPbkdf2(cleanPass),
      };
      state.users.push(created);
      await persistWorkerStaffAuthToVault(env).catch(() => {});
      return jsonResponse({ success: true, user: sanitizeWorkerUser(created) }, 201);
    }
  }

  if (pathname.startsWith('/api/staff/users/') && (request.method === 'PATCH' || request.method === 'DELETE')) {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    if (!['SUPER ADMIN', 'ADMIN'].includes(payload.user?.role)) {
      return jsonResponse({ success: false, error: 'Administrator role required.' }, 403);
    }
    await ensureWorkerStaffAuthHydrated(env).catch(() => {});
    const targetId = pathname.slice('/api/staff/users/'.length);
    const state = getWorkerState();
    const target = state.users.find((u) => u.id === targetId);
    if (!target) return jsonResponse({ success: false, error: 'Staff member not found.' }, 404);

    if (request.method === 'DELETE') {
      if (target.email.toLowerCase() === 'sunmoonsuites@gmail.com') {
        return jsonResponse({ success: false, error: 'Cannot delete primary Super Admin.' }, 403);
      }
      sessionCache.set('__worker_staff_users', state.users.filter((u) => u.id !== targetId));
      await persistWorkerStaffAuthToVault(env).catch(() => {});
      return jsonResponse({ success: true });
    }

    const body = await request.json().catch(() => ({}));
    if (body?.full_name) target.full_name = String(body.full_name).trim();
    if (body?.phone !== undefined) target.phone = String(body.phone).trim() || undefined;
    if (body?.designation !== undefined) target.designation = String(body.designation).trim() || undefined;
    if (body?.role && ['SUPER ADMIN', 'ADMIN', 'FRONT DESK', 'HOUSEKEEPING', 'ACCOUNTS'].includes(body.role)) {
      target.role = body.role;
    }
    if (body?.crm_role && ['ADMIN', 'MANAGER', 'AGENT'].includes(body.crm_role)) {
      target.crm_role = body.crm_role;
    }
    if (body?.crm_permissions && typeof body.crm_permissions === 'object') {
      target.crm_permissions = body.crm_permissions;
    }
    if (typeof body?.is_active === 'boolean' && target.email.toLowerCase() !== 'sunmoonsuites@gmail.com') {
      target.is_active = body.is_active;
    }
    if (body?.password && String(body.password).trim()) {
      const cleanPass = String(body.password).trim();
      if (cleanPass.length < 6) {
        return jsonResponse({ success: false, error: 'Password must be at least 6 characters.' }, 400);
      }
      target.passwordHash = await hashSecretPbkdf2(cleanPass);
    }
    await persistWorkerStaffAuthToVault(env).catch(() => {});
    return jsonResponse({ success: true, user: sanitizeWorkerUser(target) });
  }

  // Footfall Tracker PIN Routes
  if (pathname === '/api/tracker/status' && request.method === 'GET') {
    await ensureWorkerStaffAuthHydrated(env).catch(() => {});
    const state = getWorkerState();
    return jsonResponse({ configured: Boolean(env?.TRACKER_PIN?.trim() || state.trackerPinHash) });
  }

  if (pathname === '/api/tracker/claim-pin' && request.method === 'POST') {
    await ensureWorkerStaffAuthHydrated(env).catch(() => {});
    const state = getWorkerState();
    if (Boolean(env?.TRACKER_PIN?.trim() || state.trackerPinHash)) {
      return jsonResponse({ success: false, error: 'Tracker PIN is already configured.' }, 403);
    }
    const body = await request.json().catch(() => ({}));
    const pin = String(body?.pin || '').trim();
    if (pin.length < 4) return jsonResponse({ success: false, error: 'PIN must be at least 4 characters.' }, 400);
    sessionCache.set('__worker_tracker_pin_hash', await hashSecretPbkdf2(pin));
    await persistWorkerStaffAuthToVault(env).catch(() => {});
    const token = await signWorkerToken({ scope: 'tracker' }, env);
    return jsonResponse({ success: true, token });
  }

  if (pathname === '/api/tracker/verify' && request.method === 'POST') {
    const clientIp = getWorkerClientIp(request);
    if (!checkWorkerRateLimit('tracker_verify', clientIp, 15, 10 * 60 * 1000)) {
      return jsonResponse({ success: false, error: 'Too many PIN attempts. Please wait a few minutes and try again.' }, 429);
    }
    await ensureWorkerStaffAuthHydrated(env).catch(() => {});
    const body = await request.json().catch(() => ({}));
    const pin = String(body?.pin || '').trim();
    if (!pin) return jsonResponse({ success: false, error: 'Access PIN is required.' }, 400);
    const state = getWorkerState();
    const validEnv = Boolean(env?.TRACKER_PIN?.trim() && (await timingSafeCompare(pin, env.TRACKER_PIN.trim())));
    const validHash = Boolean(state.trackerPinHash && (await verifySecretPbkdf2(pin, state.trackerPinHash)));
    if (!validEnv && !validHash) {
      return jsonResponse({ success: false, error: 'Incorrect PIN. Please try again.' }, 401);
    }
    const token = await signWorkerToken({ scope: 'tracker' }, env);
    return jsonResponse({ success: true, token });
  }

  // Integration Secrets Endpoints (Backed by encrypted Supabase Vault)
  if (pathname === '/api/payments/public-config' && request.method === 'GET') {
    await ensureWorkerSecretsHydrated(env).catch(() => {});
    const { keyId, keySecret } = resolveWorkerRazorpay(env, null);
    return jsonResponse({
      razorpayEnabled: Boolean(keyId && keySecret),
      razorpayKeyId: keyId,
    });
  }

  if (pathname === '/api/admin/integration-secrets') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    await ensureWorkerSecretsHydrated(env).catch(() => {});
    const { secrets } = getWorkerState();

    if (request.method === 'GET') {
      return jsonResponse({
        success: true,
        dbVaultReady: Boolean(sessionCache.get('__worker_vault_db_ready')),
        hasRazorpayKeyId: Boolean(secrets.razorpayKeyId || env?.RAZORPAY_KEY_ID),
        razorpayKeyId: secrets.razorpayKeyId || env?.RAZORPAY_KEY_ID || '',
        hasRazorpaySecret: Boolean(secrets.razorpayKeySecret || env?.RAZORPAY_KEY_SECRET),
        hasYanoljaApiKey: Boolean(secrets.yanoljaApiKey || env?.YANOLJA_API_KEY),
        senderEmail: secrets.gmailUser || env?.GMAIL_USER || 'sunmoonsuites@gmail.com',
        senderName: secrets.senderName || 'Sun Moon Suites',
        hasGmailAppPassword: Boolean(secrets.gmailAppPassword || env?.GMAIL_APP_PASSWORD),
        hasBrevoApiKey: Boolean(secrets.brevoApiKey || env?.BREVO_API_KEY),
        hasResendApiKey: Boolean(secrets.resendApiKey || env?.RESEND_API_KEY),
        crmWorkerUrl: secrets.crmWorkerUrl || env?.CRM_WORKER_URL || '',
        hasCrmWorkerSecret: Boolean(secrets.crmWorkerSecret || env?.CRM_WORKER_SECRET),
      });
    }

    if (request.method === 'POST') {
      if (!['SUPER ADMIN', 'ADMIN'].includes(payload.user?.role)) {
        return jsonResponse({ success: false, error: 'Administrator role required.' }, 403);
      }
      const body = await request.json().catch(() => ({}));
      if (typeof body.razorpayKeyId === 'string' && body.razorpayKeyId.trim()) secrets.razorpayKeyId = body.razorpayKeyId.trim();
      if (typeof body.razorpayKeySecret === 'string' && body.razorpayKeySecret.trim()) secrets.razorpayKeySecret = body.razorpayKeySecret.trim();
      if (typeof body.yanoljaApiKey === 'string' && body.yanoljaApiKey.trim()) secrets.yanoljaApiKey = body.yanoljaApiKey.trim();
      if (typeof body.senderEmail === 'string' && body.senderEmail.trim()) secrets.gmailUser = body.senderEmail.trim();
      if (typeof body.senderName === 'string' && body.senderName.trim()) secrets.senderName = body.senderName.trim();
      if (typeof body.gmailAppPassword === 'string' && body.gmailAppPassword.trim()) secrets.gmailAppPassword = body.gmailAppPassword.trim().replace(/\s+/g, '');
      if (typeof body.brevoApiKey === 'string' && body.brevoApiKey.trim()) secrets.brevoApiKey = body.brevoApiKey.trim();
      if (typeof body.resendApiKey === 'string' && body.resendApiKey.trim()) secrets.resendApiKey = body.resendApiKey.trim();
      if (typeof body.crmWorkerUrl === 'string') secrets.crmWorkerUrl = body.crmWorkerUrl.trim();
      if (typeof body.crmWorkerSecret === 'string' && body.crmWorkerSecret.trim()) secrets.crmWorkerSecret = body.crmWorkerSecret.trim();
      const persistStatus = await persistWorkerIntegrationSecrets(env);
      return jsonResponse({ success: true, persistedToDatabase: persistStatus.persistedToDatabase });
    }
  }

  if (pathname === '/api/admin/hotel-config' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    if (!['SUPER ADMIN', 'ADMIN'].includes(payload.user?.role)) {
      return jsonResponse({ success: false, error: 'Administrator role required.' }, 403);
    }
    const body = await request.json().catch(() => ({}));
    const { hotelId, hotelUpdates, settingsPayload } = body || {};
    if (!hotelId || !hotelUpdates || typeof hotelUpdates !== 'object') {
      return jsonResponse({ success: false, error: 'Invalid hotel configuration payload.' }, 400);
    }
    const { url: sbUrl, serviceKey } = getWorkerSupabaseConfig(env);
    if (!sbUrl || !serviceKey) {
      return jsonResponse({ success: false, error: 'Server database service key not configured.' }, 503);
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
        return jsonResponse({ success: false, error: 'Failed to update hotel config.' }, hResp.status);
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
      return jsonResponse({ success: true });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'Failed to update hotel config.' }, 500);
    }
  }

  if (pathname === '/api/admin/offers' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    if (!['SUPER ADMIN', 'ADMIN'].includes(payload.user?.role)) {
      return jsonResponse({ success: false, error: 'Administrator role required.' }, 403);
    }
    const body = await request.json().catch(() => ({}));
    const { action, id, hotelId, promoCode, payload: offerPayload } = body || {};
    if (!['create', 'update', 'delete'].includes(String(action || ''))) {
      return jsonResponse({ success: false, error: 'Invalid offer action.' }, 400);
    }
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(String(hotelId || ''))) {
      return jsonResponse({ success: false, error: 'Invalid hotel ID.' }, 400);
    }
    const { url: sbUrl, serviceKey } = getWorkerSupabaseConfig(env);
    if (!sbUrl || !serviceKey) {
      return jsonResponse({ success: false, error: 'Server database service key not configured.' }, 503);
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
          title: String(offerPayload?.title || '').trim(),
          description: offerPayload?.description ? String(offerPayload.description).trim() : '',
          promo_code: String(offerPayload?.promo_code || promoCode || '').trim().toUpperCase(),
          discount_type: offerPayload?.discount_type === 'flat' ? 'flat' : 'percentage',
          discount_value: Number(offerPayload?.discount_value || 0),
          min_booking_amount: Number(offerPayload?.min_booking_amount || 0),
          start_date: String(offerPayload?.start_date || '2025-01-01'),
          end_date: String(offerPayload?.end_date || '2028-12-31'),
          is_active: offerPayload?.is_active !== false,
        };
        const resp = await fetch(`${sbUrl}/rest/v1/offers?on_conflict=hotel_id,promo_code`, {
          method: 'POST',
          headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify([cleanPayload]),
        });
        const rows = await resp.json().catch(() => []);
        if (!resp.ok) {
          return jsonResponse({ success: false, error: 'Failed to create offer.' }, resp.status);
        }
        return jsonResponse({ success: true, data: Array.isArray(rows) ? rows[0] : rows });
      }
      if (action === 'update') {
        const cleanUpdates = {};
        if (typeof offerPayload?.is_active === 'boolean') cleanUpdates.is_active = offerPayload.is_active;
        if (typeof offerPayload?.title === 'string') cleanUpdates.title = offerPayload.title.trim();
        if (typeof offerPayload?.description === 'string') cleanUpdates.description = offerPayload.description.trim();
        if (offerPayload?.discount_value !== undefined) cleanUpdates.discount_value = Number(offerPayload.discount_value);
        if (offerPayload?.min_booking_amount !== undefined) cleanUpdates.min_booking_amount = Number(offerPayload.min_booking_amount);
        if (typeof offerPayload?.start_date === 'string') cleanUpdates.start_date = offerPayload.start_date;
        if (typeof offerPayload?.end_date === 'string') cleanUpdates.end_date = offerPayload.end_date;

        const targetUrl = uuidRe.test(String(id || ''))
          ? `${sbUrl}/rest/v1/offers?id=eq.${encodeURIComponent(String(id))}`
          : `${sbUrl}/rest/v1/offers?hotel_id=eq.${encodeURIComponent(hotelId)}&promo_code=eq.${encodeURIComponent(String(promoCode || '').toUpperCase())}`;
        const resp = await fetch(targetUrl, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(cleanUpdates),
        });
        if (!resp.ok) {
          return jsonResponse({ success: false, error: 'Failed to update offer.' }, resp.status);
        }
        return jsonResponse({ success: true });
      }
      const targetUrl = uuidRe.test(String(id || ''))
        ? `${sbUrl}/rest/v1/offers?id=eq.${encodeURIComponent(String(id))}`
        : `${sbUrl}/rest/v1/offers?hotel_id=eq.${encodeURIComponent(hotelId)}&promo_code=eq.${encodeURIComponent(String(promoCode || '').toUpperCase())}`;
      const resp = await fetch(targetUrl, { method: 'DELETE', headers });
      if (!resp.ok) {
        return jsonResponse({ success: false, error: 'Failed to delete offer.' }, resp.status);
      }
      return jsonResponse({ success: true });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'Failed to manage offers.' }, 500);
    }
  }

  // 2c. Authenticated Server-Side Admin Database Proxy (Bypasses client anon RLS safely via serviceKey)
  if (pathname === '/api/admin/db' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    const actor = payload.user;
    const body = await request.json().catch(() => ({}));
    const {
      table,
      action,
      select,
      filters,
      order,
      limit,
      payload: rowPayload,
      onConflict,
      single,
      maybeSingle,
    } = body || {};

    const ALLOWED_TABLES = new Set([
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
    const ADMIN_ONLY_WRITE = new Set([
      'hotels',
      'hotel_settings',
      'room_categories',
      'offers',
      'crm_settings',
    ]);

    const tableName = String(table || '').trim();
    const opAction = String(action || '').trim();
    if (!ALLOWED_TABLES.has(tableName)) {
      return jsonResponse({ success: false, error: 'Table access not permitted.' }, 403);
    }
    if (!['select', 'insert', 'upsert', 'update', 'delete'].includes(opAction)) {
      return jsonResponse({ success: false, error: 'Invalid database action.' }, 400);
    }
    if (
      opAction !== 'select' &&
      ADMIN_ONLY_WRITE.has(tableName) &&
      (!actor || !['SUPER ADMIN', 'ADMIN'].includes(String(actor.role || '').toUpperCase()))
    ) {
      return jsonResponse({ success: false, error: 'Administrator role required for this configuration table.' }, 403);
    }
    if (
      opAction === 'delete' &&
      ['expenses', 'bookings', 'guests', 'invoices'].includes(tableName) &&
      (!actor || !['SUPER ADMIN', 'ADMIN', 'ACCOUNTS'].includes(String(actor.role || '').toUpperCase()))
    ) {
      return jsonResponse({ success: false, error: 'Insufficient role privileges for deletion.' }, 403);
    }

    const { url: sbUrl, serviceKey } = getWorkerSupabaseConfig(env);
    if (!sbUrl || !serviceKey) {
      return jsonResponse(
        { success: false, fallbackClientAllowed: true, error: 'Server database service key not configured.' },
        503
      );
    }

    try {
      const colRe = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
      const params = new URLSearchParams();
      if (select && typeof select === 'string') {
        const cleanSelect = select.replace(/\s+/g, '');
        if (/^[a-zA-Z0-9_,.*():!-]+$/.test(cleanSelect)) params.set('select', cleanSelect);
      } else if (opAction !== 'delete') {
        params.set('select', '*');
      }

      if (Array.isArray(filters)) {
        for (const f of filters) {
          const col = String(f?.col || '').trim();
          const op = String(f?.op || 'eq').trim();
          if (!colRe.test(col) || !['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is', 'in'].includes(op)) continue;
          if (op === 'in' && Array.isArray(f.val)) {
            const safeList = f.val.map((v) => String(v).replace(/[(),]/g, '')).join(',');
            params.append(col, `in.(${safeList})`);
          } else {
            params.append(col, `${op}.${String(f?.val ?? '')}`);
          }
        }
      }

      if (Array.isArray(order)) {
        const parts = [];
        for (const o of order) {
          const col = String(o?.col || '').trim();
          if (colRe.test(col)) parts.push(`${col}.${o?.ascending === false ? 'desc' : 'asc'}`);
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

      const methodMap = { select: 'GET', insert: 'POST', upsert: 'POST', update: 'PATCH', delete: 'DELETE' };
      const preferParts = [];
      if (opAction === 'upsert') preferParts.push('resolution=merge-duplicates');
      if (opAction !== 'select') preferParts.push('return=representation');

      const headers = {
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
        body: opAction === 'select' || opAction === 'delete' ? undefined : JSON.stringify(rowPayload),
      });

      const rawText = await resp.text();
      let parsed = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = rawText;
      }
      if (!resp.ok) {
        return jsonResponse(
          { success: false, error: parsed?.message || parsed?.error || `Database ${opAction} failed (${resp.status})`, details: parsed },
          resp.status
        );
      }
      const finalData = maybeSingle && Array.isArray(parsed) ? parsed[0] || null : parsed;
      return jsonResponse({ success: true, data: finalData });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'Admin DB proxy failed.' }, 500);
    }
  }

  // 2d. Server-Verified Booking Creation Endpoint
  if (pathname === '/api/bookings/create' && request.method === 'POST') {
    try {
      const { url: sbUrl, serviceKey } = getWorkerSupabaseConfig(env);
      if (!sbUrl || !serviceKey) {
        return jsonResponse(
          { success: false, fallbackClientAllowed: true, error: 'Server database service key not configured.' },
          503
        );
      }

      const staffPayload = await requireWorkerStaffAuth(request, env);
      const isStaffActor = Boolean(staffPayload && staffPayload.scope === 'staff');

      const body = await request.json().catch(() => ({}));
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
      } = body || {};

      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRe.test(String(hotelId || ''))) {
        return jsonResponse({ success: false, error: 'Valid hotel ID is required.' }, 400);
      }
      const cleanName = String(guestName || '').trim();
      const cleanEmail = String(guestEmail || '').trim();
      const cleanPhone = String(guestPhone || '').trim();
      if (!cleanName || cleanName.length < 2 || !cleanPhone) {
        return jsonResponse({ success: false, error: 'Guest name and phone number are required.' }, 400);
      }
      if (cleanEmail && !isValidSingleEmail(cleanEmail)) {
        return jsonResponse({ success: false, error: 'Valid email address is required.' }, 400);
      }

      const inDate = new Date(String(checkInDate || ''));
      const outDate = new Date(String(checkOutDate || ''));
      if (Number.isNaN(inDate.getTime()) || Number.isNaN(outDate.getTime()) || outDate <= inDate) {
        return jsonResponse({ success: false, error: 'Check-out date must be after check-in date.' }, 400);
      }
      const nights = Math.max(1, Math.round((outDate.getTime() - inDate.getTime()) / (1000 * 60 * 60 * 24)));
      if (nights > 90) {
        return jsonResponse({ success: false, error: 'Stay duration cannot exceed 90 nights.' }, 400);
      }

      const requestedPaid = Number(paidAmount || 0);
      const requestedStatus = String(paymentStatus || 'Pending');
      if (!isStaffActor && (requestedStatus === 'Paid' || requestedPaid > 0)) {
        const proofPayload = await verifyWorkerToken(paymentProofToken, env);
        if (
          !proofPayload ||
          proofPayload.scope !== 'payment_proof' ||
          (paymentReference && proofPayload.paymentId !== paymentReference) ||
          Number(proofPayload.amountPaise || 0) < Math.round(requestedPaid * 100) - 100
        ) {
          return jsonResponse(
            { success: false, error: 'Verified online payment proof is required before confirming a Paid booking.' },
            400
          );
        }
      }

      const cleanRate = Number(ratePerNight || 0);
      if (!Number.isFinite(cleanRate) || cleanRate <= 0) {
        return jsonResponse({ success: false, error: 'Valid room rate is required.' }, 400);
      }

      const sbHeaders = {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      };

      let verifiedDiscount = Math.max(0, Number(discountAmount || 0));
      if (!isStaffActor && verifiedDiscount > 0 && promoCode) {
        const offerResp = await fetch(
          `${sbUrl}/rest/v1/offers?hotel_id=eq.${encodeURIComponent(hotelId)}&promo_code=eq.${encodeURIComponent(
            String(promoCode).trim().toUpperCase()
          )}&is_active=eq.true&limit=1`,
          { headers: sbHeaders }
        );
        const offers = offerResp.ok ? await offerResp.json().catch(() => []) : [];
        if (!Array.isArray(offers) || !offers[0]) verifiedDiscount = 0;
      }

      const roomCharges = Math.round(cleanRate * nights);
      verifiedDiscount = Math.min(roomCharges, verifiedDiscount);
      const taxableAmount = Math.max(0, roomCharges - verifiedDiscount);
      const netPerNight = nights > 0 ? taxableAmount / nights : cleanRate;
      const gstRate = taxableAmount <= 0 ? 0 : netPerNight > 7500 ? 18 : 5;
      const taxAmount = Math.round((taxableAmount * gstRate) / 100);
      const totalAmount = taxableAmount + taxAmount;

      const nameParts = cleanName.split(/\s+/);
      const firstName = nameParts[0] || 'Guest';
      const lastName = nameParts.slice(1).join(' ');
      let guestId = null;

      const existingGuestResp = await fetch(
        `${sbUrl}/rest/v1/guests?hotel_id=eq.${encodeURIComponent(hotelId)}&phone=eq.${encodeURIComponent(cleanPhone)}&select=id&limit=1`,
        { headers: sbHeaders }
      );
      const existingGuests = existingGuestResp.ok ? await existingGuestResp.json().catch(() => []) : [];
      if (Array.isArray(existingGuests) && existingGuests[0]?.id) {
        guestId = existingGuests[0].id;
      } else {
        const newGuestResp = await fetch(`${sbUrl}/rest/v1/guests`, {
          method: 'POST',
          headers: { ...sbHeaders, Prefer: 'return=representation' },
          body: JSON.stringify([{ hotel_id: hotelId, first_name: firstName, last_name: lastName, phone: cleanPhone, email: cleanEmail || null }]),
        });
        const newGuests = newGuestResp.ok ? await newGuestResp.json().catch(() => []) : [];
        if (Array.isArray(newGuests) && newGuests[0]?.id) guestId = newGuests[0].id;
      }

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
        const bookedIds = new Set();
        if (Array.isArray(overlaps)) {
          overlaps.forEach((b) => b?.booking_rooms?.forEach((br) => br?.room_id && bookedIds.add(br.room_id)));
        }
        const availResp = await fetch(
          `${sbUrl}/rest/v1/rooms?hotel_id=eq.${encodeURIComponent(hotelId)}&category_id=eq.${encodeURIComponent(
            String(categoryId)
          )}&status=not.in.(%22Out%20of%20Order%22,%22Maintenance%22)&select=id`,
          { headers: sbHeaders }
        );
        const availRooms = availResp.ok ? await availResp.json().catch(() => []) : [];
        const freeRoom = Array.isArray(availRooms) ? availRooms.find((r) => !bookedIds.has(r.id)) : null;
        if (freeRoom?.id) assignedRoomId = freeRoom.id;
      }

      const randArr = crypto.getRandomValues(new Uint32Array(1));
      const bookingRef = `SM-${100000 + (randArr[0] % 900000)}`;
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
        return jsonResponse(
          { success: false, error: createdBookings?.message || 'Failed to save booking record.' },
          bookingResp.status || 500
        );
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

      return jsonResponse({ success: true, booking });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'Booking creation failed.' }, 500);
    }
  }

  // 2b. Unique Visitor Counter (Anti-Refresh + Supabase Persistence)
  const CANONICAL_HOTEL_ID = 'ca8ca4c4-d493-490f-8d30-774e8fca42b6';
  async function hydrateWorkerVisitorsFromDb() {
    if (sessionCache.get('__worker_visitors_hydrated')) return;
    sessionCache.set('__worker_visitors_hydrated', true);
    const { url: sbUrl, anonKey, serviceKey } = getWorkerSupabaseConfig(env);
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
        const cur = sessionCache.get('unique_visitor_count') || 3480;
        if (dbCount > cur) sessionCache.set('unique_visitor_count', dbCount);
      }
    } catch {
      // ignore
    }
  }
  async function persistWorkerVisitorsToDb(count) {
    const { url: sbUrl, serviceKey } = getWorkerSupabaseConfig(env);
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
      soc.visitor_stats = { baseline: 3480, count, updated_at: new Date().toISOString() };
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

  if (pathname === '/api/visitors/count' && (request.method === 'GET' || request.method === 'HEAD')) {
    await hydrateWorkerVisitorsFromDb().catch(() => {});
    const currentCount = sessionCache.get('unique_visitor_count') || 3480;
    return jsonResponse({ count: currentCount });
  }

  if (pathname === '/api/visitors/record' && request.method === 'POST') {
    try {
      await hydrateWorkerVisitorsFromDb().catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { visitorId } = body || {};
      let currentCount = sessionCache.get('unique_visitor_count') || 3480;
      let seenSet = sessionCache.get('unique_visitor_seen_set');
      if (!seenSet) {
        seenSet = new Set();
        sessionCache.set('unique_visitor_seen_set', seenSet);
      }

      if (visitorId && typeof visitorId === 'string' && visitorId.length > 3) {
        const cleanId = visitorId.trim();
        if (!seenSet.has(cleanId)) {
          seenSet.add(cleanId);
          currentCount += 1;
          sessionCache.set('unique_visitor_count', currentCount);
          await persistWorkerVisitorsToDb(currentCount).catch(() => {});
        }
      }

      return jsonResponse({ count: currentCount });
    } catch {
      const currentCount = sessionCache.get('unique_visitor_count') || 3480;
      return jsonResponse({ count: currentCount });
    }
  }

  // 3a. Razorpay Create Order with Automatic Capture (payment_capture: 1)
  if (pathname === '/api/payments/create-order' && request.method === 'POST') {
    try {
      await ensureWorkerSecretsHydrated(env).catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { amount, currency, receipt, notes } = body || {};
      const { keyId, keySecret: secret } = resolveWorkerRazorpay(env, body);

      if (!keyId || !secret) {
        return jsonResponse({ success: false, error: 'Razorpay credentials must be configured on the server.' }, 503);
      }

      const amountInPaise = Math.round(Number(amount));
      if (!amountInPaise || amountInPaise <= 0) {
        return jsonResponse({ success: false, error: 'Invalid order amount.' }, 400);
      }

      const auth = btoa(`${keyId}:${secret}`);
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
        return jsonResponse({ success: false, error: data?.error?.description || 'Failed to create Razorpay order' }, rzpRes.status);
      }

      return jsonResponse({
        success: true,
        orderId: data.id,
        amount: data.amount,
        currency: data.currency,
      });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'Server error creating Razorpay order' }, 500);
    }
  }

  // 3b. Strict Razorpay Verify and Auto-Capture
  if (pathname === '/api/payments/verify-and-capture' && request.method === 'POST') {
    try {
      await ensureWorkerSecretsHydrated(env).catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature, amount } = body || {};
      const { keyId, keySecret: secret } = resolveWorkerRazorpay(env, body);

      if (!keyId || !secret) {
        return jsonResponse({ success: false, verified: false, error: 'Razorpay credentials are not configured.' }, 503);
      }
      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return jsonResponse({ success: false, verified: false, error: 'Missing required payment verification parameters.' }, 400);
      }

      const isSignatureValid = await verifyRazorpayHmac(razorpay_order_id, razorpay_payment_id, razorpay_signature, secret);
      if (!isSignatureValid) {
        return jsonResponse({ success: false, verified: false, error: 'Invalid payment signature.' }, 400);
      }

      const auth = btoa(`${keyId}:${secret}`);
      const statusRes = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(String(razorpay_payment_id))}`,
        { headers: { Authorization: `Basic ${auth}` } }
      );
      if (!statusRes.ok) {
        return jsonResponse({ success: false, verified: false, captured: false, error: 'Unable to confirm payment status with Razorpay API.' }, 502);
      }

      const paymentInfo = await statusRes.json();
      let paymentStatus = String(paymentInfo.status || '');
      let captured = Boolean(paymentInfo.captured);
      const paidPaise = Number(paymentInfo.amount || 0);

      if (paymentStatus === 'authorized') {
        const amountInPaise = amount ? Math.round(Number(amount)) : paidPaise;
        const capRes = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(String(razorpay_payment_id))}/capture`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Basic ${auth}`,
            },
            body: JSON.stringify({
              amount: amountInPaise,
              currency: paymentInfo.currency || 'INR',
            }),
          }
        );

        if (capRes.ok) {
          const capData = await capRes.json();
          captured = Boolean(capData.captured);
          paymentStatus = String(capData.status || paymentStatus);
        }
      }

      const expectedPaise = amount ? Math.round(Number(amount)) : 0;
      if (!captured || (expectedPaise > 0 && paidPaise < expectedPaise)) {
        return jsonResponse(
          {
            success: false,
            verified: true,
            captured,
            status: paymentStatus,
            error: 'Payment has not been captured or amount is below the expected order total.',
          },
          400
        );
      }

      const paymentProofToken = await signWorkerToken(
        {
          scope: 'payment_proof',
          paymentId: razorpay_payment_id,
          orderId: razorpay_order_id,
          amountPaise: paidPaise,
        },
        env,
        15 * 60 * 1000
      );

      return jsonResponse({
        success: true,
        verified: true,
        paymentId: razorpay_payment_id,
        captured: true,
        status: paymentStatus,
        paymentProofToken,
      });
    } catch (err) {
      return jsonResponse({ success: false, verified: false, error: err?.message || 'Payment capture error' }, 500);
    }
  }

  // 3c. Razorpay Payment Verification (HMAC + Razorpay Status Check)
  if (pathname === '/api/payments/verify' && request.method === 'POST') {
    try {
      await ensureWorkerSecretsHydrated(env).catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature, amount } = body || {};
      const { keyId, keySecret: secret } = resolveWorkerRazorpay(env, body);

      if (!secret) {
        return jsonResponse({ verified: false, error: 'RAZORPAY_KEY_SECRET required in Cloudflare Worker environment.' }, 503);
      }
      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return jsonResponse({ verified: false, error: 'Missing payment signature verification parameters.' }, 400);
      }

      const isMatch = await verifyRazorpayHmac(razorpay_order_id, razorpay_payment_id, razorpay_signature, secret);
      if (!isMatch) {
        return jsonResponse({ verified: false, error: 'Invalid payment signature.' }, 400);
      }

      if (keyId) {
        const auth = btoa(`${keyId}:${secret}`);
        const statusRes = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(String(razorpay_payment_id))}`,
          { headers: { Authorization: `Basic ${auth}` } }
        );
        if (!statusRes.ok) {
          return jsonResponse({ verified: false, error: 'Unable to confirm payment status with Razorpay API.' }, 502);
        }
        const paymentInfo = await statusRes.json().catch(() => ({}));
        const paidPaise = Number(paymentInfo?.amount || 0);
        const expectedPaise = amount ? Math.round(Number(amount)) : 0;
        if (!['captured', 'authorized'].includes(String(paymentInfo?.status || '')) || (expectedPaise > 0 && paidPaise < expectedPaise)) {
          return jsonResponse({ verified: false, error: 'Payment not captured/authorized or amount mismatch.' }, 400);
        }
      }

      return jsonResponse({ verified: true, paymentId: razorpay_payment_id });
    } catch (err) {
      return jsonResponse({ verified: false, error: err?.message || 'Payment verification error' }, 500);
    }
  }

  // 4. SEND VERIFICATION OTP (Single-Use Cryptographic OTP, server-locked sender + rate limit)
  if (pathname === '/api/auth/send-verification-otp' && request.method === 'POST') {
    try {
      const clientIp = getWorkerClientIp(request);
      if (!checkWorkerRateLimit('otp_send_ip', clientIp, 8, 10 * 60 * 1000)) {
        return jsonResponse(
          {
            success: false,
            emailSent: false,
            error: 'Too many OTP requests from this network. Please wait a few minutes or use Google Sign-In.',
          },
          429
        );
      }

      await ensureWorkerSecretsHydrated(env).catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { email, guestName } = body || {};
      if (!isValidSingleEmail(email)) {
        return jsonResponse({ success: false, error: 'Valid email address is required.' }, 400);
      }

      const cleanEmail = String(email).toLowerCase().trim();
      if (!checkWorkerRateLimit('otp_send_email', cleanEmail, 4, 10 * 60 * 1000)) {
        return jsonResponse(
          {
            success: false,
            emailSent: false,
            error: 'Verification codes were recently sent to this email. Please check your inbox or wait a few minutes.',
          },
          429
        );
      }

      const randArr = crypto.getRandomValues(new Uint32Array(1));
      const otpCode = String(100000 + (randArr[0] % 900000));
      const expiresAt = Date.now() + 10 * 60 * 1000;
      const jti = toHex(crypto.getRandomValues(new Uint8Array(12)));
      const otpToken = await signOtpToken(cleanEmail, otpCode, expiresAt, jti, getOtpSecret(env));

      sessionCache.set(`otp_${cleanEmail}`, {
        code: otpCode,
        expiresAt,
        attempts: 0,
        guestName: guestName ? stripHeaderInjection(guestName, 80) : 'Guest',
        jti,
      });

      const { secrets } = getWorkerState();
      const senderName = stripHeaderInjection(secrets.senderName || 'Sun Moon Suites', 80) || 'Sun Moon Suites';
      const rawSender = secrets.gmailUser || env?.GMAIL_USER || 'sunmoonsuites@gmail.com';
      const senderEmail = isValidSingleEmail(rawSender) ? String(rawSender).trim() : 'sunmoonsuites@gmail.com';
      const effectiveEmailConfig = {
        sender_email: senderEmail,
        sender_name: senderName,
        gmail_app_password: secrets.gmailAppPassword || env?.GMAIL_APP_PASSWORD || '',
        brevo_api_key: secrets.brevoApiKey || env?.BREVO_API_KEY || '',
        resend_api_key: secrets.resendApiKey || env?.RESEND_API_KEY || '',
      };

      try {
        const mailHtml = buildOtpHtml(senderName, otpCode, guestName);
        await dispatchEmailViaBestProvider({
          env,
          emailConfig: effectiveEmailConfig,
          to: cleanEmail,
          subject: `${otpCode} is your ${senderName} Booking Verification Code`,
          htmlBody: mailHtml,
        });

        return jsonResponse({
          success: true,
          emailSent: true,
          token: otpToken,
          message: `Verification code sent to ${cleanEmail}. Please check your inbox or spam folder.`,
        });
      } catch (dispatchErr) {
        console.warn('[OTP] Email dispatch issue on Edge:', dispatchErr?.message || dispatchErr);
        return jsonResponse(
          {
            success: false,
            emailSent: false,
            error: 'Email verification service is not configured or temporarily unavailable. Please use Google Sign-In or contact the front desk.',
          },
          503
        );
      }
    } catch {
      return jsonResponse({ success: false, emailSent: false, error: 'Unable to dispatch verification email right now.' }, 500);
    }
  }

  // 5. VERIFY OTP (Single-use Cryptographic Token + Cache Fallback)
  if (pathname === '/api/auth/verify-otp' && request.method === 'POST') {
    try {
      const body = await request.json().catch(() => ({}));
      const { email, code, token } = body || {};
      if (!isValidSingleEmail(email) || !code) {
        return jsonResponse({ verified: false, error: 'Email and verification code are required.' }, 400);
      }

      const cleanEmail = String(email).toLowerCase().trim();
      const cleanCode = String(code).trim().replace(/\s+/g, '');

      if (token && typeof token === 'string') {
        const tokenCheck = await verifyOtpToken(cleanEmail, cleanCode, token, getOtpSecret(env));
        if (tokenCheck.valid) {
          sessionCache.delete(`otp_${cleanEmail}`);
          return jsonResponse({ verified: true, message: 'Email verified successfully!' });
        } else if (tokenCheck.error && !sessionCache.has(`otp_${cleanEmail}`)) {
          return jsonResponse({ verified: false, error: tokenCheck.error }, 400);
        }
      }

      const record = sessionCache.get(`otp_${cleanEmail}`);
      if (!record) {
        return jsonResponse({ verified: false, error: 'No active verification code found for this email. Please request a new code.' }, 400);
      }
      if (spentOtpNonces.has(record.jti)) {
        sessionCache.delete(`otp_${cleanEmail}`);
        return jsonResponse({ verified: false, error: 'This verification code has already been used.' }, 400);
      }
      if (Date.now() > record.expiresAt) {
        sessionCache.delete(`otp_${cleanEmail}`);
        return jsonResponse({ verified: false, error: 'Verification code has expired. Please request a new code.' }, 400);
      }
      if (record.attempts >= 5) {
        sessionCache.delete(`otp_${cleanEmail}`);
        return jsonResponse({ verified: false, error: 'Too many incorrect attempts. Please request a new code.' }, 400);
      }

      if (!(await timingSafeCompare(record.code, cleanCode))) {
        record.attempts = (record.attempts || 0) + 1;
        const remaining = Math.max(0, 5 - record.attempts);
        return jsonResponse(
          { verified: false, error: `Incorrect code. ${remaining} ${remaining === 1 ? 'attempt' : 'attempts'} remaining.` },
          400
        );
      }

      spentOtpNonces.add(record.jti);
      sessionCache.delete(`otp_${cleanEmail}`);
      return jsonResponse({ verified: true, message: 'Email verified successfully!' });
    } catch (err) {
      return jsonResponse({ verified: false, error: err?.message || 'OTP verification failed' }, 500);
    }
  }

  // 6. TEST EMAIL CONFIGURATION (Protected Staff Route)
  if (pathname === '/api/auth/test-email-config' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    try {
      await ensureWorkerSecretsHydrated(env).catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { secrets } = getWorkerState();
      const { senderEmail, gmailAppPassword, testRecipientEmail, senderName, brevoApiKey, resendApiKey } = body || {};
      const cleanSender = String(senderEmail || secrets.gmailUser || env?.GMAIL_USER || 'sunmoonsuites@gmail.com').trim();
      const cleanPass = String(gmailAppPassword || secrets.gmailAppPassword || env?.GMAIL_APP_PASSWORD || '').trim().replace(/\s+/g, '');
      const cleanRecipient = String(testRecipientEmail || cleanSender).trim();
      const cleanName = stripHeaderInjection(senderName || secrets.senderName || 'Sun Moon Suites', 80) || 'Sun Moon Suites';

      if (!isValidSingleEmail(cleanSender) || !isValidSingleEmail(cleanRecipient)) {
        return jsonResponse({ success: false, error: 'Valid sender and recipient email addresses are required.' }, 400);
      }

      const testHtml = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 24px; border: 1px solid #e7e5e4; border-radius: 10px; max-width: 520px; margin: 0 auto; background: #ffffff;">
          <h2 style="color: #78350f; margin-top: 0; font-family: Georgia, serif;">${escapeHtml(cleanName)} &bull; Email Delivery Verified</h2>
          <p style="font-size: 14px; color: #292524; line-height: 1.5;">This confirms that your email configuration is authenticated and active on Cloudflare Edge.</p>
          <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px 16px; margin: 16px 0; color: #166534; font-size: 13px; font-weight: 600;">
            &#10003; Delivery Connection Confirmed
          </div>
          <p style="font-size: 12px; color: #78716c; margin-bottom: 0;">Sent at: ${escapeHtml(new Date().toISOString())}</p>
        </div>
      `;

      const result = await dispatchEmailViaBestProvider({
        env,
        emailConfig: {
          sender_email: cleanSender,
          gmail_app_password: cleanPass,
          sender_name: cleanName,
          brevo_api_key: brevoApiKey || secrets.brevoApiKey,
          resend_api_key: resendApiKey || secrets.resendApiKey,
        },
        to: cleanRecipient,
        subject: `[Test] ${cleanName} Email Connection Verified`,
        htmlBody: testHtml,
      });

      return jsonResponse({
        success: true,
        message: `Test email successfully delivered to ${cleanRecipient} via ${result.provider || 'email provider'}!`,
      });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'Failed to send test email.' }, 400);
    }
  }

  // 7. Yanolja Inbuilt Link Status
  if (pathname === '/api/yanolja/link-status' && request.method === 'GET') {
    try {
      const bookingUrl =
        url.searchParams.get('bookingUrl') || 'https://letsbook.me/booking/sunmoonsuites';
      const session = await getYanoljaLinkSession(bookingUrl, true);

      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const dayAfter = new Date();
      dayAfter.setDate(dayAfter.getDate() + 2);
      const checkIn = url.searchParams.get('checkIn') || tomorrow.toISOString().split('T')[0];
      const checkOut = url.searchParams.get('checkOut') || dayAfter.toISOString().split('T')[0];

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

      const availJson = availResp.ok ? await availResp.json() : null;
      const rooms = Array.isArray(availJson?.data)
        ? availJson.data.map((r) => ({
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

      return jsonResponse({
        success: true,
        slug: session.slug,
        hotelCode: session.hotelCode,
        hotelName: session.hotelName,
        roomsCount: rooms.length,
        rooms,
      });
    } catch (err) {
      return jsonResponse(
        {
          success: false,
          error: err?.message || 'Unable to connect to Yanolja booking link.',
        },
        502
      );
    }
  }

  // 8. Yanolja Inbuilt Link Availability
  if (pathname === '/api/yanolja/link-availability' && request.method === 'GET') {
    try {
      const bookingUrl =
        url.searchParams.get('bookingUrl') || 'https://letsbook.me/booking/sunmoonsuites';
      const checkIn = url.searchParams.get('checkIn') || '';
      const checkOut = url.searchParams.get('checkOut') || '';
      const adults = String(url.searchParams.get('adults') || '2');
      const children = String(url.searchParams.get('children') || '0');

      if (!checkIn || !checkOut) {
        return jsonResponse({ success: false, error: 'checkIn and checkOut are required.' }, 400);
      }

      let session = await getYanoljaLinkSession(bookingUrl, false);
      const buildAvailUrl = (hotelCode) =>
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

      const availJson = await availResp.json();
      if (availJson?.status !== 'success' || !Array.isArray(availJson?.data)) {
        return jsonResponse(
          {
            success: false,
            error: availJson?.errorMessage || 'Yanolja availability returned non-success response.',
          },
          502
        );
      }

      const rooms = availJson.data.map((r) => ({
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

      return jsonResponse(
        {
          success: true,
          slug: session.slug,
          hotelCode: session.hotelCode,
          hotelName: session.hotelName,
          rooms,
        },
        200,
        { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      );
    } catch (err) {
      return jsonResponse(
        {
          success: false,
          error: err?.message || 'Failed to fetch live availability from Yanolja link.',
        },
        502
      );
    }
  }

  // 9. Yanolja Inbuilt Link Booking Creation
  if (pathname === '/api/yanolja/link-book' && request.method === 'POST') {
    try {
      const body = await request.json();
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
        totalAmount,
        paidAmount,
        paymentStatus,
        paymentReference,
        paymentProofToken,
      } = body || {};

      const requestedPaid = Number(paidAmount || 0);
      if (paymentStatus === 'Paid' || requestedPaid > 0) {
        const proofPayload = await verifyWorkerToken(paymentProofToken, env);
        if (
          !proofPayload ||
          proofPayload.scope !== 'payment_proof' ||
          (paymentReference && proofPayload.paymentId !== paymentReference) ||
          Number(proofPayload.amountPaise || 0) < Math.round(requestedPaid * 100) - 100
        ) {
          return jsonResponse(
            { success: false, error: 'Verified online payment proof is required before confirming a Paid booking.' },
            400
          );
        }
      }

      const session = await getYanoljaLinkSession(
        bookingUrl || 'https://letsbook.me/booking/sunmoonsuites',
        true
      );

      const defaultRateMap = {
        standard: '6359400000000000006',
        deluxe: '6359400000000000005',
        'super deluxe': '6359400000000000007',
        suite: '6359400000000000008',
      };

      const normTarget = String(categoryName || '')
        .toLowerCase()
        .replace(/room/g, '')
        .trim();

      const resolvedRoomRateUnkid = roomRateUnkid
        ? String(roomRateUnkid)
        : defaultRateMap[normTarget] || '6359400000000000005';

      const rawDigits = String(guestPhone || '').replace(/\D/g, '');
      const cleanMobile =
        rawDigits.length > 10 ? rawDigits.slice(rawDigits.length - 10) : rawDigits || '9999999999';
      const formattedMobile = `+91-${cleanMobile}`;

      const insertPayload = {
        hotelCode: session.hotelCode,
        guestName: String(guestName || 'Guest').trim(),
        mobile: formattedMobile,
        email: String(guestEmail || 'guest@sunmoonsuites.com').trim(),
        specialRequests: String(specialRequests || '').trim(),
        remark: String(specialRequests || 'Direct Website Booking').trim(),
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

      const insertJson = await insertResp.json().catch(() => ({}));
      if (insertJson?.status === 'success' && insertJson?.bookingId) {
        const yanoljaBookingId = String(insertJson.bookingId);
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
              }),
            }
          );
        } catch {
          // Ignore secondary status update errors
        }

        return jsonResponse({
          success: true,
          yanoljaBookingId,
          hotelCode: session.hotelCode,
          tranIds: insertJson.tranIds || null,
        });
      }

      return jsonResponse({
        success: false,
        hotelCode: session.hotelCode,
        error:
          insertJson?.errorMessage ||
          insertJson?.message ||
          insertJson?.error ||
          'Yanolja booking endpoint returned an error.',
        raw: insertJson,
      });
    } catch (err) {
      return jsonResponse(
        {
          success: false,
          error: err?.message || 'Failed to push booking to Yanolja link service.',
        },
        502
      );
    }
  }

  // 10. Hardened Supabase Proxy on Cloudflare Edge
  if (pathname.startsWith('/api/supabase-proxy')) {
    const rawTarget =
      request.headers.get('x-supabase-target-base') ||
      env?.VITE_SUPABASE_URL ||
      env?.SUPABASE_URL ||
      DEFAULT_PUBLIC_SUPABASE_URL;
    const validation = isValidSupabaseTargetBase(rawTarget, env);
    if (!validation.valid || !validation.cleanBase) {
      return jsonResponse({ error: validation.error || 'Supabase URL not configured' }, rawTarget ? 400 : 503);
    }

    const subPath = pathname.replace(/^\/api\/supabase-proxy/, '') || '/';
    if (!subPath.startsWith('/') || subPath.startsWith('//') || subPath.includes('..')) {
      return jsonResponse({ error: 'Invalid Supabase proxy request path.' }, 400);
    }

    const targetUrl = `${validation.cleanBase}${subPath}${url.search}`;
    const forwardHeaders = new Headers();
    for (const [k, v] of request.headers.entries()) {
      const lower = k.toLowerCase();
      if (
        [
          'apikey',
          'authorization',
          'content-type',
          'prefer',
          'accept',
          'accept-profile',
          'content-profile',
          'x-client-info',
        ].includes(lower)
      ) {
        forwardHeaders.set(k, v);
      }
    }
    const hasBody = !['GET', 'HEAD'].includes(request.method.toUpperCase());
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: forwardHeaders,
      redirect: 'manual',
      body: hasBody ? await request.text() : undefined,
    });

    const respHeaders = new Headers(getCorsHeaders(request, url, env));
    upstream.headers.forEach((val, key) => {
      if (['content-type', 'content-range', 'preference-applied'].includes(key.toLowerCase())) {
        respHeaders.set(key, val);
      }
    });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: respHeaders,
    });
  }

  // 11. Authenticated CRM Proxy & Email Endpoints
  if (pathname === '/api/crm/fetch-sheet-csv' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    try {
      const body = await request.json().catch(() => ({}));
      const { url: sheetUrl } = body || {};
      if (!sheetUrl) return jsonResponse({ success: false, error: 'Missing URL' }, 400);

      const urlCheck = isSafePublicUrl(sheetUrl, [
        'docs.google.com',
        'sheets.googleapis.com',
        'googleusercontent.com',
      ]);
      if (!urlCheck.safe || !urlCheck.url) {
        return jsonResponse({ success: false, error: urlCheck.error || 'Only Google Sheets HTTPS URLs are allowed.' }, 400);
      }

      const resp = await fetch(urlCheck.url.toString(), {
        redirect: 'manual',
        headers: { 'User-Agent': YANOLJA_BROWSER_UA, Accept: 'text/csv,text/plain,*/*' },
      });
      if (!resp.ok) return jsonResponse({ success: false, error: `HTTP ${resp.status}` }, resp.status);
      const csvText = await resp.text();
      return jsonResponse({ success: true, csvText });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message }, 502);
    }
  }

  if (
    (pathname === '/api/crm/send-email' ||
      pathname === '/api/communications/reply' ||
      pathname === '/api/crm/test-email') &&
    request.method === 'POST'
  ) {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    try {
      await ensureWorkerSecretsHydrated(env).catch(() => {});
      const body = await request.json().catch(() => ({}));
      const { secrets } = getWorkerState();
      const isTest = pathname === '/api/crm/test-email';
      const to = isTest
        ? String(body?.testRecipient || body?.gmailUser || secrets.gmailUser || 'sunmoonsuites@gmail.com').trim()
        : String(body?.to || '').trim();
      if (!isValidSingleEmail(to)) {
        return jsonResponse({ success: false, error: 'Valid recipient email is required.' }, 400);
      }

      const leadName = stripHeaderInjection(body?.leadName || (isTest ? 'Admin Test' : 'Valued Guest'), 80);
      const senderName = stripHeaderInjection(
        body?.senderName || body?.gmailConfig?.senderName || secrets.senderName || 'Sun Moon Suites CRM',
        80
      );
      const subject = stripHeaderInjection(
        (isTest ? '[CRM Test] Sun Moon Suites Luxury CRM Email Connected!' : body?.subject || `Greetings from ${senderName}`).replace(
          /\{name\}/gi,
          leadName
        ),
        200
      );
      const rawMsg = isTest
        ? 'Hello {name},\n\nYour Luxury CRM & Leads Dashboard email integration is active on Cloudflare Edge.\n\nWarm Regards,\nSun Moon Suites CRM'
        : String(body?.message ?? body?.body ?? '');
      const resolvedMessage = rawMsg.replace(/\{name\}/gi, leadName);
      const htmlBody = `<div style="font-family: Georgia, serif; line-height: 1.6; color: #1e293b;">${escapeHtml(
        resolvedMessage
      ).replace(/\n/g, '<br/>')}</div>`;

      const workerRelayUrl = String(body?.workerUrl || body?.gmailConfig?.workerUrl || secrets.crmWorkerUrl || '').trim();
      const workerSecret = String(body?.workerSecret || body?.gmailConfig?.workerSecret || secrets.crmWorkerSecret || '').trim();
      const gmailPass = String(
        body?.gmailPass || body?.gmailConfig?.pass || secrets.gmailAppPassword || env?.GMAIL_APP_PASSWORD || ''
      )
        .trim()
        .replace(/\s+/g, '');

      if (workerRelayUrl && !gmailPass) {
        const wCheck = isSafePublicUrl(workerRelayUrl);
        if (!wCheck.safe || !wCheck.url) {
          return jsonResponse({ success: false, error: wCheck.error || 'Unsafe worker URL.' }, 400);
        }
        const wResp = await fetch(wCheck.url.toString(), {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'Content-Type': 'application/json',
            ...(workerSecret ? { Authorization: `Bearer ${workerSecret}`, 'X-Worker-Secret': workerSecret } : {}),
          },
          body: JSON.stringify({ to, subject, text: resolvedMessage, html: htmlBody }),
        });
        if (!wResp.ok) return jsonResponse({ success: false, error: `Relay returned HTTP ${wResp.status}` }, 400);
        return jsonResponse({ success: true, mode: 'cloudflare_worker' });
      }

      const result = await dispatchEmailViaBestProvider({
        env,
        emailConfig: {
          sender_email: body?.gmailUser || body?.gmailConfig?.user || secrets.gmailUser || env?.GMAIL_USER || 'sunmoonsuites@gmail.com',
          sender_name: senderName,
          gmail_app_password: gmailPass,
          brevo_api_key: secrets.brevoApiKey || env?.BREVO_API_KEY,
          resend_api_key: secrets.resendApiKey || env?.RESEND_API_KEY,
        },
        to,
        subject,
        htmlBody,
      });

      return jsonResponse({ success: true, provider: result.provider, message: `Email sent to ${to}.` });
    } catch (err) {
      return jsonResponse({ success: false, error: err?.message || 'CRM email dispatch failed.' }, 500);
    }
  }

  // 12. Real-Time PMS Notification Hub + Gallery/Media/Migration Edge Handlers
  if (!sessionCache.has('__worker_notifications')) {
    sessionCache.set('__worker_notifications', []);
  }
  const notificationsStore = sessionCache.get('__worker_notifications');

  if (pathname === '/api/notifications' && request.method === 'GET') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ error: 'Authentication required.' }, 401);
    return jsonResponse({ notifications: notificationsStore });
  }

  if (pathname === '/api/notifications/stream' && request.method === 'GET') {
    const queryToken = url.searchParams.get('token');
    const auth = request.headers.get('Authorization') || '';
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : null;
    const payload = await verifyWorkerToken(bearer || queryToken, env);
    if (!payload || payload.scope !== 'staff') {
      return jsonResponse({ error: 'Authentication required for live alert stream.' }, 401);
    }
    const streamBody = `event: notifications:init\ndata: ${JSON.stringify(notificationsStore)}\n\n`;
    return new Response(streamBody, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        ...getCorsHeaders(request, url, env),
      },
    });
  }

  if (pathname === '/api/notifications' && request.method === 'POST') {
    const incoming = await request.json().catch(() => ({}));
    if (!incoming || !incoming.type || !incoming.title || !incoming.message) {
      return jsonResponse({ error: 'Missing required notification fields' }, 400);
    }
    const allowedTypes = new Set(['checkin', 'enquiry', 'maintenance']);
    if (!allowedTypes.has(incoming.type)) {
      return jsonResponse({ error: 'Invalid notification type' }, 400);
    }
    const staffPayload = await requireWorkerStaffAuth(request, env);
    const isStaffActor = Boolean(staffPayload && staffPayload.scope === 'staff');

    if ((incoming.type === 'checkin' || incoming.type === 'maintenance') && !isStaffActor) {
      return jsonResponse({ error: 'Authentication required to emit staff operational alerts.' }, 401);
    }
    if (incoming.type === 'enquiry' && !isStaffActor) {
      const clientIp = getWorkerClientIp(request);
      if (!checkWorkerRateLimit('public_enquiry_notif', clientIp, 6, 10 * 60 * 1000)) {
        return jsonResponse({ error: 'Too many enquiry notifications. Please wait a moment.' }, 429);
      }
      if (!incoming.meta?.guestName && !incoming.meta?.contact) {
        return jsonResponse({ error: 'Guest contact information is required for enquiry alerts.' }, 400);
      }
    }

    const allowedTabs = new Set(['frontdesk', 'enquiries', 'housekeeping', 'reservations']);
    const defaultTab = incoming.type === 'checkin' ? 'frontdesk' : incoming.type === 'enquiry' ? 'enquiries' : 'housekeeping';
    const targetTab = incoming.targetTab && allowedTabs.has(incoming.targetTab) ? incoming.targetTab : defaultTab;
    const id = incoming.id ? String(incoming.id).slice(0, 80) : `notif-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const existing = notificationsStore.find((n) => n.id === id);
    if (existing) {
      return jsonResponse({ notification: existing, duplicate: true });
    }
    const created = {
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
    if (notificationsStore.length > 100) notificationsStore.length = 100;
    return jsonResponse({ notification: created }, 201);
  }

  if (pathname.startsWith('/api/notifications/') && pathname.endsWith('/read') && request.method === 'PATCH') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ error: 'Authentication required.' }, 401);
    const id = pathname.slice('/api/notifications/'.length, -'/read'.length);
    const item = notificationsStore.find((n) => n.id === id);
    if (item) item.read = true;
    return jsonResponse({ success: true });
  }

  if (pathname === '/api/notifications/read-all' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ error: 'Authentication required.' }, 401);
    notificationsStore.forEach((n) => {
      n.read = true;
    });
    return jsonResponse({ success: true });
  }

  if (pathname === '/api/notifications' && request.method === 'DELETE') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ error: 'Authentication required.' }, 401);
    notificationsStore.length = 0;
    return jsonResponse({ success: true });
  }

  if (pathname === '/api/media/mirror-to-cloudflare' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ error: 'Authentication required.' }, 401);
    return jsonResponse(
      { success: false, useClientFallback: true, error: 'Direct filesystem mirroring runs on the primary server; using asset URL directly.' },
      501
    );
  }

  if (pathname === '/api/gallery/ai-seo-optimize' && request.method === 'POST') {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ error: 'Authentication required.' }, 401);
    return jsonResponse(
      { error: 'GEMINI_API_KEY not configured on Edge runtime; using built-in Local SEO engine.', useLocalFallback: true },
      503
    );
  }

  if (
    (pathname === '/api/migrations/sql' || pathname === '/api/migrations/rls-fix' || pathname === '/api/migrations/crm-sql') &&
    request.method === 'GET'
  ) {
    const payload = await requireWorkerStaffAuth(request, env);
    if (!payload) return jsonResponse({ error: 'Authentication required.' }, 401);
    return new Response('-- Migration scripts are served from the primary backend or supabase/migrations directory.', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', ...getCorsHeaders(request, url, env) },
    });
  }

  return jsonResponse({ error: 'Endpoint not found', path: pathname }, 404);
}

// ==========================================
// 6. DEFAULT WORKER EXPORT
// ==========================================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // API Routes handled directly (wrapped with safe security headers)
    if (url.pathname.startsWith('/api/')) {
      const apiResp = await handleApiRequest(request, env);
      return withSecurityHeaders(apiResp, request);
    }

    // Static Assets serving via Cloudflare ASSETS binding
    if (env && env.ASSETS) {
      try {
        const isAssetPath =
          url.pathname.startsWith('/assets/') ||
          /\.(webp|jpg|jpeg|png|gif|svg|ico|css|js|json|xml|txt|woff2?)$/i.test(url.pathname);

        // For all SPA route navigation (e.g. /PMS, /pms, /admin, /crm, /rooms), immediately serve /index.html
        if (!isAssetPath) {
          const indexRequest = new Request(new URL('/index.html', request.url), request);
          const indexResponse = await env.ASSETS.fetch(indexRequest);
          if (indexResponse && (indexResponse.status === 200 || indexResponse.status === 304)) {
            return withSecurityHeaders(indexResponse, request);
          }
        }

        const assetResponse = await env.ASSETS.fetch(request);
        const contentType = assetResponse.headers.get('content-type') || '';

        // If an image/asset was requested but ASSETS returned HTML (SPA fallback), do NOT return HTML!
        if (isAssetPath && contentType.includes('text/html')) {
          return withSecurityHeaders(
            new Response('Asset not found', {
              status: 404,
              headers: {
                'Content-Type': 'text/plain',
                'Cache-Control': 'no-cache, no-store, must-revalidate',
              },
            }),
            request
          );
        }

        if (assetResponse.status !== 404) {
          return withSecurityHeaders(assetResponse, request);
        }

        // Only SPA navigation requests should fall back to /index.html
        if (!isAssetPath) {
          const indexRequest = new Request(new URL('/index.html', request.url), request);
          const fallbackResp = await env.ASSETS.fetch(indexRequest);
          return withSecurityHeaders(fallbackResp, request);
        }

        return withSecurityHeaders(
          new Response('Asset not found', {
            status: 404,
            headers: {
              'Content-Type': 'text/plain',
              'Cache-Control': 'no-cache, no-store, must-revalidate',
            },
          }),
          request
        );
      } catch (assetErr) {
        console.error('Asset fetch error:', assetErr);
      }
    }

    return withSecurityHeaders(new Response('Not Found', { status: 404 }), request);
  },
};

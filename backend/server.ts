import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  checkDistributedRateLimit,
  getRedisCooldownSec,
  initRedis,
  isRedisReady,
  setRedisCooldown,
} from './server/redis.ts';
import { attachRealtimeServer } from './server/realtime.ts';
import {
  chatCreateSchema,
  billingRequestSchema,
  loginSchema,
  orderCreateSchema,
  paymentNoticeSchema,
  reportSchema,
  smsSendSchema,
  smsVerifySchema,
  socketMessageSchema,
  verificationSchema,
  workspaceSyncSchema,
} from './server/schemas.ts';
import { getPrisma } from './server/prisma.ts';
import { isPostgresReady } from './server/postgres.ts';
import { assertMessageEncryptionConfigured, decryptMessage, encryptMessage } from './server/messageCrypto.ts';
import {
  checkTwilioVerifyOtp,
  dispatchSmsOtp,
  generateSixDigitCode,
  getSmsProviderStatus,
  isStrictE164,
  maskPhoneNumber,
  sendTwilioVerifyOtp,
  toE164Phone,
} from './server/sms.ts';
import type {
  ActivityItem,
  BillingStatus,
  Business,
  BusinessPlanId,
  ReportStatus,
  SecurityNotice,
  VerificationStatus,
} from '../shared/types.ts';
import { PLANS, formatARS, normalizeText } from '../shared/data/mockData.ts';
import type { StoredSession } from './server/store.ts';
import {
  SMS_OTP_TTL_MS,
  SMS_RESEND_COOLDOWN_MS,
  appendAudit,
  consumeSmsProofToken,
  createSessionToken,
  createSmsProofToken,
  findSessionByToken,
  flushPendingSave,
  getSmsResendWaitSeconds,
  getStorageBackend,
  hashSecret,
  initPersistence,
  loadDb,
  markSmsSentCooldown,
  normalizePhoneServer,
  nowArLabel,
  revokeAllUserSessions,
  revokeSessionToken,
  sanitizeUser,
  saveDb,
  saveSmsOtpChallenge,
  slugifyServer,
  timingSafeEqualString,
  verifySecretHash,
  verifySmsOtpChallenge,
} from './server/store.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Simple in-memory rate limiter for auth routes (replace with Redis in multi-node production)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string, maxRequests = 15, windowMs = 60_000): boolean {
  const now = Date.now();
  if (rateBuckets.size > 2000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) return false;
  bucket.count += 1;
  return true;
}

async function enforceRateLimit(
  key: string,
  maxRequests: number,
  windowSec: number,
): Promise<boolean> {
  const distributed = await checkDistributedRateLimit(key, maxRequests, windowSec);
  if (distributed !== null) return distributed;
  return checkRateLimit(key, maxRequests, windowSec * 1000);
}

function getBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : undefined;
}

function getConfiguredAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

function getAuthorizedAdminEmail(): string {
  const db = loadDb();
  return (process.env.ADMIN_EMAIL || db.adminAuth.email || 'rydermichel@gmail.com').toLowerCase();
}

function getSession(req: Request): StoredSession | null {
  const db = loadDb();
  return findSessionByToken(db, getBearerToken(req));
}

function requireUser(req: Request, res: Response, next: NextFunction) {
  const session = getSession(req);
  if (!session || session.role !== 'user') {
    res.status(401).json({ error: 'Sesión requerida.' });
    return;
  }
  (req as Request & { session: StoredSession }).session = session;
  next();
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const session = getSession(req);
  if (!session || session.role !== 'admin') {
    res.status(401).json({ error: 'Acceso de administrador requerido.' });
    return;
  }
  (req as Request & { session: StoredSession }).session = session;
  next();
}

function getPublicCover(rubro: string): string {
  const map: Record<string, string> = {
    Cafetería: '/src/assets/images/cafe_especialidad_ba_1798463366821.jpg',
    Indumentaria: '/src/assets/images/indumentaria_urbana_ba_1798463368126.jpg',
    Barbería: '/src/assets/images/barberia_palermo_1798463368359.jpg',
    Panadería: '/src/assets/images/panaderia_masa_madre_1798463370361.jpg',
    Plomería: '/src/assets/images/plomero_servicio_ar_1798464525137.jpg',
    Pintura: '/src/assets/images/pintor_servicio_ar_1798464523558.jpg',
    'Deco y bazar': '/src/assets/images/ceramica_artesanal_1798463367981.jpg',
    Servicios: '/src/assets/images/plomero_servicio_ar_1798464525137.jpg',
  };
  return map[rubro] || map['Cafetería'];
}

export async function createApp({ serveStatic = true }: { serveStatic?: boolean } = {}) {
  await Promise.all([initPersistence(), initRedis()]);
  if (IS_PROD) assertMessageEncryptionConfigured();
  if (isPostgresReady()) {
    const db = loadDb();
    const prisma = getPrisma();
    for (const user of db.users) {
      await prisma.user.upsert({
        where: { id: user.id },
        create: {
          id: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone || null,
          passwordHash: user.passwordHash || null,
          accountType: user.accountType,
          role: user.accountType === 'Comercio' ? 'merchant' : 'user',
          businessId: user.businessId || null,
          emailVerified: false,
        },
        update: {},
      });
    }
    for (const business of db.businesses) {
      const ownerId = db.users.find((user) => user.businessId === business.id)?.id || null;
      await prisma.business.upsert({
        where: { id: business.id },
        create: {
          id: business.id,
          ownerId,
          slug: business.slug,
          name: business.name,
          rubro: business.rubro,
          tagline: business.tagline,
          description: business.description,
          city: business.city,
          neighborhood: business.neighborhood,
          verified: business.verified,
          featured: business.featured,
          suspended: db.suspendedBusinessIds.includes(business.id),
          planId: db.businessPlans[business.id] || 'inicial',
          coverImage: business.coverImage,
        },
        update: {},
      });
    }
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const allowedOrigins = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0 && o !== '*');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (IS_PROD) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }

    if (req.method === 'OPTIONS') {
      res.status(origin && allowedOrigins.includes(origin) ? 204 : 403).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '6mb' }));

  // Ensure async PostgreSQL writes finish before Vercel freezes the serverless invocation
  if (process.env.VERCEL) {
    app.use((req, res, next) => {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const origJson = res.json.bind(res);
        res.json = (body: unknown) => {
          flushPendingSave()
            .catch(() => {})
            .finally(() => {
              origJson(body);
            });
          return res;
        };
      }
      next();
    });
  }

  // ==================== HEALTH & BOOTSTRAP ====================
  const healthHandler = (_req: Request, res: Response) => {
    const sms = getSmsProviderStatus();
    res.json({
      ok: true,
      mode: IS_PROD ? 'production' : 'local',
      storage: getStorageBackend(),
      redis: isRedisReady() ? 'connected' : 'in-memory',
      realtime: process.env.VERCEL ? 'external-ws-required' : 'socketio-websocket',
      smsProvider: sms.provider,
      domain: process.env.APP_DOMAIN || 'tousapp.com.ar',
      timestamp: new Date().toISOString(),
    });
  };
  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  app.get('/api/businesses/nearby', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const radiusKm = Number(req.query.radiusKm ?? 25);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180 || !Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > 100) {
      res.status(400).json({ error: 'Ubicación o radio inválido.' });
      return;
    }
    if (!isPostgresReady()) {
      res.status(503).json({ error: 'La búsqueda por ubicación requiere PostgreSQL/PostGIS.' });
      return;
    }
    const nearby = await getPrisma().$queryRaw<Array<{ id: string; distance_m: number }>>`
      SELECT "id", ST_Distance("location", ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography) AS distance_m
      FROM "Business"
      WHERE "location" IS NOT NULL AND "suspended" = false
        AND ST_DWithin("location", ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, ${radiusKm * 1000})
      ORDER BY distance_m ASC
      LIMIT 100
    `;
    const db = loadDb();
    const records = new Map(nearby.map((row) => [row.id, row.distance_m]));
    const businesses = db.businesses
      .filter((business) => records.has(business.id))
      .map((business) => ({ ...business, distanceKm: Math.round((records.get(business.id) || 0) / 100) / 10 }));
    res.json({ businesses });
  });

  app.get('/api/bootstrap', async (req, res) => {
    const db = loadDb();
    const session = getSession(req);
    const activeBusinesses = db.businesses.filter(
      (b) => !db.suspendedBusinessIds.includes(b.id),
    );
    const authUser =
      session?.role === 'user' && session.userId
        ? db.users.find((u) => u.id === session.userId)
        : undefined;

    let userChats = authUser
      ? db.chats.filter((chat) => chat.participantIds?.includes(authUser.id))
      : [];
    if (authUser && isPostgresReady()) {
      const persistedChats = await getPrisma().chatThread.findMany({
        where: { members: { some: { userId: authUser.id } } },
        include: {
          business: { select: { name: true, rubro: true, verified: true } },
          messages: { orderBy: { createdAt: 'asc' }, take: 100 },
        },
        orderBy: { lastMessageAt: 'desc' },
      });
      userChats = persistedChats.map((chat) => ({
        id: chat.id,
        participantIds: [authUser.id],
        title: chat.business?.name || chat.title,
        subtitle: chat.business?.rubro || chat.subtitle,
        initials: chat.title.slice(0, 2).toUpperCase(),
        avatarTone: 'violet',
        isBusiness: Boolean(chat.businessId),
        businessId: chat.businessId || undefined,
        verified: chat.business?.verified || false,
        e2eeStatus: 'server-auto' as const,
        lastTimestamp: chat.lastMessageAt.toISOString(),
        unreadCount: 0,
        messages: chat.messages.map((message) => ({
          id: message.id,
          sender: message.senderId === authUser.id ? 'me' as const : 'other' as const,
          senderName: message.senderId === authUser.id ? authUser.name : chat.business?.name || 'Comercio',
          text: decryptMessage(message),
          timestamp: message.createdAt.toISOString(),
        })),
      }));
    }

    const workspace = authUser?.workspace;
    const personalActivity = (workspace?.activity || []).map((item) => {
      const linkedSale = db.activity.find(
        (sale) => sale.direction === 'venta' && sale.customerUserId === authUser?.id && sale.sourceActivityId === item.id,
      );
      return linkedSale ? { ...item, status: linkedSale.status } : item;
    });
    const ownedSales = authUser?.accountType === 'Comercio' && authUser.businessId
      ? db.activity
          .filter((item) => item.direction === 'venta' && item.businessId === authUser.businessId)
          .map(({ customerUserId: _customerUserId, sourceActivityId: _sourceActivityId, ...item }) => item)
      : [];
    res.json({
      businesses: activeBusinesses,
      publicBusinessCount: activeBusinesses.length,
      registeredUsers: authUser ? [sanitizeUser(authUser)] : [],
      me: authUser ? sanitizeUser(authUser) : null,
      chats: userChats,
      contacts: workspace?.contacts || [],
      favorites: workspace?.favorites || [],
      activity: [...personalActivity, ...ownedSales],
      securityNotices: workspace?.securityNotices || [],
      ...(session?.role === 'admin' ? { globalSettings: db.globalSettings } : {}),
    });
  });

  function findUserByIdentifier(db: ReturnType<typeof loadDb>, rawIdentifier: string) {
    const identifier = rawIdentifier.trim();
    const isMail = identifier.includes('@');
    const lower = identifier.toLowerCase();
    const digits = normalizePhoneServer(identifier);
    return db.users.find(
      (u) =>
        (isMail && u.email.toLowerCase() === lower) ||
        (!isMail && digits.length >= 8 && normalizePhoneServer(u.phone) === digits),
    );
  }

  // ==================== AUTH ROUTES ====================
  app.get('/api/auth/sms/status', (_req, res) => {
    const status = getSmsProviderStatus();
    res.json({
      enabled: true,
      codeLength: 6,
      ttlSec: Math.floor(SMS_OTP_TTL_MS / 1000),
      resendCooldownSec: Math.floor(SMS_RESEND_COOLDOWN_MS / 1000),
      provider: status.provider,
      configured: status.configured,
      previewAvailable: status.previewAvailable,
    });
  });

  app.post('/api/auth/sms/send', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!(await enforceRateLimit(`sms-send-ip:${ip}`, 10, 60))) {
      res.status(429).json({ error: 'Demasiados códigos solicitados. Esperá un minuto.' });
      return;
    }

    const parsed = smsSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Teléfono inválido.' });
      return;
    }

    const { phone, purpose } = parsed.data;
    const e164Phone = toE164Phone(phone);
    if (!isStrictE164(e164Phone)) {
      res.status(400).json({
        error: 'Ingresá un número en formato internacional E.164 (ej. +5491112345678).',
      });
      return;
    }
    const phoneDigits = normalizePhoneServer(e164Phone);

    const db = loadDb();
    const session = getSession(req);

    if (purpose === 'verify-phone') {
      if (!session || session.role !== 'user' || !session.userId) {
        res.status(401).json({ error: 'Iniciá sesión para verificar tu teléfono.' });
        return;
      }
      const other = db.users.find(
        (u) => u.id !== session.userId && normalizePhoneServer(u.phone) === phoneDigits,
      );
      if (other) {
        res.status(409).json({ error: 'Ese número ya está asociado a otra cuenta.' });
        return;
      }
    } else if (purpose === 'register') {
      if (db.users.some((u) => normalizePhoneServer(u.phone) === phoneDigits)) {
        res.status(409).json({ error: 'Ya existe una cuenta registrada con ese teléfono. Iniciá sesión.' });
        return;
      }
    } else if (purpose === 'login') {
      const user = db.users.find((u) => normalizePhoneServer(u.phone) === phoneDigits);
      if (!user) {
        res.status(404).json({ error: 'No encontramos una cuenta con ese número de teléfono. Creá tu cuenta primero.' });
        return;
      }
    }

    // Per-user rate limit (authenticated callers) and per-phone rate limit
    if (session?.userId) {
      if (!(await enforceRateLimit(`sms-send-user:${session.userId}`, 5, 600))) {
        res.status(429).json({ error: 'Superaste el límite de SMS para tu cuenta. Probá en 10 minutos.' });
        return;
      }
    }
    if (!(await enforceRateLimit(`sms-send-phone:${phoneDigits}`, 5, 600))) {
      res.status(429).json({ error: 'Superaste el límite de SMS para este número. Probá en 10 minutos.' });
      return;
    }

    const cooldownKey = `sms-cd:${purpose}:${phoneDigits}`;
    const redisWait = await getRedisCooldownSec(cooldownKey);
    const dbWait = getSmsResendWaitSeconds(db, phoneDigits, purpose);
    const waitSec = Math.max(redisWait || 0, dbWait);
    if (waitSec > 0) {
      res.status(429).json({
        error: `Esperá ${waitSec} segundos antes de pedir otro código SMS.`,
        retryAfterSec: waitSec,
      });
      return;
    }

    const providerStatus = getSmsProviderStatus();
    const cooldownSec = Math.floor(SMS_RESEND_COOLDOWN_MS / 1000);
    try {
      if (providerStatus.provider === 'twilio-verify') {
        await sendTwilioVerifyOtp(e164Phone);
        markSmsSentCooldown(db, phoneDigits, purpose);
        await setRedisCooldown(cooldownKey, cooldownSec);
        res.json({
          ok: true,
          maskedPhone: maskPhoneNumber(e164Phone),
          expiresInSec: Math.floor(SMS_OTP_TTL_MS / 1000),
          resendAfterSec: cooldownSec,
          delivery: 'twilio-verify',
        });
        return;
      }

      const code = generateSixDigitCode();
      const dispatched = await dispatchSmsOtp(e164Phone, code, purpose);
      saveSmsOtpChallenge(db, phoneDigits, purpose, code);
      markSmsSentCooldown(db, phoneDigits, purpose);
      await setRedisCooldown(cooldownKey, cooldownSec);
      res.json({
        ok: true,
        maskedPhone: maskPhoneNumber(e164Phone),
        expiresInSec: Math.floor(SMS_OTP_TTL_MS / 1000),
        resendAfterSec: cooldownSec,
        delivery: dispatched.delivery,
        ...(dispatched.previewCode ? { previewCode: dispatched.previewCode } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'No se pudo enviar el SMS.';
      res.status(503).json({ error: message });
    }
  });

  app.post('/api/auth/sms/verify', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!(await enforceRateLimit(`sms-verify-ip:${ip}`, 20, 60))) {
      res.status(429).json({ error: 'Demasiados intentos de verificación. Esperá un minuto.' });
      return;
    }

    const parsed = smsVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ingresá el código de 6 dígitos.' });
      return;
    }

    const { phone, code, purpose } = parsed.data;
    const e164Phone = toE164Phone(phone);
    if (!isStrictE164(e164Phone)) {
      res.status(400).json({
        error: 'Número inválido. Usá formato internacional E.164 (ej. +5491112345678).',
      });
      return;
    }
    const phoneDigits = normalizePhoneServer(e164Phone);

    const db = loadDb();
    const session = getSession(req);

    if (purpose === 'verify-phone') {
      if (!session || session.role !== 'user' || !session.userId) {
        res.status(401).json({ error: 'Sesión requerida.' });
        return;
      }
      const other = db.users.find(
        (u) => u.id !== session.userId && normalizePhoneServer(u.phone) === phoneDigits,
      );
      if (other) {
        res.status(409).json({ error: 'Ese número ya está asociado a otra cuenta.' });
        return;
      }
    }

    if (session?.userId) {
      if (!(await enforceRateLimit(`sms-verify-user:${session.userId}`, 10, 600))) {
        res.status(429).json({ error: 'Demasiados intentos para tu cuenta. Solicitá un nuevo código más tarde.' });
        return;
      }
    }
    if (!(await enforceRateLimit(`sms-verify-phone:${phoneDigits}`, 10, 600))) {
      res.status(429).json({ error: 'Demasiados intentos para este número. Solicitá un nuevo código más tarde.' });
      return;
    }

    const providerStatus = getSmsProviderStatus();
    if (providerStatus.provider === 'twilio-verify') {
      try {
        const check = await checkTwilioVerifyOtp(e164Phone, code);
        if (!check.approved) {
          if (check.status === 'locked') {
            res.status(429).json({
              error: 'Se agotaron los intentos permitidos. Solicitá un nuevo código SMS.',
              attemptsLeft: 0,
            });
            return;
          }
          if (check.status === 'expired') {
            res.status(400).json({
              error: 'El código SMS venció o no fue solicitado. Pedí uno nuevo.',
              attemptsLeft: 0,
            });
            return;
          }
          res.status(401).json({ error: 'Código incorrecto. Revisá el SMS e intentá nuevamente.' });
          return;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'No se pudo validar el código SMS.';
        res.status(503).json({ error: message });
        return;
      }
    } else {
      const result = verifySmsOtpChallenge(db, phoneDigits, purpose, code);
      if (!result.ok) {
        if (result.reason === 'mismatch') {
          res.status(401).json({
            error: `Código incorrecto. Te quedan ${result.attemptsLeft} intento${result.attemptsLeft === 1 ? '' : 's'}.`,
            attemptsLeft: result.attemptsLeft,
          });
          return;
        }
        if (result.reason === 'locked') {
          res.status(429).json({
            error: 'Se agotaron los intentos permitidos. Solicitá un nuevo código SMS.',
            attemptsLeft: 0,
          });
          return;
        }
        res.status(400).json({
          error: 'El código SMS venció o no fue solicitado. Pedí uno nuevo.',
          attemptsLeft: 0,
        });
        return;
      }
    }

    if (purpose === 'register') {
      const smsProofToken = createSmsProofToken(db, phoneDigits, 'register');
      res.json({ ok: true, verified: true, smsProofToken });
      return;
    }

    if (purpose === 'login') {
      const found = db.users.find((u) => normalizePhoneServer(u.phone) === phoneDigits);
      if (!found) {
        res.status(404).json({ error: 'No encontramos una cuenta con ese teléfono.' });
        return;
      }
      found.phoneVerified = true;
      found.failedLoginCount = 0;
      found.lockedUntil = undefined;
      const token = createSessionToken(db, 'user', found.email, found.id);
      saveDb(db);
      res.json({ ok: true, verified: true, token, user: sanitizeUser(found) });
      return;
    }

    // verify-phone
    const authUser = db.users.find((u) => u.id === session?.userId);
    if (!authUser) {
      res.status(401).json({ error: 'Sesión inválida.' });
      return;
    }
    authUser.phone = e164Phone;
    authUser.phoneVerified = true;
    saveDb(db);
    res.json({ ok: true, verified: true, user: sanitizeUser(authUser) });
  });

  app.post('/api/auth/account-status', (_req, res) => {
    res.status(410).json({ error: 'Por seguridad, iniciá sesión con contraseña o código SMS.' });
  });

  app.post('/api/auth/claim-password', (_req, res) => {
    res.status(410).json({ error: 'Por seguridad, iniciá sesión con código SMS y configurá la contraseña desde Ajustes.' });
  });

  app.post('/api/auth/login', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`login:${ip}`, 20, 60_000)) {
      res.status(429).json({ error: 'Demasiados intentos. Esperá un minuto.' });
      return;
    }

    const parsedLogin = loginSchema.safeParse(req.body);
    if (!parsedLogin.success) {
      res.status(400).json({ error: parsedLogin.error.issues[0]?.message || 'Ingresá tu teléfono o correo electrónico.' });
      return;
    }
    const { identifier, password } = parsedLogin.data;

    const db = loadDb();
    const found = findUserByIdentifier(db, identifier);
    if (!found) {
      res.status(401).json({ error: 'Credenciales inválidas.' });
      return;
    }

    if (!found.passwordHash || !found.passwordSalt) {
      res.status(409).json({
        error: 'Esta cuenta todavía no tiene contraseña. Configurala por única vez para entrar.',
        needsPasswordSetup: true,
      });
      return;
    }

    if (found.lockedUntil && found.lockedUntil > Date.now()) {
      const waitMin = Math.max(1, Math.ceil((found.lockedUntil - Date.now()) / 60_000));
      res.status(423).json({
        error: `Cuenta bloqueada temporalmente por seguridad. Probá en ${waitMin} min.`,
      });
      return;
    }

    if (!password) {
      res.status(400).json({ error: 'Ingresá tu contraseña.' });
      return;
    }

    const ok = verifySecretHash(password, found.passwordSalt, found.passwordHash);
    if (!ok) {
      const fails = (found.failedLoginCount || 0) + 1;
      found.failedLoginCount = fails;
      if (fails >= 5) {
        found.lockedUntil = Date.now() + 10 * 60_000;
        found.failedLoginCount = 0;
      }
      saveDb(db);
      res.status(401).json({ error: 'Credenciales inválidas.' });
      return;
    }

    found.failedLoginCount = 0;
    found.lockedUntil = undefined;
    const token = createSessionToken(db, 'user', found.email, found.id);
    saveDb(db);
    res.json({ token, user: sanitizeUser(found) });
  });

  app.get('/api/auth/me', requireUser, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const user = db.users.find((u) => u.id === session.userId);
    if (!user) {
      res.status(401).json({ error: 'Sesión inválida.' });
      return;
    }
    const activeSessions = db.sessions.filter(
      (s) => s.role === 'user' && s.userId === user.id && s.expiresAt > Date.now(),
    ).length;
    res.json({ user: sanitizeUser(user), activeSessions });
  });

  app.post('/api/auth/change-password', requireUser, (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`change-pw:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Demasiados intentos. Esperá un minuto.' });
      return;
    }
    const session = (req as Request & { session: StoredSession }).session;
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
      return;
    }
    const db = loadDb();
    const user = db.users.find((u) => u.id === session.userId);
    if (!user) {
      res.status(401).json({ error: 'Sesión inválida.' });
      return;
    }
    if (user.passwordHash && user.passwordSalt) {
      if (!verifySecretHash(currentPassword, user.passwordSalt, user.passwordHash)) {
        res.status(401).json({ error: 'La contraseña actual no es correcta.' });
        return;
      }
    }
    const { salt, hash } = hashSecret(newPassword);
    user.passwordSalt = salt;
    user.passwordHash = hash;
    revokeAllUserSessions(db, user.id);
    const nextToken = createSessionToken(db, 'user', user.email, user.id);
    saveDb(db);
    res.json({ ok: true, token: nextToken });
  });

  app.post('/api/auth/logout-all', requireUser, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const revoked = session.userId ? revokeAllUserSessions(db, session.userId) : 0;
    res.json({ ok: true, revoked });
  });

  app.post('/api/auth/register', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`register:${ip}`, 15, 60_000)) {
      res.status(429).json({ error: 'Demasiados intentos. Esperá un minuto.' });
      return;
    }

    const name = String(req.body?.name || '').trim();
    const phone = String(req.body?.phone || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const smsProofToken = String(req.body?.smsProofToken || '').trim();
    const accountType: 'Persona' | 'Comercio' =
      req.body?.accountType === 'Comercio' ? 'Comercio' : 'Persona';

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Ingresá tu nombre completo.' });
      return;
    }
    const e164Phone = toE164Phone(phone);
    if (!isStrictE164(e164Phone)) {
      res.status(400).json({ error: 'Ingresá un número de teléfono válido en formato E.164 (ej. +5491112345678).' });
      return;
    }
    const phoneDigits = normalizePhoneServer(e164Phone);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      res.status(400).json({ error: 'Ingresá un correo electrónico válido.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Elegí una contraseña de al menos 8 caracteres.' });
      return;
    }

    const db = loadDb();
    if (!consumeSmsProofToken(db, smsProofToken, phoneDigits, 'register')) {
      res.status(400).json({
        error: 'Primero verificá tu número de teléfono con el código SMS de 6 dígitos.',
      });
      return;
    }
    if (db.users.some((u) => u.email.toLowerCase() === email)) {
      res.status(409).json({ error: 'Ya existe una cuenta registrada con ese correo electrónico.' });
      return;
    }
    if (db.users.some((u) => normalizePhoneServer(u.phone) === phoneDigits)) {
      res.status(409).json({ error: 'Ya existe una cuenta registrada con ese teléfono.' });
      return;
    }

    let createdBusiness: Business | undefined;
    let updatedParentBranch: { parentId: string; branch: Business['branches'][0] } | undefined;

    if (accountType === 'Comercio') {
      const bd = req.body?.businessData || {};
      const businessName = String(bd.businessName || '').trim();
      const rubro = String(bd.rubro || 'Servicios').trim();
      const city = String(bd.city || 'CABA').trim();
      const neighborhood = String(bd.neighborhood || '').trim();
      const isNewBranch = Boolean(bd.isNewBranch);
      const branchName = String(bd.branchName || '').trim();
      const slug = slugifyServer(String(bd.slug || ''));

      if (!businessName) {
        res.status(400).json({ error: 'Ingresá el nombre del comercio.' });
        return;
      }
      if (!neighborhood) {
        res.status(400).json({ error: 'Indicá el barrio o localidad del comercio.' });
        return;
      }
      if (slug.length < 3) {
        res.status(400).json({ error: 'El slug debe tener al menos 3 caracteres.' });
        return;
      }
      if (db.businesses.some((b) => b.slug.toLowerCase() === slug.toLowerCase())) {
        res.status(409).json({
          error: `El slug "tousapp.com.ar/${slug}" ya está en uso. Debe ser único.`,
        });
        return;
      }

      const normName = normalizeText(businessName);
      const matching = db.businesses.filter((b) => normalizeText(b.name) === normName);

      if (matching.length > 0) {
        if (!isNewBranch) {
          res.status(409).json({
            error: `Ya existe "${matching[0].name}". Marcá que es otra sucursal distinta para continuar.`,
          });
          return;
        }
        if (!branchName) {
          res.status(400).json({ error: 'Indicá el nombre de la nueva sucursal.' });
          return;
        }
        const existingBranches = matching.flatMap((b) => b.branches);
        const branchConflict = existingBranches.some(
          (br) =>
            normalizeText(br.name) === normalizeText(branchName) ||
            normalizeText(br.neighborhood) === normalizeText(neighborhood),
        );
        if (branchConflict) {
          res.status(409).json({
            error: 'Ya existe una sucursal con ese nombre o en ese mismo barrio.',
          });
          return;
        }
      }

      const branchLabel = branchName || `Sucursal ${neighborhood}`;
      const newBranch = {
        id: `br-${Date.now()}`,
        name: branchLabel,
        address: `${neighborhood}, ${city}`,
        neighborhood,
        city,
        distanceKm: 1.2,
        hours: 'Lun a Sáb · 09:00 a 19:00',
      };

      createdBusiness = {
        id: `biz-${Date.now()}`,
        slug,
        name: matching.length > 0 && isNewBranch ? `${businessName} · ${branchLabel}` : businessName,
        rubro,
        tagline:
          matching.length > 0 && isNewBranch
            ? `Nueva sucursal en ${neighborhood}`
            : `${rubro} local en ${neighborhood}`,
        description:
          matching.length > 0 && isNewBranch
            ? `Sucursal ${branchLabel} de ${businessName}, con enlace propio tousapp.com.ar/${slug}.`
            : `Comercio registrado por ${name}. Configurá tus productos, servicios y alias desde Ajustes.`,
        city,
        neighborhood,
        distanceKm: 1.2,
        verified: false,
        featured: false,
        rating: 5.0,
        reviewCount: 0,
        responseTimeLabel: '~5 min',
        deliveredCount: 0,
        memberSince: '2026',
        openToday: true,
        coverImage: getPublicCover(rubro),
        autoReplyMode: 'device',
        offersBookings: true,
        branches: [newBranch],
        products: [],
        services: [],
        paymentMethods: [
          {
            id: `pm-${Date.now()}`,
            entity: 'Mercado Pago',
            holder: name,
            alias: `${slug.replace(/-/g, '.')}.mp`,
            cvuOrCbu: '0000003100000000000000',
            depositAmount: 5000,
            qrLabel: `QR ${businessName}`,
            updatedAt: '2026-12-28',
          },
        ],
        bookingSlots: [],
        reviews: [],
      };

      if (matching.length > 0 && isNewBranch) {
        updatedParentBranch = { parentId: matching[0].id, branch: newBranch };
      }
    }

    const { salt: userSalt, hash: userHash } = hashSecret(password);
    const newUser = {
      id: `usr-${Date.now()}`,
      name,
      phone: e164Phone,
      phoneVerified: true,
      email,
      accountType,
      businessId: createdBusiness?.id,
      createdAt: new Date().toISOString(),
      passwordSalt: userSalt,
      passwordHash: userHash,
    };

    if (createdBusiness) {
      if (updatedParentBranch) {
        db.businesses = db.businesses.map((b) =>
          b.id === updatedParentBranch!.parentId
            ? { ...b, branches: [...b.branches, updatedParentBranch!.branch] }
            : b,
        );
      }
      db.businesses = [createdBusiness, ...db.businesses];
      db.businessPlans[createdBusiness.id] = 'inicial';
    }

    if (isPostgresReady()) {
      try {
        const prisma = getPrisma();
        await prisma.$transaction(async (tx) => {
          await tx.user.upsert({
            where: { id: newUser.id },
            create: {
              id: newUser.id,
              name: newUser.name,
              email: newUser.email,
              phone: newUser.phone,
              passwordHash: newUser.passwordHash,
              accountType: newUser.accountType,
              role: newUser.accountType === 'Comercio' ? 'merchant' : 'user',
              businessId: newUser.businessId,
              emailVerified: false,
            },
            update: {},
          });
          if (createdBusiness) {
            await tx.business.upsert({
              where: { id: createdBusiness.id },
              create: {
                id: createdBusiness.id,
                ownerId: newUser.id,
                slug: createdBusiness.slug,
                name: createdBusiness.name,
                rubro: createdBusiness.rubro,
                tagline: createdBusiness.tagline,
                description: createdBusiness.description,
                city: createdBusiness.city,
                neighborhood: createdBusiness.neighborhood,
                verified: false,
                featured: false,
                suspended: false,
                planId: 'inicial',
                coverImage: createdBusiness.coverImage,
              },
              update: {},
            });
          }
        });
      } catch (error) {
        console.error('[auth] Could not persist account in PostgreSQL.', error);
        res.status(503).json({ error: 'No se pudo guardar la cuenta. Intentá nuevamente.' });
        return;
      }
    }

    db.users = [newUser, ...db.users];
    const token = createSessionToken(db, 'user', newUser.email, newUser.id);
    saveDb(db);

    res.status(201).json({ token, user: sanitizeUser(newUser), business: createdBusiness });
  });

  app.post('/api/auth/logout', (req, res) => {
    const db = loadDb();
    revokeSessionToken(db, getBearerToken(req));
    res.json({ ok: true });
  });

  // Create an order from server-owned products or an available booking slot.
  app.post('/api/orders', requireUser, (req, res) => {
    const parsed = orderCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'El pedido no es válido.' });
      return;
    }
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const user = db.users.find((candidate) => candidate.id === session.userId);
    const business = db.businesses.find(
      (candidate) => candidate.id === parsed.data.businessId && !db.suspendedBusinessIds.includes(candidate.id),
    );
    if (!user || !business) {
      res.status(404).json({ error: 'Comercio no disponible.' });
      return;
    }

    let summary = '';
    let totalAmount = 0;
    let depositAmount: number | undefined;
    const order = parsed.data;
    if ('items' in order) {
      const lines = order.items.map((line) => {
        const product = business.products.find((candidate) => candidate.id === line.productId);
        if (!product || product.stock < line.quantity) return null;
        totalAmount += product.price * line.quantity;
        return `${line.quantity}× ${product.name}${line.size ? ` (${line.size})` : ''}`;
      });
      if (lines.some((line) => line === null)) {
        res.status(409).json({ error: 'Algún producto ya no está disponible o no tiene stock suficiente.' });
        return;
      }
      summary = lines.join(' · ');
      for (const line of order.items) {
        const product = business.products.find((candidate) => candidate.id === line.productId);
        if (product) product.stock -= line.quantity;
      }
      depositAmount = business.paymentMethods?.[0]?.depositAmount;
    } else {
      const bookingSlotId = 'bookingSlotId' in order ? order.bookingSlotId : '';
      const slot = business.bookingSlots.find((candidate) => candidate.id === bookingSlotId);
      if (!slot || slot.bookedBy) {
        res.status(409).json({ error: 'Ese horario ya no está disponible.' });
        return;
      }
      slot.bookedBy = user.name.split(' ')[0];
      summary = `${slot.serviceName} · ${slot.dateLabel} ${slot.time}`;
      totalAmount = slot.price;
      depositAmount = slot.depositAmount;
    }

    const createdAt = Date.now();
    const purchase: ActivityItem = {
      id: `${order.kind === 'pedido' ? 'PED' : 'TUR'}-${crypto.randomUUID()}`,
      direction: 'compra',
      kind: order.kind,
      businessId: business.id,
      businessName: business.name,
      counterpartyName: business.name,
      summary,
      totalAmount,
      depositAmount,
      status: 'Pendiente',
      createdAt,
      dateLabel: 'Ahora',
      canCancelByRegret: order.kind === 'pedido',
    };
    const sale: ActivityItem = {
      ...purchase,
      id: `sale-${user.id}-${purchase.id}`,
      direction: 'venta',
      counterpartyName: user.name,
      customerUserId: user.id,
      sourceActivityId: purchase.id,
    };
    user.workspace = {
      activity: [purchase, ...(user.workspace?.activity || []).filter((item) => item.id !== purchase.id)],
      favorites: user.workspace?.favorites || [],
      securityNotices: user.workspace?.securityNotices || [],
      contacts: user.workspace?.contacts || [],
    };
    db.activity.unshift(sale);
    saveDb(db);
    res.status(201).json({ purchase });
  });

  app.post('/api/orders/:activityId/payment-notice', requireUser, (req, res) => {
    const parsed = paymentNoticeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'El aviso de pago o el comprobante no son válidos.' });
      return;
    }
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const user = db.users.find((candidate) => candidate.id === session.userId);
    const sale = db.activity.find((item) =>
      item.direction === 'venta' &&
      item.sourceActivityId === req.params.activityId &&
      item.customerUserId === session.userId,
    );
    if (!user || !sale) {
      res.status(404).json({ error: 'No encontramos ese pedido o turno.' });
      return;
    }
    if (sale.paymentReceived) {
      res.status(409).json({ error: 'El comercio ya confirmó el pago completo.' });
      return;
    }

    sale.paymentNotified = true;
    sale.paymentMethodLabel = parsed.data.methodLabel;
    sale.receiptFileName = parsed.data.receiptFileName;
    sale.receiptDataUrl = parsed.data.receiptDataUrl;
    const purchase = user.workspace?.activity.find((item) => item.id === req.params.activityId);
    if (purchase) {
      purchase.paymentNotified = true;
      purchase.paymentMethodLabel = sale.paymentMethodLabel;
      purchase.receiptFileName = sale.receiptFileName;
      purchase.receiptDataUrl = sale.receiptDataUrl;
    }
    saveDb(db);
    res.json({ ok: true });
  });

  // ==================== USER WORKSPACE SYNC ====================
  app.post('/api/chats', requireUser, async (req, res) => {
    const parsed = chatCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Comercio inválido.' });
      return;
    }
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const user = db.users.find((candidate) => candidate.id === session.userId);
    const business = db.businesses.find(
      (candidate) => candidate.id === parsed.data.businessId && !db.suspendedBusinessIds.includes(candidate.id),
    );
    if (!user || !business) {
      res.status(404).json({ error: 'Comercio no disponible.' });
      return;
    }

    if (isPostgresReady()) {
      const prisma = getPrisma();
      const persistedBusiness = await prisma.business.upsert({
        where: { id: business.id },
        create: {
          id: business.id,
          slug: business.slug,
          name: business.name,
          rubro: business.rubro,
          tagline: business.tagline,
          description: business.description,
          city: business.city,
          neighborhood: business.neighborhood,
          verified: business.verified,
          featured: business.featured,
          suspended: db.suspendedBusinessIds.includes(business.id),
          planId: db.businessPlans[business.id] || 'inicial',
          coverImage: business.coverImage,
        },
        update: {},
      });
      if (persistedBusiness.suspended) {
        res.status(404).json({ error: 'Comercio no disponible.' });
        return;
      }
      const existing = await prisma.chatThread.findFirst({
        where: { businessId: business.id, members: { some: { userId: user.id } } },
        include: { messages: { orderBy: { createdAt: 'asc' }, take: 100 } },
      });
      if (existing) {
        res.json({ chat: {
          id: existing.id, businessId: business.id, businessName: business.name,
          businessRubro: business.rubro, lastTimestamp: existing.lastMessageAt.toISOString(),
          unreadCount: 0, messages: existing.messages.map((message) => ({
            id: message.id, sender: message.senderId === user.id ? 'me' : 'them',
            senderId: message.senderId, text: decryptMessage(message),
            timestamp: message.createdAt.toISOString(),
          })),
        } });
        return;
      }
      const memberIds = [...new Set([user.id, persistedBusiness.ownerId].filter((id): id is string => Boolean(id)))];
      const chat = await prisma.chatThread.create({
        data: {
          businessId: business.id,
          title: business.name,
          subtitle: business.rubro,
          members: { create: memberIds.map((userId) => ({ userId })) },
        },
        include: { messages: true },
      });
      res.status(201).json({ chat: {
        id: chat.id, businessId: business.id, businessName: business.name,
        businessRubro: business.rubro, lastTimestamp: chat.lastMessageAt.toISOString(),
        unreadCount: 0, messages: [],
      } });
      return;
    }

    const existing = db.chats.find(
      (chat) => chat.businessId === business.id && chat.participantIds?.includes(user.id),
    );
    if (existing) {
      res.json({ chat: existing });
      return;
    }
    const owner = db.users.find((candidate) => candidate.businessId === business.id);
    const chat = {
      id: crypto.randomUUID(),
      participantIds: [...new Set([user.id, owner?.id].filter((id): id is string => Boolean(id)))],
      title: business.name,
      subtitle: business.rubro,
      initials: business.name.slice(0, 2).toUpperCase(),
      avatarTone: 'violet',
      isBusiness: true,
      businessId: business.id,
      verified: business.verified,
      e2eeStatus: 'server-auto' as const,
      lastTimestamp: new Date().toISOString(),
      unreadCount: 0,
      messages: [],
    };
    db.chats = [chat, ...db.chats];
    saveDb(db);
    res.status(201).json({ chat });
  });

  app.post('/api/chats/:chatId/messages', requireUser, async (req, res) => {
    const parsed = socketMessageSchema.safeParse({ ...req.body, chatId: req.params.chatId });
    if (!parsed.success) {
      res.status(400).json({ error: 'Mensaje inválido.' });
      return;
    }
    if (!isPostgresReady()) {
      res.status(503).json({ error: 'El chat requiere la base de datos disponible.' });
      return;
    }
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const author = db.users.find((candidate) => candidate.id === session.userId);
    const prisma = getPrisma();
    const chat = await prisma.chatThread.findFirst({
      where: { id: parsed.data.chatId, members: { some: { userId: session.userId } } },
      select: { id: true },
    });
    if (!chat) {
      res.status(404).json({ error: 'Conversación no encontrada.' });
      return;
    }
    const duplicate = await prisma.message.findUnique({ where: { clientTempId: parsed.data.clientTempId } });
    if (duplicate) {
      if (duplicate.chatId !== chat.id || duplicate.senderId !== session.userId) {
        res.status(409).json({ error: 'Identificador de mensaje inválido.' });
        return;
      }
      res.json({ message: {
        id: duplicate.id, clientTempId: duplicate.clientTempId,
        senderId: session.userId, senderName: author?.name || 'Usuario',
        text: decryptMessage(duplicate), timestamp: duplicate.createdAt.toISOString(),
      } });
      return;
    }
    const encrypted = encryptMessage(parsed.data.text);
    const message = await prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          chatId: chat.id,
          senderId: session.userId,
          senderRole: 'user',
          clientTempId: parsed.data.clientTempId,
          ...encrypted,
        },
      });
      await tx.chatThread.update({ where: { id: chat.id }, data: { lastMessageAt: created.createdAt } });
      return {
        id: created.id, clientTempId: created.clientTempId,
        senderId: session.userId, senderName: author?.name || 'Usuario',
        text: parsed.data.text, timestamp: created.createdAt.toISOString(),
      };
    });
    res.status(201).json({ message });
  });

  app.put('/api/workspace/sync', requireUser, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const authUser = db.users.find((u) => u.id === session.userId);
    if (!authUser) {
      res.status(401).json({ error: 'Sesión inválida.' });
      return;
    }
    const parsedSync = workspaceSyncSchema.safeParse(req.body || {});
    if (!parsedSync.success) {
      res.status(400).json({ error: 'Estructura de sincronización inválida.' });
      return;
    }
    const { chats, activity, contacts, favorites, securityNotices, businesses } = parsedSync.data;
    const incomingActivity = activity as unknown as ActivityItem[] | undefined;

    authUser.workspace = {
      activity: authUser.workspace?.activity || [],
      favorites: favorites || authUser.workspace?.favorites || [],
      securityNotices: securityNotices as unknown as SecurityNotice[] || authUser.workspace?.securityNotices || [],
      contacts: contacts || authUser.workspace?.contacts || [],
    };

    // A merchant can update order states only for sales attached to their own business.
    if (incomingActivity && authUser.accountType === 'Comercio' && authUser.businessId) {
      const allowedStatuses = new Set(['Pendiente', 'Aceptado', 'En proceso', 'Entregado', 'Rechazado', 'Cancelado']);
      for (const incoming of incomingActivity) {
        if (incoming.direction !== 'venta' || !allowedStatuses.has(incoming.status)) continue;
        const sale = db.activity.find(
          (item) => item.id === incoming.id && item.direction === 'venta' && item.businessId === authUser.businessId,
        );
        if (!sale) continue;
        if (incoming.status === 'Aceptado' && !incoming.depositReceived && !incoming.paymentReceived) continue;
        if ((incoming.status === 'En proceso' || incoming.status === 'Entregado') && !sale.depositReceived && !sale.paymentReceived && !incoming.depositReceived && !incoming.paymentReceived) continue;
        sale.status = incoming.status;
        sale.depositReceived = incoming.depositReceived === true || sale.depositReceived;
        sale.paymentReceived = incoming.paymentReceived === true || sale.paymentReceived;
        if (sale.depositReceived || sale.paymentReceived) sale.paymentNotified = false;
        const buyer = db.users.find((user) => user.id === sale.customerUserId);
        const purchase = buyer?.workspace?.activity.find((item) => item.id === sale.sourceActivityId);
        if (purchase) {
          purchase.status = sale.status;
          purchase.depositReceived = sale.depositReceived;
          purchase.paymentReceived = sale.paymentReceived;
          purchase.paymentNotified = sale.paymentNotified;
          purchase.paymentMethodLabel = sale.paymentMethodLabel;
          purchase.receiptFileName = sale.receiptFileName;
          purchase.receiptDataUrl = sale.receiptDataUrl;
        }
      }
    }

    if (incomingActivity) {
      const purchases = incomingActivity
        .filter((item) => item.direction !== 'venta')
        .filter((item) => (item.kind === 'pedido' || item.kind === 'turno') && db.businesses.some((business) => business.id === item.businessId));
      authUser.workspace.activity = purchases.map((item) => {
        const { customerUserId: _customerUserId, sourceActivityId: _sourceActivityId, ...purchase } = item;
        const linkedSale = db.activity.find(
          (sale) => sale.direction === 'venta' && sale.customerUserId === authUser.id && sale.sourceActivityId === item.id,
        );
        return linkedSale
          ? {
              ...purchase,
              status: linkedSale.status,
              paymentNotified: linkedSale.paymentNotified,
              depositReceived: linkedSale.depositReceived,
              paymentReceived: linkedSale.paymentReceived,
              paymentMethodLabel: linkedSale.paymentMethodLabel,
              receiptFileName: linkedSale.receiptFileName,
              receiptDataUrl: linkedSale.receiptDataUrl,
            }
          : { ...purchase, direction: 'compra' };
      });

    }

    // Chat state is server-owned and can only change through membership-checked APIs.
    void chats;

    // Catalog and product promotion controls are accepted only for the signed-in merchant's own business.
    if (businesses && authUser.accountType === 'Comercio' && authUser.businessId) {
      const incomingOwn = (businesses as unknown as Business[]).find((b) => b.id === authUser.businessId);
      const existingOwn = db.businesses.find((business) => business.id === authUser.businessId);
      if (incomingOwn && existingOwn) {
        db.businesses = db.businesses.map((prev) => {
          if (prev.id !== authUser.businessId) return prev;
          return {
            ...incomingOwn,
            products: Array.isArray(incomingOwn.products)
              ? incomingOwn.products.map((product) => ({ ...product, businessId: prev.id }))
              : prev.products,
            services: Array.isArray(incomingOwn.services)
              ? incomingOwn.services.map((service) => ({ ...service, businessId: prev.id }))
              : prev.services,
            id: prev.id,
            slug: prev.slug,
            verified: prev.verified,
            featured: Boolean(incomingOwn.featured),
            featuredDays: incomingOwn.featured
              ? Math.max(1, Math.min(90, Number(incomingOwn.featuredDays) || 7))
              : undefined,
            featuredPlanLabel: incomingOwn.featured ? 'Publicidad' : undefined,
          };
        });
      }
    }

    saveDb(db);
    res.json({ ok: true });
  });

  // ==================== PUBLIC / USER QUEUE SUBMISSIONS ====================
  app.post('/api/reports', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`reports:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Demasiados reportes enviados. Esperá un minuto.' });
      return;
    }
    const parsedReport = reportSchema.safeParse(req.body);
    if (!parsedReport.success) {
      res.status(400).json({ error: 'Datos de denuncia inválidos.' });
      return;
    }
    const db = loadDb();
    const businessId = parsedReport.data.businessId;
    const business = db.businesses.find((b) => b.id === businessId);
    if (!business) {
      res.status(404).json({ error: 'Comercio no encontrado.' });
      return;
    }
    const reporterName = String(req.body?.reporterName || 'Usuario').trim().slice(0, 80);
    const reason = String(req.body?.reason || 'Denuncia enviada desde ficha').trim().slice(0, 120);
    const detail = String(req.body?.detail || '').trim().slice(0, 600);

    const report = {
      id: `REP-${Math.floor(920 + Math.random() * 75)}`,
      businessId: business.id,
      businessName: business.name,
      reporterName,
      reason,
      detail: detail || `${reporterName} reportó a ${business.name} desde la app.`,
      createdAt: nowArLabel(),
      severity: 'Media' as const,
      status: 'Abierta' as const,
    };

    db.moderationReports = [report, ...db.moderationReports];
    saveDb(db);
    res.status(201).json({ report });
  });

  app.post('/api/verifications', requireUser, (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`verif:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Demasiadas solicitudes. Esperá un minuto.' });
      return;
    }
    const parsedVerif = verificationSchema.safeParse(req.body);
    if (!parsedVerif.success) {
      res.status(400).json({ error: 'Datos de verificación inválidos.' });
      return;
    }
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const authUser = db.users.find((u) => u.id === session.userId);
    const businessId = parsedVerif.data.businessId;
    if (!authUser?.businessId || authUser.businessId !== businessId) {
      res.status(403).json({ error: 'Solo podés verificar tu propio comercio.' });
      return;
    }
    const ownerName = String(req.body?.ownerName || '').trim().slice(0, 100);
    const cuitOrDni = String(req.body?.cuitOrDni || '20-34918273-4').trim().slice(0, 32);
    const business = db.businesses.find((b) => b.id === businessId);
    if (!business) {
      res.status(404).json({ error: 'Comercio no encontrado.' });
      return;
    }

    const request = {
      id: `VER-${Math.floor(310 + Math.random() * 600)}`,
      businessId: business.id,
      businessName: business.name,
      ownerName: ownerName || 'Titular',
      cuitOrDni,
      city: business.city,
      submittedAt: nowArLabel(),
      status: 'Pendiente' as const,
      docsChecked: { identity: true, taxProof: true, aliasOwnership: true },
      reviewerNote: 'Enviado desde la app para revisión humana.',
    };

    db.verificationRequests = [
      request,
      ...db.verificationRequests.filter((r) => r.businessId !== business.id || r.status === 'Aprobada'),
    ];
    saveDb(db);
    res.status(201).json({ request });
  });

  app.post('/api/billing/request', requireUser, (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`billing:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Demasiadas solicitudes. Esperá un minuto.' });
      return;
    }
    const parsedBill = billingRequestSchema.safeParse(req.body);
    if (!parsedBill.success) {
      res.status(400).json({ error: 'Solicitud de plan inválida.' });
      return;
    }
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const authUser = db.users.find((u) => u.id === session.userId);
    const businessId = parsedBill.data.businessId;
    if (!authUser?.businessId || authUser.businessId !== businessId) {
      res.status(403).json({ error: 'Solo podés solicitar planes para tu propio comercio.' });
      return;
    }
    const planName = String(req.body?.planName || '').trim();
    const business = db.businesses.find((b) => b.id === businessId);
    const plan = PLANS.find((p) => p.name === planName);
    if (!business || !plan || plan.monthlyPrice <= 0) {
      res.status(400).json({ error: 'Solicitud de plan inválida.' });
      return;
    }

    const record = {
      id: `FAC-${Math.floor(1490 + Math.random() * 500)}`,
      businessId: business.id,
      businessName: business.name,
      kind: 'Plan mensual' as const,
      description: `Upgrade solicitado desde app: ${plan.name}`,
      amount: plan.monthlyPrice,
      planId: plan.id,
      paymentRef: `PEND-${Math.floor(10000 + Math.random() * 89999)}`,
      submittedAt: nowArLabel(),
      status: 'Pendiente' as const,
    };

    db.billingRecords = [record, ...db.billingRecords];
    saveDb(db);
    res.status(201).json({ record });
  });

  // ==================== ADMIN AUTH & CONSOLE ROUTES ====================
  app.get('/api/admin/status', (_req, res) => {
    const db = loadDb();
    const envPass = getConfiguredAdminPasscode();
    res.json({
      configured: Boolean(envPass || db.adminAuth.hash || IS_PROD),
      envOverride: Boolean(envPass),
      adminEmail: getAuthorizedAdminEmail(),
    });
  });

  // First-run atomic claim when ADMIN_PASSCODE env var is not configured
  app.post('/api/admin/bootstrap', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`admin-boot:${ip}`, 5, 60_000)) {
      res.status(429).json({ error: 'Demasiados intentos. Esperá un minuto.' });
      return;
    }
    const envPass = getConfiguredAdminPasscode();
    if (IS_PROD) {
      res.status(403).json({ error: 'En producción configurá ADMIN_PASSCODE antes de habilitar el acceso admin.' });
      return;
    }
    if (envPass) {
      res.status(409).json({ error: 'La clave de administrador ya está definida por entorno.' });
      return;
    }
    const db = loadDb();
    if (db.adminAuth.hash) {
      res.status(409).json({ error: 'La clave de administrador ya fue configurada.' });
      return;
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (email !== getAuthorizedAdminEmail()) {
      res.status(403).json({ error: 'Correo no autorizado como administrador.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'La clave debe tener al menos 8 caracteres.' });
      return;
    }

    const { salt, hash } = hashSecret(password);
    db.adminAuth = {
      email,
      salt,
      hash,
      claimedAt: new Date().toISOString(),
    };
    appendAudit(
      db,
      email,
      'Clave admin creada',
      'Consola administrativa',
      'Configuración inicial de contraseña del administrador (hash scrypt).',
    );
    const token = createSessionToken(db, 'admin', email);
    saveDb(db);

    res.status(201).json({ token, adminEmail: email });
  });

  app.post('/api/admin/login', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`admin-login:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Demasiados intentos. Esperá un minuto.' });
      return;
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (email !== getAuthorizedAdminEmail()) {
      res.status(403).json({ error: 'Correo no autorizado.' });
      return;
    }

    const db = loadDb();
    const envPass = getConfiguredAdminPasscode();

    let valid = false;
    if (envPass) {
      valid = timingSafeEqualString(password, envPass);
    } else if (db.adminAuth.salt && db.adminAuth.hash) {
      valid = verifySecretHash(password, db.adminAuth.salt, db.adminAuth.hash);
    } else {
      res.status(409).json({ error: 'Todavía no configuraste la clave inicial del administrador.' });
      return;
    }

    if (!valid) {
      res.status(401).json({ error: 'Clave incorrecta.' });
      return;
    }

    const token = createSessionToken(db, 'admin', email);
    res.json({ token, adminEmail: email });
  });

  app.post('/api/admin/logout', (req, res) => {
    const db = loadDb();
    revokeSessionToken(db, getBearerToken(req));
    res.json({ ok: true });
  });

  app.get('/api/admin/overview', requireAdmin, (_req, res) => {
    const db = loadDb();
    res.json({
      businesses: db.businesses,
      suspendedBusinessIds: db.suspendedBusinessIds,
      businessPlans: db.businessPlans,
      verificationRequests: db.verificationRequests,
      moderationReports: db.moderationReports,
      billingRecords: db.billingRecords,
      securityNotices: db.securityNotices,
      auditLog: db.auditLog,
      globalSettings: db.globalSettings,
    });
  });

  app.patch('/api/admin/businesses/:id', requireAdmin, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const id = String(req.params.id);
    const biz = db.businesses.find((b) => b.id === id);
    if (!biz) {
      res.status(404).json({ error: 'Comercio no encontrado.' });
      return;
    }

    const action = String(req.body?.action || '');
    if (action === 'toggle-verify') {
      biz.verified = !biz.verified;
      appendAudit(
        db,
        session.email,
        biz.verified ? 'Verificación otorgada' : 'Verificación quitada',
        biz.name,
        'Estado de verificación actualizado desde servidor.',
      );
    } else if (action === 'toggle-suspend') {
      const exists = db.suspendedBusinessIds.includes(id);
      db.suspendedBusinessIds = exists
        ? db.suspendedBusinessIds.filter((x) => x !== id)
        : [...db.suspendedBusinessIds, id];
      appendAudit(
        db,
        session.email,
        exists ? 'Comercio reactivado' : 'Comercio suspendido',
        biz.name,
        exists ? 'Comercio visible nuevamente en Buscar.' : 'Comercio oculto en Buscar.',
      );
    } else if (action === 'change-plan') {
      const planId = req.body?.planId as BusinessPlanId;
      if (!['inicial', 'pro', 'negocio'].includes(planId)) {
        res.status(400).json({ error: 'Plan inválido.' });
        return;
      }
      db.businessPlans[id] = planId;
      appendAudit(db, session.email, 'Plan actualizado', biz.name, `Nuevo plan: ${planId}.`);
    } else if (action === 'toggle-featured') {
      const days = Math.max(1, Math.min(90, Number(req.body?.days) || 7));
      biz.featured = !biz.featured;
      biz.featuredDays = biz.featured ? days : undefined;
      biz.featuredPlanLabel = biz.featured ? 'Publicidad' : undefined;
      appendAudit(
        db,
        session.email,
        biz.featured ? 'Destacado activado' : 'Destacado quitado',
        biz.name,
        biz.featured ? `Publicidad por ${days} días.` : 'Se quitó la publicidad.',
      );
    } else if (action === 'clear-alias-alert') {
      biz.aliasChangedRecently = false;
      appendAudit(
        db,
        session.email,
        'Alerta alias cerrada',
        biz.name,
        'Titularidad confirmada y alerta de 48 h removida.',
      );
    } else {
      res.status(400).json({ error: 'Acción inválida.' });
      return;
    }

    saveDb(db);
    res.json({ ok: true, business: biz, suspendedBusinessIds: db.suspendedBusinessIds, businessPlans: db.businessPlans, auditLog: db.auditLog });
  });

  app.patch('/api/admin/verifications/:id', requireAdmin, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const id = String(req.params.id);
    const vReq = db.verificationRequests.find((r) => r.id === id);
    if (!vReq) {
      res.status(404).json({ error: 'Solicitud no encontrada.' });
      return;
    }

    if (req.body?.toggleDoc && !['identity', 'taxProof', 'aliasOwnership'].includes(req.body.toggleDoc)) {
      res.status(400).json({ error: 'Documento inválido.' });
      return;
    }
    if (req.body?.toggleDoc) {
      const k = req.body.toggleDoc as 'identity' | 'taxProof' | 'aliasOwnership';
      vReq.docsChecked[k] = !vReq.docsChecked[k];
    }

    if (req.body?.status) {
      const status = req.body.status as VerificationStatus;
      if (!['Pendiente', 'Aprobada', 'Corrección pedida', 'Rechazada'].includes(status)) {
        res.status(400).json({ error: 'Estado de verificación inválido.' });
        return;
      }
      vReq.status = status;
      if (typeof req.body.note === 'string') vReq.reviewerNote = req.body.note.slice(0, 400);
      const biz = db.businesses.find((b) => b.id === vReq.businessId);
      if (biz && status === 'Aprobada') biz.verified = true;
      if (biz && status === 'Rechazada') biz.verified = false;
      appendAudit(
        db,
        session.email,
        `Verificación ${status.toLowerCase()}`,
        vReq.businessName,
        vReq.reviewerNote || `Estado: ${status}`,
      );
    }

    saveDb(db);
    res.json({ ok: true, verificationRequests: db.verificationRequests, businesses: db.businesses, auditLog: db.auditLog });
  });

  app.patch('/api/admin/reports/:id', requireAdmin, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const id = String(req.params.id);
    const rep = db.moderationReports.find((r) => r.id === id);
    if (!rep) {
      res.status(404).json({ error: 'Reporte no encontrado.' });
      return;
    }
    const status = req.body?.status as ReportStatus;
    if (!['Abierta', 'En revisión', 'Resuelta', 'Descartada'].includes(status)) {
      res.status(400).json({ error: 'Estado de reporte inválido.' });
      return;
    }
    rep.status = status;
    if (typeof req.body?.note === 'string') rep.resolutionNote = req.body.note.slice(0, 400);
    appendAudit(
      db,
      session.email,
      `Reporte ${status.toLowerCase()}`,
      rep.businessName,
      rep.resolutionNote || `${rep.id}: ${status}`,
    );
    saveDb(db);
    res.json({ ok: true, moderationReports: db.moderationReports, auditLog: db.auditLog });
  });

  app.patch('/api/admin/billing/:id', requireAdmin, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const id = String(req.params.id);
    const rec = db.billingRecords.find((r) => r.id === id);
    if (!rec) {
      res.status(404).json({ error: 'Registro no encontrado.' });
      return;
    }
    const status = req.body?.status as BillingStatus;
    if (!['Pendiente', 'Aprobado', 'Rechazado'].includes(status)) {
      res.status(400).json({ error: 'Estado de pago inválido.' });
      return;
    }
    rec.status = status;
    if (status === 'Aprobado') {
      if (rec.planId) db.businessPlans[rec.businessId] = rec.planId;
      if (rec.kind === 'Destacado' && rec.featuredDays) {
        const biz = db.businesses.find((b) => b.id === rec.businessId);
        if (biz) {
          biz.featured = true;
          biz.featuredDays = rec.featuredDays;
          biz.featuredPlanLabel = 'Publicidad';
        }
      }
    }
    appendAudit(
      db,
      session.email,
      `Pago ${status.toLowerCase()}`,
      rec.businessName,
      `${rec.id}: ${rec.description} (${formatARS(rec.amount)})`,
    );
    saveDb(db);
    res.json({
      ok: true,
      billingRecords: db.billingRecords,
      businesses: db.businesses,
      businessPlans: db.businessPlans,
      auditLog: db.auditLog,
    });
  });

  app.patch('/api/admin/settings', requireAdmin, (req, res) => {
    const session = (req as Request & { session: StoredSession }).session;
    const db = loadDb();
    const patch = req.body || {};
    if (typeof patch.allowFeaturedCampaigns === 'boolean') {
      db.globalSettings.allowFeaturedCampaigns = patch.allowFeaturedCampaigns;
    }
    if (typeof patch.allowServerAutoReplies === 'boolean') {
      db.globalSettings.allowServerAutoReplies = patch.allowServerAutoReplies;
    }
    if (typeof patch.defaultServiceWarrantyDays === 'number') {
      db.globalSettings.defaultServiceWarrantyDays = Math.max(1, Math.min(365, patch.defaultServiceWarrantyDays));
    }
    if (typeof patch.aliasAlertHours === 'number') {
      db.globalSettings.aliasAlertHours = Math.max(12, Math.min(168, patch.aliasAlertHours));
    }
    appendAudit(
      db,
      session.email,
      'Configuración global',
      'Plataforma tousapp',
      `Parámetros actualizados: ${Object.keys(patch).join(', ')}`,
    );
    saveDb(db);
    res.json({ ok: true, globalSettings: db.globalSettings, auditLog: db.auditLog });
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Endpoint no encontrado.' });
  });

  // Safe error handler (prevents leaking stack traces on malformed JSON or runtime errors)
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'JSON inválido en la solicitud.' });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'El archivo o cuerpo supera el límite permitido (6 MB).' });
      return;
    }
    console.error('[server error]', err?.message || err);
    res.status(err?.status && err.status >= 400 && err.status < 600 ? err.status : 500).json({
      error: 'Error interno del servidor.',
    });
  });

  // ==================== VITE DEV / PROD STATIC ====================
  if (!serveStatic) {
    return app;
  }

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // In middlewareMode with HMR/WS disabled, Vite 8's client still attempts to open a
    // WebSocket to port 24678. Skip only that auto-connect while keeping updateStyle/etc.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed) return next();
        const code = transformed.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in middlewareMode */',
          )
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return;',
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(code);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build no encontrado. Ejecutá npm run build primero.');
      }
    });
  }

  return app;
}

async function startServer() {
  const app = await createApp({ serveStatic: true });
  const httpServer = http.createServer(app);
  attachRealtimeServer(httpServer);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `tousapp server escuchando en http://0.0.0.0:${PORT} (${IS_PROD ? 'prod' : 'dev'}, ws=socketio)`,
    );
  });
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Error al iniciar el servidor:', err);
    process.exit(1);
  });
}

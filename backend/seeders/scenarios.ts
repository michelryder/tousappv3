import type { ActivityItem, Business, ChatThread, ModerationReport, PlanBillingRecord, VerificationRequest } from '../../shared/types.ts';
import { hashSecret, type DatabaseSchema, type StoredUser } from '../server/store.ts';

export const DEMO_PASSWORD = 'TousAppDemo2026!';
export type SeedScenario = 'persona' | 'comercio' | 'mensajeria' | 'pedido' | 'verificacion' | 'facturacion' | 'moderacion' | 'admin' | 'all';

const now = '2026-12-29T12:00:00.000Z';
const timestamp = Date.parse(now);
const seedUser = (id: string, name: string, email: string, phone: string, accountType: StoredUser['accountType'], businessId?: string): StoredUser => {
  const { salt: passwordSalt, hash: passwordHash } = hashSecret(DEMO_PASSWORD);
  return {
    id, name, email, phone, accountType, businessId, phoneVerified: true, createdAt: now,
    passwordSalt, passwordHash,
    workspace: { activity: [], favorites: [], securityNotices: [], contacts: [] },
  };
};

export function demoBusiness(): Business {
  return {
    id: 'seed-biz-cafe', slug: 'cafe-semilla', name: 'Café Semilla', rubro: 'Cafetería',
    tagline: 'Café de especialidad', description: 'Comercio de demostración para TousApp.',
    city: 'CABA', neighborhood: 'Palermo', distanceKm: 1.2, verified: false, featured: false,
    rating: 4.8, reviewCount: 12, responseTimeLabel: '~5 min', deliveredCount: 40,
    memberSince: '2026', openToday: true, coverImage: '', autoReplyMode: 'device', offersBookings: true,
    branches: [],
    products: [{ id: 'seed-product-coffee', businessId: 'seed-biz-cafe', name: 'Café en grano', description: 'Bolsa de 250 g', price: 8500, stock: 20, category: 'Café', featured: false }],
    services: [], paymentMethods: [], bookingSlots: [], reviews: [],
  };
}

function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
  return [item, ...items.filter((current) => current.id !== item.id)];
}

function ensurePersona(db: DatabaseSchema): StoredUser {
  const existing = db.users.find((user) => user.id === 'seed-user-persona');
  if (existing) return existing;
  const user = seedUser('seed-user-persona', 'Ana Semilla', 'ana.seed@example.test', '+5491100000001', 'Persona');
  db.users = upsertById(db.users, user);
  return user;
}

function ensureComercio(db: DatabaseSchema): StoredUser {
  const existing = db.users.find((user) => user.id === 'seed-user-comercio');
  if (existing) {
    const business = demoBusiness();
    if (!db.businesses.some((item) => item.id === business.id)) db.businesses = upsertById(db.businesses, business);
    db.businessPlans[business.id] = db.businessPlans[business.id] || 'inicial';
    return existing;
  }
  const business = demoBusiness();
  const user = seedUser('seed-user-comercio', 'Bruno Comercio', 'bruno.seed@example.test', '+5491100000002', 'Comercio', business.id);
  db.users = upsertById(db.users, user);
  db.businesses = upsertById(db.businesses, business);
  db.businessPlans[business.id] = db.businessPlans[business.id] || 'inicial';
  return user;
}

export function seedPersona(db: DatabaseSchema): void {
  ensurePersona(db);
}

export function seedComercio(db: DatabaseSchema): void {
  ensureComercio(db);
}

export function seedMensajeria(db: DatabaseSchema): void {
  ensurePersona(db);
  ensureComercio(db);
  const chat: ChatThread = {
    id: 'seed-chat-persona-comercio', participantIds: ['seed-user-persona', 'seed-user-comercio'],
    title: 'Café Semilla', subtitle: 'Cafetería', initials: 'CS', avatarTone: 'violet', isBusiness: true,
    businessId: 'seed-biz-cafe', e2eeStatus: 'server-auto', lastTimestamp: now, unreadCount: 1,
    messages: [{ id: 'seed-message-welcome', sender: 'other', senderName: 'Bruno Comercio', text: '¡Hola! ¿En qué podemos ayudarte?', timestamp: now }],
  };
  db.chats = upsertById(db.chats, chat);
}

export function seedPedido(db: DatabaseSchema): void {
  ensurePersona(db);
  ensureComercio(db);
  const purchase: ActivityItem = {
    id: 'seed-order-purchase', direction: 'compra', kind: 'pedido', businessId: 'seed-biz-cafe',
    businessName: 'Café Semilla', counterpartyName: 'Café Semilla', summary: '2 × Café en grano',
    totalAmount: 17000, status: 'Pendiente', createdAt: timestamp, dateLabel: '29 dic',
    customerUserId: 'seed-user-persona', sourceActivityId: 'seed-order-purchase',
  };
  const sale: ActivityItem = {
    ...purchase, id: 'seed-order-sale', direction: 'venta', counterpartyName: 'Ana Semilla',
    customerUserId: 'seed-user-persona', sourceActivityId: purchase.id,
  };
  db.users = db.users.map((user) => user.id === 'seed-user-persona'
    ? { ...user, workspace: { ...(user.workspace || { favorites: [], securityNotices: [], contacts: [] }), activity: upsertById(user.workspace?.activity || [], purchase) } }
    : user);
  db.activity = upsertById(db.activity, sale);
}

export function seedVerificacion(db: DatabaseSchema): void {
  ensureComercio(db);
  const request: VerificationRequest = {
    id: 'seed-verification-business', businessId: 'seed-biz-cafe', businessName: 'Café Semilla',
    ownerName: 'Bruno Comercio', cuitOrDni: '20-00000000-1', city: 'CABA', submittedAt: now,
    status: 'Pendiente', docsChecked: { identity: false, taxProof: false, aliasOwnership: false },
  };
  db.verificationRequests = upsertById(db.verificationRequests, request);
}

export function seedFacturacion(db: DatabaseSchema): void {
  ensureComercio(db);
  const record: PlanBillingRecord = {
    id: 'seed-billing-pro', businessId: 'seed-biz-cafe', businessName: 'Café Semilla',
    kind: 'Plan mensual', description: 'Plan Pro · período de demostración', amount: 24900,
    planId: 'pro', paymentRef: 'SEED-FACTURA-001', submittedAt: now, status: 'Pendiente',
  };
  db.billingRecords = upsertById(db.billingRecords, record);
}

export function seedModeracion(db: DatabaseSchema): void {
  ensurePersona(db);
  ensureComercio(db);
  const report: ModerationReport = {
    id: 'seed-report-business', businessId: 'seed-biz-cafe', businessName: 'Café Semilla',
    reporterName: 'Ana Semilla', reason: 'Información del comercio',
    detail: 'Reporte de demostración para recorrer el flujo de moderación.', createdAt: now,
    severity: 'Media', status: 'Abierta',
  };
  db.moderationReports = upsertById(db.moderationReports, report);
}

export function seedAdmin(db: DatabaseSchema): void {
  db.adminAuth.email = (process.env.ADMIN_EMAIL || db.adminAuth.email).toLowerCase();
  db.auditLog = upsertById(db.auditLog, {
    id: 'seed-admin-audit', operatorEmail: db.adminAuth.email, action: 'Datos demo preparados',
    entity: 'Plataforma tousapp', detail: 'Registro semilla para probar el panel administrativo.', timestamp: now,
  });
}

const scenarioSeeders: Record<Exclude<SeedScenario, 'all'>, (db: DatabaseSchema) => void> = {
  persona: seedPersona,
  comercio: seedComercio,
  mensajeria: seedMensajeria,
  pedido: seedPedido,
  verificacion: seedVerificacion,
  facturacion: seedFacturacion,
  moderacion: seedModeracion,
  admin: seedAdmin,
};

export const seedScenarioNames = [...Object.keys(scenarioSeeders), 'all'] as SeedScenario[];

export function seedScenario(db: DatabaseSchema, scenario: SeedScenario): void {
  if (scenario === 'all') {
    for (const seed of Object.values(scenarioSeeders)) seed(db);
    return;
  }
  scenarioSeeders[scenario](db);
}

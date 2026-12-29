import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatCreateSchema, orderCreateSchema, socketMessageSchema, workspaceSyncSchema } from '../server/schemas.ts';
import { decryptMessage, encryptMessage } from '../server/messageCrypto.ts';

let server: ChildProcessWithoutNullStreams | undefined;
let baseUrl = '';
let dataDir = '';
let serverLogs = '';

async function getFreePort(): Promise<number> {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('No se obtuvo un puerto libre.');
  const { port } = address;
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

before(async () => {
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  dataDir = mkdtempSync(join(tmpdir(), 'tousapp-test-'));
  server = spawn(process.execPath, ['--import', 'tsx', 'backend/server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_DOMAIN: 'localhost',
      ADMIN_EMAIL: 'admin@example.test',
      ADMIN_PASSCODE: '',
      DATABASE_URL: '',
      DIRECT_URL: '',
      REDIS_URL: '',
      MESSAGE_ENCRYPTION_KEY: '1111111111111111111111111111111111111111111111111111111111111111',
    },
    stdio: 'pipe',
  });
  server.stdout.on('data', (chunk: Buffer) => { serverLogs += chunk.toString(); });
  server.stderr.on('data', (chunk: Buffer) => { serverLogs += chunk.toString(); });

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`La API terminó al iniciar.\n${serverLogs}`);
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch {
      // Espera a que el servidor termine de iniciar.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`La API no respondió en el tiempo esperado.\n${serverLogs}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 2000);
      server?.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

test('health informa que la API y Socket.IO están activos', async () => {
  const response = await fetch(`${baseUrl}/health`);
  const body = await response.json() as { ok: boolean; realtime: string };
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.realtime, 'socketio-websocket');
});

test('bootstrap público no devuelve chats ni identidad de usuario', async () => {
  const response = await fetch(`${baseUrl}/api/bootstrap`);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(response.status, 200);
  assert.equal(body.me, null);
  assert.deepEqual(body.chats, []);
  assert.deepEqual(body.registeredUsers, []);
  assert.equal('globalSettings' in body, false);
});

test('crear un chat requiere sesión', async () => {
  const response = await fetch(`${baseUrl}/api/chats`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ businessId: 'biz-test' }),
  });
  assert.equal(response.status, 401);
});

test('el dashboard y sus datos requieren rol admin, una sesión de usuario no alcanza', async () => {
  const user = await registerAccount({
    name: 'Usuario de prueba', phone: '+5491112345099', email: 'role-user@example.test', accountType: 'Persona',
  });
  const denied = await fetch(`${baseUrl}/api/admin/overview`, {
    headers: { authorization: `Bearer ${user.token}` },
  });
  assert.equal(denied.status, 401);

  const bootstrap = await fetch(`${baseUrl}/api/admin/bootstrap`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.test', password: 'password-admin-test' }),
  });
  const admin = await bootstrap.json() as { token?: string };
  assert.equal(bootstrap.status, 201);
  assert.ok(admin.token);

  const allowed = await fetch(`${baseUrl}/api/admin/overview`, {
    headers: { authorization: `Bearer ${admin.token}` },
  });
  assert.equal(allowed.status, 200);
  const userRouteWithAdminToken = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { authorization: `Bearer ${admin.token}` },
  });
  assert.equal(userRouteWithAdminToken.status, 401);
});

async function registerAccount(options: {
  name: string;
  phone: string;
  email: string;
  accountType: 'Persona' | 'Comercio';
  slug?: string;
}) {
  const sendResponse = await fetch(`${baseUrl}/api/auth/sms/send`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: options.phone, purpose: 'register' }),
  });
  const sent = await sendResponse.json() as { previewCode?: string };
  assert.equal(sendResponse.status, 200);
  assert.ok(sent.previewCode);

  const verifyResponse = await fetch(`${baseUrl}/api/auth/sms/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: options.phone, code: sent.previewCode, purpose: 'register' }),
  });
  const verified = await verifyResponse.json() as { smsProofToken?: string };
  assert.equal(verifyResponse.status, 200);
  assert.ok(verified.smsProofToken);

  const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: options.name, phone: options.phone, email: options.email, password: 'password-de-prueba',
      smsProofToken: verified.smsProofToken, accountType: options.accountType,
      ...(options.accountType === 'Comercio' ? {
        businessData: { businessName: options.name, rubro: 'Servicios', city: 'CABA', neighborhood: 'Palermo', slug: options.slug },
      } : {}),
    }),
  });
  const registered = await registerResponse.json() as { token?: string; user?: Record<string, unknown>; business?: Record<string, unknown> };
  assert.equal(registerResponse.status, 201);
  assert.ok(registered.token);
  return { token: registered.token, user: registered.user || {}, business: registered.business };
}

test('los esquemas validan IDs de comercio y mensajes vacíos', () => {
  assert.equal(chatCreateSchema.safeParse({ businessId: '  biz-test  ' }).data?.businessId, 'biz-test');
  assert.equal(chatCreateSchema.safeParse({ businessId: ' ' }).success, false);
  assert.equal(socketMessageSchema.safeParse({ chatId: 'c1', text: '  ' }).success, false);
  assert.equal(socketMessageSchema.safeParse({ chatId: 'c1', text: 'hola' }).success, true);
});

test('pedidos y contactos requieren estructura acotada', () => {
  assert.equal(orderCreateSchema.safeParse({
    kind: 'pedido',
    businessId: 'biz-test',
    items: [{ productId: 'product-1', quantity: 2 }],
  }).success, true);
  assert.equal(orderCreateSchema.safeParse({
    kind: 'pedido',
    businessId: 'biz-test',
    items: [{ productId: 'product-1', quantity: 0 }],
  }).success, false);
  assert.equal(workspaceSyncSchema.safeParse({ contacts: [{
    id: 'contact-1', name: 'Ana', phone: '+5491112345678', handle: '@ana',
    initials: 'A', avatarTone: 'violet', kind: 'persona', blocked: true,
  }] }).success, true);
  assert.equal(workspaceSyncSchema.safeParse({ contacts: [{ id: 'contact-1', kind: 'admin' }] }).success, false);
});

test('contactos y pedidos quedan aislados y solo el comercio dueño administra sus ventas y destacados', async () => {
  const owner = await registerAccount({
    name: 'Comercio Dueño', phone: '+5491112345001', email: 'owner@example.test',
    accountType: 'Comercio', slug: 'comercio-dueno-test',
  });
  const buyer = await registerAccount({
    name: 'Comprador Uno', phone: '+5491112345002', email: 'buyer@example.test', accountType: 'Persona',
  });
  const other = await registerAccount({
    name: 'Comprador Dos', phone: '+5491112345003', email: 'other@example.test', accountType: 'Persona',
  });
  const businessId = String(owner.user.businessId);
  const product = {
    id: 'product-test-1', businessId, name: 'Producto de prueba', description: 'Test',
    price: 12500, stock: 5, category: 'General', featured: false,
  };
  const business = { ...(owner.business || {}), products: [product] };

  const buyerContact = {
    id: 'buyer-contact-1', name: 'Contacto privado', phone: '+5491112345999', handle: '@privado',
    initials: 'CP', avatarTone: 'violet', kind: 'persona',
  };
  const ownerCatalogResponse = await fetch(`${baseUrl}/api/workspace/sync`, {
    method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ businesses: [business] }),
  });
  assert.equal(ownerCatalogResponse.status, 200);
  const maliciousBusiness = {
    ...business,
    featured: true,
    featuredDays: 90,
    products: [{ ...product, featured: true }],
  };
  const buyerSyncResponse = await fetch(`${baseUrl}/api/workspace/sync`, {
    method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${buyer.token}` },
    body: JSON.stringify({ contacts: [buyerContact], businesses: [maliciousBusiness] }),
  });
  assert.equal(buyerSyncResponse.status, 200);

  const publicBootstrap = await fetch(`${baseUrl}/api/bootstrap`, {
    headers: { authorization: `Bearer ${buyer.token}` },
  });
  const beforeOrder = await publicBootstrap.json() as { contacts: unknown[]; activity: Array<Record<string, unknown>>; businesses: Array<Record<string, unknown>> };
  assert.deepEqual(beforeOrder.contacts, [buyerContact]);
  const publicBusiness = beforeOrder.businesses.find((item) => item.id === businessId) as { featured: boolean; products: Array<{ featured: boolean }> };
  assert.equal(publicBusiness.featured, false);
  assert.equal(publicBusiness.products[0]?.featured, false);

  const orderResponse = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${buyer.token}` },
    body: JSON.stringify({ kind: 'pedido', businessId, items: [{ productId: product.id, quantity: 2 }] }),
  });
  const orderBody = await orderResponse.json() as { purchase: Record<string, unknown> };
  assert.equal(orderResponse.status, 201);
  assert.equal(orderBody.purchase.totalAmount, 25000);

  const ownerBootstrapResponse = await fetch(`${baseUrl}/api/bootstrap`, {
    headers: { authorization: `Bearer ${owner.token}` },
  });
  const ownerBootstrap = await ownerBootstrapResponse.json() as { contacts: unknown[]; activity: Array<Record<string, unknown>> };
  assert.deepEqual(ownerBootstrap.contacts, []);
  assert.equal(ownerBootstrap.activity.length, 1);
  const sale = ownerBootstrap.activity[0];
  assert.equal(sale.direction, 'venta');
  assert.equal(sale.counterpartyName, 'Comprador Uno');

  const outsiderResponse = await fetch(`${baseUrl}/api/bootstrap`, {
    headers: { authorization: `Bearer ${other.token}` },
  });
  const outsider = await outsiderResponse.json() as { activity: Array<Record<string, unknown>> };
  assert.deepEqual(outsider.activity, []);

  await fetch(`${baseUrl}/api/workspace/sync`, {
    method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({
      activity: [{ ...sale, status: 'Aceptado' }],
      businesses: [{ ...business, featured: true, featuredDays: 7, products: [{ ...product, featured: true }] }],
    }),
  });
  const afterBuyerResponse = await fetch(`${baseUrl}/api/bootstrap`, {
    headers: { authorization: `Bearer ${buyer.token}` },
  });
  const afterBuyer = await afterBuyerResponse.json() as { activity: Array<Record<string, unknown>> };
  assert.equal(afterBuyer.activity[0]?.status, 'Aceptado');
  const afterPublicResponse = await fetch(`${baseUrl}/api/bootstrap`, {
    headers: { authorization: `Bearer ${buyer.token}` },
  });
  const afterPublic = await afterPublicResponse.json() as { businesses: Array<{ id: string; featured: boolean; featuredDays?: number; products: Array<{ featured: boolean }> }> };
  const afterFeaturedOwnerSync = afterPublic.businesses.find((item) => item.id === businessId);
  assert.equal(afterFeaturedOwnerSync?.featured, true);
  assert.equal(afterFeaturedOwnerSync?.featuredDays, 7);
  assert.equal(afterFeaturedOwnerSync?.products[0]?.featured, true);
});

test('los mensajes se cifran y el tag detecta alteraciones', () => {
  const previousKey = process.env.MESSAGE_ENCRYPTION_KEY;
  process.env.MESSAGE_ENCRYPTION_KEY = '2222222222222222222222222222222222222222222222222222222222222222';
  try {
    const encrypted = encryptMessage('mensaje de prueba');
    assert.notEqual(encrypted.ciphertext, 'mensaje de prueba');
    assert.equal(decryptMessage({ ...encrypted, text: '' }), 'mensaje de prueba');
    assert.throws(() => decryptMessage({ ...encrypted, authTag: Buffer.alloc(16).toString('base64'), text: '' }));
  } finally {
    if (previousKey === undefined) delete process.env.MESSAGE_ENCRYPTION_KEY;
    else process.env.MESSAGE_ENCRYPTION_KEY = previousKey;
  }
});

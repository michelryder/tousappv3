import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedScenario, seedScenarioNames } from '../seeders/scenarios.ts';
import { createEmptyDatabase } from '../server/store.ts';

test('registra escenarios de uso individuales y un escenario completo', () => {
  assert.deepEqual(seedScenarioNames, [
    'persona', 'comercio', 'mensajeria', 'pedido', 'verificacion', 'facturacion', 'moderacion', 'admin', 'all',
  ]);
});

test('persona crea una cuenta privada sin elevar su rol', () => {
  const db = createEmptyDatabase();
  seedScenario(db, 'persona');
  assert.equal(db.users.length, 1);
  assert.equal(db.users[0]?.accountType, 'Persona');
  assert.equal(db.users[0]?.email, 'ana.seed@example.test');
  assert.ok(db.users[0]?.passwordSalt);
  assert.ok(db.users[0]?.passwordHash);
  assert.equal(db.businesses.length, 0);
  assert.equal(db.sessions.length, 0);
});

test('comercio crea dueño, comercio y plan inicial enlazados', () => {
  const db = createEmptyDatabase();
  seedScenario(db, 'comercio');
  assert.equal(db.users[0]?.accountType, 'Comercio');
  assert.equal(db.users[0]?.businessId, db.businesses[0]?.id);
  assert.equal(db.businessPlans[db.businesses[0]!.id], 'inicial');
});

test('mensajería genera una conversación entre persona y comercio', () => {
  const db = createEmptyDatabase();
  seedScenario(db, 'mensajeria');
  assert.deepEqual(db.chats[0]?.participantIds, ['seed-user-persona', 'seed-user-comercio']);
  assert.equal(db.chats[0]?.messages.length, 1);
});

test('pedido crea compra privada y venta del comercio con vínculo entre ambas', () => {
  const db = createEmptyDatabase();
  seedScenario(db, 'pedido');
  const purchase = db.users.find((user) => user.id === 'seed-user-persona')?.workspace?.activity[0];
  const sale = db.activity[0];
  assert.equal(purchase?.direction, 'compra');
  assert.equal(sale?.direction, 'venta');
  assert.equal(sale?.sourceActivityId, purchase?.id);
  assert.equal(sale?.customerUserId, 'seed-user-persona');
});

test('verificación, facturación y moderación crean registros en estado inicial', () => {
  const verificationDb = createEmptyDatabase();
  seedScenario(verificationDb, 'verificacion');
  assert.equal(verificationDb.verificationRequests[0]?.status, 'Pendiente');

  const billingDb = createEmptyDatabase();
  seedScenario(billingDb, 'facturacion');
  assert.equal(billingDb.billingRecords[0]?.status, 'Pendiente');

  const moderationDb = createEmptyDatabase();
  seedScenario(moderationDb, 'moderacion');
  assert.equal(moderationDb.moderationReports[0]?.status, 'Abierta');
});

test('admin agrega auditoría sin crear una sesión ni credenciales privilegiadas', () => {
  const db = createEmptyDatabase();
  seedScenario(db, 'admin');
  assert.equal(db.auditLog.length, 1);
  assert.equal(db.sessions.length, 0);
  assert.equal(db.adminAuth.hash, undefined);
});

test('escenario all es idempotente al ejecutarse dos veces', () => {
  const db = createEmptyDatabase();
  seedScenario(db, 'all');
  seedScenario(db, 'all');
  assert.equal(db.users.length, 2);
  assert.equal(db.businesses.length, 1);
  assert.equal(db.chats.length, 1);
  assert.equal(db.activity.length, 1);
  assert.equal(db.verificationRequests.length, 1);
  assert.equal(db.billingRecords.length, 1);
  assert.equal(db.moderationReports.length, 1);
  assert.equal(db.auditLog.length, 1);
});

import { getPrisma } from './prisma.ts';

let ready = false;

export function isPostgresReady(): boolean {
  return ready;
}

export async function initPostgres<T>(seedFactory: () => T): Promise<{
  connected: boolean;
  data: T | null;
}> {
  try {
    const prisma = getPrisma();
    await prisma.$connect();
    const existing = await prisma.appState.findUnique({ where: { id: 1 } });
    if (existing) {
      ready = true;
      return { connected: true, data: existing.payload as T };
    }

    const seed = seedFactory();
    const row = await prisma.appState.create({
      data: { id: 1, payload: seed as never },
    });
    ready = true;
    return { connected: true, data: row.payload as T };
  } catch (error) {
    ready = false;
    if (process.env.NODE_ENV === 'production') {
      console.error('[postgres] Required database is unavailable.');
      throw error;
    }
    console.warn('[postgres] Database unavailable; local JSON fallback is enabled only outside production.');
    return { connected: false, data: null };
  }
}

export async function persistStateToPostgres(payload: unknown): Promise<void> {
  if (!ready) return;
  const prisma = getPrisma();
  await prisma.appState.upsert({
    where: { id: 1 },
    create: { id: 1, payload: payload as never },
    update: { payload: payload as never },
  });
}

export async function insertAuditToPostgres(entry: {
  id: string;
  operatorEmail: string;
  action: string;
  entity: string;
  detail: string;
}): Promise<void> {
  if (!ready) return;
  const prisma = getPrisma();
  await prisma.auditLog.create({
    data: {
      id: entry.id,
      operatorEmail: entry.operatorEmail,
      action: entry.action,
      entity: entry.entity,
      detail: entry.detail,
    },
  });
}

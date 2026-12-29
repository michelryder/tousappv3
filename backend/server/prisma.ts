import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as typeof globalThis & { tousappPrisma?: PrismaClient };

let prismaClient: PrismaClient | null = globalForPrisma.tousappPrisma ?? null;

export function getPrisma() {
  if (prismaClient) return prismaClient;
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error('DATABASE_URL es obligatoria para el backend.');
  }
  const adapter = new PrismaPg({ connectionString });
  prismaClient = new PrismaClient({ adapter });
  if (process.env.NODE_ENV !== 'production') globalForPrisma.tousappPrisma = prismaClient;
  return prismaClient;
}

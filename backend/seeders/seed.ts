import 'dotenv/config';
import { flushPendingSave, getStorageBackend, initPersistence, loadDb, saveDb } from '../server/store.ts';
import { DEMO_PASSWORD, seedScenario, seedScenarioNames, type SeedScenario } from './scenarios.ts';

function readOptions(args: string[]): { scenario: SeedScenario; target: 'json' | 'postgres' } {
  let scenario: string | undefined;
  let target: string = 'json';
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--scenario') scenario = args[++index];
    else if (args[index] === '--target') target = args[++index] || '';
    else throw new Error(`Opción desconocida: ${args[index]}`);
  }
  if (!scenario || !seedScenarioNames.includes(scenario as SeedScenario)) {
    throw new Error(`Usá --scenario ${seedScenarioNames.join('|')}.`);
  }
  if (target !== 'json' && target !== 'postgres') throw new Error('El destino debe ser json o postgres.');
  return { scenario: scenario as SeedScenario, target };
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('El seeder demo no se ejecuta con NODE_ENV=production.');
  const { scenario, target } = readOptions(process.argv.slice(2));
  if (target === 'postgres' && !process.env.DATABASE_URL) {
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'tousapp_local_only');
    process.env.DATABASE_URL = `postgresql://tousapp:${password}@127.0.0.1:${process.env.POSTGRES_PORT || '5432'}/tousapp?schema=public`;
  }
  if (target === 'json') process.env.DATABASE_URL = '';
  await initPersistence();
  if (target === 'postgres' && getStorageBackend() !== 'postgres') {
    throw new Error('No se conectó PostgreSQL; no se cargaron datos de demostración.');
  }
  const db = loadDb();
  seedScenario(db, scenario);
  saveDb(db);
  await flushPendingSave();
  console.log(`Escenario '${scenario}' cargado en ${target}.`);
  console.log(`Cuentas demo: ana.seed@example.test y bruno.seed@example.test · contraseña: ${DEMO_PASSWORD}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'No se pudo ejecutar el seeder.');
  process.exitCode = 1;
});

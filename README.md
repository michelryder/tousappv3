# Tousapp

Tousapp es una aplicación para descubrir comercios y servicios, iniciar conversaciones y seguir pedidos o turnos. Incluye cliente web, aplicación móvil y una API con autenticación y mensajería en tiempo real.

## Qué incluye

- **Web:** chats, contactos, búsqueda de comercios, actividad y ajustes.
- **Comercios:** catálogo de productos y servicios, disponibilidad y contacto con clientes.
- **Administración:** revisión de comercios, verificaciones, reportes, facturación y configuración global.
- **API:** autenticación, SMS, pedidos, chats, sincronización de espacio de trabajo y administración.
- **Tiempo real:** Socket.IO para mensajes y estado de escritura.
- **Persistencia:** PostgreSQL con PostGIS, Redis y Prisma. En desarrollo también hay respaldo local JSON.

## Estructura del proyecto

```text
backend/                 API Express, Socket.IO, persistencia y esquema Prisma
backend/prisma/          Esquema y migraciones de PostgreSQL
backend/seeders/         Datos de demostración
backend/tests/           Pruebas automatizadas existentes
frontend/web/            Aplicación web React + Vite
frontend/mobile/         Aplicación iOS y Android con Expo
shared/                  Tipos y datos compartidos
data/                    Persistencia local JSON cuando se usa ese modo
```

## Requisitos

- Node.js LTS y npm.
- Docker con Docker Compose para ejecutar PostgreSQL/PostGIS y Redis localmente.
- DBeaver CE opcional para explorar PostgreSQL con interfaz gráfica.

## Preparar el entorno

1. Crear el archivo local de variables:

   ```bash
   cp .env.example .env
   ```

2. Generar una clave de 32 bytes para cifrar mensajes:

   ```bash
   openssl rand -hex 32
   ```

   Copiar el resultado a `MESSAGE_ENCRYPTION_KEY` en `.env`. No subir `.env` al repositorio.

3. Instalar paquetes:

   ```bash
   npm install
   ```

Las URLs `DATABASE_URL` y `DIRECT_URL` de `.env` apuntan a PostgreSQL desde el host. Las variables `DATABASE_URL_DOCKER` y `DIRECT_URL_DOCKER` apuntan al servicio `postgis` desde la red de Docker Compose.

## Ejecutar en desarrollo

Primero iniciar las dependencias:

```bash
docker compose up -d postgis redis
```

Después, en otra terminal:

```bash
npm run prisma:generate
npm run db:migrate
npm run dev
```

Abrir <http://localhost:3000>. El servidor sirve la API y la interfaz web. Desde la raíz, `docker compose --env-file .env -f backend/docker-compose.yml up -d --build` inicia el backend y sus dependencias; `docker compose up -d --build` inicia el mismo stack directamente desde la raíz. No ejecutar también `npm run dev` en el mismo puerto.

También están los iniciadores de escritorio: `iniciar-tousapp.sh` para Linux/macOS y `iniciar-tousapp.bat` para Windows. Requieren que PostgreSQL y Redis estén levantados si se desea usar la base de datos.

## Ejecutar la app móvil

```bash
cd frontend/mobile
npm install
cp .env.example .env
npm run start
```

Configurar `EXPO_PUBLIC_API_URL` y `EXPO_PUBLIC_WS_URL` en `frontend/mobile/.env` para que apunten al servidor. En un teléfono físico, usar la IP de la computadora en la red local, por ejemplo `http://192.168.1.20:3000`; `localhost` desde el teléfono apunta al propio teléfono.

También se puede iniciar Expo y el backend completo en Docker. Crear `frontend/mobile/.env` desde su `.env.example`, reemplazar `192.168.1.20` por la IP LAN de la computadora, y configurar `APP_BIND_ADDRESS=0.0.0.0` en el `.env` de la raíz. Luego ejecutar desde la raíz:

```bash
docker compose --env-file .env -f docker-compose.yml -f frontend/mobile/docker-compose.yml up -d --build
```

Expo queda disponible en el puerto `8081`; la web y API en `3000`. En un emulador Android, configurar las URLs de API y WebSocket con `http://10.0.2.2:3000` y `ws://10.0.2.2:3000`. Para volver al stack web/backend solamente, detener el anterior y ejecutar `docker compose up -d --build`.

## Base de datos y DBeaver CE

Compose publica PostgreSQL solo en `127.0.0.1`. Con los valores iniciales del ejemplo, crear una conexión PostgreSQL en DBeaver:

| Campo | Valor |
| --- | --- |
| Host | `127.0.0.1` |
| Puerto | `5432` |
| Base de datos | `tousapp` |
| Usuario | `tousapp` |
| Contraseña | `tousapp_local_only` |

Si cambias `POSTGRES_PORT`, `POSTGRES_DB`, `POSTGRES_USER` o `POSTGRES_PASSWORD`, actualizar también la conexión de DBeaver y las cuatro URLs de PostgreSQL en `.env`. Para revisar el estado desde la terminal:

```bash
docker compose ps
docker compose exec postgis pg_isready -U tousapp -d tousapp
```

El endpoint `http://localhost:3000/health` informa `storage: postgres` cuando la API usa PostgreSQL. Si muestra `local-json`, revisar las URLs, credenciales y que el servicio esté activo. En desarrollo, una base no disponible habilita el respaldo JSON; en producción la API requiere PostgreSQL.

## API principal

Todas las rutas HTTP usan JSON. Las rutas privadas reciben `Authorization: Bearer <token>`.

| Método | Ruta | Uso |
| --- | --- | --- |
| GET | `/health`, `/api/health` | Estado de API, persistencia, Redis y tiempo real |
| GET | `/api/bootstrap` | Datos iniciales de la app |
| GET | `/api/businesses/nearby` | Búsqueda geográfica con PostGIS |
| POST | `/api/auth/register`, `/api/auth/login` | Registro e inicio de sesión |
| POST | `/api/auth/sms/send`, `/api/auth/sms/verify` | Envío y verificación de código SMS |
| GET | `/api/auth/me` | Sesión del usuario actual |
| POST | `/api/orders`, `/api/chats` | Crear pedido o conversación |
| PUT | `/api/workspace/sync` | Sincronizar espacio de trabajo del usuario |
| POST | `/api/reports`, `/api/verifications` | Reportes y solicitudes de verificación |
| GET | `/api/admin/overview` | Resumen administrativo; requiere sesión admin |

Socket.IO usa el mismo servidor. Los eventos de chat principales son `chat:join`, `chat:typing` y `chat:message`.

## Migraciones y datos de demostración

Comandos Prisma:

```bash
npm run prisma:generate
npm run prisma:validate
npm run db:migrate
```

Cargar datos en el respaldo local:

```bash
npm run seed -- --scenario all
npm run seed -- --scenario pedido
```

Cargar el escenario completo en PostgreSQL; detener la app primero para evitar que su estado activo reemplace la semilla:

```bash
docker compose stop app
npm run seed:postgres -- --scenario all
docker compose start app
```

Las cuentas de demostración son `ana.seed@example.test` y `bruno.seed@example.test`, con contraseña `TousAppDemo2026!`.

## Comandos útiles

| Comando | Acción |
| --- | --- |
| `npm run dev` | API y web en desarrollo |
| `npm run build` | Compilar la web |
| `npm run preview` | Previsualizar la compilación web |
| `npm run mobile` | Iniciar Expo desde la raíz |
| `npm run lint` | Comprobar tipos TypeScript de la raíz |
| `npm run mobile:typecheck` | Comprobar tipos de la app móvil |
| `npm test` | Ejecutar pruebas existentes |
| `docker compose down` | Detener servicios sin borrar volúmenes |
| `docker compose --env-file .env -f backend/docker-compose.yml up -d --build` | Iniciar backend, web, PostgreSQL y Redis |
| `docker compose --env-file .env -f docker-compose.yml -f frontend/mobile/docker-compose.yml up -d --build` | Iniciar backend, web, PostgreSQL, Redis y Expo |

Los datos de PostgreSQL y la app viven en volúmenes Docker. `docker compose down -v` también elimina esos volúmenes y borra sus datos.

## Configuración de SMS y mensajes

Compose inicia SMS en modo de vista previa. Para enviar SMS reales se deben configurar las variables de Twilio admitidas por `backend/server/sms.ts` (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` o `TWILIO_VERIFY_SERVICE_SID`) y desactivar el modo de vista previa.

Los mensajes se cifran en el servidor con AES-256-GCM antes de guardarse. El transporte debe usar HTTPS/WSS en producción. El cifrado actual no es de extremo a extremo.

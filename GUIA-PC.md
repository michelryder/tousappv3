# Uso de Tousapp en PC

La guía completa de instalación, configuración, base de datos, DBeaver CE y solución de problemas está en [README.md](README.md).

## Inicio rápido

1. Instalar Node.js LTS y Docker con Compose.
2. Crear `.env` desde `.env.example` y completar `MESSAGE_ENCRYPTION_KEY` con una clave generada por `openssl rand -hex 32`.
3. Ejecutar `npm install`.
4. Iniciar PostgreSQL y Redis con `docker compose up -d postgis redis`.
5. Iniciar Tousapp con `./iniciar-tousapp.sh` en Linux/macOS o `iniciar-tousapp.bat` en Windows.
6. Abrir <http://localhost:3000>.

Para iniciar la versión completa en Docker Compose, ejecutar `docker compose up -d --build`. No iniciar también el servidor local en el mismo puerto.

El panel administrador local está en <http://localhost:3000/#admin>. La configuración de acceso está en `ADMIN_EMAIL` y `ADMIN_PASSCODE` dentro de `.env`.

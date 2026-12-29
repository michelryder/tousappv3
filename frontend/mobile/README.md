# Tousapp Mobile

La guía principal del proyecto está en [README.md](../../README.md); incluye configuración de API, base de datos y entorno local.

Cliente iOS/Android con Expo, React Native y TypeScript. Incluye acceso con contraseña o verificación SMS, búsquedas y conversaciones en tiempo real con Socket.IO.

```bash
npm install
cp .env.example .env
npm run start
```

Para levantar Expo junto con backend, web, PostgreSQL y Redis mediante Docker, configurar primero el `.env` de la raíz y este `.env` con la IP LAN de la computadora. Desde la raíz del repositorio ejecutar `docker compose --env-file .env -f docker-compose.yml -f frontend/mobile/docker-compose.yml up -d --build`. Expo se publica en el puerto `8081`.

Definí `EXPO_PUBLIC_API_URL` (API HTTP) y `EXPO_PUBLIC_WS_URL` (servidor Node persistente con Socket.IO). El token se guarda con `expo-secure-store`. Los mensajes viajan por TLS/WebSocket seguro y se cifran en el servidor antes de guardarse en PostgreSQL; este modo no es cifrado de extremo a extremo.

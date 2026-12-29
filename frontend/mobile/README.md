# Tousapp Mobile

Cliente iOS/Android con Expo, React Native y TypeScript. Incluye acceso con contraseña o verificación SMS, búsquedas y conversaciones en tiempo real con Socket.IO.

```bash
npm install
cp .env.example .env
npm run start
```

Definí `EXPO_PUBLIC_API_URL` (API HTTP) y `EXPO_PUBLIC_WS_URL` (servidor Node persistente con Socket.IO). El token se guarda con `expo-secure-store`. Los mensajes viajan por TLS/WebSocket seguro y se cifran en el servidor antes de guardarse en PostgreSQL; este modo no es cifrado de extremo a extremo.

# Uso local en PC

## Web

Instalá Node.js y ejecutá `iniciar-tousapp.bat` en Windows o `./iniciar-tousapp.sh` en macOS/Linux. El script instala dependencias si hacen falta y abre `http://localhost:3000`.

También podés usar:

```bash
npm install
cp .env.example .env
npm run dev
```

## Móvil

```bash
cd frontend/mobile
npm install
cp .env.example .env
npm run start
```

En `frontend/mobile/.env`, configurá `EXPO_PUBLIC_API_URL` y `EXPO_PUBLIC_WS_URL` para el servidor que estés usando.

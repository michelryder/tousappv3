import crypto from 'node:crypto';

const algorithm = 'aes-256-gcm';

function getKey(): Buffer {
  const configured = process.env.MESSAGE_ENCRYPTION_KEY?.trim() || '';
  const key = /^[a-f\d]{64}$/i.test(configured)
    ? Buffer.from(configured, 'hex')
    : Buffer.from(configured, 'base64');
  if (key.length !== 32) {
    throw new Error('MESSAGE_ENCRYPTION_KEY debe ser una clave aleatoria de 32 bytes en hexadecimal o Base64.');
  }
  return key;
}

export function assertMessageEncryptionConfigured(): void {
  getKey();
}

export function encryptMessage(plaintext: string) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(algorithm, getKey(), nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    nonce: nonce.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptMessage(payload: {
  ciphertext: string | null;
  nonce: string | null;
  authTag: string | null;
  text?: string | null;
}): string {
  if (!payload.ciphertext || !payload.nonce || !payload.authTag) return payload.text || '';
  const decipher = crypto.createDecipheriv(
    algorithm,
    getKey(),
    Buffer.from(payload.nonce, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

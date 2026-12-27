/** Ed25519 helpers for the one-time signed-task protocol. */
import {
  createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify,
} from 'node:crypto';

/** Return PEM strings for a fresh Ed25519 key pair. */
export function generateSigningKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/** Sign an ASCII string (the base64url payload) and return lowercase hex. */
export function signText(text, privateKeyPem) {
  return sign(null, Buffer.from(String(text), 'utf8'), createPrivateKey(privateKeyPem)).toString('hex');
}

/** Verify a lowercase/uppercase hex Ed25519 signature over an ASCII string. */
export function verifyText(text, signatureHex, publicKeyPem) {
  try {
    const signature = Buffer.from(String(signatureHex), 'hex');
    if (signature.length !== 64) return false;
    return verify(null, Buffer.from(String(text), 'utf8'), createPublicKey(publicKeyPem), signature);
  } catch {
    return false;
  }
}

export function publicKeyOf(privateKeyPem) {
  return createPublicKey(createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString();
}

// Passphrase-encrypted backup envelope (AES-256-GCM, PBKDF2-SHA256).
//
// A plain backup JSON contains every transaction plus (for Admin exports)
// user PIN hashes and Spreadsheet/Drive IDs, so the default export is
// encrypted with a user passphrase. The envelope is self-describing so a
// future build can still open it, and restore accepts both this envelope
// (after passphrase entry) and legacy plain manifests.

const ENCRYPTED_BACKUP_FORMAT = "amar-hisab-encrypted-backup";
const ENCRYPTED_BACKUP_VERSION = 1;
const PBKDF2_ITERATIONS = 310000;
export const MIN_BACKUP_PASSPHRASE_LENGTH = 8;

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(String(base64 || ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function randomBytes(length) {
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function" || !crypto.subtle) {
    throw new Error("Secure crypto is unavailable in this browser; encrypted backup cannot be created.");
  }
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

async function deriveKey(passphrase, salt, iterations) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(passphrase)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function isEncryptedBackup(value) {
  return !!value && typeof value === "object" &&
    value.format === ENCRYPTED_BACKUP_FORMAT &&
    typeof value.ciphertext === "string" &&
    typeof value.iv === "string" &&
    typeof value.salt === "string";
}

export async function encryptBackup(backup, passphrase) {
  const pass = String(passphrase || "");
  if (pass.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(`Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters.`);
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(pass, salt, PBKDF2_ITERATIONS);
  const plaintext = new TextEncoder().encode(JSON.stringify(backup));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    exportedAt: new Date().toISOString(),
  };
}

export async function decryptBackup(envelope, passphrase) {
  if (!isEncryptedBackup(envelope)) throw new Error("Not an encrypted Amar Hisab backup file.");
  const iterations = Number(envelope.iterations) || PBKDF2_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 5000000) {
    throw new Error("Encrypted backup has invalid KDF parameters.");
  }
  const key = await deriveKey(String(passphrase || ""), base64ToBytes(envelope.salt), iterations);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.iv) },
      key,
      base64ToBytes(envelope.ciphertext),
    );
  } catch {
    throw new Error("Wrong passphrase, or the encrypted backup file is damaged.");
  }
  return JSON.parse(new TextDecoder().decode(plaintext));
}

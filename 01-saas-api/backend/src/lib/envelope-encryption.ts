import crypto from "crypto";
import { env } from "../config/env";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // 96-bit NIST-recommended GCM nonce
const DEK_BYTES = 32; // 256-bit Data Encryption Key
const AUTH_TAG_BYTES = 16; // full 128-bit GCM tag
const ENVELOPE_VERSION = "v1";

function getMasterKey(): Buffer {
  return Buffer.from(env.ENCRYPTION_MASTER_KEY, "hex");
}

function sealWithKey(key: Buffer, plaintext: Buffer, aad?: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

function openWithKey(key: Buffer, packed: string, aad?: string): Buffer {
  const parts = packed.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted segment");
  }
  const [ivB64, tagB64, cipherB64] = parts as [string, string, string];
  const iv = Buffer.from(ivB64, "base64url");
  const authTag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(cipherB64, "base64url");

  // Reject truncated tags: GCM accepts short tags unless told otherwise, and a short
  // tag makes forgery dramatically easier.
  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error("Malformed encrypted segment");
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(authTag);
  if (aad) {
    decipher.setAAD(Buffer.from(aad, "utf8"));
  }
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** AAD for one-time auth tokens (verification / reset) carried in job payloads. */
export function authTokenAad(userId: string): string {
  return `auth-token:${userId}`;
}

/** AAD for workspace invitation tokens carried in job payloads (bound to the invitation). */
export function inviteTokenAad(invitationId: string): string {
  return `invite-token:${invitationId}`;
}

/**
 * Encrypts a secret using AES-256-GCM envelope encryption:
 * - Generates a fresh 256-bit DEK per record
 * - Encrypts plaintext with DEK (+ optional AAD binding)
 * - Wraps DEK with the master key (KEK)
 */
export function encryptSecret(plaintext: string, aad?: string): string {
  const dek = crypto.randomBytes(DEK_BYTES);
  const masterKey = getMasterKey();

  const wrappedDek = sealWithKey(masterKey, dek, aad);
  const encryptedPayload = sealWithKey(dek, Buffer.from(plaintext, "utf8"), aad);

  return `${ENVELOPE_VERSION}:${wrappedDek}:${encryptedPayload}`;
}

/**
 * Decrypts a `v1:...` envelope-encrypted secret and verifies its GCM auth tag & AAD.
 */
export function decryptSecret(envelope: string, aad?: string): string {
  const parts = envelope.split(":");
  if (parts.length !== 3 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error("Unsupported or malformed secret envelope");
  }

  const [, wrappedDek, encryptedPayload] = parts as [string, string, string];
  const masterKey = getMasterKey();
  const dek = openWithKey(masterKey, wrappedDek, aad);
  const plaintext = openWithKey(dek, encryptedPayload, aad);

  return plaintext.toString("utf8");
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/\b(sk-(?:proj-|ant-)?[A-Za-z0-9_\-]{12,})\b/g, "[REDACTED:API_KEY]"],
  [/\b(AKIA[0-9A-Z]{16})\b/g, "[REDACTED:AWS_KEY]"],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, "[REDACTED:GH_TOKEN]"],
  [/(Bearer\s+)([A-Za-z0-9._\-+/=]{12,})/gi, "$1[REDACTED:BEARER]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED:PRIVATE_KEY]"],
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Main-process-only secret vault backed by Electron safeStorage (Windows DPAPI).
 * Never persists plaintext secrets to disk or exposes raw keys to renderer/model context.
 */
export class SecretVault {
  private readonly store = new Map<string, Buffer>();

  constructor(private readonly safeStorage: SafeStorageLike) {}

  set(key: string, plaintext: string): void {
    if (!/^[a-zA-Z0-9._:-]{1,96}$/.test(key)) {
      throw new Error(`Invalid secret vault key: ${key}`);
    }
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error("OS DPAPI encryption (electron.safeStorage) is unavailable; refusing plaintext storage.");
    }
    this.store.set(key, this.safeStorage.encryptString(plaintext));
  }

  get(key: string): string | null {
    const blob = this.store.get(key);
    if (!blob) return null;
    return this.safeStorage.decryptString(blob);
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  exportEncryptedBlobs(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, buf] of this.store.entries()) {
      out[k] = buf.toString("base64");
    }
    return out;
  }

  importEncryptedBlobs(blobs: Record<string, string>): void {
    for (const [k, b64] of Object.entries(blobs)) {
      this.store.set(k, Buffer.from(b64, "base64"));
    }
  }
}

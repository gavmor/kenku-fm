import fs from "fs";
import path from "path";

export interface SecretResolver {
  getSecret(ref: string): string | undefined;
  setSecret(key: string, value: string): void;
  deleteSecret(key: string): void;
  hasSecret(ref: string): boolean;
}

interface ElectronSafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Resolves secret references (`env:VAR_NAME` or safeStorage key names) without
 * ever persisting plaintext secrets in Redux or JSON settings.
 */
export class SafeSecretStore implements SecretResolver {
  private cache = new Map<string, string>();
  private readonly filePath?: string;
  private readonly safeStorage?: ElectronSafeStorageLike;
  private readonly env: Record<string, string | undefined>;

  constructor(options?: {
    userDataDir?: string;
    safeStorage?: ElectronSafeStorageLike;
    env?: Record<string, string | undefined>;
  }) {
    this.env = options?.env ?? process.env;
    this.safeStorage = options?.safeStorage;
    if (options?.userDataDir) {
      this.filePath = path.join(options.userDataDir, "harness-secrets.json");
      this.loadFromDisk();
    }
  }

  getSecret(ref: string): string | undefined {
    const trimmed = ref?.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("env:")) {
      const varName = trimmed.slice(4).trim();
      return varName ? this.env[varName] || undefined : undefined;
    }
    return this.cache.get(trimmed) ?? this.env[trimmed] ?? undefined;
  }

  hasSecret(ref: string): boolean {
    return Boolean(this.getSecret(ref));
  }

  setSecret(key: string, value: string): void {
    const trimmed = key.trim();
    if (!trimmed || trimmed.startsWith("env:")) {
      throw new Error("Secret key must be a non-empty storage name (not env:)");
    }
    if (!value) {
      this.deleteSecret(trimmed);
      return;
    }
    this.cache.set(trimmed, value);
    this.saveToDisk();
  }

  deleteSecret(key: string): void {
    this.cache.delete(key.trim());
    this.saveToDisk();
  }

  private loadFromDisk(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    if (!this.safeStorage?.isEncryptionAvailable()) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Record<
        string,
        string
      >;
      for (const [k, b64] of Object.entries(raw)) {
        try {
          const decrypted = this.safeStorage.decryptString(
            Buffer.from(b64, "base64")
          );
          this.cache.set(k, decrypted);
        } catch {
          // Ignore corrupted/stale encrypted entries
        }
      }
    } catch {
      // Ignore unreadable store
    }
  }

  private saveToDisk(): void {
    if (!this.filePath || !this.safeStorage?.isEncryptionAvailable()) return;
    const encrypted: Record<string, string> = {};
    for (const [k, v] of this.cache.entries()) {
      encrypted[k] = this.safeStorage.encryptString(v).toString("base64");
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(encrypted, null, 2), {
      mode: 0o600,
    });
  }
}

export function createElectronSecretStore(): SafeSecretStore {
  try {
    // Lazy require so unit tests can import without Electron runtime
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app, safeStorage } = require("electron");
    return new SafeSecretStore({
      userDataDir: app.getPath("userData"),
      safeStorage,
    });
  } catch {
    return new SafeSecretStore();
  }
}

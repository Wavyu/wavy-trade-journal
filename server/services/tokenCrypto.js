const defaultProvider = {
  isAvailable: async () => false,
  backendName: 'none',
  encrypt: async () => {
    throw new Error('Token encryption provider is not available in this runtime.');
  },
  decrypt: async () => {
    throw new Error('Token decryption provider is not available in this runtime.');
  },
};

let activeProvider = defaultProvider;

/**
 * Registers an OS-backed token encryption provider (e.g. Electron safeStorage / Windows DPAPI).
 * Provider methods may be synchronous or return Promises.
 * @param {{ isAvailable?: () => boolean | Promise<boolean>; backendName?: string; encrypt: (plaintext: string) => string | Promise<string>; decrypt: (ciphertext: string) => string | { result?: string; plaintext?: string; shouldReEncrypt?: boolean } | Promise<string | { result?: string; plaintext?: string; shouldReEncrypt?: boolean }> }} provider
 */
export function setTokenCryptoProvider(provider) {
  if (!provider || typeof provider.encrypt !== 'function' || typeof provider.decrypt !== 'function') {
    throw new Error('Invalid token crypto provider');
  }
  activeProvider = {
    isAvailable: typeof provider.isAvailable === 'function' ? provider.isAvailable : () => true,
    backendName: String(provider.backendName || 'custom'),
    encrypt: provider.encrypt,
    decrypt: provider.decrypt,
  };
}

export function resetTokenCryptoProvider() {
  activeProvider = defaultProvider;
}

export async function isEncryptionAvailable() {
  try {
    return Boolean(await activeProvider.isAvailable());
  } catch {
    return false;
  }
}

export async function getEncryptionBackend() {
  return (await isEncryptionAvailable()) ? activeProvider.backendName : 'none';
}

export async function encryptToken(plaintext) {
  const s = String(plaintext || '');
  if (!s) return '';
  if (!(await isEncryptionAvailable())) {
    throw new Error('OS-backed token encryption is unavailable');
  }
  return activeProvider.encrypt(s);
}

export async function decryptTokenWithMeta(ciphertext) {
  const s = String(ciphertext || '');
  if (!s) return { plaintext: '', shouldReEncrypt: false };
  if (!(await isEncryptionAvailable())) {
    throw new Error('OS-backed token encryption is unavailable');
  }
  const out = await activeProvider.decrypt(s);
  if (typeof out === 'string') {
    return { plaintext: out, shouldReEncrypt: false };
  }
  return {
    plaintext: String(out?.result ?? out?.plaintext ?? ''),
    shouldReEncrypt: Boolean(out?.shouldReEncrypt),
  };
}

export async function decryptToken(ciphertext) {
  const { plaintext } = await decryptTokenWithMeta(ciphertext);
  return plaintext;
}

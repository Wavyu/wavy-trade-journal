const defaultProvider = {
  isAvailable: () => false,
  backendName: 'none',
  encrypt: () => {
    throw new Error('Token encryption provider is not available in this runtime.');
  },
  decrypt: () => {
    throw new Error('Token decryption provider is not available in this runtime.');
  },
};

let activeProvider = defaultProvider;

/**
 * Registers an OS-backed token encryption provider (e.g. Electron safeStorage / Windows DPAPI).
 * @param {{ isAvailable?: () => boolean; backendName?: string; encrypt: (plaintext: string) => string; decrypt: (ciphertext: string) => string }} provider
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

export function isEncryptionAvailable() {
  try {
    return Boolean(activeProvider.isAvailable());
  } catch {
    return false;
  }
}

export function getEncryptionBackend() {
  return isEncryptionAvailable() ? activeProvider.backendName : 'none';
}

export function encryptToken(plaintext) {
  const s = String(plaintext || '');
  if (!s) return '';
  if (!isEncryptionAvailable()) {
    throw new Error('OS-backed token encryption is unavailable');
  }
  return activeProvider.encrypt(s);
}

export function decryptToken(ciphertext) {
  const s = String(ciphertext || '');
  if (!s) return '';
  if (!isEncryptionAvailable()) {
    throw new Error('OS-backed token encryption is unavailable');
  }
  return activeProvider.decrypt(s);
}

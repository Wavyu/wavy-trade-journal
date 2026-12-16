import path from 'node:path';

export const BACKUP_FORMAT_V2 = 'wtj-backup-ndjson';
export const BACKUP_VERSION_V2 = 2;

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_SNAPSHOT_LINE_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_LINE_BYTES = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4096;
export const MAX_BACKUP_BYTES = 250 * 1024 * 1024;
export const MAX_LEGACY_JSON_BYTES = 100 * 1024 * 1024;

export const DEFAULT_BACKUP_LIMITS = Object.freeze({
  maxBackupBytes: MAX_BACKUP_BYTES,
  maxImageBytes: MAX_IMAGE_BYTES,
  maxSnapshotLineBytes: MAX_SNAPSHOT_LINE_BYTES,
  maxImageLineBytes: MAX_IMAGE_LINE_BYTES,
  maxLegacyJsonBytes: MAX_LEGACY_JSON_BYTES,
});

const ALLOWED_MIME_MAP = new Map([
  ['png', 'image/png'],
  ['image/png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['image/webp', 'image/webp'],
  ['gif', 'image/gif'],
  ['image/gif', 'image/gif'],
]);

export function resolveBackupLimits(overrides = {}) {
  return {
    maxBackupBytes: Number(overrides.maxBackupBytes ?? DEFAULT_BACKUP_LIMITS.maxBackupBytes),
    maxImageBytes: Number(overrides.maxImageBytes ?? DEFAULT_BACKUP_LIMITS.maxImageBytes),
    maxSnapshotLineBytes: Number(
      overrides.maxSnapshotLineBytes ?? DEFAULT_BACKUP_LIMITS.maxSnapshotLineBytes
    ),
    maxImageLineBytes: Number(overrides.maxImageLineBytes ?? DEFAULT_BACKUP_LIMITS.maxImageLineBytes),
    maxLegacyJsonBytes: Number(
      overrides.maxLegacyJsonBytes ?? DEFAULT_BACKUP_LIMITS.maxLegacyJsonBytes
    ),
  };
}

export function base64EncodedLength(rawBytes) {
  if (!Number.isFinite(rawBytes) || rawBytes <= 0) return 0;
  return Math.ceil(rawBytes / 3) * 4;
}

export function calculateImageLineBytes(relPath, mime, rawBytes) {
  const envelope = `${JSON.stringify({ type: 'image', path: relPath, mime, data: '' })}\n`;
  return Buffer.byteLength(envelope, 'utf8') + base64EncodedLength(rawBytes);
}

export function normalizeImageMime(extOrMime) {
  if (typeof extOrMime !== 'string') return null;
  return ALLOWED_MIME_MAP.get(extOrMime.trim().toLowerCase()) || null;
}

export function mimeToExtension(mime) {
  const normalized = normalizeImageMime(mime);
  switch (normalized) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return null;
  }
}

export function sanitizeUploadFilename(relPath) {
  if (typeof relPath !== 'string' || !relPath.startsWith('/uploads/')) return null;
  const rest = relPath.slice('/uploads/'.length);
  if (!rest || rest.includes('/') || rest.includes('\\') || rest.includes('\0') || rest.includes('..')) {
    return null;
  }
  const base = path.posix.basename(rest);
  if (!base || base === '.' || base === '..') return null;

  const rawExt = path.posix.extname(base);
  const rawStem = path.posix.basename(base, rawExt);
  const safeStem = rawStem.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 64) || 'chart';
  const safeExt = rawExt.replace(/[^a-zA-Z0-9.]/g, '').toLowerCase().slice(0, 10);
  return `${safeStem}${safeExt}`;
}

export function formatBytesCompact(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

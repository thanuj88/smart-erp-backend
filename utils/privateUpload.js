const crypto = require('crypto');
const path = require('path');
const { saveImage } = require('./saveImage');
const imageStore = require('../services/imageStore');

const UPLOADS_ROOT = imageStore.UPLOADS_ROOT;
const PRIVATE_DIR = path.resolve(UPLOADS_ROOT, 'private', 'witnesses');
const LEGACY_DIR = path.resolve(UPLOADS_ROOT, 'witnesses');

/** Public /uploads must not serve ID photos. Product and receipt images stay public. */
function isBlockedUploadPath(urlPath) {
  const value = String(urlPath || '');
  return (
    value === '/witnesses' ||
    value.startsWith('/witnesses/') ||
    value === '/private' ||
    value.startsWith('/private/')
  );
}

async function savePrivateWitnessImage(base64Data) {
  if (!base64Data) return null;
  const filename = `${crypto.randomBytes(16).toString('hex')}.jpg`;
  const written = await saveImage(base64Data, 'private/witnesses', filename);
  if (!written) return null;
  return `private/witnesses/${filename}`;
}

/** Storage key for a stored ID photo path, or null when the path is not an ID photo. */
function witnessImageKey(storedPath) {
  if (!storedPath || typeof storedPath !== 'string') return null;
  const normalized = storedPath.replace(/\\/g, '/').trim();
  let relative = null;
  if (normalized.startsWith('private/witnesses/')) relative = normalized;
  else if (normalized.startsWith('/uploads/witnesses/')) relative = normalized.slice('/uploads/'.length);
  else return null;
  if (relative.includes('..')) return null;

  const filename = relative.slice(relative.lastIndexOf('/') + 1);
  if (!/^[A-Za-z0-9_.-]+$/.test(filename)) return null;
  const folder = relative.slice(0, relative.lastIndexOf('/'));
  if (folder !== 'private/witnesses' && folder !== 'witnesses') return null;
  return relative;
}

/** Local disk path of a stored ID photo. Only meaningful when images are not kept in S3. */
function resolveWitnessImageFile(storedPath) {
  const key = witnessImageKey(storedPath);
  if (!key) return null;
  const full = path.resolve(UPLOADS_ROOT, ...key.split('/'));
  const allowed = [PRIVATE_DIR + path.sep, LEGACY_DIR + path.sep];
  if (!allowed.some((dir) => full.startsWith(dir))) return null;
  return full;
}

/** @returns {Promise<Buffer|null>} */
async function readWitnessImage(storedPath) {
  const key = witnessImageKey(storedPath);
  return key ? imageStore.readImage(key) : null;
}

async function discardWitnessImage(storedPath) {
  const key = witnessImageKey(storedPath);
  if (key) await imageStore.deleteImage(key).catch(() => {});
}

module.exports = {
  isBlockedUploadPath,
  savePrivateWitnessImage,
  resolveWitnessImageFile,
  readWitnessImage,
  discardWitnessImage,
};

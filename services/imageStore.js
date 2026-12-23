/**
 * Where uploaded images live. Keys look like "products/x.jpg" or "private/witnesses/y.jpg".
 *
 * Local development writes under backend/uploads. A deployment sets UPLOADS_BUCKET and every key
 * is stored in S3 under "uploads/", so CloudFront can serve the public folders at the same /uploads
 * path the app already uses. Private folders are only reachable through the authenticated API.
 */
const fs = require('fs');
const path = require('path');

const UPLOADS_ROOT = path.resolve(__dirname, '../uploads');
const S3_PREFIX = 'uploads/';

const CONTENT_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

let s3Client = null;

function bucketName(env = process.env) {
  return String(env.UPLOADS_BUCKET || '').trim() || null;
}

function isS3Enabled(env = process.env) {
  return Boolean(bucketName(env));
}

/** Tests inject a fake client; pass null to reset. */
function _setS3Client(next) {
  s3Client = next;
}

function getS3Client() {
  if (s3Client) return s3Client;
  const { S3Client } = require('@aws-sdk/client-s3');
  s3Client = new S3Client({ region: process.env.AWS_REGION });
  return s3Client;
}

function assertSafeKey(key) {
  const value = String(key || '');
  if (!value || value.startsWith('/') || value.includes('\\') || value.split('/').includes('..')) {
    throw new Error(`Unsafe upload key: ${value}`);
  }
  return value;
}

function contentTypeFor(key) {
  return CONTENT_TYPES[path.extname(key).toLowerCase()] || 'application/octet-stream';
}

function localPath(key) {
  return path.join(UPLOADS_ROOT, ...key.split('/'));
}

async function putImage(key, bytes) {
  const safeKey = assertSafeKey(key);
  if (isS3Enabled()) {
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: bucketName(),
        Key: S3_PREFIX + safeKey,
        Body: bytes,
        ContentType: contentTypeFor(safeKey),
        CacheControl: safeKey.startsWith('private/') ? 'private, no-store' : 'public, max-age=31536000, immutable',
      })
    );
    return;
  }
  const file = localPath(safeKey);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, bytes);
}

/** @returns {Promise<Buffer|null>} null when the image does not exist. */
async function readImage(key) {
  const safeKey = assertSafeKey(key);
  if (isS3Enabled()) {
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    try {
      const result = await getS3Client().send(
        new GetObjectCommand({ Bucket: bucketName(), Key: S3_PREFIX + safeKey })
      );
      return Buffer.from(await result.Body.transformToByteArray());
    } catch (err) {
      if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }
  try {
    return await fs.promises.readFile(localPath(safeKey));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function deleteImage(key) {
  const safeKey = assertSafeKey(key);
  if (isS3Enabled()) {
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    await getS3Client().send(new DeleteObjectCommand({ Bucket: bucketName(), Key: S3_PREFIX + safeKey }));
    return;
  }
  await fs.promises.unlink(localPath(safeKey)).catch(() => {});
}

module.exports = {
  UPLOADS_ROOT,
  S3_PREFIX,
  isS3Enabled,
  putImage,
  readImage,
  deleteImage,
  _setS3Client,
};

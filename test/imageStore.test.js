const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const imageStore = require('../services/imageStore');
const { saveImage } = require('../utils/saveImage');
const { savePrivateWitnessImage, readWitnessImage, discardWitnessImage } = require('../utils/privateUpload');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG.split(',')[1], 'base64');

/** Records S3 commands and keeps objects in memory. */
function fakeS3() {
  const objects = new Map();
  const sent = [];
  return {
    objects,
    sent,
    async send(command) {
      const name = command.constructor.name;
      const { Bucket, Key, Body } = command.input;
      sent.push({ name, ...command.input });
      if (name === 'PutObjectCommand') objects.set(`${Bucket}/${Key}`, Buffer.from(Body));
      if (name === 'DeleteObjectCommand') objects.delete(`${Bucket}/${Key}`);
      if (name === 'GetObjectCommand') {
        const body = objects.get(`${Bucket}/${Key}`);
        if (!body) throw Object.assign(new Error('missing'), { name: 'NoSuchKey' });
        return { Body: { transformToByteArray: async () => new Uint8Array(body) } };
      }
      return {};
    },
  };
}

afterEach(() => {
  delete process.env.UPLOADS_BUCKET;
  imageStore._setS3Client(null);
});

test('with UPLOADS_BUCKET set, product images go to S3 under uploads/ with the public path unchanged', async () => {
  process.env.UPLOADS_BUCKET = 'posbright-media';
  const s3 = fakeS3();
  imageStore._setS3Client(s3);

  const publicPath = await saveImage(PNG, 'products', 'product_1.jpg');

  assert.equal(publicPath, '/uploads/products/product_1.jpg');
  const put = s3.sent.find((c) => c.name === 'PutObjectCommand');
  assert.equal(put.Bucket, 'posbright-media');
  assert.equal(put.Key, 'uploads/products/product_1.jpg');
  assert.equal(put.ContentType, 'image/jpeg');
  assert.match(put.CacheControl, /public/);
  assert.deepEqual(s3.objects.get('posbright-media/uploads/products/product_1.jpg'), PNG_BYTES);
});

test('ID photos are stored privately in S3 and read back only through the store', async () => {
  process.env.UPLOADS_BUCKET = 'posbright-media';
  const s3 = fakeS3();
  imageStore._setS3Client(s3);

  const stored = await savePrivateWitnessImage(PNG);
  assert.match(stored, /^private\/witnesses\/[0-9a-f]{32}\.jpg$/);
  const put = s3.sent.find((c) => c.name === 'PutObjectCommand');
  assert.equal(put.Key, `uploads/${stored}`);
  assert.equal(put.CacheControl, 'private, no-store');

  assert.deepEqual(await readWitnessImage(stored), PNG_BYTES);
  await discardWitnessImage(stored);
  assert.equal(await readWitnessImage(stored), null);
});

test('paths that are not ID photos are never read from storage', async () => {
  process.env.UPLOADS_BUCKET = 'posbright-media';
  const s3 = fakeS3();
  imageStore._setS3Client(s3);

  assert.equal(await readWitnessImage('products/product_1.jpg'), null);
  assert.equal(await readWitnessImage('private/witnesses/../../secret.jpg'), null);
  assert.equal(await readWitnessImage('/uploads/witnesses/a/b.jpg'), null);
  assert.equal(s3.sent.length, 0);
});

test('unsafe keys are refused before any storage call', async () => {
  await assert.rejects(imageStore.putImage('../escape.jpg', PNG_BYTES), /Unsafe upload key/);
  await assert.rejects(imageStore.putImage('/abs.jpg', PNG_BYTES), /Unsafe upload key/);
  await assert.rejects(imageStore.readImage('a\\b.jpg'), /Unsafe upload key/);
});

test('without UPLOADS_BUCKET images are written to and read from local disk', async () => {
  const stored = await savePrivateWitnessImage(PNG);
  const file = require('../utils/privateUpload').resolveWitnessImageFile(stored);
  try {
    assert.ok(fs.existsSync(file));
    assert.deepEqual(await readWitnessImage(stored), PNG_BYTES);
  } finally {
    await discardWitnessImage(stored);
  }
  assert.equal(fs.existsSync(file), false);
});

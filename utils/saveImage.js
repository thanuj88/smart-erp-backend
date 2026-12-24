const imageStore = require('../services/imageStore');

/**
 * Persist a base64 data-URL image under uploads/{folder}/ (local disk or S3).
 * @returns {Promise<string|null>} Public path e.g. /uploads/products/foo.jpg
 */
async function saveImage(base64Data, folder, filename) {
  if (!base64Data) return null;

  const base64Image = base64Data.includes(';base64,')
    ? base64Data.split(';base64,').pop()
    : base64Data;
  await imageStore.putImage(`${folder}/${filename}`, Buffer.from(base64Image, 'base64'));
  return `/uploads/${folder}/${filename}`;
}

module.exports = { saveImage };

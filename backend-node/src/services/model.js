'use strict';
const { FaceEmbedding, Anggota } = require('../models');
const ai = require('./ai');

/** Latih ulang knn.pkl dari seluruh embedding anggota aktif yang memberi persetujuan biometrik. */
async function retrainModel() {
  const rows = await FaceEmbedding.findAll({
    attributes: ['anggota_id', 'embedding'],
    include: [{ model: Anggota, as: 'anggota', attributes: [], where: { status_aktif: true, persetujuan_biometrik: true } }],
    raw: true,
  });
  const items = rows.map((r) => ({
    label: String(r.anggota_id),
    vector: typeof r.embedding === 'string' ? JSON.parse(r.embedding) : r.embedding,
  }));
  const result = await ai.train(items);
  console.log(`[model] KNN dilatih ulang: ${items.length} embedding, ${result.knn.n_classes} anggota`);
  return result;
}

module.exports = { retrainModel };

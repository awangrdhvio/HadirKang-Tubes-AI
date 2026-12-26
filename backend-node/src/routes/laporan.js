'use strict';
const express = require('express');
const fs = require('fs');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const { Op, fn, col } = require('sequelize');
const { Anggota, SesiPresensi, Kehadiran, Izin, FaceEmbedding, sequelize } = require('../models');
const { authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/http');
const { serializeSesi } = require('../services/sesi');
const { absolutePath } = require('../services/storage');
const { now, toDateStr, toDateTimeStr, toTimeStr, isValidDateStr } = require('../utils/time');

const router = express.Router();
router.use(authenticate, authorize('admin'));

const STATUS_LABEL = { hadir: 'Hadir', terlambat: 'Terlambat', izin: 'Izin', sakit: 'Sakit', alpa: 'Alpa', belum: 'Belum presensi' };

async function dataSesi(sesiId) {
  const sesi = await SesiPresensi.findByPk(sesiId);
  if (!sesi) throw new HttpError(404, 'Sesi tidak ditemukan');
  const rows = await Kehadiran.findAll({ where: { sesi_id: sesi.id }, include: [{ model: Anggota, as: 'anggota' }] });
  const data = rows.map((k) => ({
    nomor_induk: k.anggota.nomor_induk, nama: k.anggota.nama, unit: k.anggota.unit || '-', status: k.status,
    waktu: k.waktu_presensi ? toTimeStr(new Date(k.waktu_presensi)) : '-', metode: k.metode,
    jarak: k.jarak !== null ? Number(k.jarak).toFixed(4) : '-', skor: k.skor_kemiripan !== null ? Number(k.skor_kemiripan).toFixed(4) : '-',
    keterangan: k.keterangan || '', snapshot: k.snapshot_path,
  }));
  if (sesi.status === 'dibuka') {
    const sudah = new Set(rows.map((k) => k.anggota_id));
    (await Anggota.findAll({ where: { status_aktif: true } })).filter((a) => !sudah.has(a.id)).forEach((a) => data.push({
      nomor_induk: a.nomor_induk, nama: a.nama, unit: a.unit || '-', status: 'belum', waktu: '-', metode: '-', jarak: '-', skor: '-', keterangan: '', snapshot: null,
    }));
  }
  data.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
  return { sesi: serializeSesi(sesi), data };
}

async function dataRekap(dari, sampai) {
  const sesiList = await SesiPresensi.findAll({ where: { tanggal: { [Op.between]: [dari, sampai] } }, attributes: ['id'] });
  const ids = sesiList.map((s) => s.id);
  const anggota = await Anggota.findAll({ where: { status_aktif: true }, order: [['nama', 'ASC']] });
  const counts = ids.length ? await Kehadiran.findAll({ where: { sesi_id: { [Op.in]: ids } }, attributes: ['anggota_id', 'status', [fn('COUNT', col('id')), 'n']], group: ['anggota_id', 'status'], raw: true }) : [];
  const map = new Map();
  counts.forEach((c) => {
    const m = map.get(c.anggota_id) || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
    m[c.status] = Number(c.n);
    map.set(c.anggota_id, m);
  });
  const data = anggota.map((a) => {
    const m = map.get(a.id) || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
    const total = ids.length;
    return { nomor_induk: a.nomor_induk, nama: a.nama, unit: a.unit || '-', ...m, total_sesi: total,
      persentase: total ? Math.round(((m.hadir + m.terlambat) / total) * 1000) / 10 : 0 };
  });
  return { dari, sampai, total_sesi: ids.length, data };
}

// ---------------- Writer XLSX ----------------
async function sendXlsx(res, filename, title, subtitle, columns, rows) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hadir Kang';
  const ws = wb.addWorksheet('Rekap');
  ws.addRow([title]).font = { bold: true, size: 14 };
  ws.addRow([subtitle]);
  ws.addRow([`Diekspor: ${toDateTimeStr(now())} (jam server)`]);
  ws.addRow([]);
  const header = ws.addRow(columns.map((c) => c.header));
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF131A2A' } }; });
  rows.forEach((r, i) => ws.addRow(columns.map((c) => (c.key === 'no' ? i + 1 : r[c.key]))));
  columns.forEach((c, i) => { ws.getColumn(i + 1).width = c.width || 14; });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}

// ---------------- Writer PDF ----------------
function sendPdf(res, filename, title, subtitle, columns, rows, opts = {}) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
  doc.pipe(res);
  doc.fontSize(15).font('Helvetica-Bold').text(title);
  doc.fontSize(9).font('Helvetica').fillColor('#444').text(subtitle).text(`Diekspor: ${toDateTimeStr(now())} (jam server)`).fillColor('#000');
  doc.moveDown(0.6);
  const totalW = doc.page.width - 64;
  const sumW = columns.reduce((s, c) => s + (c.pdfWidth || 1), 0);
  const widths = columns.map((c) => ((c.pdfWidth || 1) / sumW) * totalW);
  const rowH = opts.rowHeight || 18;
  const drawHeader = () => {
    let x = 32;
    const y = doc.y;
    doc.rect(32, y, totalW, rowH).fill('#131A2A');
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8);
    columns.forEach((c, i) => { doc.text(c.header, x + 3, y + 5, { width: widths[i] - 6, ellipsis: true, lineBreak: false }); x += widths[i]; });
    doc.fillColor('#000').font('Helvetica');
    doc.y = y + rowH;
  };
  drawHeader();
  rows.forEach((r, idx) => {
    if (doc.y + rowH > doc.page.height - 40) { doc.addPage(); drawHeader(); }
    const y = doc.y;
    if (idx % 2 === 1) doc.rect(32, y, totalW, rowH).fill('#F1F5F9').fillColor('#000');
    let x = 32;
    doc.fontSize(8);
    columns.forEach((c, i) => {
      if (c.key === 'snapshot') {
        const abs = r.snapshot ? absolutePath(r.snapshot) : null;
        if (abs && fs.existsSync(abs)) {
          try { doc.image(abs, x + 3, y + 2, { fit: [rowH - 4, rowH - 4] }); } catch (e) { /* abaikan gambar rusak */ }
        } else doc.text('-', x + 3, y + 5, { width: widths[i] - 6, lineBreak: false });
      } else {
        const v = c.key === 'no' ? idx + 1 : (c.format ? c.format(r[c.key]) : r[c.key]);
        doc.text(String(v ?? ''), x + 3, y + (rowH - 8) / 2, { width: widths[i] - 6, ellipsis: true, lineBreak: false });
      }
      x += widths[i];
    });
    doc.y = y + rowH;
  });
  doc.end();
}

router.get('/sesi/:id/export', asyncHandler(async (req, res) => {
  const { sesi, data } = await dataSesi(req.params.id);
  const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
  const title = `Rekap Kehadiran — ${sesi.nama_sesi}`;
  const subtitle = `Tanggal ${sesi.tanggal} · ${sesi.jam_mulai_hm}–${sesi.jam_selesai_hm} · batas terlambat ${sesi.batas_terlambat_hm} · status ${sesi.status}`;
  const cols = [
    { header: 'No', key: 'no', width: 5, pdfWidth: 0.4 }, { header: 'Nomor Induk', key: 'nomor_induk', width: 16, pdfWidth: 1.1 },
    { header: 'Nama', key: 'nama', width: 28, pdfWidth: 2 }, { header: 'Unit', key: 'unit', width: 14, pdfWidth: 0.9 },
    { header: 'Status', key: 'status', width: 14, pdfWidth: 0.9, format: (v) => STATUS_LABEL[v] || v },
    { header: 'Waktu', key: 'waktu', width: 10, pdfWidth: 0.7 }, { header: 'Metode', key: 'metode', width: 10, pdfWidth: 0.7 },
    { header: 'Jarak KNN', key: 'jarak', width: 10, pdfWidth: 0.7 }, { header: 'Kemiripan', key: 'skor', width: 10, pdfWidth: 0.7 },
    { header: 'Keterangan', key: 'keterangan', width: 30, pdfWidth: 1.8 },
  ];
  const file = `rekap_sesi_${sesi.id}_${sesi.tanggal}`;
  if (format === 'pdf') return sendPdf(res, file, title, subtitle, [...cols.slice(0, 1), { header: 'Foto', key: 'snapshot', pdfWidth: 0.5 }, ...cols.slice(1)], data, { rowHeight: 26 });
  const rows = data.map((d) => ({ ...d, status: STATUS_LABEL[d.status] || d.status }));
  return sendXlsx(res, file, title, subtitle, cols, rows);
}));

router.get('/rekap', asyncHandler(async (req, res) => {
  const sampai = isValidDateStr(req.query.sampai) ? req.query.sampai : toDateStr(now());
  const d = new Date(); d.setDate(1);
  const dari = isValidDateStr(req.query.dari) ? req.query.dari : toDateStr(d);
  if (dari > sampai) throw new HttpError(400, 'Rentang tanggal tidak valid');
  const rekap = await dataRekap(dari, sampai);
  const format = req.query.format;
  if (!format || format === 'json') return res.json(rekap);
  const cols = [
    { header: 'No', key: 'no', width: 5, pdfWidth: 0.4 }, { header: 'Nomor Induk', key: 'nomor_induk', width: 16, pdfWidth: 1.1 },
    { header: 'Nama', key: 'nama', width: 28, pdfWidth: 2 }, { header: 'Unit', key: 'unit', width: 14, pdfWidth: 1 },
    { header: 'Hadir', key: 'hadir', width: 8, pdfWidth: 0.6 }, { header: 'Terlambat', key: 'terlambat', width: 10, pdfWidth: 0.7 },
    { header: 'Izin', key: 'izin', width: 8, pdfWidth: 0.5 }, { header: 'Sakit', key: 'sakit', width: 8, pdfWidth: 0.5 },
    { header: 'Alpa', key: 'alpa', width: 8, pdfWidth: 0.5 }, { header: 'Total Sesi', key: 'total_sesi', width: 10, pdfWidth: 0.7 },
    { header: '% Kehadiran', key: 'persentase', width: 12, pdfWidth: 0.8, format: (v) => `${v}%` },
  ];
  const title = 'Rekap Kehadiran Periode';
  const subtitle = `${dari} s/d ${sampai} · ${rekap.total_sesi} sesi`;
  const file = `rekap_${dari}_${sampai}`;
  if (format === 'pdf') return sendPdf(res, file, title, subtitle, cols, rekap.data);
  return sendXlsx(res, file, title, subtitle, cols, rekap.data);
}));

router.get('/dashboard', asyncHandler(async (req, res) => {
  const today = toDateStr(now());
  const [totalAnggota, terdaftarWajah, izinMenunggu, sesiHariIni] = await Promise.all([
    Anggota.count({ where: { status_aktif: true } }),
    FaceEmbedding.count({ distinct: true, col: 'anggota_id' }),
    Izin.count({ where: { status: 'menunggu' } }),
    SesiPresensi.findAll({ where: { tanggal: today }, order: [['jam_mulai', 'ASC']] }),
  ]);
  const ids = sesiHariIni.map((s) => s.id);
  const statusHariIni = ids.length ? await Kehadiran.findAll({ where: { sesi_id: { [Op.in]: ids } }, attributes: ['status', [fn('COUNT', col('id')), 'n']], group: ['status'], raw: true }) : [];
  const ringkas = { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
  statusHariIni.forEach((r) => { ringkas[r.status] = Number(r.n); });
  const tren = await sequelize.query(
    `SELECT s.tanggal, SUM(k.status IN ('hadir','terlambat')) AS hadir, COUNT(k.id) AS total
       FROM sesi_presensi s LEFT JOIN kehadiran k ON k.sesi_id = s.id
      WHERE s.tanggal >= DATE_SUB(:today, INTERVAL 13 DAY) GROUP BY s.tanggal ORDER BY s.tanggal`,
    { replacements: { today }, type: sequelize.QueryTypes.SELECT },
  );
  res.json({ tanggal: today, total_anggota: totalAnggota, terdaftar_wajah: terdaftarWajah, izin_menunggu: izinMenunggu,
    sesi_hari_ini: sesiHariIni.map(serializeSesi), kehadiran_hari_ini: ringkas,
    tren: tren.map((t) => ({ tanggal: typeof t.tanggal === 'string' ? t.tanggal : toDateStr(new Date(t.tanggal)), hadir: Number(t.hadir || 0), total: Number(t.total || 0) })) });
}));

module.exports = router;

import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import * as D from './db.js';
import { addDays, mondayOf } from '../src/lib/dates.js';
import { evalBlock, fmt } from '../src/lib/rules.js';

const PORT = process.env.PORT || 3000;
const DEVICE_KEY = process.env.DEVICE_KEY || '3003';
const BLE_SECRET = process.env.BLE_SECRET || 'secreto_papeleria_trenecito_2026';
D.seedIfEmpty();

const app = express();
app.use(express.json());
const wrap = (fn) => (req, res) => {
  try { fn(req, res); } catch (e) { res.status(400).json({ ok: false, msg: e.message }); }
};

app.get('/api/state', wrap((req, res) => {
  const q = String(req.query.start || '');
  const start = mondayOf(/^\d{4}-\d{2}-\d{2}$/.test(q) ? q : new Date());
  res.json({ cfg: D.getCfg(), emps: D.getEmps(), week: D.getWeek(start), next: D.getWeek(addDays(start, 7)) });
}));

// Endpoint del ESP32: solo manda el UID. La hora la pone el servidor.
app.post('/api/punch', wrap((req, res) => {
  if (req.get('x-api-key') !== DEVICE_KEY) return res.status(401).json({ ok: false, msg: 'Clave inválida' });
  const r = D.registrarChecada(req.body.uid, new Date());
  res.status(r.status).json(r.body);
}));

// Simulador del panel web (fecha y hora elegidas por el administrador).
app.post('/api/simulate', wrap((req, res) => {
  const { uid, date, time } = req.body;
  const r = D.registrarChecada(uid, new Date(`${date}T${time}:00`), true);
  res.status(r.status).json(r.body);
}));

app.put('/api/config', wrap((req, res) => { D.setCfg(req.body.k, Number(req.body.v)); res.json({ ok: true }); }));
app.put('/api/schedule', wrap((req, res) => { D.setSchedule(req.body.start, req.body.empId, req.body.days); res.json({ ok: true }); }));
app.put('/api/blocks/:id', wrap((req, res) => { D.fixOut(Number(req.params.id), Number(req.body.o)); res.json({ ok: true }); }));
app.post('/api/reset', wrap((req, res) => { D.resetData(); res.json({ ok: true }); }));

app.get('/api/last-unknown', wrap((req, res) => res.json(D.lastUnknown())));
app.post('/api/employees', wrap((req, res) => res.json({ ok: true, id: D.createEmployee(req.body) })));
app.put('/api/employees/:id', wrap((req, res) => { D.updateEmployee(req.params.id, req.body); res.json({ ok: true }); }));
app.delete('/api/employees/:id', wrap((req, res) => { D.deactivateEmployee(req.params.id); res.json({ ok: true }); }));

function validarTokenBLE(tokenRecibido) {
  if (!tokenRecibido) return false;
  const ventana = Math.floor(Math.floor(Date.now() / 1000) / 30);
  for (const v of [ventana, ventana - 1, ventana + 1]) {
    const hmac = crypto.createHmac('sha256', BLE_SECRET).update(String(v)).digest();
    const code = ((hmac[0] & 0x7f) << 24) | (hmac[1] << 16) | (hmac[2] << 8) | hmac[3];
    if (String(code % 1000000).padStart(6, '0') === String(tokenRecibido).trim()) return true;
  }
  return false;
}

app.post('/api/recibos/solicitar', (req, res) => {
  try {
    const { empId, bleToken, metodo = 'NFC+BLE' } = req.body || {};

    // 1. Validar presencia física (Token BLE del ESP32)
    if (!validarTokenBLE(bleToken)) {
      return res.status(403).json({ ok: false, msg: 'Presencia física no verificada. Acércate al mostrador y escanea el Bluetooth del ESP32.' });
    }

    // 2. Buscar empleado activo por No. de Empleado
    const emp = D.getEmps().find((e) => e.id === String(empId || '').trim());
    if (!emp) {
      return res.status(404).json({ ok: false, msg: 'Número de empleado no encontrado.' });
    }

    // 3. Calcular nómina de la semana actual
    const start = mondayOf(new Date());
    const end = addDays(start, 6);
    const cfg = D.getCfg();
    const weekData = D.getWeek(start)[emp.id] || Array.from({ length: 7 }, () => []);
    const DIAS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

    let totalMin = 0;
    let totalRet = 0;
    let totalExt = 0;
    const filas = weekData.map((blocks, idx) => {
      let minDia = 0;
      let retDia = 0;
      let extDia = 0;
      for (const b of blocks) {
        const ev = evalBlock(b, cfg);
        minDia += ev.worked || 0;
        retDia += ev.late || 0;
        extDia += ev.extra || 0;
      }
      totalMin += minDia;
      totalRet += retDia;
      totalExt += extDia;
      const ent = blocks[0]?.i != null ? fmt(blocks[0].i) : '—';
      const sal = blocks[blocks.length - 1]?.o != null ? fmt(blocks[blocks.length - 1].o) : '—';
      return { dia: `${DIAS[idx]} ${addDays(start, idx)}`, ent, sal, horas: (minDia / 60).toFixed(2), ret: retDia, ext: (extDia / 60).toFixed(2) };
    });

    const tarifaHora = cfg.rate || 50;
    const pagoNormal = (totalMin / 60) * tarifaHora;
    const pagoExtra = (totalExt / 60) * tarifaHora * 1.5;
    const totalPagar = pagoNormal + pagoExtra;

    // 4. Registrar auditoría
    D.logReceiptAudit({ empId: emp.id, start, end, method: metodo, ip: req.ip, total: totalPagar });

    // 5. Generar PDF
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="recibo_${emp.id}_${start}.pdf"`);

    const doc = new PDFDocument({ margin: 45, size: 'LETTER' });
    doc.pipe(res);

    doc.fontSize(18).fillColor('#0F1F3D').text('Papelería El Trenecito', { align: 'center' });
    doc.fontSize(11).fillColor('#5B7BA8').text('Recibo de Nómina Semanal', { align: 'center' }).moveDown(1);

    doc.fontSize(10).fillColor('#0F1F3D');
    doc.text(`Empleado: ${emp.name} (${emp.id})   |   Área: ${emp.area}`);
    doc.text(`Periodo: ${start} al ${end}`);
    doc.text(`Fecha de emisión: ${new Date().toLocaleString('es-MX')}   |   Método: ${metodo}`).moveDown(1);

    doc.fontSize(9.5).text('Día / Fecha          Entrada   Salida    Horas    Retardo(m)   Extra(h)');
    doc.moveTo(45, doc.y + 2).lineTo(565, doc.y + 2).stroke('#CCCCCC');
    doc.moveDown(0.5);
    for (const f of filas) {
      doc.text(`${f.dia.padEnd(20)} ${f.ent.padEnd(9)} ${f.sal.padEnd(9)} ${f.horas.padEnd(8)} ${String(f.ret).padEnd(12)} ${f.ext}`);
    }

    doc.moveDown(1);
    doc.fontSize(10).text(`Tarifa base: $${tarifaHora.toFixed(2)} MXN/h   |   Horas totales: ${(totalMin / 60).toFixed(2)} h   |   Retardos: ${totalRet} min`);
    doc.moveDown(0.4).fontSize(13).fillColor('#5396FF').text(`Total a pagar: $${totalPagar.toFixed(2)} MXN`);
    doc.end();
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor listo. En esta computadora: http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log(`Para el ESP32 usa: http://${i.address}:${PORT}/api/punch`);
  if (DEVICE_KEY === 'cambia-esta-clave') console.log('Aviso: cambia DEVICE_KEY (variable de entorno) y la clave del ESP32.');
});

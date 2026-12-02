import { useState } from 'react';
import { Box } from '../ui.jsx';

const SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
const CHAR_TOKEN_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';
const CHAR_ACK_UUID = '1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e';

export default function ReciboNomina() {
  const [bleState, setBleState] = useState({ status: 'idle', token: '', ackChar: null, device: null });
  const [empId, setEmpId] = useState('');
  const [nip, setNip] = useState('');
  const [manualToken, setManualToken] = useState('');
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [loading, setLoading] = useState(false);

  const bleSoportado = typeof navigator !== 'undefined' && !!navigator.bluetooth;

  async function conectarBLE() {
    setMsg({ type: '', text: '' });
    if (!bleSoportado) {
      setBleState({ status: 'unsupported', token: '', ackChar: null, device: null });
      return;
    }
    try {
      setBleState((s) => ({ ...s, status: 'connecting' }));
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [SERVICE_UUID] }],
      });
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(SERVICE_UUID);
      const tokenChar = await service.getCharacteristic(CHAR_TOKEN_UUID);
      const ackChar = await service.getCharacteristic(CHAR_ACK_UUID);
      const val = await tokenChar.readValue();
      const token = new TextDecoder().decode(val).trim();

      setBleState({ status: 'connected', token, ackChar, device });
      setMsg({ type: 'ok', text: 'Presencia física verificada vía Bluetooth.' });
    } catch (e) {
      setBleState({ status: 'idle', token: '', ackChar: null, device: null });
      setMsg({ type: 'err', text: `No se pudo conectar al ESP32: ${e.message}` });
    }
  }

  async function descargarRecibo(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    const tokenFinal = bleState.status === 'connected' ? bleState.token : manualToken.trim();
    const metodo = bleState.status === 'connected' ? 'NFC+BLE' : 'NFC+CODIGO_LOCAL';

    if (!tokenFinal) {
      setMsg({ type: 'err', text: 'Primero valida tu presencia física con Bluetooth o ingresa el código.' });
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/recibos/solicitar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ empId: empId.trim(), nip: nip.trim(), bleToken: tokenFinal, metodo }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.msg || 'Error al validar credenciales o presencia.');
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `recibo_nomina_${empId.trim()}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);

      if (bleState.ackChar) {
        await bleState.ackChar.writeValue(new TextEncoder().encode('OK')).catch(() => {});
        bleState.device?.gatt?.disconnect();
      }
      setMsg({ type: 'ok', text: 'Recibo descargado y entrega registrada.' });
    } catch (err) {
      setMsg({ type: 'err', text: err.message });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Box
      title="Recibo de Nómina (NFC + BLE)"
      note="Acércate al mostrador, valida tu presencia por Bluetooth con el ESP32 e ingresa tu ID y NIP de 4 dígitos."
    >
      <div className="row" style={{ marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
        <button type="button" className="p" onClick={conectarBLE} disabled={bleState.status === 'connecting'}>
          {bleState.status === 'connecting' ? 'Buscando ESP32...' : bleState.status === 'connected' ? '✓ Presencia BLE verificada' : '1. Validar presencia (Bluetooth)'}
        </button>
        {!bleSoportado && (
          <span className="sub">Tu navegador (ej. iOS/Safari) no soporta Web Bluetooth. Usa el código de 6 dígitos del mostrador.</span>
        )}
      </div>

      <form onSubmit={descargarRecibo} className="row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
        <label>
          <span>No. Empleado</span>
          <input value={empId} onChange={(e) => setEmpId(e.target.value)} placeholder="Ej. E01" required />
        </label>
        <label>
          <span>NIP (4 dígitos)</span>
          <input type="password" maxLength={4} value={nip} onChange={(e) => setNip(e.target.value)} placeholder="••••" required />
        </label>
        {bleState.status !== 'connected' && (
          <label>
            <span>Código BLE (fallback iOS)</span>
            <input value={manualToken} onChange={(e) => setManualToken(e.target.value)} placeholder="6 dígitos" maxLength={6} />
          </label>
        )}
        <button type="submit" className="p" disabled={loading}>
          {loading ? 'Generando PDF...' : '2. Descargar Recibo PDF'}
        </button>
      </form>

      {msg.text && (
        <p style={{ marginTop: 12, fontWeight: 600, color: msg.type === 'ok' ? '#16a34a' : '#dc2626' }}>
          {msg.text}
        </p>
      )}
    </Box>
  );
}

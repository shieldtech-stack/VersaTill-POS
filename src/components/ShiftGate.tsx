import { useState } from 'react';
import { usePosStore } from '../store/posStore';
import { formatKes } from '../shared/pricing';
import FullScreenButton from './FullScreenButton';

export default function ShiftGate() {
  const activeUser = usePosStore((s) => s.activeUser);
  const openShift = usePosStore((s) => s.openShift);
  const logout = usePosStore((s) => s.logout);
  const [floatInput, setFloatInput] = useState('5000');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleOpen() {
    const value = Number(floatInput);
    if (!Number.isFinite(value) || value < 0) {
      setError('Enter a valid opening float amount.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await openShift(Math.round(value * 100));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div style={{ position: 'fixed', top: 10, right: 12 }}>
        <FullScreenButton />
      </div>
      <div className="card" style={{ width: 420 }}>
        <h2 style={{ marginTop: 0 }}>Open Shift</h2>
        <p style={{ color: '#94a3b8', fontSize: 13 }}>
          Signed in as <strong style={{ color: '#f8fafc' }}>{activeUser?.full_name}</strong> (
          {activeUser?.role}). Count the drawer float before the first sale.
        </p>
        <label className="field-label">Opening float (KES)</label>
        <input
          className="input"
          inputMode="decimal"
          value={floatInput}
          onChange={(e) => setFloatInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleOpen()}
        />
        <div style={{ color: '#94a3b8', fontSize: 12, marginTop: 6 }}>
          {Number.isFinite(Number(floatInput)) ? formatKes(Math.round(Number(floatInput) * 100)) : '—'}
        </div>
        {error && <div className="error-text">{error}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <button className="btn active" onClick={handleOpen} disabled={busy}>
            {busy ? 'Opening...' : 'Open Shift'}
          </button>
          <button className="btn" onClick={logout}>
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}

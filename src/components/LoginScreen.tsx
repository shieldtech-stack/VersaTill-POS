import { useState } from 'react';
import { usePosStore } from '../store/posStore';
import FullScreenButton from './FullScreenButton';

export default function LoginScreen({ showDemoHints = true }: { showDemoHints?: boolean }) {
  const loginWithPin = usePosStore((s) => s.loginWithPin);
  const profile = usePosStore((s) => s.profile);
  const users = usePosStore((s) => s.users);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(value: string) {
    if (!value) return;
    setBusy(true);
    setError('');
    try {
      const user = await loginWithPin(value);
      if (!user) {
        setError(showDemoHints ? 'Invalid PIN. Check the demo PINs below.' : 'Invalid PIN. Try again.');
        setPin('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  function press(key: string) {
    if (busy) return;
    if (key === 'CLR') {
      setPin('');
      return;
    }
    if (key === 'DEL') {
      setPin((p) => p.slice(0, -1));
      return;
    }
    if (pin.length >= 6) return;
    setPin((p) => p + key);
  }

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'DEL'];

  return (
    <div className="login-wrap">
      <div style={{ position: 'fixed', top: 10, right: 12 }}>
        <FullScreenButton />
      </div>
      <div className="card login-card">
        <div className="login-brand">
          <div className="login-logo">VT</div>
          <div>
            <h1 style={{ margin: 0, fontSize: 22 }}>VersaTill POS</h1>
            <div style={{ color: '#94a3b8', fontSize: 13 }}>
              {profile?.business_name} • {profile?.vertical_preset}
            </div>
          </div>
        </div>

        <div className="pin-display">{pin ? '•'.repeat(pin.length) : 'Enter PIN'}</div>

        <div className="keypad">
          {keys.map((k) => (
            <button
              key={k}
              className={`key ${k === 'CLR' || k === 'DEL' ? 'key-fn' : ''}`}
              onClick={() => press(k)}
              disabled={busy}
            >
              {k === 'DEL' ? '⌫' : k === 'CLR' ? 'Clear' : k}
            </button>
          ))}
        </div>

        <button className="btn active wide" onClick={() => submit(pin)} disabled={busy || pin.length < 4}>
          {busy ? 'Checking...' : 'Sign In'}
        </button>

        {error && <div className="error-text">{error}</div>}

        {showDemoHints && (
          <div className="login-hint">
            <div style={{ marginBottom: 4 }}>Demo staff PINs:</div>
            {users.map((u) => (
              <span key={u.id} className="badge" style={{ margin: 2 }}>
                {u.full_name} ({u.role})
              </span>
            ))}
            <div style={{ marginTop: 6, fontSize: 12 }}>Manager 1234 • Cashier 1111 • Pharmacist 2222 • Stylist 3333 / 4444</div>
          </div>
        )}
      </div>
    </div>
  );
}

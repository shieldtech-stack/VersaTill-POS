import { useEffect, useState } from 'react';
import { usePosStore } from './store/posStore';
import LoginScreen from './components/LoginScreen';
import ShiftGate from './components/ShiftGate';
import PosWorkspace from './components/PosWorkspace';
import { ShiftHandoverGate } from './components/Modals';

export default function App() {
  const profile = usePosStore((s) => s.profile);
  const activeUser = usePosStore((s) => s.activeUser);
  const activeShift = usePosStore((s) => s.activeShift);
  const bootstrap = usePosStore((s) => s.bootstrap);
  const [loadError, setLoadError] = useState<string | null>(null);

  async function load() {
    try {
      setLoadError(null);
      if (!window.posApi) {
        throw new Error(
          'window.posApi is undefined. Open the app in the Electron window, not in a browser tab.'
        );
      }
      await bootstrap();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loadError) {
    return (
      <div className="login-wrap">
        <div className="card" style={{ maxWidth: 560, borderColor: '#ef4444' }}>
          <h2 style={{ marginTop: 0, color: '#f87171' }}>Startup Error</h2>
          <pre style={{ whiteSpace: 'pre-wrap', color: '#fecaca', fontSize: 13 }}>{loadError}</pre>
          <button className="btn active" onClick={load}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!profile) {
    return <div className="login-wrap muted">Initializing local database...</div>;
  }

  if (!activeUser) return <LoginScreen />;
  if (!activeShift) return <ShiftGate />;
  if (activeShift.opened_by_user_id !== activeUser.id) return <ShiftHandoverGate />;
  return <PosWorkspace key={activeShift.id} />;
}

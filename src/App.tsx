import { useEffect, useState } from 'react';
import { usePosStore } from './store/posStore';
import LoginScreen from './components/LoginScreen';
import ShiftGate from './components/ShiftGate';
import PosWorkspace from './components/PosWorkspace';
import { ShiftHandoverGate } from './components/Modals';
import SetupWizard from './components/SetupWizard';
import type { SetupStatus } from './shared/types';

export default function App() {
  const profile = usePosStore((s) => s.profile);
  const activeUser = usePosStore((s) => s.activeUser);
  const activeShift = usePosStore((s) => s.activeShift);
  const bootstrap = usePosStore((s) => s.bootstrap);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [demoHints, setDemoHints] = useState(false);

  async function load() {
    try {
      setLoadError(null);
      if (!window.posApi) {
        throw new Error(
          'window.posApi is undefined. Open the app in the Electron window, not in a browser tab.'
        );
      }
      const status = await window.posApi.getSetupStatus();
      setSetupStatus(status);
      setDemoHints(status.completed_at === null);
      if (status.needs_setup) return;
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

  if (!setupStatus) {
    return <div className="login-wrap muted">Initializing local database...</div>;
  }

  if (setupStatus.needs_setup) {
    return <SetupWizard initial={setupStatus} onComplete={async () => { await load(); }} />;
  }

  if (!profile) {
    return <div className="login-wrap muted">Initializing local database...</div>;
  }

  if (!activeUser) return <LoginScreen showDemoHints={demoHints} />;
  if (!activeShift) return <ShiftGate />;
  if (activeShift.opened_by_user_id !== activeUser.id) return <ShiftHandoverGate />;
  return <PosWorkspace key={activeShift.id} />;
}

import { useState } from 'react';
import type {
  CompleteSetupInput,
  PrinterMode,
  SetupDraft,
  SetupStatus,
  TaxMode,
  VerticalPreset,
} from '../shared/types';
import { PRESET_CHOICES } from '../shared/setupRules';

const STEPS = ['Business', 'Tax', 'Receipt and terminal', 'Owner account', 'Review'];

function plainError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function starterDraft(status: SetupStatus): SetupDraft {
  if (status.draft) return status.draft;
  return {
    step: 1,
    business_name: '',
    branch_name: 'Main Branch',
    phone: '',
    tax_pin: '',
    business_types: ['RETAIL'],
    currency_code: 'KES',
    vat_registered: true,
    default_tax_mode: 'INCLUSIVE',
    default_vat_rate_bps: 1600,
    receipt_header: '',
    receipt_footer: 'Thank you for shopping with us!',
    terminal_name: 'TILL-01',
    printer_mode: 'OS',
    printer_host: '',
    printer_port: 9100,
    printer_paper_width: 42,
    owner_full_name: '',
    owner_username: '',
  };
}

function presetLabel(value: string): string {
  return PRESET_CHOICES.find((p) => p.value === value)?.label ?? value;
}

export default function SetupWizard({
  initial,
  onComplete,
}: {
  initial: SetupStatus;
  onComplete: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<SetupDraft>(() => starterDraft(initial));
  const [pin, setPin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const step = Math.min(STEPS.length, Math.max(1, draft.step));

  function update(patch: Partial<SetupDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function toggleType(type: VerticalPreset) {
    const has = draft.business_types.includes(type);
    const next = has
      ? draft.business_types.filter((value) => value !== type)
      : [...draft.business_types, type];
    update({ business_types: next });
  }

  function stepProblem(): string | null {
    if (step === 1) {
      if (!draft.business_name.trim()) return 'Enter the business name.';
      if (draft.business_types.length === 0) return 'Choose at least one business type.';
      if (!/^[A-Za-z]{3}$/.test(draft.currency_code.trim())) {
        return 'Currency code must be 3 letters, for example KES.';
      }
    }
    if (step === 2) {
      const rate = Number(draft.default_vat_rate_bps);
      if (!Number.isFinite(rate) || rate < 0 || rate > 10000) {
        return 'VAT rate must be between 0 and 100 percent.';
      }
    }
    if (step === 3) {
      if (draft.printer_mode === 'ESC_POS_LAN') {
        if (!draft.printer_host.trim()) return 'Enter the network printer address.';
        const port = Number(draft.printer_port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          return 'Printer port must be between 1 and 65535.';
        }
      }
    }
    return null;
  }

  async function goToStep(nextStep: number) {
    setError('');
    setNote('');
    setBusy(true);
    try {
      const saved = await window.posApi.saveSetupDraft({ ...draft, step: nextStep });
      if (saved.draft) setDraft(saved.draft);
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  }

  async function next() {
    const problem = stepProblem();
    if (problem) {
      setError(problem);
      return;
    }
    await goToStep(Math.min(STEPS.length, step + 1));
  }

  async function back() {
    await goToStep(Math.max(1, step - 1));
  }

  async function finish() {
    setError('');
    setNote('');
    if (!draft.owner_full_name.trim()) {
      setError('Enter the owner name.');
      return;
    }
    if (!/^\d{4,8}$/.test(pin)) {
      setError('Owner PIN must be 4 to 8 digits.');
      return;
    }
    if (pin !== pinConfirm) {
      setError('The owner PINs do not match.');
      return;
    }
    setBusy(true);
    try {
      const input: CompleteSetupInput = { ...draft, owner_pin: pin, owner_pin_confirm: pinConfirm };
      const status = await window.posApi.completeSetup(input);
      void status;
      setNote('Setup complete. Opening the till...');
      await onComplete();
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap" style={{ alignItems: 'flex-start', overflowY: 'auto' }}>
      <div className="card" style={{ width: 720, maxWidth: '95vw', margin: '24px 0' }}>
        <div className="login-brand" style={{ marginBottom: 6 }}>
          <div className="login-logo">VT</div>
          <div>
            <h1 style={{ margin: 0, fontSize: 22 }}>Set up VersaTill</h1>
            <div style={{ color: '#94a3b8', fontSize: 13 }}>
              First-time setup. It works offline and does not need internet.
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '10px 0 14px' }}>
          {STEPS.map((label, index) => {
            const n = index + 1;
            return (
              <span
                key={label}
                className="badge"
                style={{
                  background: n === step ? '#0ea5e9' : '#1e293b',
                  color: n === step ? '#fff' : '#94a3b8',
                }}
              >
                {n}. {label}
              </span>
            );
          })}
        </div>

        {step === 1 && (
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Business profile</h3>
            <label className="field-label" htmlFor="setup-name">Business name (required)</label>
            <input
              id="setup-name"
              className="input"
              value={draft.business_name}
              placeholder="e.g. Wanjiku General Shop"
              onChange={(e) => update({ business_name: e.target.value })}
            />
            <label className="field-label" htmlFor="setup-branch">Branch name</label>
            <input
              id="setup-branch"
              className="input"
              value={draft.branch_name}
              placeholder="Main Branch"
              onChange={(e) => update({ branch_name: e.target.value })}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label className="field-label" htmlFor="setup-phone">Phone</label>
                <input
                  id="setup-phone"
                  className="input"
                  value={draft.phone}
                  onChange={(e) => update({ phone: e.target.value })}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="setup-pin-tax">KRA PIN (optional)</label>
                <input
                  id="setup-pin-tax"
                  className="input"
                  value={draft.tax_pin}
                  onChange={(e) => update({ tax_pin: e.target.value })}
                />
              </div>
            </div>
            <label className="field-label" style={{ marginTop: 8 }}>Business types (choose one or more)</label>
            <div style={{ display: 'grid', gap: 6 }}>
              {PRESET_CHOICES.map((choice) => (
                <label
                  key={choice.value}
                  style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13 }}
                >
                  <input
                    type="checkbox"
                    checked={draft.business_types.includes(choice.value)}
                    onChange={() => toggleType(choice.value)}
                    style={{ marginTop: 3 }}
                  />
                  <span>
                    <strong>{choice.label}</strong>
                    <span className="muted"> - {choice.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <label className="field-label" htmlFor="setup-currency" style={{ marginTop: 8 }}>
              Currency code (3 letters)
            </label>
            <input
              id="setup-currency"
              className="input"
              style={{ width: 120 }}
              value={draft.currency_code}
              maxLength={3}
              onChange={(e) => update({ currency_code: e.target.value.toUpperCase() })}
            />
          </div>
        )}

        {step === 2 && (
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Tax settings</h3>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={draft.vat_registered}
                onChange={(e) => update({ vat_registered: e.target.checked })}
              />
              Business is VAT registered (charge VAT)
            </label>
            <p className="muted" style={{ fontSize: 12, margin: '6px 0 10px' }}>
              Turn this off if the business is below the VAT threshold. An owner can change this later in Settings.
            </p>
            <label className="field-label" htmlFor="setup-tax-mode">Tax mode</label>
            <select
              id="setup-tax-mode"
              className="input"
              value={draft.default_tax_mode}
              onChange={(e) => update({ default_tax_mode: e.target.value as TaxMode })}
            >
              <option value="INCLUSIVE">VAT inclusive (prices include VAT)</option>
              <option value="EXCLUSIVE">VAT exclusive (VAT added on top)</option>
            </select>
            <label className="field-label" htmlFor="setup-vat-rate" style={{ marginTop: 8 }}>
              Default VAT rate in percent
            </label>
            <input
              id="setup-vat-rate"
              className="input"
              style={{ width: 140 }}
              inputMode="decimal"
              value={draft.default_vat_rate_bps / 100}
              onChange={(e) => {
                const next = Number(e.target.value);
                update({ default_vat_rate_bps: Number.isFinite(next) ? Math.round(next * 100) : 0 });
              }}
            />
          </div>
        )}

        {step === 3 && (
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Receipt and terminal</h3>
            <label className="field-label" htmlFor="setup-receipt-header">Receipt header line (optional)</label>
            <input
              id="setup-receipt-header"
              className="input"
              value={draft.receipt_header}
              placeholder="e.g. Your trusted neighbourhood shop"
              onChange={(e) => update({ receipt_header: e.target.value })}
            />
            <label className="field-label" htmlFor="setup-receipt-footer">Receipt footer line</label>
            <input
              id="setup-receipt-footer"
              className="input"
              value={draft.receipt_footer}
              placeholder="Thank you for shopping with us!"
              onChange={(e) => update({ receipt_footer: e.target.value })}
            />
            <label className="field-label" htmlFor="setup-terminal-name" style={{ marginTop: 8 }}>
              Terminal name
            </label>
            <input
              id="setup-terminal-name"
              className="input"
              value={draft.terminal_name}
              placeholder="TILL-01"
              onChange={(e) => update({ terminal_name: e.target.value })}
            />
            <h4 style={{ margin: '14px 0 6px', fontSize: 14 }}>Receipt printer</h4>
            <label className="field-label" htmlFor="setup-printer-mode">Printer type</label>
            <select
              id="setup-printer-mode"
              className="input"
              value={draft.printer_mode}
              onChange={(e) => update({ printer_mode: e.target.value as PrinterMode })}
            >
              <option value="OS">System printer (default)</option>
              <option value="ESC_POS_LAN">ESC/POS network printer (LAN)</option>
            </select>
            {draft.printer_mode === 'ESC_POS_LAN' && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 8, marginTop: 8 }}>
                  <div>
                    <label className="field-label" htmlFor="setup-printer-host">Printer IP address</label>
                    <input
                      id="setup-printer-host"
                      className="input"
                      value={draft.printer_host}
                      placeholder="192.168.1.200"
                      onChange={(e) => update({ printer_host: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="setup-printer-port">Port</label>
                    <input
                      id="setup-printer-port"
                      className="input"
                      inputMode="numeric"
                      value={draft.printer_port}
                      onChange={(e) => {
                        const n = Math.round(Number(e.target.value));
                        update({ printer_port: Number.isFinite(n) ? n : 0 });
                      }}
                    />
                  </div>
                </div>
                <label className="field-label" htmlFor="setup-paper" style={{ marginTop: 8 }}>
                  Paper width
                </label>
                <select
                  id="setup-paper"
                  className="input"
                  value={draft.printer_paper_width}
                  onChange={(e) =>
                    update({ printer_paper_width: Number(e.target.value) === 32 ? 32 : 42 })
                  }
                >
                  <option value={42}>80 mm (42 columns)</option>
                  <option value={32}>58 mm (32 columns)</option>
                </select>
              </>
            )}
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              Kitchen, bar and full printer settings can be changed later in Settings.
            </p>
          </div>
        )}

        {step === 4 && (
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Owner account</h3>
            <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>
              The owner account has the Manager role. Use this PIN to sign in and to approve manager actions. There are
              no demo accounts in a new installation.
            </p>
            <label className="field-label" htmlFor="setup-owner-name">Owner full name (required)</label>
            <input
              id="setup-owner-name"
              className="input"
              value={draft.owner_full_name}
              onChange={(e) => update({ owner_full_name: e.target.value })}
            />
            <label className="field-label" htmlFor="setup-owner-username">Username</label>
            <input
              id="setup-owner-username"
              className="input"
              value={draft.owner_username}
              placeholder="e.g. owner"
              onChange={(e) => update({ owner_username: e.target.value.toLowerCase() })}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label className="field-label" htmlFor="setup-owner-pin">Owner PIN (4 to 8 digits)</label>
                <input
                  id="setup-owner-pin"
                  className="input"
                  type="password"
                  inputMode="numeric"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="setup-owner-pin2">Repeat PIN</label>
                <input
                  id="setup-owner-pin2"
                  className="input"
                  type="password"
                  inputMode="numeric"
                  value={pinConfirm}
                  onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 8))}
                />
              </div>
            </div>
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              The PIN is not saved in the setup draft. If the app closes before you finish, enter the PIN again.
            </p>
          </div>
        )}

        {step === 5 && (
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Review and finish</h3>
            <table>
              <tbody>
                <tr><td>Business</td><td>{draft.business_name}</td></tr>
                <tr><td>Branch</td><td>{draft.branch_name || '-'}</td></tr>
                <tr><td>Business types</td><td>{draft.business_types.map(presetLabel).join(', ')}</td></tr>
                <tr><td>Currency</td><td>{draft.currency_code}</td></tr>
                <tr><td>VAT</td><td>{draft.vat_registered ? `Registered, ${draft.default_vat_rate_bps / 100}% ${draft.default_tax_mode === 'INCLUSIVE' ? 'inclusive' : 'exclusive'}` : 'Not registered'}</td></tr>
                <tr><td>Receipt header</td><td>{draft.receipt_header || '-'}</td></tr>
                <tr><td>Receipt footer</td><td>{draft.receipt_footer || '-'}</td></tr>
                <tr><td>Terminal name</td><td>{draft.terminal_name}</td></tr>
                <tr>
                  <td>Receipt printer</td>
                  <td>
                    {draft.printer_mode === 'ESC_POS_LAN'
                      ? `Network ${draft.printer_host}:${draft.printer_port}, ${draft.printer_paper_width} columns`
                      : 'System printer'}
                  </td>
                </tr>
                <tr><td>Owner</td><td>{draft.owner_full_name} ({draft.owner_username})</td></tr>
              </tbody>
            </table>
            <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
              Complete setup creates the business profile, starter categories and the owner account. Your data is saved
              only when this step succeeds.
            </p>
          </div>
        )}

        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        {note && <div style={{ color: '#4ade80', fontSize: 13, marginTop: 10 }}>{note}</div>}

        <div style={{ display: 'flex', gap: 8, marginTop: 16, alignItems: 'center' }}>
          {step > 1 && (
            <button className="btn" onClick={back} disabled={busy}>
              Back
            </button>
          )}
          <div style={{ flex: 1 }} />
          {step < STEPS.length ? (
            <button className="btn active" onClick={next} disabled={busy}>
              {busy ? 'Saving...' : 'Save and continue'}
            </button>
          ) : (
            <button className="btn active" onClick={finish} disabled={busy}>
              {busy ? 'Saving...' : 'Complete setup'}
            </button>
          )}
        </div>
        <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          Each step is saved. If you close the app, setup continues from the same step.
        </div>
      </div>
    </div>
  );
}

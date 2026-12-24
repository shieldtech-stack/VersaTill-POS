import { BrowserWindow } from 'electron';
import type { PrinterConfig, PrinterTargetConfig } from '../../src/shared/types';
import { getOrderDetail, getOutletProfile } from '../db/repositories';
import { getSetting, setSetting } from '../db/settings';
import { buildKitchenTicketHtml, buildReceiptHtml } from '../../src/shared/receipt';
import {
  buildKitchenTicketEscPos,
  buildReceiptEscPos,
  sendEscPosLan,
  sendEscPosSerial,
} from './escpos';

const PRINT_TIMEOUT_MS = 15000;
const PRINTER_CONFIG_KEY = 'printer_config';

const DEFAULT_PRINTER_CONFIG: PrinterConfig = {
  receipt: {
    mode: 'OS',
    host: '192.168.1.200',
    port: 9100,
    serial_path: 'COM3',
    paper_width: 42,
    drawer_kick: true,
  },
  kitchen: {
    mode: 'OS',
    host: '192.168.1.201',
    port: 9100,
    serial_path: 'COM4',
    paper_width: 42,
    drawer_kick: false,
  },
  bar: {
    mode: 'OS',
    host: '192.168.1.202',
    port: 9100,
    serial_path: 'COM5',
    paper_width: 42,
    drawer_kick: false,
  },
};

function sanitizeTarget(
  raw: Partial<PrinterTargetConfig> | undefined,
  fallback: PrinterTargetConfig
): PrinterTargetConfig {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const port = Math.round(Number(raw.port));
  const mode = raw.mode === 'ESC_POS_LAN' || raw.mode === 'ESC_POS_SERIAL' ? raw.mode : 'OS';
  return {
    mode,
    host: String(raw.host ?? fallback.host).trim(),
    port: Number.isFinite(port) && port > 0 && port <= 65535 ? port : 9100,
    serial_path: String(raw.serial_path ?? fallback.serial_path).trim(),
    paper_width: raw.paper_width === 32 ? 32 : 42,
    drawer_kick: raw.drawer_kick === true,
  };
}

export function getPrinterConfig(): PrinterConfig {
  const raw = getSetting(PRINTER_CONFIG_KEY);
  if (!raw) {
    return {
      receipt: { ...DEFAULT_PRINTER_CONFIG.receipt },
      kitchen: { ...DEFAULT_PRINTER_CONFIG.kitchen },
      bar: { ...DEFAULT_PRINTER_CONFIG.bar },
    };
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // Old format had one shared printer config. Apply it to all printers.
    if (typeof parsed.mode === 'string') {
      const legacy = sanitizeTarget(parsed as Partial<PrinterTargetConfig>, DEFAULT_PRINTER_CONFIG.receipt);
      return {
        receipt: { ...legacy, drawer_kick: legacy.drawer_kick },
        kitchen: { ...legacy, drawer_kick: false },
        bar: { ...legacy, drawer_kick: false },
      };
    }
    return {
      receipt: sanitizeTarget(
        parsed.receipt as Partial<PrinterTargetConfig> | undefined,
        DEFAULT_PRINTER_CONFIG.receipt
      ),
      kitchen: sanitizeTarget(
        parsed.kitchen as Partial<PrinterTargetConfig> | undefined,
        DEFAULT_PRINTER_CONFIG.kitchen
      ),
      bar: sanitizeTarget(parsed.bar as Partial<PrinterTargetConfig> | undefined, DEFAULT_PRINTER_CONFIG.bar),
    };
  } catch {
    return {
      receipt: { ...DEFAULT_PRINTER_CONFIG.receipt },
      kitchen: { ...DEFAULT_PRINTER_CONFIG.kitchen },
      bar: { ...DEFAULT_PRINTER_CONFIG.bar },
    };
  }
}

export function setPrinterConfig(next: PrinterConfig): PrinterConfig {
  const clean: PrinterConfig = {
    receipt: sanitizeTarget(next.receipt, DEFAULT_PRINTER_CONFIG.receipt),
    kitchen: sanitizeTarget(next.kitchen, DEFAULT_PRINTER_CONFIG.kitchen),
    bar: sanitizeTarget(next.bar, DEFAULT_PRINTER_CONFIG.bar),
  };
  setSetting(PRINTER_CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export async function printHtmlDocument(
  html: string,
  _silent: boolean = false
): Promise<{ ok: boolean; error?: string }> {
  const printWin = new BrowserWindow({
    show: false,
    width: 340,
    height: 600,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  try {
    await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    // A hidden window cannot show the OS print dialog: webContents.print({ silent: false })
    // never calls back. Always print silently to the default printer and guard with a timeout.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Printer did not respond within 15 seconds.'));
      }, PRINT_TIMEOUT_MS);

      printWin.webContents.print(
        {
          silent: true,
          printBackground: true,
          margins: { marginType: 'none' },
        },
        (success, failureReason) => {
          clearTimeout(timer);
          if (!success && failureReason !== 'cancelled') {
            reject(new Error(failureReason || 'Unknown print error'));
          } else {
            resolve();
          }
        }
      );
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (!printWin.isDestroyed()) printWin.close();
  }
}

async function sendEscPos(
  config: PrinterTargetConfig,
  data: Buffer
): Promise<{ ok: boolean; error?: string }> {
  try {
    if (config.mode === 'ESC_POS_LAN') {
      if (!config.host) throw new Error('Network printer host is not set.');
      await sendEscPosLan(config.host, config.port, data);
    } else if (config.mode === 'ESC_POS_SERIAL') {
      await sendEscPosSerial(config.serial_path, data);
    } else {
      throw new Error('ESC/POS printer mode is not enabled.');
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function printReceipt(
  orderId: string,
  reprint: boolean = false
): Promise<{ ok: boolean; error?: string }> {
  const detail = getOrderDetail(orderId);
  if (!detail) return { ok: false, error: 'Order not found.' };
  const profile = getOutletProfile();
  const config = getPrinterConfig().receipt;

  if (config.mode === 'OS') {
    return printHtmlDocument(buildReceiptHtml(profile, detail, { reprint }), false);
  }

  const data = buildReceiptEscPos(profile, detail, {
    reprint,
    drawerKick: config.drawer_kick && !reprint,
    width: config.paper_width,
  });
  return sendEscPos(config, data);
}

export async function printKitchenTicket(
  orderId: string,
  route: string
): Promise<{ ok: boolean; error?: string }> {
  const detail = getOrderDetail(orderId);
  if (!detail) return { ok: false, error: 'Order not found.' };
  const profile = getOutletProfile();
  if (!profile.capabilities.includes('RESTAURANT')) {
    return { ok: false, error: 'Restaurant capability is not enabled for this business.' };
  }
  const config = getPrinterConfig();
  const target = route === 'BAR' ? config.bar : config.kitchen;

  if (target.mode === 'OS') {
    return printHtmlDocument(buildKitchenTicketHtml(profile, detail, route), false);
  }

  const data = buildKitchenTicketEscPos(profile, detail, route, { width: target.paper_width });
  return sendEscPos(target, data);
}

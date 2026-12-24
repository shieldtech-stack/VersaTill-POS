import type {
  RemoteFeatureConfig,
  RemoteFeatureId,
  RemoteFeatureStatus,
  RemoteServicesConfig,
  RemoteServicesStatus,
  SyncConfig,
} from '../../src/shared/types';
import { getSetting, setSetting } from '../db/settings';

// Remote services boundary (WO-VT-034).
// Remote (cloud) services are optional and off by default. They are stored
// separately from the local LAN business server config. Local sales, refunds
// and reports never call this module or wait for a remote endpoint.

const REMOTE_CONFIG_KEY = 'remote_services_config';
const LEGACY_SYNC_CONFIG_KEY = 'sync_config';

interface FeatureMeta {
  id: RemoteFeatureId;
  label: string;
  purpose: string;
  dataSent: string[];
  implemented: boolean;
}

const FEATURES: FeatureMeta[] = [
  {
    id: 'cloud_sync',
    label: 'Cloud sync',
    purpose: 'Copy sales, stock and customer data to a cloud server and pull catalog changes.',
    dataSent: [
      'Orders, order items and payments',
      'Stock movements',
      'Customer profile and ledger entries',
      'User profile without PIN hashes',
      'Terminal name, logged-in user and open shift',
    ],
    implemented: true,
  },
  {
    id: 'offsite_backup',
    label: 'Off-site backup',
    purpose: 'Copy verified backups to a remote store. Not built yet.',
    dataSent: ['Backup file'],
    implemented: false,
  },
  {
    id: 'remote_reporting',
    label: 'Remote reporting',
    purpose: 'Send sales summaries to a remote reporting service. Not built yet.',
    dataSent: ['Sales totals'],
    implemented: false,
  },
  {
    id: 'support_access',
    label: 'Support access',
    purpose: 'Let remote support staff view business data for a limited time. Not built yet.',
    dataSent: ['Business data'],
    implemented: false,
  },
];

const FEATURE_IDS: RemoteFeatureId[] = FEATURES.map((f) => f.id);

function emptyFeature(): RemoteFeatureConfig {
  return { enabled: false, endpoint: '', token: '' };
}

function defaultConfig(): RemoteServicesConfig {
  return {
    enabled: false,
    features: {
      cloud_sync: emptyFeature(),
      offsite_backup: emptyFeature(),
      remote_reporting: emptyFeature(),
      support_access: emptyFeature(),
    },
  };
}

function parseLegacySync(raw: string | null): RemoteServicesConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SyncConfig>;
    const cfg = defaultConfig();
    const enabled = parsed.enabled === true;
    cfg.features.cloud_sync = {
      enabled,
      endpoint: String(parsed.url ?? '').trim().replace(/\/+$/, ''),
      token: String(parsed.token ?? ''),
    };
    cfg.enabled = enabled;
    return cfg;
  } catch {
    return null;
  }
}

function readStoredConfig(): RemoteServicesConfig {
  const raw = getSetting(REMOTE_CONFIG_KEY);
  if (!raw) {
    return parseLegacySync(getSetting(LEGACY_SYNC_CONFIG_KEY)) ?? defaultConfig();
  }
  const base = defaultConfig();
  try {
    const parsed = JSON.parse(raw) as Partial<RemoteServicesConfig>;
    base.enabled = parsed.enabled === true;
    const storedFeatures = (parsed.features ?? {}) as Partial<Record<RemoteFeatureId, Partial<RemoteFeatureConfig>>>;
    for (const id of FEATURE_IDS) {
      const f = storedFeatures[id];
      if (!f) continue;
      base.features[id] = {
        enabled: f.enabled === true,
        endpoint: String(f.endpoint ?? '').trim().replace(/\/+$/, ''),
        token: String(f.token ?? ''),
      };
    }
  } catch {
    return defaultConfig();
  }
  return base;
}

function writeConfig(cfg: RemoteServicesConfig): void {
  setSetting(REMOTE_CONFIG_KEY, JSON.stringify(cfg));
}

export function getRemoteServicesConfig(): RemoteServicesConfig {
  return readStoredConfig();
}

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
}

export function isLoopbackHost(hostname: string): boolean {
  const host = stripBrackets(hostname);
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('127.');
}

export function isPrivateNetworkHost(hostname: string): boolean {
  const host = stripBrackets(hostname);
  if (isLoopbackHost(host)) return true;
  if (host.endsWith('.local')) return true;
  const parts = host.split('.').map((p) => Number(p));
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    if (parts[0] === 10) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
  }
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
  return false;
}

function normalizeEndpoint(raw: string, label: string): string {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} URL is not valid.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} URL must start with http:// or https://.`);
  }
  return trimmed;
}

function normalizeFeatureConfig(id: RemoteFeatureId, input: RemoteFeatureConfig): RemoteFeatureConfig {
  const meta = FEATURES.find((f) => f.id === id);
  if (!meta) throw new Error('Unknown remote service.');
  const enabled = input?.enabled === true;
  if (!meta.implemented) {
    if (enabled) throw new Error(`${meta.label} is not available in this version. No data is sent for it.`);
    return emptyFeature();
  }
  const endpoint = normalizeEndpoint(input?.endpoint ?? '', meta.label);
  const token = String(input?.token ?? '').trim();

  if (enabled) {
    if (!endpoint) throw new Error(`Enter the ${meta.label} URL to enable it.`);
    const host = stripBrackets(new URL(endpoint).hostname);
    if (!isLoopbackHost(host)) {
      if (!isPrivateNetworkHost(host) && new URL(endpoint).protocol !== 'https:') {
        throw new Error(`${meta.label} must use https:// for a server on the internet.`);
      }
      if (!token) {
        throw new Error(`An access token is required for ${meta.label} to a server on the network.`);
      }
    }
  }
  return { enabled, endpoint, token };
}

export function setRemoteFeatureConfig(id: RemoteFeatureId, input: RemoteFeatureConfig): RemoteServicesConfig {
  const cfg = readStoredConfig();
  cfg.features[id] = normalizeFeatureConfig(id, input);
  writeConfig(cfg);
  return cfg;
}

// Sync config is the public shape for the cloud_sync remote feature. The
// local LAN business server uses its own separate setting.
export function getSyncConfig(): SyncConfig {
  const cfg = readStoredConfig();
  const f = cfg.features.cloud_sync;
  return { enabled: f.enabled === true, url: f.endpoint, token: f.token };
}

export function setSyncConfig(next: SyncConfig): SyncConfig {
  const cfg = readStoredConfig();
  cfg.features.cloud_sync = normalizeFeatureConfig('cloud_sync', {
    enabled: next?.enabled === true,
    endpoint: next?.url ?? '',
    token: next?.token ?? '',
  });
  // Only cloud_sync is built. The master switch follows it so that turning
  // cloud sync off stops all remote traffic.
  cfg.enabled = cfg.features.cloud_sync.enabled === true;
  writeConfig(cfg);
  return getSyncConfig();
}

/** True only when the remote feature is configured and switched on. */
export function isCloudSyncEnabled(): boolean {
  const cfg = readStoredConfig();
  const f = cfg.features.cloud_sync;
  return cfg.enabled === true && f.enabled === true && f.endpoint !== '';
}

export function getRemoteServicesStatus(): RemoteServicesStatus {
  const cfg = readStoredConfig();
  const features: RemoteFeatureStatus[] = FEATURES.map((meta) => {
    const f = cfg.features[meta.id];
    let state: RemoteFeatureStatus['state'];
    let stateLabel: string;
    if (!meta.implemented) {
      state = 'UNAVAILABLE';
      stateLabel = 'Not available yet';
    } else if (!f.endpoint) {
      state = 'NOT_CONFIGURED';
      stateLabel = 'Not configured';
    } else if (cfg.enabled === true && f.enabled === true) {
      state = 'ENABLED';
      stateLabel = 'On';
    } else {
      state = 'DISABLED';
      stateLabel = 'Off';
    }
    return {
      id: meta.id,
      label: meta.label,
      purpose: meta.purpose,
      data_sent: meta.dataSent,
      implemented: meta.implemented,
      configured: f.endpoint !== '',
      enabled: meta.implemented && cfg.enabled === true && f.enabled === true,
      state,
      state_label: stateLabel,
      endpoint: meta.implemented ? f.endpoint : '',
    };
  });
  return {
    remote_enabled: cfg.enabled === true,
    note: 'Local sales, refunds and reports do not use remote services. Remote services are off unless you set them up.',
    features,
  };
}

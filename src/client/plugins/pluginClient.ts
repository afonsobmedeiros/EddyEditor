import type {
  InstalledPluginInfo,
  PluginCreateRequest,
  PluginInstallRequest,
  PluginScope,
  PluginsOverviewResponse,
} from '../../shared/types.js';
import { api } from '../api.js';

async function req<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'X-Eddy-Token': api.getToken(),
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(endpoint, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const pluginClient = {
  fetchOverview(): Promise<PluginsOverviewResponse> {
    return req<PluginsOverviewResponse>('/api/plugins');
  },

  reloadAll(): Promise<PluginsOverviewResponse> {
    return req<PluginsOverviewResponse>('/api/plugins/reload', { method: 'POST' });
  },

  install(payload: PluginInstallRequest): Promise<{ ok: boolean; plugin: InstalledPluginInfo; overview: PluginsOverviewResponse }> {
    return req('/api/plugins/install', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  create(payload: PluginCreateRequest): Promise<{
    ok: boolean;
    plugin?: InstalledPluginInfo;
    dir: string;
    files: string[];
    overview: PluginsOverviewResponse;
  }> {
    return req('/api/plugins/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  remove(
    id: string,
    scope?: PluginScope,
    keepSecrets = false,
  ): Promise<{ ok: boolean; removedDir: string; scope: PluginScope; overview: PluginsOverviewResponse }> {
    const qs = new URLSearchParams();
    if (scope) qs.set('scope', scope);
    if (keepSecrets) qs.set('keepSecrets', '1');
    const q = qs.toString() ? `?${qs.toString()}` : '';
    return req(`/api/plugins/${encodeURIComponent(id)}${q}`, { method: 'DELETE' });
  },

  toggle(
    id: string,
    enabled: boolean,
    scope: PluginScope = 'global',
  ): Promise<{ ok: boolean; plugin: InstalledPluginInfo; overview: PluginsOverviewResponse }> {
    return req(`/api/plugins/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled, scope }),
    });
  },

  updateSettings(
    id: string,
    settings: Record<string, unknown>,
    scope: PluginScope = 'global',
  ): Promise<{ ok: boolean; plugin: InstalledPluginInfo; overview: PluginsOverviewResponse }> {
    return req(`/api/plugins/${encodeURIComponent(id)}/settings`, {
      method: 'PUT',
      body: JSON.stringify({ settings, scope }),
    });
  },

  setSecret(
    id: string,
    key: string,
    value: string,
  ): Promise<{ ok: boolean; secretKeys: string[]; overview: PluginsOverviewResponse }> {
    return req(`/api/plugins/${encodeURIComponent(id)}/secret`, {
      method: 'PUT',
      body: JSON.stringify({ key, value }),
    });
  },

  revealFolder(id: string): Promise<{ ok: boolean }> {
    return req(`/api/plugins/${encodeURIComponent(id)}/reveal`, { method: 'POST' });
  },

  async updatePlugin(id: string): Promise<{ updatedFrom: string; updatedTo: string }> {
    const res = await req<{
      ok: boolean;
      updatedFrom: string;
      updatedTo: string;
      overview: PluginsOverviewResponse;
    }>(`/api/plugins/${encodeURIComponent(id)}/update`, { method: 'POST' });
    return { updatedFrom: res.updatedFrom, updatedTo: res.updatedTo };
  },

  browse(kind: 'folder' | 'zip'): Promise<{ path: string | null }> {
    return req('/api/plugins/browse', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    });
  },

  async runBackendRoute<T = unknown>(pluginId: string, subPath: string, init?: RequestInit): Promise<T> {
    const cleaned = subPath.startsWith('/') ? subPath : `/${subPath}`;
    return req<T>(`/api/plugins/run/${encodeURIComponent(pluginId)}${cleaned}`, init);
  },

  getAssetUrl(pluginId: string, relPath: string, revision: number): string {
    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const token = encodeURIComponent(api.getToken());
    return `/api/plugins/assets/${encodeURIComponent(pluginId)}/${cleaned}?rev=${revision}&token=${token}`;
  },
};

export interface ShibaFontRecord {
  id: string;
  filePath: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  fileSha256: string;
  sourceType: string;
  displayName: string;
  familyZh?: string | null;
  familyEn: string;
  subfamily: string;
  postscriptName: string;
  fullName: string;
  weightClass: number;
  isItalic: boolean;
  isVariable?: boolean;
  variableAxes?: Array<{ tag: string; minValue: number; defaultValue: number; maxValue: number }>;
  nameAliases?: string[];
  pinyinFull: string;
  pinyinInitials: string;
  isInstalled: boolean;
  isActivated: boolean;
  isFavorite: boolean;
  tags: string[];
  cloudSynced: boolean;
  cloudKey?: string | null;
  updatedAt: number;
}

export interface ShibaFontEvent {
  event:
    | "connected"
    | "target_app_changed"
    | "library_updated"
    | "font_activated"
    | "font_deactivated"
    | "font_applied";
  [key: string]: unknown;
}

export interface LocalClientOptions {
  baseUrl?: string;
  token?: string;
}

/**
 * Local Bridge API Client for Figma plugins, Adobe UXP panels, browser extensions,
 * and desktop companion scripts connecting to a running ShibaFont instance.
 */
export class ShibaFontLocalClient {
  private readonly baseUrl: string;
  private readonly token?: string;

  constructor(options: LocalClientOptions = {}) {
    this.baseUrl = (options.baseUrl || "http://127.0.0.1:17890").replace(/\/+$/, "");
    this.token = options.token;
  }

  private headers(): HeadersInit {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) h["Authorization"] = `Bearer ${this.token}`;
    return h;
  }

  async health(): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl}/api/v1/health`);
    if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
    return res.json();
  }

  async searchFonts(params: {
    q?: string;
    source?: string;
    activated?: boolean;
    favorite?: boolean;
    collectionId?: string;
    limit?: number;
  } = {}): Promise<ShibaFontRecord[]> {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.source) qs.set("source", params.source);
    if (params.activated !== undefined) qs.set("activated", String(params.activated));
    if (params.favorite !== undefined) qs.set("favorite", String(params.favorite));
    if (params.collectionId) qs.set("collectionId", params.collectionId);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));

    const res = await fetch(`${this.baseUrl}/api/v1/fonts?${qs.toString()}`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`searchFonts failed: ${res.status}`);
    const data = (await res.json()) as { fonts: ShibaFontRecord[] };
    return data.fonts;
  }

  getFontFileUrl(fontId: string): string {
    return `${this.baseUrl}/api/v1/fonts/${encodeURIComponent(fontId)}/file`;
  }

  async fetchFontBytes(fontId: string): Promise<ArrayBuffer> {
    const res = await fetch(this.getFontFileUrl(fontId));
    if (!res.ok) throw new Error(`fetchFontBytes failed: ${res.status}`);
    return res.arrayBuffer();
  }

  async activateFont(fontId: string): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/api/v1/fonts/${encodeURIComponent(fontId)}/activate`,
      { method: "POST", headers: this.headers() }
    );
    if (!res.ok) throw new Error(`activateFont failed: ${res.status}`);
  }

  async deactivateFont(fontId: string): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/api/v1/fonts/${encodeURIComponent(fontId)}/deactivate`,
      { method: "POST", headers: this.headers() }
    );
    if (!res.ok) throw new Error(`deactivateFont failed: ${res.status}`);
  }

  async applyFont(
    fontId: string,
    target?: "auto" | "powerpoint" | "wps" | "photoshop" | "illustrator" | "figma"
  ): Promise<Record<string, unknown>> {
    const res = await fetch(
      `${this.baseUrl}/api/v1/fonts/${encodeURIComponent(fontId)}/apply`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ target }),
      }
    );
    if (!res.ok) throw new Error(`applyFont failed: ${res.status}`);
    return res.json();
  }

  async resolveAndInstallFonts(
    names: string[],
    options: {
      autoDownload?: boolean;
      installMode?: "install" | "activate";
      syncCloudFirst?: boolean;
    } = {}
  ): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl}/api/v1/fonts/resolve`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        names,
        autoDownload: options.autoDownload ?? true,
        installMode: options.installMode ?? "install",
        syncCloudFirst: options.syncCloudFirst ?? true,
      }),
    });
    if (!res.ok) throw new Error(`resolveAndInstallFonts failed: ${res.status}`);
    return res.json();
  }

  subscribeEvents(onEvent: (event: ShibaFontEvent) => void): () => void {
    const wsBase = this.baseUrl.replace(/^http/, "ws");
    const url = this.token
      ? `${wsBase}/api/v1/ws?token=${encodeURIComponent(this.token)}`
      : `${wsBase}/api/v1/ws`;
    const ws = new WebSocket(url);
    ws.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(String(ev.data)) as ShibaFontEvent);
      } catch {
        // ignore malformed frames
      }
    };
    return () => ws.close();
  }
}

/**
 * Cloud Sync Client for Cloudflare Workers + D1 + R2 backend.
 */
export class ShibaFontCloudClient {
  private readonly workerUrl: string;
  private readonly token?: string;

  constructor(workerUrl: string, token?: string) {
    this.workerUrl = workerUrl.replace(/\/+$/, "");
    this.token = token;
  }

  private headers(): HeadersInit {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) h["Authorization"] = `Bearer ${this.token}`;
    return h;
  }

  async getChanges(since = 0): Promise<unknown[]> {
    const res = await fetch(`${this.workerUrl}/v1/sync/changes?since=${since}`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`getChanges failed: ${res.status}`);
    const data = (await res.json()) as { fonts: unknown[] };
    return data.fonts;
  }

  async downloadFontBySha(sha256: string): Promise<ArrayBuffer> {
    const res = await fetch(`${this.workerUrl}/v1/fonts/${encodeURIComponent(sha256)}`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`downloadFontBySha failed: ${res.status}`);
    return res.arrayBuffer();
  }

  async resolveFonts(names: string[]): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.workerUrl}/v1/fonts/resolve`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ names }),
    });
    if (!res.ok) throw new Error(`resolveFonts failed: ${res.status}`);
    return res.json();
  }
}

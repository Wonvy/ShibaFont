import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownToLine,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  HelpCircle,
  Languages,
  Loader2,
  MousePointerClick,
  Palette,
  RefreshCw,
  ScanText,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Webhook,
  X,
} from "lucide-react";
import type {
  AiProviderProfile,
  ApiServerInfo,
  AppLogEntry,
  AppSettings,
  CloudCacheStats,
  OcrStatus,
  TargetAppInfo,
  TaskProgressEvent,
  ThemeMode,
  WatchedFolder,
} from "../types";
import {
  AI_PROVIDER_PRESETS,
  detectProviderFromApiKey,
  fetchAvailableModels,
  getProviderIdForUrl,
  resolveEffectiveAIConfig,
  testAIConnection,
} from "../lib/ai";
import { ACCENT_COLOR_PRESETS } from "../lib/theme";
import { useI18n } from "../lib/i18n";
import { isValidSearchTemplate, SEARCH_ENGINES } from "../lib/webSearch";
import {
  clearAppLogs,
  clearCloudCache,
  defaultSettingsFallback,
  getAppLogs,
  getCloudCacheStats,
  getOcrStatus,
  isPrivateCloudConfigured,
  isTauriRuntime,
  isWindowsPlatform,
  openLogsFolder,
  publishPublicSlimIndex,
  refreshPublicCatalogCache,
  regenerateApiToken,
  testCloudConnection,
  testHttpOcrConnection,
  testPublicCatalog,
} from "../lib/tauri";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

export type SettingsTab =
  | "appearance"
  | "folders"
  | "bridge"
  | "cloud"
  | "ai"
  | "api"
  | "updates"
  | "logs";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: SettingsTab;
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  folders: WatchedFolder[];
  onAddFolder: () => void;
  onRescanFolder: (id: string) => void;
  onRemoveFolder: (id: string) => void;
  onUpdateFolderOptions?: (
    folderId: string,
    opts: {
      defaultLicenseTier?: string | null;
      clearDefaultLicense?: boolean;
      syncToCloud?: boolean;
      metadataOnly?: boolean;
      applyToExisting?: boolean;
    }
  ) => Promise<void>;
  onOpenCuratorWorkbench?: () => void;
  onOpenFontMigration?: () => void;
  targetApp: TargetAppInfo;
  apiInfo: ApiServerInfo | null;
  onOpenApiDocs?: () => void;
  onSyncCloud: (includeSystem: boolean) => Promise<void>;
  publishingSlim?: boolean;
  publishSlimResult?: string | null;
  onPublishSlimIndex?: (draft: AppSettings) => Promise<void>;
  taskProgress?: TaskProgressEvent | null;
  cancellingTask?: boolean;
  onCancelTask?: () => void;
  appVersion: string;
  checkingUpdate: boolean;
  onCheckForUpdates: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open,
  onOpenChange,
  initialTab = "appearance",
  settings,
  onSaveSettings,
  folders,
  onAddFolder,
  onRescanFolder,
  onRemoveFolder,
  onUpdateFolderOptions,
  onOpenCuratorWorkbench,
  onOpenFontMigration,
  targetApp,
  apiInfo,
  onOpenApiDocs,
  onSyncCloud,
  publishingSlim,
  publishSlimResult,
  onPublishSlimIndex,
  taskProgress,
  cancellingTask,
  onCancelTask,
  appVersion,
  checkingUpdate,
  onCheckForUpdates,
  onNotify,
}) => {
  const {
    t,
    locale,
    availableLocales,
    setLocale,
    exportCurrentLocale,
    importLocaleFile,
    removeCustomLocale,
  } = useI18n();

  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [draft, setDraft] = useState<AppSettings>(() => ({
    ...settings,
    publicCatalog: {
      ...defaultSettingsFallback.publicCatalog,
      ...(settings.publicCatalog || {}),
    },
  }));
  const [apiPortText, setApiPortText] = useState(String(settings.apiPort || 17890));
  const [testingPublic, setTestingPublic] = useState(false);
  const [refreshingPublic, setRefreshingPublic] = useState(false);
  const [publicResult, setPublicResult] = useState<string | null>(null);
  const [testingCloud, setTestingCloud] = useState(false);
  const [localPublishingSlim, setLocalPublishingSlim] = useState(false);
  const [cloudResult, setCloudResult] = useState<string | null>(null);
  const isPublishingSlim = Boolean(publishingSlim || localPublishingSlim);
  const displayedCloudResult = cloudResult ?? publishSlimResult ?? null;
  const activePublishProgress =
    taskProgress && taskProgress.kind === "publish_index" && !taskProgress.done
      ? taskProgress
      : null;
  const [includeSystemBackup, setIncludeSystemBackup] = useState(false);
  const [cacheStats, setCacheStats] = useState<CloudCacheStats | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheResult, setCacheResult] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelFetchError, setModelFetchError] = useState<string | null>(null);
  const [customModelMode, setCustomModelMode] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestMsg, setAiTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [autoDetectedNotice, setAutoDetectedNotice] = useState<string | null>(null);
  const [privateCloudExpanded, setPrivateCloudExpanded] = useState(() =>
    isPrivateCloudConfigured(settings)
  );
  const [saving, setSaving] = useState(false);
  const [ocrStatus, setOcrStatus] = useState<OcrStatus | null>(null);
  const [ocrAdvancedOpen, setOcrAdvancedOpen] = useState(false);
  const [testingOcrHttp, setTestingOcrHttp] = useState(false);
  const [ocrHttpTestMsg, setOcrHttpTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const langFileRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const mergedAi = {
        ...defaultSettingsFallback.ai,
        ...(settings.ai || {}),
        profiles: { ...(settings.ai?.profiles || {}) },
      };
      if (!mergedAi.providerId) {
        mergedAi.providerId = getProviderIdForUrl(mergedAi.baseUrl);
      }
      setDraft({
        ...settings,
        r2: {
          ...defaultSettingsFallback.r2,
          ...(settings.r2 || {}),
        },
        publicCatalog: {
          ...defaultSettingsFallback.publicCatalog,
          ...(settings.publicCatalog || {}),
        },
        ai: mergedAi,
        ocr: {
          ...(defaultSettingsFallback.ocr!),
          ...(settings.ocr || {}),
        },
      });
      setApiPortText(String(settings.apiPort || 17890));
      setTab(initialTab);
      setPublicResult(null);
      setCloudResult(null);
      setCacheResult(null);
      setFetchedModels([]);
      setModelFetchError(null);
      setAiTestMsg(null);
      setOcrHttpTestMsg(null);
      setOcrAdvancedOpen(
        Boolean(
          settings.ocr?.httpEnabled ||
            settings.ocr?.visionModel?.trim() ||
            settings.ocr?.wechatOcrDir?.trim()
        )
      );
      setCustomModelMode(false);
      setAutoDetectedNotice(null);
      setPrivateCloudExpanded(isPrivateCloudConfigured(settings));
    }
    wasOpenRef.current = open;
  }, [open, settings, initialTab]);

  useEffect(() => {
    if (!open || tab !== "cloud") return;
    let cancelled = false;
    getCloudCacheStats()
      .then((st) => {
        if (!cancelled) setCacheStats(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, tab]);

  useEffect(() => {
    if (!open || tab !== "ai") return;
    let cancelled = false;
    getOcrStatus()
      .then((st) => {
        if (!cancelled) setOcrStatus(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, tab]);

  const clampPort = (raw: string): number => {
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return 17890;
    return Math.max(1024, Math.min(65535, parsed));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const safePort = clampPort(apiPortText);
      const nextDraft: AppSettings = { ...draft, apiPort: safePort };
      await onSaveSettings(nextDraft);
      onNotify(t("notice.settingsSaved"));
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const handleTestPublic = async () => {
    setTestingPublic(true);
    setPublicResult(null);
    try {
      const msg = await testPublicCatalog(draft);
      setPublicResult(`✓ ${msg}`);
    } catch (err) {
      setPublicResult(`✗ ${String(err)}`);
    } finally {
      setTestingPublic(false);
    }
  };

  const handleRefreshPublic = async () => {
    setRefreshingPublic(true);
    setPublicResult(null);
    try {
      await onSaveSettings(draft);
      const msg = await refreshPublicCatalogCache(draft);
      setPublicResult(`✓ ${msg}`);
    } catch (err) {
      setPublicResult(`✗ ${String(err)}`);
    } finally {
      setRefreshingPublic(false);
    }
  };

  const handleTestCloud = async () => {
    setTestingCloud(true);
    setCloudResult(null);
    try {
      const msg = await testCloudConnection(draft);
      setCloudResult(`✓ ${msg}`);
    } catch (err) {
      setCloudResult(`✗ ${String(err)}`);
    } finally {
      setTestingCloud(false);
    }
  };

  const handlePublishSlimIndex = async () => {
    setCloudResult(null);
    if (onPublishSlimIndex) {
      await onPublishSlimIndex(draft);
      return;
    }
    setLocalPublishingSlim(true);
    try {
      await onSaveSettings(draft);
      const msg = await publishPublicSlimIndex(draft);
      setCloudResult(`✓ ${msg}`);
    } catch (err) {
      setCloudResult(`✗ ${String(err)}`);
    } finally {
      setLocalPublishingSlim(false);
    }
  };

  const handleClearCloudCache = async () => {
    setClearingCache(true);
    setCacheResult(null);
    try {
      const removed = await clearCloudCache();
      setCacheStats({
        fileCount: 0,
        totalBytes: 0,
        cacheDir: removed.cacheDir,
      });
      setCacheResult(
        t("settings.cacheCleared", {
          count: removed.fileCount,
          size: formatCacheBytes(removed.totalBytes),
        })
      );
    } catch (err) {
      setCacheResult(`✗ ${String(err)}`);
    } finally {
      setClearingCache(false);
    }
  };

  const handleRegenToken = async () => {
    try {
      const tok = await regenerateApiToken();
      setDraft((prev) => ({ ...prev, apiToken: tok }));
      onNotify(t("notice.tokenReset"));
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleExportLang = () => {
    const code = exportCurrentLocale();
    onNotify(t("settings.langExported", { code }));
  };

  const handleImportLang = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const res = await importLocaleFile(file);
    onNotify(res.message);
  };

  const currentAi = draft.ai || defaultSettingsFallback.ai;
  const currentProviderId =
    currentAi.providerId || getProviderIdForUrl(currentAi.baseUrl);
  const matchedAiProvider = useMemo(() => {
    const normalized = (currentAi.baseUrl || "").trim().replace(/\/+$/, "");
    return AI_PROVIDER_PRESETS.find((p) => p.baseUrl === normalized) ?? null;
  }, [currentAi.baseUrl]);

  const modelDropdownOptions = useMemo(() => {
    const source =
      fetchedModels.length > 0
        ? fetchedModels
        : matchedAiProvider?.models ?? [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const m of source) {
      const clean = m.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        list.push(clean);
      }
    }
    if (currentAi.model?.trim() && !seen.has(currentAi.model.trim())) {
      list.unshift(currentAi.model.trim());
    }
    return list;
  }, [fetchedModels, matchedAiProvider, currentAi.model]);

  const handleAiProviderChange = (nextId: string) => {
    const cur = draft.ai || defaultSettingsFallback.ai;
    const oldId = cur.providerId || getProviderIdForUrl(cur.baseUrl);
    const nextProfiles: Record<string, AiProviderProfile> = {
      ...(cur.profiles || {}),
      [oldId]: {
        baseUrl: (cur.baseUrl || "").trim(),
        apiKey: (cur.apiKey || "").trim(),
        model: (cur.model || "").trim(),
      },
    };
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === nextId);
    const saved = nextProfiles[nextId];

    setDraft((d) => ({
      ...d,
      ai: {
        providerId: nextId,
        baseUrl: saved?.baseUrl || preset?.baseUrl || "",
        apiKey: saved?.apiKey || "",
        model: saved?.model || preset?.defaultModel || "",
        profiles: nextProfiles,
      },
    }));
    setFetchedModels([]);
    setModelFetchError(null);
    setAiTestMsg(null);
    setCustomModelMode(false);
    setAutoDetectedNotice(null);
  };

  const handleAiApiKeyChange = (nextKey: string) => {
    const cur = draft.ai || defaultSettingsFallback.ai;
    const curId = cur.providerId || getProviderIdForUrl(cur.baseUrl);
    const detected = detectProviderFromApiKey(nextKey);
    if (detected && detected.id !== curId) {
      const nextProfiles: Record<string, AiProviderProfile> = {
        ...(cur.profiles || {}),
        [curId]: {
          baseUrl: (cur.baseUrl || "").trim(),
          apiKey: (cur.apiKey || "").trim(),
          model: (cur.model || "").trim(),
        },
      };
      const existingTarget = nextProfiles[detected.id];
      const nextModel = existingTarget?.model || detected.defaultModel;
      nextProfiles[detected.id] = {
        baseUrl: detected.baseUrl,
        apiKey: nextKey.trim(),
        model: nextModel,
      };
      setDraft((d) => ({
        ...d,
        ai: {
          providerId: detected.id,
          baseUrl: detected.baseUrl,
          apiKey: nextKey,
          model: nextModel,
          profiles: nextProfiles,
        },
      }));
      setFetchedModels([]);
      setModelFetchError(null);
      setAiTestMsg(null);
      setCustomModelMode(false);
      setAutoDetectedNotice(
        t("settings.aiAutoDetected", { label: detected.label })
      );
      return;
    }
    setAutoDetectedNotice(null);
    setDraft((d) => ({
      ...d,
      ai: {
        ...(d.ai || defaultSettingsFallback.ai),
        apiKey: nextKey,
      },
    }));
  };

  const handleFetchAiModels = async () => {
    setFetchingModels(true);
    setModelFetchError(null);
    try {
      const models = await fetchAvailableModels({
        baseUrl: currentAi.baseUrl,
        apiKey: currentAi.apiKey,
      });
      setFetchedModels(models);
      if (models.length > 0 && !models.includes((currentAi.model || "").trim())) {
        setDraft((d) => ({
          ...d,
          ai: { ...(d.ai || defaultSettingsFallback.ai), model: models[0] },
        }));
      }
      setCustomModelMode(false);
    } catch (err) {
      setModelFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestAi = async () => {
    setTestingAi(true);
    setAiTestMsg(null);
    try {
      const resolved = resolveEffectiveAIConfig(currentAi);
      const activeId = resolved.providerId || getProviderIdForUrl(resolved.baseUrl);
      const nextProfiles: Record<string, AiProviderProfile> = {
        ...(currentAi.profiles || {}),
        [activeId]: {
          baseUrl: resolved.baseUrl,
          apiKey: resolved.apiKey,
          model: resolved.model,
        },
      };
      const nextAi = { ...resolved, profiles: nextProfiles };
      const reply = await testAIConnection(nextAi);
      setDraft((d) => ({ ...d, ai: nextAi }));
      setAiTestMsg({
        ok: true,
        text: `${t("settings.aiTestOk")} (${reply || "OK"})`,
      });
    } catch (err) {
      setAiTestMsg({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingAi(false);
    }
  };

  const privateCloudReady = isPrivateCloudConfigured(draft);

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    {
      id: "appearance",
      label: t("settings.tabAppearance"),
      icon: <Palette className="h-3.5 w-3.5" />,
    },
    {
      id: "folders",
      label: t("settings.tabFolders"),
      icon: <FolderOpen className="h-3.5 w-3.5" />,
    },
    {
      id: "bridge",
      label: t("settings.tabBridge"),
      icon: <MousePointerClick className="h-3.5 w-3.5" />,
    },
    {
      id: "cloud",
      label: t("settings.tabCloud"),
      icon: <Cloud className="h-3.5 w-3.5" />,
    },
    {
      id: "ai",
      label: t("settings.tabAi"),
      icon: <Sparkles className="h-3.5 w-3.5" />,
    },
    {
      id: "api",
      label: t("settings.tabApi"),
      icon: <Webhook className="h-3.5 w-3.5" />,
    },
    {
      id: "updates",
      label: t("settings.tabUpdates"),
      icon: <ArrowDownToLine className="h-3.5 w-3.5" />,
    },
    {
      id: "logs",
      label: t("settings.tabLogs"),
      icon: <FileText className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0 overflow-hidden">
        <DialogHeader className="border-b border-border px-5 py-3.5">
          <DialogTitle>{t("settings.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex h-[480px]">
          {/* Left Tab Nav */}
          <nav className="w-48 shrink-0 border-r border-border bg-surface/60 p-2 space-y-0.5">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs text-left transition-colors focus:outline-none",
                  tab === item.id
                    ? "bg-primary/15 font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                )}
              >
                {item.icon}
                <span className="truncate flex-1">{item.label}</span>
                {item.id === "api" && (
                  <span className="inline-flex items-center gap-1 font-mono text-[12px] opacity-80 shrink-0">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        apiInfo?.running ? "bg-emerald-500" : "bg-zinc-500"
                      )}
                    />
                    {apiInfo?.running ? `:${apiInfo.port}` : t("common.offline")}
                  </span>
                )}
              </button>
            ))}
          </nav>

          {/* Right Panel */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {tab === "appearance" && (
              <div className="space-y-4">
                {/* Language & Custom Language Pack Export / Import */}
                <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <Languages className="h-3.5 w-3.5 text-primary" />
                      <span>{t("settings.langTitle")}</span>
                      <SettingHint text={t("settings.langHint")} />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" variant="secondary" onClick={handleExportLang} className="h-6 px-2 text-[11px]">
                        <Download className="h-3 w-3" />
                        <span>{t("settings.exportLang")}</span>
                      </Button>
                      <input
                        ref={langFileRef}
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={handleImportLang}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => langFileRef.current?.click()}
                        className="h-6 px-2 text-[11px]"
                      >
                        <Upload className="h-3 w-3" />
                        <span>{t("settings.importLang")}</span>
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {availableLocales.map((item) => {
                      const active = locale === item.code;
                      return (
                        <div key={item.code} className="inline-flex items-center">
                          <button
                            type="button"
                            onClick={() => {
                              setLocale(item.code);
                              setDraft((d) => ({ ...d, locale: item.code }));
                            }}
                            className={cn(
                              "rounded-md border px-2.5 py-1 text-xs transition-colors",
                              active
                                ? "border-primary bg-primary/15 font-medium text-foreground"
                                : "border-border bg-background text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {item.name}
                          </button>
                          {!item.builtin && (
                            <button
                              type="button"
                              onClick={() => removeCustomLocale(item.code)}
                              title={t("settings.deleteCustomLang")}
                              className="ml-0.5 rounded p-1 text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Theme */}
                <div>
                  <div className="text-xs font-medium text-foreground mb-1.5">
                    {t("settings.themeTitle")}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: "dark", label: t("theme.darkFull"), desc: "Obsidian Dark" },
                        { id: "light", label: t("theme.lightFull"), desc: "Porcelain Light" },
                        { id: "paper", label: t("theme.paperFull"), desc: "Warm Paper" },
                      ] as Array<{ id: ThemeMode; label: string; desc: string }>
                    ).map((th) => (
                      <button
                        key={th.id}
                        type="button"
                        onClick={() => setDraft((d) => ({ ...d, theme: th.id }))}
                        className={cn(
                          "rounded-lg border px-2.5 py-2 text-left transition-colors",
                          draft.theme === th.id
                            ? "border-primary bg-primary/10"
                            : "border-border bg-card hover:bg-surface-elevated"
                        )}
                      >
                        <div className="text-xs font-medium text-foreground">{th.label}</div>
                        <div className="text-[11px] text-muted-foreground">{th.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <SettingToggleRow
                  title={t("settings.grainTitle")}
                  desc={t("settings.grainDesc")}
                  checked={draft.grain}
                  onChange={(checked) => setDraft((d) => ({ ...d, grain: checked }))}
                />

                <div>
                  <div className="text-xs font-medium text-foreground mb-1.5">
                    {t("settings.accentTitle")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ACCENT_COLOR_PRESETS.map((preset) => {
                      const active = draft.accentColor === preset.hex;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            setDraft((d) => ({ ...d, accentColor: preset.hex }))
                          }
                          className={cn(
                            "flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors",
                            active
                              ? "border-primary bg-primary/15 text-foreground font-medium"
                              : "border-border bg-card text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full border border-white/20"
                            style={{ backgroundColor: preset.hex || "#5e6ad2" }}
                          />
                          <span>{preset.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <span>{t("settings.searchEngineTitle")}</span>
                    <SettingHint text={t("settings.searchEngineDesc")} />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      ...SEARCH_ENGINES.map((e) => ({ id: e.id as string, labelKey: e.labelKey })),
                      { id: "custom", labelKey: "search.engineCustom" },
                    ].map((opt) => {
                      const current = draft.searchEngine || "bing";
                      const active = current === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDraft((d) => ({ ...d, searchEngine: opt.id }))}
                          className={cn(
                            "rounded-md border px-2.5 py-1 text-xs transition-colors",
                            active
                              ? "border-primary bg-primary/15 text-foreground font-medium"
                              : "border-border bg-card text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {t(opt.labelKey)}
                        </button>
                      );
                    })}
                  </div>
                  {draft.searchEngine === "custom" && (
                    <div className="space-y-1">
                      <input
                        value={draft.searchUrlTemplate || ""}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, searchUrlTemplate: e.target.value }))
                        }
                        placeholder="https://example.com/search?q={q}"
                        title={t("settings.searchCustomHint")}
                        className={cn(
                          "h-8 w-full rounded-md border bg-card px-2.5 font-mono text-[12px] text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25",
                          draft.searchUrlTemplate && !isValidSearchTemplate(draft.searchUrlTemplate)
                            ? "border-rose-500/60"
                            : "border-border"
                        )}
                      />
                    </div>
                  )}

                  <SettingToggleRow
                    title={t("settings.searchHoverOverviewTitle")}
                    desc={t("settings.searchHoverOverviewDesc")}
                    checked={Boolean(draft.searchHoverOverview)}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, searchHoverOverview: checked }))
                    }
                  />
                </div>

                <div className="space-y-2">
                  <SettingToggleRow
                    title={t("settings.launchAtStartupTitle")}
                    desc={t("settings.launchAtStartupDesc")}
                    checked={Boolean(draft.launchAtStartup)}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, launchAtStartup: checked }))
                    }
                  />
                  <SettingToggleRow
                    title={t("settings.closeToTrayTitle")}
                    desc={t("settings.closeToTrayDesc")}
                    checked={draft.closeToTray !== false}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, closeToTray: checked }))
                    }
                  />
                </div>
              </div>
            )}

            {tab === "folders" && (
              <div className="space-y-3">
                <div className="space-y-2">
                  <SettingToggleRow
                    title={t("settings.scanSystem")}
                    desc={t("settings.scanSystemDesc")}
                    checked={draft.scanSystemFonts}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, scanSystemFonts: checked }))
                    }
                  />
                  <SettingToggleRow
                    title={t("settings.skipWoff2")}
                    desc={t("settings.skipWoff2Desc")}
                    checked={draft.skipWoff2 !== false}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, skipWoff2: checked }))
                    }
                  />
                  <SettingToggleRow
                    title={t("settings.autoDeactivate")}
                    desc={t("settings.autoDeactivateDesc")}
                    checked={draft.autoDeactivateOnExit}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, autoDeactivateOnExit: checked }))
                    }
                  />

                  {isTauriRuntime() && isWindowsPlatform() && (
                    <>
                      <SettingToggleRow
                        title={t("settings.windowsShortcutInstall")}
                        desc={t("settings.windowsShortcutInstallDesc")}
                        checked={draft.windowsShortcutInstall !== false}
                        onChange={(checked) =>
                          setDraft((d) => ({ ...d, windowsShortcutInstall: checked }))
                        }
                      />

                      {onOpenFontMigration && (
                        <div className="flex items-center justify-between gap-3 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                            <HardDrive className="h-3.5 w-3.5 text-primary shrink-0" />
                            <span className="truncate">{t("settings.migrationCardTitle")}</span>
                            <SettingHint text={t("settings.migrationCardDesc")} />
                          </div>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={onOpenFontMigration}
                            className="h-7 shrink-0 text-xs"
                          >
                            {t("settings.migrationCardOpen")}
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">
                      {t("settings.customFolders")}
                    </span>
                    <Button size="sm" variant="secondary" onClick={onAddFolder}>
                      <FolderPlus className="h-3.5 w-3.5" />
                      <span>{t("settings.addDir")}</span>
                    </Button>
                  </div>
                  <div className="space-y-1.5">
                    {folders.length === 0 ? (
                      <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                        {t("settings.noFolders")}
                      </div>
                    ) : (
                      folders.map((f) => {
                        const isBrowser = f.id.startsWith("browser:");
                        return (
                          <div
                            key={f.id}
                            className="rounded-md border border-border bg-card px-3 py-2 text-xs space-y-2"
                          >
                            <div className="flex items-center justify-between">
                              <div className="min-w-0 pr-2">
                                <div className="font-medium text-foreground">{f.name}</div>
                                <div className="truncate font-mono text-[12px] text-muted-foreground">
                                  {f.path}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <span className="text-[12px] text-muted-foreground mr-1">
                                  {t("settings.fontsUnit", { count: f.fontCount })}
                                </span>
                                <Button
                                  size="icon-sm"
                                  variant="ghost"
                                  onClick={() => onRescanFolder(f.id)}
                                  title={t("settings.rescan")}
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  size="icon-sm"
                                  variant="ghost"
                                  onClick={() => onRemoveFolder(f.id)}
                                  title={t("settings.remove")}
                                >
                                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                                </Button>
                              </div>
                            </div>

                            {!isBrowser && onUpdateFolderOptions && (
                              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-[12px]">
                                <label className="flex items-center gap-1.5 text-muted-foreground">
                                  <span>{t("settings.folderDefaultLicense")}</span>
                                  <select
                                    value={f.defaultLicenseTier || ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      void onUpdateFolderOptions(
                                        f.id,
                                        val
                                          ? {
                                              defaultLicenseTier: val,
                                              applyToExisting: true,
                                            }
                                          : {
                                              clearDefaultLicense: true,
                                              applyToExisting: true,
                                            }
                                      );
                                    }}
                                    className="h-6 rounded border border-border bg-background px-1.5 text-[12px] text-foreground focus:border-primary focus:outline-none"
                                  >
                                    <option value="">{t("settings.folderAutoDetect")}</option>
                                    <option value="open_source">{t("license.openSource")}</option>
                                    <option value="free_commercial">
                                      {t("license.freeCommercial")}
                                    </option>
                                    <option value="purchased">{t("license.purchased")}</option>
                                    <option value="system">{t("license.system")}</option>
                                    <option value="commercial_check">{t("license.check")}</option>
                                    <option value="restricted">{t("license.restricted")}</option>
                                  </select>
                                </label>

                                {privateCloudReady && (
                                  <div className="flex items-center gap-3">
                                    <label className="flex items-center gap-1.5 text-muted-foreground cursor-pointer select-none">
                                      <input
                                        type="checkbox"
                                        checked={f.syncToCloud ?? true}
                                        onChange={(e) =>
                                          void onUpdateFolderOptions(f.id, {
                                            syncToCloud: e.target.checked,
                                          })
                                        }
                                        className="accent-[hsl(var(--primary))]"
                                      />
                                      <span>{t("settings.folderSyncCloud")}</span>
                                    </label>
                                    <label
                                      title={t("folderCurate.metadataOnlyLabel")}
                                      className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 cursor-pointer select-none"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={Boolean(f.metadataOnly)}
                                        onChange={(e) =>
                                          void onUpdateFolderOptions(f.id, {
                                            metadataOnly: e.target.checked,
                                          })
                                        }
                                        className="accent-[hsl(var(--primary))]"
                                      />
                                      <span>{t("settings.folderMetadataOnly")}</span>
                                    </label>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            )}

            {tab === "bridge" && (
              <div className="space-y-3">
                <div className="space-y-2">
                  <SettingToggleRow
                    title={t("settings.clickApply")}
                    desc={t("settings.clickApplyDesc")}
                    checked={draft.clickToApply}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, clickToApply: checked }))
                    }
                  />
                  <SettingToggleRow
                    title={t("settings.edgeDockHide")}
                    desc={t("settings.edgeDockHideDesc")}
                    checked={draft.edgeDockHide}
                    onChange={(checked) =>
                      setDraft((d) => ({ ...d, edgeDockHide: checked }))
                    }
                  />
                </div>

                <div className="rounded-lg border border-border bg-card p-3 space-y-2 text-xs">
                  <div className="font-medium text-foreground">
                    {t("settings.detectedApp")}
                  </div>
                  <div className="text-muted-foreground">
                    {t("settings.appType")}：
                    <span className="text-foreground font-medium">
                      {targetApp.displayLabel}
                    </span>
                    {targetApp.processName ? ` (${targetApp.processName})` : ""}
                  </div>
                  {targetApp.windowTitle && (
                    <div className="truncate font-mono text-[12px] text-muted-foreground">
                      {t("settings.windowTitle")}：{targetApp.windowTitle}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-border bg-card p-3 space-y-1.5 text-[12px] text-muted-foreground leading-relaxed">
                  <div className="font-medium text-foreground text-xs">
                    {t("settings.adaptersTitle")}
                  </div>
                  <p>• {t("settings.adapterPpt")}</p>
                  <p>• {t("settings.adapterPs")}</p>
                  <p>• {t("settings.adapterAi")}</p>
                  <p>• {t("settings.adapterId")}</p>
                  <p>• {t("settings.adapterCdr")}</p>
                  <p>• {t("settings.adapterAe")}</p>
                  <p>• {t("settings.adapterWord")}</p>
                  <p>• {t("settings.adapterFigma")}</p>
                </div>
              </div>
            )}

            {tab === "cloud" && (
              <div className="space-y-4">
                {/* Section 1: Official Read-Only Free Commercial Font Source (Resolve & Package On-Demand) */}
                <div className="rounded-lg border border-border bg-card/60 p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Globe className="h-4 w-4 text-primary shrink-0" />
                      <span className="text-xs font-semibold text-foreground">
                        {t("settings.publicCatalogTitle")}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[12px] font-medium text-emerald-500 shrink-0">
                      <ShieldCheck className="h-3 w-3" />
                      {t("settings.publicCatalogBadge")}
                    </span>
                  </div>

                  <p className="text-[12px] leading-relaxed text-muted-foreground">
                    {t("settings.publicCatalogDesc")}
                  </p>

                  <label className="flex items-center gap-2 text-xs text-foreground">
                    <input
                      type="checkbox"
                      checked={draft.publicCatalog.enabled}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          publicCatalog: { ...d.publicCatalog, enabled: e.target.checked },
                        }))
                      }
                      className="accent-[hsl(var(--primary))]"
                    />
                    <span>{t("settings.publicCatalogEnable")}</span>
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          publicCatalog: { ...d.publicCatalog, mode: "json" },
                        }))
                      }
                      className={cn(
                        "rounded-lg border p-2 text-left text-xs transition-colors",
                        draft.publicCatalog.mode === "json"
                          ? "border-primary bg-primary/10"
                          : "border-border bg-background/50"
                      )}
                    >
                      <div className="font-medium text-foreground">
                        {t("settings.publicCatalogModeJson")}
                      </div>
                      <div className="text-[12px] text-muted-foreground">
                        {t("settings.publicCatalogModeJsonDesc")}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          publicCatalog: { ...d.publicCatalog, mode: "api" },
                        }))
                      }
                      className={cn(
                        "rounded-lg border p-2 text-left text-xs transition-colors",
                        draft.publicCatalog.mode === "api"
                          ? "border-primary bg-primary/10"
                          : "border-border bg-background/50"
                      )}
                    >
                      <div className="font-medium text-foreground">
                        {t("settings.publicCatalogModeApi")}
                      </div>
                      <div className="text-[12px] text-muted-foreground">
                        {t("settings.publicCatalogModeApiDesc")}
                      </div>
                    </button>
                  </div>

                  <div className="space-y-2 text-xs">
                    <Field
                      label={
                        draft.publicCatalog.mode === "api"
                          ? t("settings.publicCatalogUrlApi")
                          : t("settings.publicCatalogUrlJson")
                      }
                    >
                      <Input
                        value={draft.publicCatalog.baseUrl}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            publicCatalog: { ...d.publicCatalog, baseUrl: e.target.value },
                          }))
                        }
                        placeholder={
                          draft.publicCatalog.mode === "api"
                            ? "https://shibafont-public.<your-subdomain>.workers.dev"
                            : "https://fonts.yourdomain.com (或直接填 .../manifest.json)"
                        }
                      />
                    </Field>

                    {draft.publicCatalog.mode === "json" && (
                      <Field label={t("settings.publicCatalogPrefix")}>
                        <Input
                          value={draft.publicCatalog.prefix}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              publicCatalog: { ...d.publicCatalog, prefix: e.target.value },
                            }))
                          }
                          placeholder="shibafont/"
                        />
                      </Field>
                    )}

                    <p className="text-[12px] leading-relaxed text-muted-foreground">
                      {t("settings.publicCatalogUrlHint")}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={handleTestPublic}
                      disabled={testingPublic || refreshingPublic}
                    >
                      {testingPublic && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{t("settings.publicCatalogTest")}</span>
                    </Button>
                    <Button
                      size="sm"
                      onClick={handleRefreshPublic}
                      disabled={testingPublic || refreshingPublic}
                    >
                      {refreshingPublic ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      <span>{t("settings.publicCatalogRefresh")}</span>
                    </Button>
                  </div>

                  {publicResult && (
                    <div className="rounded-md border border-border bg-background/70 px-3 py-2 text-xs text-foreground">
                      {publicResult}
                    </div>
                  )}
                </div>

                {/* Section 2: Optional Private R2 / Workers Storage */}
                <div className="rounded-lg border border-border bg-card/60 p-3.5 space-y-3">
                  <button
                    type="button"
                    onClick={() => setPrivateCloudExpanded((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 text-left"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {privateCloudExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                      )}
                      <Cloud className="h-4 w-4 text-primary shrink-0" />
                      <span className="truncate text-xs font-semibold text-foreground">
                        {t("settings.privateCloudTitle")}
                      </span>
                    </div>
                    <span className="rounded-full border border-border bg-background/70 px-2 py-0.5 text-[12px] font-medium text-muted-foreground shrink-0">
                      {t("settings.privateCloudBadge")}
                    </span>
                  </button>

                  {privateCloudExpanded && (
                    <div className="space-y-3 pt-1">
                      <p className="text-[12px] leading-relaxed text-muted-foreground">
                        {t("settings.privateCloudDesc")}
                      </p>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, syncMode: "r2_s3" }))}
                      className={cn(
                        "rounded-lg border p-2.5 text-left text-xs",
                        draft.syncMode === "r2_s3"
                          ? "border-primary bg-primary/10"
                          : "border-border bg-card"
                      )}
                    >
                      <div className="font-medium text-foreground">
                        {t("settings.r2Direct")}
                      </div>
                      <div className="text-[12px] text-muted-foreground">
                        {t("settings.r2DirectDesc")}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, syncMode: "cloud_api" }))}
                      className={cn(
                        "rounded-lg border p-2.5 text-left text-xs",
                        draft.syncMode === "cloud_api"
                          ? "border-primary bg-primary/10"
                          : "border-border bg-card"
                      )}
                    >
                      <div className="font-medium text-foreground">
                        {t("settings.workersMode")}
                      </div>
                      <div className="text-[12px] text-muted-foreground">
                        {t("settings.workersModeDesc")}
                      </div>
                    </button>
                  </div>

                  {draft.syncMode === "r2_s3" ? (
                    <div className="space-y-2.5 text-xs">
                      <Field label="R2 S3 Endpoint">
                        <Input
                          value={draft.r2.endpoint}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              r2: { ...d.r2, endpoint: e.target.value },
                            }))
                          }
                          placeholder="https://<account_id>.r2.cloudflarestorage.com"
                        />
                      </Field>
                      <div className="grid grid-cols-2 gap-2">
                        <Field label={t("settings.r2Bucket")}>
                          <Input
                            value={draft.r2.bucket}
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                r2: { ...d.r2, bucket: e.target.value },
                              }))
                            }
                            placeholder="shibafont"
                          />
                        </Field>
                        <Field label={t("settings.r2Prefix")}>
                          <Input
                            value={draft.r2.prefix}
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                r2: { ...d.r2, prefix: e.target.value },
                              }))
                            }
                            placeholder="shibafont/"
                          />
                        </Field>
                      </div>
                      <Field label="Access Key ID">
                        <Input
                          value={draft.r2.accessKeyId}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              r2: { ...d.r2, accessKeyId: e.target.value },
                            }))
                          }
                          placeholder="R2 Access Key ID"
                        />
                      </Field>
                      <Field label="Secret Access Key">
                        <Input
                          type="password"
                          value={draft.r2.secretAccessKey}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              r2: { ...d.r2, secretAccessKey: e.target.value },
                            }))
                          }
                          placeholder="R2 Secret Access Key"
                        />
                      </Field>
                    </div>
                  ) : (
                    <div className="space-y-2.5 text-xs">
                      <Field label="Cloudflare Workers API URL">
                        <Input
                          value={draft.cloudApi.workerUrl}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              cloudApi: { ...d.cloudApi, workerUrl: e.target.value },
                            }))
                          }
                          placeholder="https://shibafont-sync.<your-subdomain>.workers.dev"
                        />
                      </Field>
                      <Field label="Bearer Token">
                        <Input
                          type="password"
                          value={draft.cloudApi.token}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              cloudApi: { ...d.cloudApi, token: e.target.value },
                            }))
                          }
                          placeholder="API_TOKEN"
                        />
                      </Field>
                    </div>
                  )}

                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={includeSystemBackup}
                      onChange={(e) => setIncludeSystemBackup(e.target.checked)}
                      className="accent-[hsl(var(--primary))]"
                    />
                    <span>{t("settings.includeSystem")}</span>
                  </label>

                  <label className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.r2.onlyFreeCommercial)}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          r2: { ...d.r2, onlyFreeCommercial: e.target.checked },
                        }))
                      }
                      className="accent-[hsl(var(--primary))]"
                    />
                    <span>{t("settings.onlyFreeCommercial")}</span>
                  </label>

                  <div className="rounded-lg border border-border bg-background/50 p-2.5 space-y-2">
                    <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(draft.curatorMode)}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            curatorMode: e.target.checked,
                          }))
                        }
                        className="mt-0.5 accent-[hsl(var(--primary))]"
                      />
                      <div>
                        <div className="font-medium">{t("settings.curatorMode")}</div>
                        <div className="text-[11.5px] text-muted-foreground">
                          {t("settings.curatorModeDesc")}
                        </div>
                      </div>
                    </label>
                    {onOpenCuratorWorkbench && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onOpenChange(false);
                          onOpenCuratorWorkbench();
                        }}
                        className="h-7 gap-1.5 text-xs"
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                        <span>{t("settings.openCuratorWorkbench")}</span>
                      </Button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={handleTestCloud}
                      disabled={testingCloud || isPublishingSlim}
                    >
                      {testingCloud && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{t("settings.testConn")}</span>
                    </Button>
                    <Button
                      size="sm"
                      disabled={testingCloud || isPublishingSlim}
                      onClick={async () => {
                        await onSaveSettings(draft);
                        await onSyncCloud(includeSystemBackup);
                      }}
                    >
                      <Cloud className="h-3.5 w-3.5" />
                      <span>{t("settings.saveAndSync")}</span>
                    </Button>
                    {draft.syncMode === "r2_s3" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={handlePublishSlimIndex}
                        disabled={testingCloud || isPublishingSlim}
                        title={t("settings.publishSlimIndexTooltip")}
                      >
                        {isPublishingSlim ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        <span>{t("settings.publishSlimIndex")}</span>
                      </Button>
                    )}
                  </div>

                  {(isPublishingSlim || activePublishProgress) && (
                    <div className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 p-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 font-medium text-foreground">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                          <span>{t("progress.publishingIndex")}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {activePublishProgress && activePublishProgress.total > 0 && (
                            <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                              {activePublishProgress.current}/{activePublishProgress.total} (
                              {Math.min(
                                100,
                                Math.round(
                                  (activePublishProgress.current / activePublishProgress.total) * 100
                                )
                              )}
                              %)
                            </span>
                          )}
                          {onCancelTask && (
                            <button
                              type="button"
                              disabled={cancellingTask}
                              onClick={onCancelTask}
                              className="inline-flex items-center gap-1 rounded-md bg-muted/80 px-2 py-0.5 text-[12px] text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive disabled:opacity-50"
                            >
                              <X className="h-3 w-3" />
                              <span>
                                {cancellingTask ? t("progress.cancelling") : t("progress.cancel")}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-background/80">
                        {activePublishProgress && activePublishProgress.total > 0 ? (
                          <div
                            className="h-full bg-primary transition-all duration-150"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round(
                                  (activePublishProgress.current / activePublishProgress.total) * 100
                                )
                              )}%`,
                            }}
                          />
                        ) : (
                          <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/70" />
                        )}
                      </div>

                      {activePublishProgress?.currentItem && (
                        <div className="truncate font-mono text-[12px] text-muted-foreground">
                          {activePublishProgress.currentItem}
                        </div>
                      )}

                      <div className="text-[12px] text-muted-foreground/80">
                        {t("progress.bgContinueHint")}
                      </div>
                    </div>
                  )}

                  {displayedCloudResult && (
                    <div className="rounded-md border border-border bg-background/70 px-3 py-2 text-xs text-foreground">
                      {displayedCloudResult}
                    </div>
                  )}
                    </div>
                  )}
                </div>

                {/* Section 3: Cloud Cache Cleanup */}
                <div className="rounded-lg border border-border bg-card/60 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        {t("settings.cacheTitle")}
                      </div>
                      <div className="text-[12px] text-muted-foreground">
                        {cacheStats
                          ? t("settings.cacheSummary", {
                              count: cacheStats.fileCount,
                              size: formatCacheBytes(cacheStats.totalBytes),
                            })
                          : "..."}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={clearingCache || !cacheStats || cacheStats.fileCount === 0}
                      onClick={() => void handleClearCloudCache()}
                    >
                      {clearingCache ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span>{t("settings.cacheClearBtn")}</span>
                    </Button>
                  </div>
                  {cacheResult && (
                    <div className="rounded-md border border-border bg-background/70 px-3 py-1.5 text-xs text-foreground">
                      {cacheResult}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "ai" && (
              <div className="space-y-4 text-xs">
                <div className="rounded-lg border border-border bg-card/70 p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-primary shrink-0" />
                      <span className="text-xs font-semibold text-foreground">
                        {t("settings.aiTitle")}
                      </span>
                    </div>
                    <span className="rounded-full border border-border bg-background/70 px-2 py-0.5 text-[12px] font-medium text-muted-foreground shrink-0">
                      OpenAI Compatible
                    </span>
                  </div>

                  <p className="text-[12px] leading-relaxed text-muted-foreground">
                    {t("settings.aiDesc")}
                  </p>

                  <Field label={t("settings.aiProvider")}>
                    <select
                      value={currentProviderId}
                      onChange={(e) => handleAiProviderChange(e.target.value)}
                      className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:border-primary focus:outline-none"
                    >
                      {AI_PROVIDER_PRESETS.map((preset) => {
                        const hasKey = Boolean(
                          currentAi.profiles?.[preset.id]?.apiKey?.trim() ||
                            (preset.id === currentProviderId &&
                              currentAi.apiKey?.trim())
                        );
                        return (
                          <option key={preset.id} value={preset.id}>
                            {preset.label}
                            {hasKey ? ` (${t("settings.aiKeyConfigured")})` : ""}
                          </option>
                        );
                      })}
                      <option value="custom">
                        {t("settings.aiCustomProvider")}
                        {currentAi.profiles?.["custom"]?.apiKey?.trim()
                          ? ` (${t("settings.aiKeyConfigured")})`
                          : ""}
                      </option>
                    </select>
                  </Field>

                  <Field label={t("settings.aiBaseUrl")}>
                    <Input
                      value={currentAi.baseUrl}
                      onChange={(e) =>
                        setDraft((d) => {
                          const cur = d.ai || defaultSettingsFallback.ai;
                          return {
                            ...d,
                            ai: {
                              ...cur,
                              baseUrl: e.target.value,
                              providerId: getProviderIdForUrl(e.target.value),
                            },
                          };
                        })
                      }
                      placeholder="https://open.bigmodel.cn/api/paas/v4"
                      className="font-mono text-[12px]"
                    />
                  </Field>

                  <Field label={t("settings.aiApiKey")}>
                    <div className="flex gap-1.5">
                      <Input
                        type={showApiKey ? "text" : "password"}
                        value={currentAi.apiKey}
                        onChange={(e) => handleAiApiKeyChange(e.target.value)}
                        placeholder={
                          matchedAiProvider && !matchedAiProvider.needsKey
                            ? t("settings.aiKeyOptional")
                            : "sk-..."
                        }
                        className="font-mono text-[12px]"
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        onClick={() => setShowApiKey((v) => !v)}
                        className="h-8 w-8 shrink-0"
                      >
                        {showApiKey ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                    {autoDetectedNotice && (
                      <div className="mt-1 text-[12px] text-emerald-500">
                        {autoDetectedNotice}
                      </div>
                    )}
                  </Field>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-medium text-muted-foreground">
                        {t("settings.aiModel")}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleFetchAiModels()}
                          disabled={fetchingModels}
                          className="inline-flex items-center gap-1 text-[12px] text-primary hover:underline disabled:opacity-50"
                        >
                          {fetchingModels && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>{t("settings.aiFetchModels")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setCustomModelMode((v) => !v)}
                          className="text-[12px] text-muted-foreground hover:text-foreground"
                        >
                          {customModelMode
                            ? t("settings.aiUsePresetModel")
                            : t("settings.aiCustomModel")}
                        </button>
                      </div>
                    </div>

                    {customModelMode || modelDropdownOptions.length === 0 ? (
                      <Input
                        value={currentAi.model}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            ai: {
                              ...(d.ai || defaultSettingsFallback.ai),
                              model: e.target.value,
                            },
                          }))
                        }
                        placeholder="glm-4-flash / deepseek-chat / gpt-4o-mini"
                        className="font-mono text-[12px]"
                      />
                    ) : (
                      <select
                        value={currentAi.model}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            ai: {
                              ...(d.ai || defaultSettingsFallback.ai),
                              model: e.target.value,
                            },
                          }))
                        }
                        className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-[12px] text-foreground focus:border-primary focus:outline-none"
                      >
                        {modelDropdownOptions.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    )}

                    {modelFetchError && (
                      <div className="text-[12px] text-amber-700 dark:text-amber-400">
                        {modelFetchError}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleTestAi()}
                      disabled={testingAi}
                    >
                      {testingAi && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      <span>{t("settings.aiTestBtn")}</span>
                    </Button>
                  </div>

                  {aiTestMsg && (
                    <div
                      className={cn(
                        "rounded-md border px-3 py-2 text-xs",
                        aiTestMsg.ok
                          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "border-destructive/40 bg-destructive/10 text-destructive"
                      )}
                    >
                      {aiTestMsg.text}
                    </div>
                  )}
                </div>

                {/* Compact Screenshot OCR Settings (Native OS by default, zero model files) */}
                {(() => {
                  const curOcr = draft.ocr || defaultSettingsFallback.ocr!;
                  const updateOcr = (patch: Partial<NonNullable<AppSettings["ocr"]>>) =>
                    setDraft((d) => ({
                      ...d,
                      ocr: { ...(d.ocr || defaultSettingsFallback.ocr!), ...patch },
                    }));
                  const presetDefaultUrl = (preset: string) =>
                    preset === "umi_ocr"
                      ? "http://127.0.0.1:1224/api/ocr"
                      : preset === "wxocr"
                        ? "http://127.0.0.1:5000/ocr"
                        : "";
                  const nativeEngineLabel = ocrStatus?.wechatOcrAvailable
                    ? ocrStatus.wechatOcrLabel || "WeChatOCR"
                    : ocrStatus?.nativeEngine === "macos_vision"
                      ? "Apple Vision"
                      : ocrStatus?.nativeEngine === "windows_ocr"
                        ? "Windows OCR"
                        : t("settings.ocrNativeUnavailable");
                  return (
                    <div className="rounded-lg border border-border bg-card/70 p-3.5 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ScanText className="h-4 w-4 text-primary shrink-0" />
                          <span className="text-xs font-semibold text-foreground">
                            {t("settings.ocrTitle")}
                          </span>
                        </div>
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-[11px] font-medium shrink-0",
                            ocrStatus?.wechatOcrAvailable
                              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                              : "border-border bg-background/70 text-muted-foreground"
                          )}
                        >
                          {t("settings.ocrNativeStatus")}:{" "}
                          {ocrStatus?.wechatOcrAvailable
                            ? nativeEngineLabel
                            : ocrStatus?.nativeAvailable
                              ? `${nativeEngineLabel}${
                                  ocrStatus.nativeLanguages.length > 0
                                    ? ` (${ocrStatus.nativeLanguages.slice(0, 2).join(", ")})`
                                    : ""
                                }`
                              : t("settings.ocrNativeUnavailable")}
                        </span>
                      </div>

                      <p className="text-[12px] leading-relaxed text-muted-foreground">
                        {t("settings.ocrDesc")}
                      </p>

                      <label className="flex items-start gap-2.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={curOcr.autoRecognize}
                          onChange={(e) => updateOcr({ autoRecognize: e.target.checked })}
                          className="mt-0.5 h-3.5 w-3.5 accent-primary"
                        />
                        <span className="space-y-0.5">
                          <span className="block text-xs font-medium text-foreground">
                            {t("settings.ocrAutoRecognize")}
                          </span>
                          <span className="block text-[11.5px] text-muted-foreground">
                            {t("settings.ocrAutoRecognizeDesc")}
                          </span>
                        </span>
                      </label>

                      <div className="border-t border-border/60 pt-2">
                        <button
                          type="button"
                          onClick={() => setOcrAdvancedOpen((v) => !v)}
                          className="flex w-full items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground hover:text-foreground transition-colors"
                        >
                          {ocrAdvancedOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span>{t("settings.ocrAdvancedToggle")}</span>
                        </button>

                        {ocrAdvancedOpen && (
                          <div className="mt-3 space-y-3 pl-1">
                            {isWindowsPlatform() && (
                              <Field label={t("settings.ocrWechatDir")}>
                                <Input
                                  value={curOcr.wechatOcrDir || ""}
                                  onChange={(e) => updateOcr({ wechatOcrDir: e.target.value })}
                                  placeholder="D:\Tools\WeChatOCR (WeChatOCR.exe + mmmojo_64.dll)"
                                  className="font-mono text-[12px]"
                                />
                                <p className="mt-1 text-[11px] text-muted-foreground">
                                  {t("settings.ocrWechatDirDesc")}
                                </p>
                              </Field>
                            )}

                            <label className="flex items-center gap-2 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={curOcr.httpEnabled}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  updateOcr({
                                    httpEnabled: checked,
                                    httpUrl:
                                      checked && !curOcr.httpUrl.trim()
                                        ? presetDefaultUrl(curOcr.httpPreset)
                                        : curOcr.httpUrl,
                                  });
                                }}
                                className="h-3.5 w-3.5 accent-primary"
                              />
                              <span className="text-xs text-foreground">
                                {t("settings.ocrHttpEnabled")}
                              </span>
                            </label>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <Field label={t("settings.ocrHttpPreset")}>
                                <select
                                  value={curOcr.httpPreset}
                                  onChange={(e) => {
                                    const nextPreset = e.target.value;
                                    const prevDefault = presetDefaultUrl(curOcr.httpPreset);
                                    const shouldReplaceUrl =
                                      !curOcr.httpUrl.trim() ||
                                      curOcr.httpUrl.trim() === prevDefault;
                                    updateOcr({
                                      httpPreset: nextPreset,
                                      httpUrl: shouldReplaceUrl
                                        ? presetDefaultUrl(nextPreset)
                                        : curOcr.httpUrl,
                                    });
                                    setOcrHttpTestMsg(null);
                                  }}
                                  className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:border-primary focus:outline-none"
                                >
                                  <option value="wxocr">{t("settings.ocrPresetWxocr")}</option>
                                  <option value="umi_ocr">{t("settings.ocrPresetUmi")}</option>
                                  <option value="custom">{t("settings.ocrPresetCustom")}</option>
                                </select>
                              </Field>

                              <Field label={t("settings.ocrHttpToken")}>
                                <Input
                                  type="password"
                                  value={curOcr.httpToken}
                                  onChange={(e) => updateOcr({ httpToken: e.target.value })}
                                  placeholder="Bearer token..."
                                  className="font-mono text-[12px]"
                                />
                              </Field>
                            </div>

                            <Field label={t("settings.ocrHttpUrl")}>
                              <div className="flex gap-1.5">
                                <Input
                                  value={curOcr.httpUrl}
                                  onChange={(e) => {
                                    updateOcr({ httpUrl: e.target.value });
                                    setOcrHttpTestMsg(null);
                                  }}
                                  placeholder={
                                    presetDefaultUrl(curOcr.httpPreset) ||
                                    "http://127.0.0.1:5000/ocr"
                                  }
                                  className="font-mono text-[12px]"
                                />
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  disabled={testingOcrHttp || !curOcr.httpUrl.trim()}
                                  onClick={async () => {
                                    setTestingOcrHttp(true);
                                    setOcrHttpTestMsg(null);
                                    try {
                                      const msg = await testHttpOcrConnection(curOcr);
                                      setOcrHttpTestMsg({ ok: true, text: msg });
                                    } catch (err) {
                                      setOcrHttpTestMsg({
                                        ok: false,
                                        text: err instanceof Error ? err.message : String(err),
                                      });
                                    } finally {
                                      setTestingOcrHttp(false);
                                    }
                                  }}
                                  className="shrink-0"
                                >
                                  {testingOcrHttp && (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  )}
                                  <span>{t("settings.ocrTestHttp")}</span>
                                </Button>
                              </div>
                            </Field>

                            {ocrHttpTestMsg && (
                              <div
                                className={cn(
                                  "rounded-md border px-3 py-2 text-xs",
                                  ocrHttpTestMsg.ok
                                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                    : "border-destructive/40 bg-destructive/10 text-destructive"
                                )}
                              >
                                {ocrHttpTestMsg.text}
                              </div>
                            )}

                            <Field label={t("settings.ocrVisionModel")}>
                              <Input
                                value={curOcr.visionModel}
                                onChange={(e) => updateOcr({ visionModel: e.target.value })}
                                placeholder="glm-4v-flash / qwen-vl-plus / gemini-2.0-flash"
                                className="font-mono text-[12px]"
                              />
                              <p className="mt-1 text-[11px] text-muted-foreground">
                                {t("settings.ocrVisionModelDesc")}
                              </p>
                            </Field>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {tab === "api" && (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <Field label={t("settings.apiPort")}>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={apiPortText}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^\d]/g, "");
                        setApiPortText(raw);
                        const parsed = parseInt(raw, 10);
                        if (Number.isFinite(parsed) && parsed > 0) {
                          setDraft((d) => ({ ...d, apiPort: parsed }));
                        }
                      }}
                      onBlur={() => {
                        const clamped = clampPort(apiPortText);
                        setApiPortText(String(clamped));
                        setDraft((d) => ({ ...d, apiPort: clamped }));
                      }}
                    />
                  </Field>
                  <div className="flex flex-col justify-end">
                    <label className="flex h-8 items-center gap-2 rounded-md border border-border bg-card px-2.5">
                      <input
                        type="checkbox"
                        checked={draft.apiAllowLan}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, apiAllowLan: e.target.checked }))
                        }
                        className="accent-[hsl(var(--primary))]"
                      />
                      <span>{t("settings.apiAllowLan")}</span>
                    </label>
                  </div>
                </div>

                <Field label={t("settings.apiToken")}>
                  <div className="flex gap-1.5">
                    <Input readOnly value={draft.apiToken} className="font-mono text-[12px]" />
                    <Button size="sm" variant="secondary" onClick={handleRegenToken}>
                      {t("settings.resetToken")}
                    </Button>
                  </div>
                </Field>

                <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-medium text-foreground">
                      {t("settings.runtimeStatus")}
                    </div>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[12px] font-medium",
                        apiInfo?.running
                          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-500"
                          : "border-border bg-background/70 text-muted-foreground"
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          apiInfo?.running ? "bg-emerald-500" : "bg-zinc-500"
                        )}
                      />
                      <span>
                        {apiInfo?.running
                          ? `API :${apiInfo.port}`
                          : t("settings.notStarted")}
                      </span>
                    </span>
                  </div>
                  <div className="font-mono text-[12px] text-muted-foreground">
                    HTTP: {apiInfo?.baseUrl || t("settings.notStarted")}
                  </div>
                  <div className="font-mono text-[12px] text-muted-foreground">
                    WS: {apiInfo?.wsUrl || t("settings.notStarted")}
                  </div>
                  {apiInfo?.lanUrl && (
                    <div className="font-mono text-[12px] text-muted-foreground">
                      LAN: {apiInfo.lanUrl}
                    </div>
                  )}
                  {onOpenApiDocs && (
                    <div className="pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={onOpenApiDocs}
                      >
                        <Webhook className="h-3.5 w-3.5" />
                        <span>{t("settings.openApiDocs")}</span>
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "updates" && (
              <div className="space-y-3 text-xs">
                <SettingToggleRow
                  title={t("update.tabAutoCheck")}
                  desc={t("update.tabAutoCheckDesc")}
                  checked={draft.autoCheckUpdates}
                  onChange={(checked) =>
                    setDraft((d) => ({ ...d, autoCheckUpdates: checked }))
                  }
                />

                <div className="rounded-lg border border-border bg-card p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                      {t("update.currentVersion")}
                    </span>
                    <span className="font-mono font-medium text-foreground">
                      v{appVersion}
                    </span>
                  </div>

                  {draft.skippedUpdateVersion && (
                    <div className="flex items-center justify-between border-t border-border/60 pt-2">
                      <span className="text-muted-foreground">
                        {t("update.skippedVersion", {
                          ver: draft.skippedUpdateVersion,
                        })}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setDraft((d) => ({ ...d, skippedUpdateVersion: null }))
                        }
                      >
                        {t("update.clearSkipped")}
                      </Button>
                    </div>
                  )}

                  <div className="pt-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onCheckForUpdates()}
                      disabled={checkingUpdate}
                    >
                      {checkingUpdate ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {checkingUpdate ? t("update.checking") : t("update.checkNow")}
                      </span>
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {tab === "logs" && (
              <SettingsLogsPanel open={open} onNotify={onNotify} />
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-border bg-surface/60 px-5 py-3">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? t("common.saving") : t("settings.saveSettings")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({
  label,
  children,
}) => (
  <div className="space-y-1">
    <div className="text-[12px] font-medium text-muted-foreground">{label}</div>
    {children}
  </div>
);

const SettingsLogsPanel: React.FC<{
  open: boolean;
  onNotify: (msg: string) => void;
}> = ({ open, onNotify }) => {
  const { t } = useI18n();
  const [entries, setEntries] = useState<AppLogEntry[]>([]);
  const [logFilePath, setLogFilePath] = useState("");
  const [levelFilter, setLevelFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);

  const loadLogs = async (lvl = levelFilter) => {
    setLoading(true);
    try {
      const res = await getAppLogs(400, lvl);
      setEntries(res.entries || []);
      setLogFilePath(res.logFilePath || "");
    } catch (err) {
      onNotify(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadLogs(levelFilter);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, levelFilter]);

  const visibleEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.message.toLowerCase().includes(q) ||
        e.scope.toLowerCase().includes(q) ||
        e.level.toLowerCase().includes(q)
    );
  }, [entries, query]);

  const handleCopyAll = async () => {
    const text = visibleEntries
      .map((e) => `[${e.timestamp}] [${e.level}] [${e.scope}] ${e.message}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      onNotify(t("logs.copied", { count: visibleEntries.length }));
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleClear = async () => {
    try {
      await clearAppLogs();
      await loadLogs(levelFilter);
      onNotify(t("logs.cleared"));
    } catch (err) {
      onNotify(String(err));
    }
  };

  const levelBadgeCls = (lvl: string) => {
    switch (lvl.toUpperCase()) {
      case "ERROR":
        return "bg-rose-500/15 text-rose-600 dark:text-rose-400";
      case "WARN":
        return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
      case "DEBUG":
        return "bg-muted text-muted-foreground";
      default:
        return "bg-sky-500/15 text-sky-600 dark:text-sky-400";
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="space-y-0.5">
        <div className="text-[13px] font-semibold text-foreground">
          {t("logs.title")}
        </div>
        <div className="text-[12px] text-muted-foreground">{t("logs.desc")}</div>
        {logFilePath && (
          <div
            className="truncate font-mono text-[11px] text-muted-foreground/80 select-text"
            title={logFilePath}
          >
            {logFilePath}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <select
          value={levelFilter}
          onChange={(e) => setLevelFilter(e.target.value)}
          className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
        >
          <option value="all">{t("logs.levelAll")}</option>
          <option value="INFO">INFO</option>
          <option value="WARN">WARN</option>
          <option value="ERROR">ERROR</option>
        </select>

        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("logs.searchPlaceholder")}
          className="h-8 flex-1 min-w-[120px] text-xs"
        />

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => void loadLogs(levelFilter)}
          title={t("logs.refresh")}
          className="h-8 px-2.5 text-xs"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={visibleEntries.length === 0}
          onClick={() => void handleCopyAll()}
          title={t("logs.copy")}
          className="h-8 gap-1 px-2.5 text-xs"
        >
          <Copy className="h-3.5 w-3.5" />
          <span>{t("logs.copy")}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void openLogsFolder().catch((err) => onNotify(String(err)))}
          title={t("logs.openFolder")}
          className="h-8 gap-1 px-2.5 text-xs"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span>{t("logs.openFolder")}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void handleClear()}
          title={t("logs.clear")}
          className="h-8 px-2 text-xs text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-background/80 p-2 font-mono text-[11px] leading-relaxed select-text">
        {visibleEntries.length === 0 ? (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            {t("logs.empty")}
          </div>
        ) : (
          <div className="space-y-1">
            {visibleEntries.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start gap-2 rounded px-1.5 py-0.5 hover:bg-accent/40"
              >
                <span className="shrink-0 text-muted-foreground/75 tabular-nums">
                  {entry.timestamp.slice(11) || entry.timestamp}
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded px-1 py-px text-[10px] font-semibold",
                    levelBadgeCls(entry.level)
                  )}
                >
                  {entry.level}
                </span>
                <span className="shrink-0 text-primary/80">[{entry.scope}]</span>
                <span className="min-w-0 flex-1 break-all text-foreground/90">
                  {entry.message}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

const SettingHint: React.FC<{ text: string; className?: string }> = ({
  text,
  className,
}) => {
  const [rect, setRect] = useState<DOMRect | null>(null);
  if (!text) return null;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const width = Math.min(280, vw - 24);
  const left = rect
    ? Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, vw - width - 12))
    : 0;
  const placeBelow = rect ? rect.top < 120 : false;
  return (
    <span
      onMouseEnter={(e) => setRect(e.currentTarget.getBoundingClientRect())}
      onMouseLeave={() => setRect(null)}
      onClick={(e) => e.preventDefault()}
      className={cn(
        "inline-flex shrink-0 items-center text-muted-foreground/60 transition-colors hover:text-foreground",
        className
      )}
    >
      <HelpCircle className="h-3.5 w-3.5" />
      {rect &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            style={
              placeBelow
                ? { left, top: rect.bottom + 6, width }
                : { left, bottom: window.innerHeight - rect.top + 6, width }
            }
            className="pointer-events-none fixed z-[140] rounded-lg border border-border bg-popover/98 px-2.5 py-1.5 text-[11.5px] font-normal leading-relaxed text-popover-foreground shadow-popover-soft backdrop-blur-md"
          >
            {text}
          </div>,
          document.body
        )}
    </span>
  );
};

const SettingToggleRow: React.FC<{
  title: string;
  desc?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}> = ({ title, desc, checked, onChange, className }) => {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const width = Math.min(300, vw - 24);
  const left = rect
    ? Math.max(12, Math.min(rect.left + 16, vw - width - 12))
    : 0;
  const placeBelow = rect ? rect.top < 120 : false;
  return (
    <label
      onMouseEnter={(e) => {
        if (desc) setRect(e.currentTarget.getBoundingClientRect());
      }}
      onMouseLeave={() => setRect(null)}
      className={cn(
        "flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 transition-colors hover:border-primary/40",
        className
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
        <span className="truncate">{title}</span>
        {desc && <HelpCircle className="h-3.5 w-3.5 shrink-0 text-muted-foreground/55" />}
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
      />
      {desc &&
        rect &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            style={
              placeBelow
                ? { left, top: rect.bottom + 6, width }
                : { left, bottom: window.innerHeight - rect.top + 6, width }
            }
            className="pointer-events-none fixed z-[140] rounded-lg border border-border bg-popover/98 px-2.5 py-1.5 text-[11.5px] font-normal leading-relaxed text-popover-foreground shadow-popover-soft backdrop-blur-md"
          >
            {desc}
          </div>,
          document.body
        )}
    </label>
  );
};

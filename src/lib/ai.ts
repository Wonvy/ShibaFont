import type { AiConfig, FontRecord, LicenseTier } from "../types";
import {
  BRAND_CATEGORIES,
  classifyFontBrand,
  getNormalizedFamilyKey,
  parseScriptTokens,
  SCRIPT_CATEGORIES,
  customStyleName,
} from "./fontClassifier";
import { getSavedCustomStyles } from "./customStyles";
import { aiHttpRequest } from "./tauri";

export interface AIProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  needsKey: boolean;
}

export const AI_PROVIDER_PRESETS: AIProviderPreset[] = [
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
    models: [
      "glm-4-flash",
      "glm-4-plus",
      "glm-4-air",
      "glm-4-airx",
      "glm-4-long",
      "glm-z1-flash",
    ],
    needsKey: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    needsKey: true,
  },
  {
    id: "qwen",
    label: "通义千问",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    models: [
      "qwen-plus",
      "qwen-turbo",
      "qwen-max",
      "qwen-long",
      "qwen2.5-72b-instruct",
    ],
    needsKey: true,
  },
  {
    id: "kimi",
    label: "Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
    models: ["moonshot-v1-8k", "moonshot-v1-32k", "moonshot-v1-128k"],
    needsKey: true,
  },
  {
    id: "gemini",
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.0-flash",
    models: [
      "gemini-2.0-flash",
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "gemini-1.5-flash",
    ],
    needsKey: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "o3-mini"],
    needsKey: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-3.5-sonnet",
    models: [
      "anthropic/claude-3.5-sonnet",
      "openai/gpt-4o-mini",
      "google/gemini-2.0-flash-001",
      "deepseek/deepseek-chat",
    ],
    needsKey: true,
  },
  {
    id: "ollama",
    label: "Ollama 本地",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:7b",
    models: ["qwen2.5:7b", "deepseek-r1:8b", "llama3.2:latest", "gemma2:9b"],
    needsKey: false,
  },
];

export const DEFAULT_AI_CONFIG: AiConfig = {
  providerId: AI_PROVIDER_PRESETS[0].id,
  baseUrl: AI_PROVIDER_PRESETS[0].baseUrl,
  apiKey: "",
  model: AI_PROVIDER_PRESETS[0].defaultModel,
  profiles: {},
};

export function detectProviderFromApiKey(
  apiKey: string
): AIProviderPreset | null {
  const trimmed = apiKey.trim();
  if (!trimmed) return null;
  if (/^[0-9a-f]{24,64}\.[A-Za-z0-9_-]{8,}$/i.test(trimmed)) {
    return AI_PROVIDER_PRESETS.find((p) => p.id === "zhipu") ?? null;
  }
  if (/^AIza[0-9A-Za-z_-]{20,}$/.test(trimmed)) {
    return AI_PROVIDER_PRESETS.find((p) => p.id === "gemini") ?? null;
  }
  if (/^sk-or-v1-[0-9a-f]{24,}$/i.test(trimmed)) {
    return AI_PROVIDER_PRESETS.find((p) => p.id === "openrouter") ?? null;
  }
  return null;
}

export function getProviderIdForUrl(baseUrl: string): string {
  const normalized = (baseUrl || "").trim().replace(/\/+$/, "");
  const matched = AI_PROVIDER_PRESETS.find((p) => p.baseUrl === normalized);
  return matched ? matched.id : "custom";
}

export function resolveEffectiveAIConfig(config: AiConfig): AiConfig {
  let baseUrl = (config.baseUrl || "").trim().replace(/\/+$/, "");
  let model = (config.model || "").trim();
  const apiKey = (config.apiKey || "").trim();

  const detected = detectProviderFromApiKey(apiKey);
  if (
    detected &&
    (!baseUrl || baseUrl.toLowerCase().includes("api.openai.com"))
  ) {
    baseUrl = detected.baseUrl;
    if (!model || /^gpt-|^o[13]-/i.test(model)) {
      model = detected.defaultModel;
    }
  }

  return {
    ...config,
    providerId: config.providerId || getProviderIdForUrl(baseUrl),
    baseUrl,
    apiKey,
    model,
  };
}

function isLocalEndpoint(baseUrl: string): boolean {
  const lower = baseUrl.toLowerCase();
  return (
    lower.includes("localhost") ||
    lower.includes("127.0.0.1") ||
    lower.includes("0.0.0.0") ||
    lower.includes("192.168.") ||
    lower.includes("10.")
  );
}

export function isAiConfigured(config?: AiConfig | null): boolean {
  if (!config) return false;
  const resolved = resolveEffectiveAIConfig(config);
  if (!resolved.baseUrl || !resolved.model) return false;
  return Boolean(resolved.apiKey || isLocalEndpoint(resolved.baseUrl));
}

async function callChatCompletion(
  config: AiConfig,
  systemPrompt: string,
  userPrompt: string,
  temperature = 0.2
): Promise<string> {
  const resolved = resolveEffectiveAIConfig(config);
  const { baseUrl, model, apiKey } = resolved;
  if (!baseUrl || !model) {
    throw new Error("请先在「设置 → AI 模型」中配置接口地址与模型名称");
  }
  if (!apiKey && !isLocalEndpoint(baseUrl)) {
    throw new Error(
      "尚未填写 API Key，请前往「设置 → AI 模型」选择平台并填写 API Key 后保存"
    );
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  let hostLabel = baseUrl;
  try {
    hostLabel = new URL(baseUrl).host;
  } catch {
    // ignore
  }

  const res = await aiHttpRequest(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(
      `AI 请求失败 (${res.status} @ ${hostLabel}): ${res.body.slice(0, 140)}`
    );
  }

  const data = JSON.parse(res.body);
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("AI 返回内容为空");
  }
  return content.trim();
}

export async function testAIConnection(config: AiConfig): Promise<string> {
  const reply = await callChatCompletion(config, "Reply with OK only.", "ping", 0);
  return reply.slice(0, 40);
}

/**
 * Optional multimodal OCR fallback using the user's already-configured OpenAI-compatible AI provider.
 * Sends a single compact PNG data URL via standard `image_url` message content.
 */
export async function recognizeTextWithVisionAI(
  imageDataUrl: string,
  config: AiConfig,
  visionModelOverride?: string
): Promise<string> {
  const resolved = resolveEffectiveAIConfig(config);
  const { baseUrl, apiKey } = resolved;
  const model = (visionModelOverride || "").trim() || resolved.model;
  if (!baseUrl || !model) {
    throw new Error("请先在「设置 → AI 模型」中配置接口地址与支持视觉的模型");
  }
  if (!apiKey && !isLocalEndpoint(baseUrl)) {
    throw new Error("请先在「设置 → AI 模型」中填写 API Key");
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  let hostLabel = baseUrl;
  try {
    hostLabel = new URL(baseUrl).host;
  } catch {
    // ignore
  }

  const res = await aiHttpRequest(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.05,
      messages: [
        {
          role: "system",
          content:
            "你是精准的文字识别（OCR）引擎。请严格按原始阅读顺序提取图片中的全部清晰文字，保持换行；不要输出任何解释、序号、引号或 Markdown 代码块。若图中无文字则返回空字符串。",
        },
        {
          role: "user",
          content: [
            { type: "text", text: "提取图片中的全部文字：" },
            { type: "image_url", image_url: { url: imageDataUrl } },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(
      `AI 视觉识字失败 (${res.status} @ ${hostLabel}，请确认模型「${model}」支持图片输入): ${res.body.slice(0, 140)}`
    );
  }

  const data = JSON.parse(res.body);
  const rawContent = data?.choices?.[0]?.message?.content;
  const text =
    typeof rawContent === "string"
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent
            .map((part: { text?: string }) => (typeof part?.text === "string" ? part.text : ""))
            .join("")
        : "";
  return text
    .replace(/^```[a-zA-Z]*\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

export interface VisionBoxOcrResult {
  fullText: string;
  /** 1-based box index -> single recognized character */
  boxChars: Record<number, string>;
}

/**
 * Set-of-Mark multimodal OCR: sends an image annotated with numbered red boxes (1..N)
 * so Vision LLMs map stylized/calligraphy glyphs 1-to-1 with zero off-by-one drift.
 */
export async function recognizeNumberedBoxesWithVisionAI(
  annotatedImageDataUrl: string,
  boxCount: number,
  config: AiConfig,
  visionModelOverride?: string
): Promise<VisionBoxOcrResult> {
  if (boxCount <= 0) {
    const fullText = await recognizeTextWithVisionAI(
      annotatedImageDataUrl,
      config,
      visionModelOverride
    );
    return { fullText, boxChars: {} };
  }

  const resolved = resolveEffectiveAIConfig(config);
  const { baseUrl, apiKey } = resolved;
  const model = (visionModelOverride || "").trim() || resolved.model;
  if (!baseUrl || !model) {
    throw new Error("请先在「设置 → AI 模型」中配置接口地址与支持视觉的模型");
  }
  if (!apiKey && !isLocalEndpoint(baseUrl)) {
    throw new Error("请先在「设置 → AI 模型」中填写 API Key");
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  let hostLabel = baseUrl;
  try {
    hostLabel = new URL(baseUrl).host;
  } catch {
    // ignore
  }

  const res = await aiHttpRequest(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.05,
      messages: [
        {
          role: "system",
          content:
            '你是高精度中文/英文艺术字与书法字视觉识别专家。图片中的文字区域已被标上编号红框（1 到 N）。请结合整句语义准确识别每个编号红框内的单个文字，严格仅返回合法 JSON 对象：{"fullText":"整图完整文字","boxes":{"1":"单字","2":"单字"}}。不要输出 Markdown 代码块或任何解释。',
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `图中有 1~${boxCount} 号红色编号框，请识别整图文字以及每个编号框内对应的单个字符，返回 JSON：`,
            },
            { type: "image_url", image_url: { url: annotatedImageDataUrl } },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(
      `AI 视觉识字失败 (${res.status} @ ${hostLabel}，请确认模型「${model}」支持图片输入): ${res.body.slice(0, 140)}`
    );
  }

  const data = JSON.parse(res.body);
  const rawContent = data?.choices?.[0]?.message?.content;
  const raw = (
    typeof rawContent === "string"
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent
            .map((part: { text?: string }) => (typeof part?.text === "string" ? part.text : ""))
            .join("")
        : ""
  )
    .replace(/^```[a-zA-Z]*\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        fullText?: unknown;
        boxes?: Record<string, unknown>;
      };
      const boxChars: Record<number, string> = {};
      if (parsed.boxes && typeof parsed.boxes === "object") {
        for (const [k, v] of Object.entries(parsed.boxes)) {
          const idx = Number(k);
          if (!Number.isInteger(idx) || idx < 1 || idx > boxCount) continue;
          if (typeof v === "string") {
            const first = Array.from(v.replace(/\s+/g, ""))[0];
            if (first) boxChars[idx] = first;
          }
        }
      }
      const fullText =
        typeof parsed.fullText === "string" && parsed.fullText.trim()
          ? parsed.fullText.trim()
          : Object.keys(boxChars)
              .map(Number)
              .sort((a, b) => a - b)
              .map((i) => boxChars[i])
              .join("");
      return { fullText, boxChars };
    } catch {
      // Fall through to plain text fallback
    }
  }

  return { fullText: raw, boxChars: {} };
}

function extractModelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const obj = payload as Record<string, unknown>;
  const list = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
      ? obj.models
      : Array.isArray(payload)
        ? (payload as unknown[])
        : [];

  const ids = new Set<string>();
  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      ids.add(item.trim());
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const rawId =
        typeof rec.id === "string"
          ? rec.id
          : typeof rec.name === "string"
            ? rec.name
            : typeof rec.model === "string"
              ? rec.model
              : "";
      const cleaned = rawId.replace(/^models\//, "").trim();
      if (cleaned) ids.add(cleaned);
    }
  }
  return Array.from(ids).sort((a, b) => a.localeCompare(b));
}

export async function fetchAvailableModels(
  config: Pick<AiConfig, "baseUrl" | "apiKey">
): Promise<string[]> {
  const resolved = resolveEffectiveAIConfig({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: "",
  });
  const baseUrl = resolved.baseUrl;
  const apiKey = resolved.apiKey;
  if (!baseUrl) {
    throw new Error("请先填写 Base URL");
  }
  if (!apiKey && !isLocalEndpoint(baseUrl)) {
    throw new Error("请先填写该平台的 API Key 后再自动获取模型列表");
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const candidates = [`${baseUrl}/models`];
  if (baseUrl.includes("11434")) {
    const origin = baseUrl.replace(/\/v1$/i, "");
    candidates.push(`${origin}/api/tags`);
  }

  let lastError = "未能获取到可用模型列表";
  for (const url of candidates) {
    try {
      const res = await aiHttpRequest(url, { method: "GET", headers });
      if (!res.ok) {
        lastError = `获取模型失败 (${res.status}): ${res.body.slice(0, 120)}`;
        continue;
      }
      const data = JSON.parse(res.body);
      const models = extractModelIds(data);
      if (models.length > 0) {
        return models;
      }
      lastError = "接口返回成功，但模型列表为空";
    } catch (err) {
      lastError =
        err instanceof Error ? `请求失败: ${err.message}` : "网络请求失败";
    }
  }

  throw new Error(lastError);
}

export interface AiFontLicenseResult {
  fontId: string;
  familyFontIds: string[];
  fontName: string;
  licenseTier: LicenseTier;
  brand: string;
  brandCategory?: string;
  styleCategory?: string;
  scriptCategory?: string;
  tags: string[];
  commercialAllowed: string;
  summary: string;
  confidence: "high" | "medium" | "low";
  recordedNote: string;
}

const VALID_TIERS = new Set<LicenseTier>([
  "open_source",
  "free_commercial",
  "purchased",
  "system",
  "commercial_check",
  "restricted",
]);

const VALID_BRAND_SET = new Set<string>(BRAND_CATEGORIES);

function normalizeTier(raw: unknown): LicenseTier {
  if (typeof raw === "string") {
    const clean = raw.trim() as LicenseTier;
    if (VALID_TIERS.has(clean)) return clean;
  }
  return "commercial_check";
}

function normalizeConfidence(raw: unknown): "high" | "medium" | "low" {
  if (raw === "high" || raw === "medium" || raw === "low") return raw;
  return "medium";
}

export async function checkFontsCopyrightWithAI(
  fonts: FontRecord[],
  config: AiConfig,
  onBatchProgress?: (done: number, total: number) => void
): Promise<AiFontLicenseResult[]> {
  if (fonts.length === 0) return [];

  // Deduplicate by normalized family key so 10 weights of one family only consume 1 AI slot
  const familyBuckets = new Map<string, FontRecord[]>();
  for (const f of fonts) {
    const fk = getNormalizedFamilyKey(f) || f.id;
    const arr = familyBuckets.get(fk);
    if (arr) arr.push(f);
    else familyBuckets.set(fk, [f]);
  }
  const representatives: Array<{ rep: FontRecord; memberIds: string[] }> = [];
  for (const members of familyBuckets.values()) {
    const sorted = [...members].sort(
      (a, b) =>
        Math.abs((a.weightClass || 400) - 400) -
          Math.abs((b.weightClass || 400) - 400) ||
        Number(a.isItalic) - Number(b.isItalic)
    );
    representatives.push({
      rep: sorted[0],
      memberIds: members.map((m) => m.id),
    });
  }

  const customStyles = getSavedCustomStyles();
  const validStyles = new Set<string>(customStyles);
  const stylePromptLine = customStyles.length
    ? `- "style": 可选，若明显符合以下已配置的自定义分类则填写其一：${customStyles.map((v) => `${v}（${customStyleName(v)}）`).join(" | ")}；若都不符合则返回 null`
    : `- "style": 当前未配置自定义风格分类，请固定返回 null`;

  const systemPrompt = `你是专业平面设计与字体版权合规顾问。请根据提供的字体名称、英文家族名、PostScript 名、版权声明字段及推测品牌，同时判断每款字族的商用版权属性、文字语种与常用设计标签。
严格只返回合法的 JSON 数组，不要包含 Markdown 代码块标记或额外说明文字。
每个元素必须包含以下字段：
- "fontId": 字符串，原样返回输入中的 fontId
- "licenseTier": 必须是以下 5 个枚举值之一：
  - "open_source": 开源字体（如思源黑体/宋体、Noto、霞鹜文楷、得意黑、Inter、Roboto、SIL OFL/Apache/MIT 等明确开源协议）
  - "free_commercial": 明确官方全媒体免费商用字体（如阿里巴巴普惠体、阿里妈妈系列、站酷系列、鸿蒙 HarmonyOS Sans、OPPO Sans、vivo Sans、小米 MiSans、方正书宋/黑体/楷体/仿宋四款免费字体、庞门正道等）
  - "restricted": 明确禁止未经授权商用的商业字体或系统受限字体（如方正其余商业字体、汉仪、华康、造字工房、字魂、锐字、文鼎，以及 Windows 中文默认字体微软雅黑/宋体/黑体/楷体/仿宋/等线、Apple SF/New York、macOS 华文/兰亭黑等）
  - "system": 随对应正版操作系统授权可在设计成品中商用的系统默认字体（如 Windows 西文默认 Arial、Times New Roman、Calibri、Segoe UI、Consolas；或 macOS 本机 SLA 覆盖的 Helvetica Neue、Avenir、冬青黑体、苹方等；严禁跨系统提取或分发字体文件；不要标为 open_source）
  - "commercial_check": 无法确定或存在特定限制条件，需人工核查官网协议
  - "purchased": 仅当用户提供信息明确表明已购时使用，默认不要猜 purchased
- "brand": 简短汉字品牌或字库厂商名（例如 "方正"、"汉仪"、"思源/Adobe & Google"、"阿里巴巴"、"站酷"、"独立开源"、"微软系统"）
- "brandCategory": 必须是以下之一：${BRAND_CATEGORIES.join(" | ")}
${stylePromptLine}
- "script": 必须是以下语种之一（简繁通用可用逗号分隔，如 "zh_hans,zh_hant"）：${SCRIPT_CATEGORIES.join(" | ")}（zh_hans=简体中文, zh_hant=繁体中文, ja=日文, ko=韩文, en=纯英文/西文, symbol=符号/图标）
- "tags": 2到4个简短中文场景/气质标签数组（例如 ["现代", "正文", "电商"] 或 ["国风", "书法", "海报"]）
- "commercialAllowed": 简短结论（如 "免费商用" / "开源可商用" / "需购商业授权" / "个人免费/商用需授权" / "待核查"）
- "summary": 35 字以内中文说明（说明协议、范围或注意事项，尽量克制准确；不确定时明确提示需官网核实）
- "confidence": "high" | "medium" | "low"`;

  const batchSize = 8;
  const allResults: AiFontLicenseResult[] = [];
  const byId = new Map(
    representatives.map((item) => [item.rep.id, item])
  );

  for (let offset = 0; offset < representatives.length; offset += batchSize) {
    const batch = representatives.slice(offset, offset + batchSize);
    const payload = batch.map(({ rep: f }) => ({
      fontId: f.id,
      displayName: f.displayName,
      familyZh: f.familyZh || "",
      familyEn: f.familyEn,
      fullName: f.fullName,
      postscriptName: f.postscriptName,
      copyright: (f.copyright || "").slice(0, 180),
      detectedBrand: classifyFontBrand(f),
    }));

    const userPrompt = `请分析以下 ${batch.length} 款字族的商用授权与风格分类，并返回 JSON 数组：\n${JSON.stringify(payload, null, 2)}`;
    const raw = await callChatCompletion(config, systemPrompt, userPrompt, 0.15);

    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      throw new Error("无法解析 AI 返回的版权 JSON 结果");
    }
    const parsed = JSON.parse(jsonMatch[0]) as Array<Record<string, unknown>>;
    if (!Array.isArray(parsed)) {
      throw new Error("AI 返回格式不是数组");
    }

    const returnedIds = new Set<string>();
    for (const item of parsed) {
      const fid = typeof item.fontId === "string" ? item.fontId.trim() : "";
      const bucket = byId.get(fid);
      if (!bucket) continue;
      const { rep: sourceFont, memberIds } = bucket;
      returnedIds.add(fid);

      const tier = normalizeTier(item.licenseTier);
      const brand =
        typeof item.brand === "string" && item.brand.trim()
          ? item.brand.trim()
          : "-";
      const brandCategory =
        typeof item.brandCategory === "string" &&
        VALID_BRAND_SET.has(item.brandCategory.trim())
          ? item.brandCategory.trim()
          : undefined;
      const styleCategory =
        typeof item.style === "string" && validStyles.has(item.style.trim())
          ? item.style.trim()
          : undefined;
      const parsedScripts =
        typeof item.script === "string" ? parseScriptTokens(item.script) : [];
      const scriptCategory =
        parsedScripts.length > 0 ? parsedScripts.join(",") : undefined;
      const tags = Array.isArray(item.tags)
        ? item.tags
            .filter((x): x is string => typeof x === "string")
            .map((x) => x.trim())
            .filter(Boolean)
            .slice(0, 5)
        : [];
      const commercialAllowed =
        typeof item.commercialAllowed === "string" && item.commercialAllowed.trim()
          ? item.commercialAllowed.trim()
          : tier === "open_source" || tier === "free_commercial"
            ? "可商用"
            : tier === "restricted"
              ? "需商用授权"
              : "需核查";
      const summary =
        typeof item.summary === "string" && item.summary.trim()
          ? item.summary.trim()
          : "";
      const confidence = normalizeConfidence(item.confidence);
      const confidenceLabel =
        confidence === "high" ? "高" : confidence === "low" ? "低" : "中";
      // `·可信度X` is parsed back by the curator's AI review tab (licenseEvidence.ts).
      const recordedNote = summary
        ? `[AI·${brand}·可信度${confidenceLabel}] ${commercialAllowed}：${summary}`
        : `[AI·${brand}·可信度${confidenceLabel}] ${commercialAllowed}`;

      allResults.push({
        fontId: fid,
        familyFontIds: memberIds,
        fontName: sourceFont.familyZh?.trim() || sourceFont.displayName,
        licenseTier: tier,
        brand,
        brandCategory,
        styleCategory,
        scriptCategory,
        tags,
        commercialAllowed,
        summary,
        confidence,
        recordedNote,
      });
    }

    // Ensure every family in batch has a fallback entry if AI skipped one
    for (const { rep: f, memberIds } of batch) {
      if (!returnedIds.has(f.id)) {
        allResults.push({
          fontId: f.id,
          familyFontIds: memberIds,
          fontName: f.familyZh?.trim() || f.displayName,
          licenseTier: (f.licenseTier as LicenseTier) || "commercial_check",
          brand: "-",
          tags: [],
          commercialAllowed: "未返回判定",
          summary: "AI 未返回该字体条目，建议单独重试或手动核查",
          confidence: "low",
          recordedNote: "[AI] 未返回判定，建议人工核查",
        });
      }
    }

    onBatchProgress?.(
      Math.min(offset + batch.length, representatives.length),
      representatives.length
    );
  }

  return allResults;
}

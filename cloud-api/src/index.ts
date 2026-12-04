export interface Env {
  FONTS_BUCKET: R2Bucket;
  DB: D1Database;
  API_TOKEN?: string;
  PUBLIC_READ_ONLY?: string;
}

interface CloudFontPayload {
  sha256: string;
  cloudKey: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  displayName: string;
  familyZh?: string | null;
  familyEn: string;
  subfamily: string;
  postscriptName: string;
  fullName: string;
  weightClass: number;
  isItalic: boolean;
  isVariable?: boolean;
  variableAxes?: unknown[];
  nameAliases?: string[];
  internalInfo?: Record<string, unknown> | null;
  isFavorite: boolean;
  tags: string[];
  updatedAt: number;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-font-ext",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function isPublicReadOnly(env: Env): boolean {
  return (env.PUBLIC_READ_ONLY || "").trim().toLowerCase() === "true";
}

function authorize(req: Request, env: Env): boolean {
  const expected = (env.API_TOKEN || "").trim();
  if (!expected) return !isPublicReadOnly(env);
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  return token === expected;
}

function buildFontKey(sha256: string, ext: string): string {
  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "ttf";
  return `shibafont/fonts/${sha256.slice(0, 2)}/${sha256}.${cleanExt}`;
}

function normalizeFontKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s\-_.]+/g, "");
}

function mapCloudRow(r: Record<string, unknown>) {
  return {
    sha256: r.sha256,
    cloudKey: r.cloud_key,
    fileName: r.file_name,
    fileExt: r.file_ext,
    fileSize: r.file_size,
    displayName: r.display_name,
    familyZh: r.family_zh,
    familyEn: r.family_en,
    subfamily: r.subfamily,
    postscriptName: r.postscript_name,
    fullName: r.full_name,
    weightClass: r.weight_class,
    isItalic: Boolean(r.is_italic),
    isVariable: Boolean(r.is_variable),
    variableAxes: JSON.parse(String(r.variable_axes_json || "[]")),
    nameAliases: JSON.parse(String(r.name_aliases_json || "[]")) as string[],
    internalInfo: r.internal_info_json
      ? JSON.parse(String(r.internal_info_json))
      : null,
    isFavorite: Boolean(r.is_favorite),
    tags: JSON.parse(String(r.tags_json || "[]")),
    updatedAt: r.updated_at,
  };
}

function matchCloudFont(
  fonts: ReturnType<typeof mapCloudRow>[],
  requested: string
) {
  const qLower = requested.trim().toLowerCase();
  const qNorm = normalizeFontKey(requested);
  if (!qLower) return null;

  let bestScore = 0;
  let bestFont: ReturnType<typeof mapCloudRow> | null = null;
  let matchedBy = "";

  for (const f of fonts) {
    let score = 0;
    let by = "";
    const ps = String(f.postscriptName || "").toLowerCase();
    const famEn = String(f.familyEn || "").toLowerCase();
    const full = String(f.fullName || "").toLowerCase();
    const famZh = String(f.familyZh || "").toLowerCase();
    const disp = String(f.displayName || "").toLowerCase();
    const aliases = (f.nameAliases || []).map((a) => String(a));

    if (ps === qLower) {
      score = 1000;
      by = `PostScript: ${f.postscriptName}`;
    } else if (famEn === qLower) {
      score = 1000;
      by = `Family(EN): ${f.familyEn}`;
    } else if (full === qLower) {
      score = 1000;
      by = `FullName: ${f.fullName}`;
    } else if (famZh && famZh === qLower) {
      score = 1000;
      by = `Family(ZH): ${f.familyZh}`;
    } else if (disp === qLower) {
      score = 1000;
      by = `DisplayName: ${f.displayName}`;
    } else {
      const exactAlias = aliases.find((a) => a.toLowerCase() === qLower);
      if (exactAlias) {
        score = 1000;
        by = `Internal Alias: ${exactAlias}`;
      } else if (qNorm) {
        if (normalizeFontKey(ps) === qNorm) {
          score = 880;
          by = `Normalized PostScript: ${f.postscriptName}`;
        } else if (normalizeFontKey(famEn) === qNorm) {
          score = 880;
          by = `Normalized Family(EN): ${f.familyEn}`;
        } else {
          const normAlias = aliases.find((a) => normalizeFontKey(a) === qNorm);
          if (normAlias) {
            score = 880;
            by = `Normalized Alias: ${normAlias}`;
          }
        }
      }
    }

    if (score === 0) {
      const prefixAlias = aliases.find((a) => a.toLowerCase().startsWith(qLower));
      const containsAlias = aliases.find((a) => a.toLowerCase().includes(qLower));
      if (ps.startsWith(qLower) || famEn.startsWith(qLower)) {
        score = 740;
        by = ps.startsWith(qLower)
          ? `Prefix PostScript: ${f.postscriptName}`
          : `Prefix Family(EN): ${f.familyEn}`;
      } else if (prefixAlias) {
        score = 740;
        by = `Prefix Alias: ${prefixAlias}`;
      } else if (containsAlias) {
        score = 620;
        by = `Contains Alias: ${containsAlias}`;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestFont = f;
      matchedBy = by;
    }
  }

  return bestFont ? { font: bestFont, matchedBy } : null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/v1/health" && request.method === "GET") {
      if (!isPublicReadOnly(env) && !authorize(request, env)) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      return json({
        ok: true,
        service: "ShibaFont Cloud Sync API",
        version: "0.1.0",
        publicReadOnly: isPublicReadOnly(env),
      });
    }

    const isPublicReadRoute =
      isPublicReadOnly(env) &&
      ((path === "/v1/fonts/resolve" && (request.method === "GET" || request.method === "POST")) ||
        (/^\/v1\/fonts\/[a-fA-F0-9]+$/.test(path) && request.method === "GET"));

    if (!isPublicReadRoute && !authorize(request, env)) {
      if (isPublicReadOnly(env) && !(env.API_TOKEN || "").trim()) {
        return json(
          { ok: false, error: "Server is in public read-only mode; write token not configured" },
          403
        );
      }
      return json({ ok: false, error: "Unauthorized" }, 401);
    }

    // Incremental sync changes
    if (path === "/v1/sync/changes" && request.method === "GET") {
      const since = Number(url.searchParams.get("since") || "0");
      const rows = await env.DB.prepare(
        "SELECT * FROM fonts WHERE updated_at >= ?1 ORDER BY updated_at ASC"
      )
        .bind(since)
        .all();

      const fonts = (rows.results || []).map((r) =>
        mapCloudRow(r as Record<string, unknown>)
      );

      return json({ ok: true, fonts });
    }

    // Push font metadata batch (includes internal JSON & nameAliases)
    if (path === "/v1/sync/push" && request.method === "POST") {
      const body = (await request.json()) as { fonts?: CloudFontPayload[] };
      const list = body.fonts || [];
      if (list.length > 0) {
        const stmt = env.DB.prepare(`
          INSERT INTO fonts (
            sha256, cloud_key, file_name, file_ext, file_size,
            display_name, family_zh, family_en, subfamily, postscript_name,
            full_name, weight_class, is_italic, is_variable, variable_axes_json,
            name_aliases_json, internal_info_json, is_favorite, tags_json, updated_at
          ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
          ON CONFLICT(sha256) DO UPDATE SET
            is_variable = MAX(fonts.is_variable, excluded.is_variable),
            variable_axes_json = CASE
              WHEN length(excluded.variable_axes_json) > 2 THEN excluded.variable_axes_json
              ELSE fonts.variable_axes_json
            END,
            name_aliases_json = CASE
              WHEN length(excluded.name_aliases_json) > 2 THEN excluded.name_aliases_json
              ELSE fonts.name_aliases_json
            END,
            internal_info_json = COALESCE(excluded.internal_info_json, fonts.internal_info_json),
            is_favorite = MAX(fonts.is_favorite, excluded.is_favorite),
            tags_json = excluded.tags_json,
            updated_at = MAX(fonts.updated_at, excluded.updated_at)
        `);
        await env.DB.batch(
          list.map((f) =>
            stmt.bind(
              f.sha256,
              f.cloudKey,
              f.fileName,
              f.fileExt,
              f.fileSize,
              f.displayName,
              f.familyZh ?? null,
              f.familyEn,
              f.subfamily,
              f.postscriptName,
              f.fullName,
              f.weightClass,
              f.isItalic ? 1 : 0,
              f.isVariable ? 1 : 0,
              JSON.stringify(f.variableAxes || []),
              JSON.stringify(f.nameAliases || []),
              f.internalInfo ? JSON.stringify(f.internalInfo) : null,
              f.isFavorite ? 1 : 0,
              JSON.stringify(f.tags || []),
              f.updatedAt
            )
          )
        );
      }
      return json({ ok: true, count: list.length });
    }

    // Resolve fonts by English/PostScript/internal name aliases
    if (path === "/v1/fonts/resolve" && (request.method === "GET" || request.method === "POST")) {
      const names: string[] = [];
      if (request.method === "GET") {
        const single = url.searchParams.get("name");
        if (single) names.push(single);
      } else {
        const body = (await request.json().catch(() => ({}))) as { names?: string[] };
        for (const n of body.names || []) {
          if (typeof n === "string" && n.trim()) names.push(n.trim());
        }
      }
      const rows = await env.DB.prepare("SELECT * FROM fonts").all();
      const cloudFonts = (rows.results || []).map((r) =>
        mapCloudRow(r as Record<string, unknown>)
      );
      const matches = names.map((reqName) => {
        const hit = matchCloudFont(cloudFonts, reqName);
        if (!hit) return { requestedName: reqName, found: false };
        return {
          requestedName: reqName,
          found: true,
          matchedBy: hit.matchedBy,
          downloadPath: `/v1/fonts/${hit.font.sha256}`,
          font: hit.font,
        };
      });
      return json({ ok: true, matches });
    }

    // Shared cloud-sync exclusion list (SHA-256 fingerprints that must not be auto-uploaded)
    if (path === "/v1/sync/exclusions") {
      const exKey = "shibafont/exclusions.json";
      if (request.method === "GET") {
        const obj = await env.FONTS_BUCKET.get(exKey);
        const data = obj ? ((await obj.json().catch(() => null)) as { shas?: string[] } | null) : null;
        return json({ ok: true, shas: data?.shas || [] });
      }
      if (request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as {
          add?: string[];
          remove?: string[];
        };
        const obj = await env.FONTS_BUCKET.get(exKey);
        const data = obj ? ((await obj.json().catch(() => null)) as { shas?: string[] } | null) : null;
        const set = new Set((data?.shas || []).map((s) => s.toLowerCase()));
        for (const s of body.add || []) if (s && s.trim()) set.add(s.trim().toLowerCase());
        for (const s of body.remove || []) set.delete(String(s).trim().toLowerCase());
        const shas = Array.from(set).sort();
        await env.FONTS_BUCKET.put(
          exKey,
          JSON.stringify({ version: 1, updatedAt: Math.floor(Date.now() / 1000), shas }),
          { httpMetadata: { contentType: "application/json" } }
        );
        return json({ ok: true, shas });
      }
    }

    // Check SHA-256 existence before upload
    if (path === "/v1/fonts/check" && request.method === "POST") {
      const body = (await request.json()) as { sha256List?: string[] };
      const shaList = body.sha256List || [];
      const existing: string[] = [];
      for (const sha of shaList) {
        const row = await env.DB.prepare("SELECT sha256 FROM fonts WHERE sha256 = ?1")
          .bind(sha)
          .first();
        if (row) existing.push(sha);
      }
      return json({ ok: true, existing });
    }

    // Upload or download binary font by SHA-256
    const fontMatch = path.match(/^\/v1\/fonts\/([a-fA-F0-9]+)$/);
    if (fontMatch) {
      const sha = fontMatch[1].toLowerCase();
      if (request.method === "PUT") {
        const ext = request.headers.get("x-font-ext") || "ttf";
        const key = buildFontKey(sha, ext);
        const bytes = await request.arrayBuffer();
        await env.FONTS_BUCKET.put(key, bytes, {
          httpMetadata: { contentType: "application/octet-stream" },
        });
        return json({ ok: true, sha256: sha, cloudKey: key });
      }

      if (request.method === "DELETE") {
        const row = (await env.DB.prepare(
          "SELECT cloud_key, file_ext FROM fonts WHERE sha256 = ?1"
        )
          .bind(sha)
          .first()) as { cloud_key?: string; file_ext?: string } | null;
        const keys = new Set<string>();
        if (row?.cloud_key) keys.add(row.cloud_key);
        const ext = (url.searchParams.get("ext") || row?.file_ext || "").trim();
        if (ext) keys.add(buildFontKey(sha, ext));
        for (const e of ["ttf", "otf", "ttc", "woff", "woff2"]) {
          keys.add(buildFontKey(sha, e));
        }
        const keepObject = url.searchParams.get("keepObject") === "1";
        if (!keepObject) {
          await env.FONTS_BUCKET.delete(Array.from(keys));
        }
        const res = await env.DB.batch([
          env.DB.prepare("DELETE FROM collection_fonts WHERE font_sha256 = ?1").bind(sha),
          env.DB.prepare("DELETE FROM fonts WHERE sha256 = ?1").bind(sha),
        ]);
        const removedRows = res[1]?.meta?.changes ?? 0;
        return json({ ok: true, sha256: sha, deleted: true, objectDeleted: !keepObject, removedRows });
      }

      if (request.method === "GET") {
        const row = (await env.DB.prepare(
          "SELECT cloud_key, file_ext FROM fonts WHERE sha256 = ?1"
        )
          .bind(sha)
          .first()) as { cloud_key?: string; file_ext?: string } | null;

        const key = row?.cloud_key || buildFontKey(sha, row?.file_ext || "ttf");
        const obj = await env.FONTS_BUCKET.get(key);
        if (!obj) {
          return json({ ok: false, error: "Font binary not found in R2" }, 404);
        }
        return new Response(obj.body, {
          headers: {
            "Content-Type": "application/octet-stream",
            "Cache-Control": "public, max-age=31536000, immutable",
            ...CORS_HEADERS,
          },
        });
      }
    }

    // Collections endpoints for team/plugin font packs
    if (path === "/v1/collections" && request.method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id, name, color, created_at FROM collections ORDER BY created_at ASC"
      ).all();
      return json({ ok: true, collections: rows.results || [] });
    }

    if (path === "/v1/collections" && request.method === "POST") {
      const body = (await request.json()) as {
        id: string;
        name: string;
        color?: string;
        fontSha256List?: string[];
      };
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare(
        "INSERT OR REPLACE INTO collections (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)"
      )
        .bind(body.id, body.name, body.color ?? null, now)
        .run();

      if (body.fontSha256List?.length) {
        const stmt = env.DB.prepare(
          "INSERT OR IGNORE INTO collection_fonts (collection_id, font_sha256) VALUES (?1, ?2)"
        );
        await env.DB.batch(
          body.fontSha256List.map((sha) => stmt.bind(body.id, sha))
        );
      }
      return json({ ok: true, id: body.id });
    }

    return json({ ok: false, error: "Not found" }, 404);
  },
};

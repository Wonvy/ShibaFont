export interface Env {
  FONTS_BUCKET: R2Bucket;
  DB: D1Database;
  API_TOKEN?: string;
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

function authorize(req: Request, env: Env): boolean {
  const expected = (env.API_TOKEN || "").trim();
  if (!expected) return true;
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  return token === expected;
}

function buildFontKey(sha256: string, ext: string): string {
  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "ttf";
  return `shibafont/fonts/${sha256.slice(0, 2)}/${sha256}.${cleanExt}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/v1/health" && request.method === "GET") {
      if (!authorize(request, env)) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      return json({
        ok: true,
        service: "ShibaFont Cloud Sync API",
        version: "0.1.0",
      });
    }

    if (!authorize(request, env)) {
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

      const fonts = (rows.results || []).map((r: Record<string, unknown>) => ({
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
        isFavorite: Boolean(r.is_favorite),
        tags: JSON.parse(String(r.tags_json || "[]")),
        updatedAt: r.updated_at,
      }));

      return json({ ok: true, fonts });
    }

    // Push font metadata batch
    if (path === "/v1/sync/push" && request.method === "POST") {
      const body = (await request.json()) as { fonts?: CloudFontPayload[] };
      const list = body.fonts || [];
      if (list.length > 0) {
        const stmt = env.DB.prepare(`
          INSERT INTO fonts (
            sha256, cloud_key, file_name, file_ext, file_size,
            display_name, family_zh, family_en, subfamily, postscript_name,
            full_name, weight_class, is_italic, is_favorite, tags_json, updated_at
          ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
          ON CONFLICT(sha256) DO UPDATE SET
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
              f.isFavorite ? 1 : 0,
              JSON.stringify(f.tags || []),
              f.updatedAt
            )
          )
        );
      }
      return json({ ok: true, count: list.length });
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

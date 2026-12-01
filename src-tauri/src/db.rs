use crate::models::{
    AppSettings, FontCollection, FontQuery, FontRecord, FontStats, WatchedFolder,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
    pub data_dir: PathBuf,
}

impl Database {
    pub fn open_default() -> Result<Self, String> {
        let base = dirs::document_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ShibaFont");
        Self::open_in_dir(base)
    }

    pub fn open_in_dir(data_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Failed to create data dir: {}", e))?;
        let db_path = data_dir.join("shibafont.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open sqlite db: {}", e))?;
        let db = Self {
            conn: Mutex::new(conn),
            data_dir,
        };
        db.init_schema()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory sqlite: {}", e))?;
        let db = Self {
            conn: Mutex::new(conn),
            data_dir: std::env::temp_dir().join("shibafont_test"),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS watched_folders (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                last_scanned_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS fonts (
                id TEXT PRIMARY KEY,
                file_path TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                file_ext TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                file_sha256 TEXT NOT NULL,
                source_type TEXT NOT NULL,
                folder_id TEXT,
                display_name TEXT NOT NULL,
                family_zh TEXT,
                family_en TEXT NOT NULL,
                subfamily TEXT NOT NULL,
                postscript_name TEXT NOT NULL,
                full_name TEXT NOT NULL,
                weight_class INTEGER NOT NULL DEFAULT 400,
                is_italic INTEGER NOT NULL DEFAULT 0,
                version TEXT,
                copyright TEXT,
                pinyin_full TEXT NOT NULL DEFAULT '',
                pinyin_initials TEXT NOT NULL DEFAULT '',
                is_installed INTEGER NOT NULL DEFAULT 0,
                is_activated INTEGER NOT NULL DEFAULT 0,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                tags_json TEXT NOT NULL DEFAULT '[]',
                cloud_synced INTEGER NOT NULL DEFAULT 0,
                cloud_key TEXT,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_fonts_sha ON fonts(file_sha256);
            CREATE INDEX IF NOT EXISTS idx_fonts_source ON fonts(source_type);
            CREATE INDEX IF NOT EXISTS idx_fonts_folder ON fonts(folder_id);

            CREATE TABLE IF NOT EXISTS collections (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                color TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS font_collections (
                font_id TEXT NOT NULL,
                collection_id TEXT NOT NULL,
                PRIMARY KEY (font_id, collection_id)
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );
            "#,
        )
        .map_err(|e| format!("Schema init error: {}", e))?;
        Ok(())
    }

    pub fn load_settings(&self) -> AppSettings {
        let conn = match self.conn.lock() {
            Ok(c) => c,
            Err(_) => return AppSettings::default(),
        };
        let row: Option<String> = conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'app_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();

        if let Some(json) = row {
            if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&json) {
                if parsed.api_token.trim().is_empty() {
                    parsed.api_token = format!("sf_{}", uuid::Uuid::new_v4().simple());
                }
                return parsed;
            }
        }
        let defaults = AppSettings::default();
        drop(conn);
        let _ = self.save_settings(&defaults);
        defaults
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string(settings).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| format!("Save settings failed: {}", e))?;
        Ok(())
    }

    pub fn list_folders(&self) -> Result<Vec<WatchedFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT wf.id, wf.path, wf.name, wf.last_scanned_at,
                        (SELECT COUNT(*) FROM fonts f WHERE f.folder_id = wf.id) AS font_count
                 FROM watched_folders wf
                 ORDER BY wf.name COLLATE NOCASE ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(WatchedFolder {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    name: r.get(2)?,
                    last_scanned_at: r.get(3)?,
                    font_count: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_folder(&self, path: &str, name: Option<&str>) -> Result<WatchedFolder, String> {
        let clean = path.trim().trim_end_matches(['/', '\\']).to_string();
        if clean.is_empty() {
            return Err("文件夹路径不能为空".to_string());
        }
        let derived_name = name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                Path::new(&clean)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("自定义字体")
                    .to_string()
            });

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Option<(String, String, Option<i64>)> = conn
            .query_row(
                "SELECT id, name, last_scanned_at FROM watched_folders WHERE LOWER(path) = LOWER(?1)",
                params![clean],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((id, ex_name, scanned)) = existing {
            let cnt: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM fonts WHERE folder_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            return Ok(WatchedFolder {
                id,
                path: clean,
                name: ex_name,
                font_count: cnt,
                last_scanned_at: scanned,
            });
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO watched_folders (id, path, name, last_scanned_at) VALUES (?1, ?2, ?3, NULL)",
            params![id, clean, derived_name],
        )
        .map_err(|e| format!("添加文件夹失败: {}", e))?;

        Ok(WatchedFolder {
            id,
            path: clean,
            name: derived_name,
            font_count: 0,
            last_scanned_at: None,
        })
    }

    pub fn mark_folder_scanned(&self, folder_id: &str, ts: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE watched_folders SET last_scanned_at = ?1 WHERE id = ?2",
            params![ts, folder_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_folder(&self, folder_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM font_collections WHERE font_id IN (SELECT id FROM fonts WHERE folder_id = ?1)",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM fonts WHERE folder_id = ?1",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM watched_folders WHERE id = ?1",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Snapshot user metadata by SHA-256 so rescanning moved files preserves favorites, tags & cloud flags.
    pub fn snapshot_user_meta_by_sha(&self) -> HashMap<String, (bool, Vec<String>, bool, Option<String>)> {
        let mut map = HashMap::new();
        let Ok(conn) = self.conn.lock() else {
            return map;
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT file_sha256, is_favorite, tags_json, cloud_synced, cloud_key FROM fonts",
        ) else {
            return map;
        };
        if let Ok(rows) = stmt.query_map([], |r| {
            let sha: String = r.get(0)?;
            let fav: i32 = r.get(1)?;
            let tags_json: String = r.get(2)?;
            let synced: i32 = r.get(3)?;
            let key: Option<String> = r.get(4)?;
            let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            Ok((sha, (fav != 0, tags, synced != 0, key)))
        }) {
            for item in rows.flatten() {
                map.entry(item.0).or_insert(item.1);
            }
        }
        map
    }

    pub fn upsert_fonts_batch(&self, fonts: &[FontRecord]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    r#"
                    INSERT INTO fonts (
                        id, file_path, file_name, file_ext, file_size, file_sha256,
                        source_type, folder_id, display_name, family_zh, family_en,
                        subfamily, postscript_name, full_name, weight_class, is_italic,
                        version, copyright, pinyin_full, pinyin_initials,
                        is_installed, is_activated, is_favorite, tags_json,
                        cloud_synced, cloud_key, updated_at
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6,
                        ?7, ?8, ?9, ?10, ?11,
                        ?12, ?13, ?14, ?15, ?16,
                        ?17, ?18, ?19, ?20,
                        ?21, ?22, ?23, ?24,
                        ?25, ?26, ?27
                    )
                    ON CONFLICT(file_path) DO UPDATE SET
                        file_name = excluded.file_name,
                        file_ext = excluded.file_ext,
                        file_size = excluded.file_size,
                        file_sha256 = excluded.file_sha256,
                        source_type = excluded.source_type,
                        folder_id = excluded.folder_id,
                        display_name = excluded.display_name,
                        family_zh = excluded.family_zh,
                        family_en = excluded.family_en,
                        subfamily = excluded.subfamily,
                        postscript_name = excluded.postscript_name,
                        full_name = excluded.full_name,
                        weight_class = excluded.weight_class,
                        is_italic = excluded.is_italic,
                        version = excluded.version,
                        copyright = excluded.copyright,
                        pinyin_full = excluded.pinyin_full,
                        pinyin_initials = excluded.pinyin_initials,
                        is_installed = excluded.is_installed,
                        is_activated = CASE WHEN excluded.is_installed = 1 THEN 1 ELSE fonts.is_activated END,
                        cloud_synced = MAX(fonts.cloud_synced, excluded.cloud_synced),
                        cloud_key = COALESCE(fonts.cloud_key, excluded.cloud_key),
                        updated_at = excluded.updated_at
                    "#,
                )
                .map_err(|e| e.to_string())?;

            for f in fonts {
                let tags_json = serde_json::to_string(&f.tags).unwrap_or_else(|_| "[]".to_string());
                stmt.execute(params![
                    f.id,
                    f.file_path,
                    f.file_name,
                    f.file_ext,
                    f.file_size,
                    f.file_sha256,
                    f.source_type,
                    f.folder_id,
                    f.display_name,
                    f.family_zh,
                    f.family_en,
                    f.subfamily,
                    f.postscript_name,
                    f.full_name,
                    f.weight_class,
                    if f.is_italic { 1 } else { 0 },
                    f.version,
                    f.copyright,
                    f.pinyin_full,
                    f.pinyin_initials,
                    if f.is_installed { 1 } else { 0 },
                    if f.is_activated { 1 } else { 0 },
                    if f.is_favorite { 1 } else { 0 },
                    tags_json,
                    if f.cloud_synced { 1 } else { 0 },
                    f.cloud_key,
                    f.updated_at,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_missing_paths_for_scope(
        &self,
        source_type: &str,
        folder_id: Option<&str>,
        present_paths: &std::collections::HashSet<String>,
    ) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Vec<(String, String)> = if let Some(fid) = folder_id {
            let mut stmt = conn
                .prepare("SELECT id, file_path FROM fonts WHERE source_type = ?1 AND folder_id = ?2")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String)> = stmt
                .query_map(params![source_type, fid], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            rows
        } else {
            let mut stmt = conn
                .prepare("SELECT id, file_path FROM fonts WHERE source_type = ?1 AND folder_id IS NULL")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String)> = stmt
                .query_map(params![source_type], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            rows
        };

        let mut removed = 0usize;
        for (id, path) in existing {
            if !present_paths.contains(&path) {
                conn.execute("DELETE FROM font_collections WHERE font_id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                conn.execute("DELETE FROM fonts WHERE id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                removed += 1;
            }
        }
        Ok(removed)
    }

    pub fn set_font_activated(&self, id: &str, activated: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET is_activated = ?1, updated_at = ?2 WHERE id = ?3",
            params![if activated { 1 } else { 0 }, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_font_favorite(&self, id: &str, favorite: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET is_favorite = ?1, updated_at = ?2 WHERE id = ?3",
            params![if favorite { 1 } else { 0 }, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_font_tags(&self, id: &str, tags: &[String]) -> Result<(), String> {
        let clean: Vec<String> = tags
            .iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let json = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET tags_json = ?1, updated_at = ?2 WHERE id = ?3",
            params![json, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn mark_font_cloud_synced(
        &self,
        id: &str,
        cloud_key: &str,
        local_path_update: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(lp) = local_path_update {
            conn.execute(
                "UPDATE fonts SET cloud_synced = 1, cloud_key = ?1, file_path = ?2, updated_at = ?3 WHERE id = ?4",
                params![cloud_key, lp, chrono::Utc::now().timestamp(), id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE fonts SET cloud_synced = 1, cloud_key = ?1, updated_at = ?2 WHERE id = ?3",
                params![cloud_key, chrono::Utc::now().timestamp(), id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn get_font_by_id(&self, id: &str) -> Result<Option<FontRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let col_map = Self::load_font_collections_map(&conn)?;
        let font = conn
            .query_row(
                "SELECT id, file_path, file_name, file_ext, file_size, file_sha256,
                        source_type, folder_id, display_name, family_zh, family_en,
                        subfamily, postscript_name, full_name, weight_class, is_italic,
                        version, copyright, pinyin_full, pinyin_initials,
                        is_installed, is_activated, is_favorite, tags_json,
                        cloud_synced, cloud_key, updated_at
                 FROM fonts WHERE id = ?1",
                params![id],
                |r| Self::row_to_font(r, &col_map),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(font)
    }

    pub fn get_all_fonts(&self) -> Result<Vec<FontRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let col_map = Self::load_font_collections_map(&conn)?;
        let mut stmt = conn
            .prepare(
                "SELECT id, file_path, file_name, file_ext, file_size, file_sha256,
                        source_type, folder_id, display_name, family_zh, family_en,
                        subfamily, postscript_name, full_name, weight_class, is_italic,
                        version, copyright, pinyin_full, pinyin_initials,
                        is_installed, is_activated, is_favorite, tags_json,
                        cloud_synced, cloud_key, updated_at
                 FROM fonts",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Self::row_to_font(r, &col_map))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn query_fonts(&self, query: &FontQuery) -> Result<Vec<FontRecord>, String> {
        let mut all = self.get_all_fonts()?;

        if let Some(src) = query.source.as_deref() {
            match src {
                "system" => all.retain(|f| f.source_type == "system" || f.is_installed),
                "folder" => all.retain(|f| f.source_type == "folder"),
                "cloud" => all.retain(|f| f.cloud_synced || f.source_type == "cloud"),
                "activated" => all.retain(|f| f.is_activated),
                "favorite" => all.retain(|f| f.is_favorite),
                _ => {}
            }
        }
        if let Some(fid) = query.folder_id.as_deref() {
            if !fid.is_empty() {
                all.retain(|f| f.folder_id.as_deref() == Some(fid));
            }
        }
        if let Some(cid) = query.collection_id.as_deref() {
            if !cid.is_empty() {
                all.retain(|f| f.collection_ids.iter().any(|c| c == cid));
            }
        }
        if query.activated_only == Some(true) {
            all.retain(|f| f.is_activated);
        }
        if query.favorite_only == Some(true) {
            all.retain(|f| f.is_favorite);
        }

        let q_raw = query.q.as_deref().unwrap_or("").trim().to_lowercase();
        let mut scored: Vec<(i32, FontRecord)> = if q_raw.is_empty() {
            all.into_iter().map(|f| (0, f)).collect()
        } else {
            let tokens: Vec<&str> = q_raw.split_whitespace().collect();
            all.into_iter()
                .filter_map(|f| {
                    let score = score_font_match(&f, &tokens);
                    if score > 0 {
                        Some((score, f))
                    } else {
                        None
                    }
                })
                .collect()
        };

        let sort_mode = query.sort.as_deref().unwrap_or("name");
        scored.sort_by(|(sa, a), (sb, b)| {
            if !q_raw.is_empty() && sa != sb {
                return sb.cmp(sa);
            }
            match sort_mode {
                "recent" => b.updated_at.cmp(&a.updated_at),
                "weight" => a
                    .weight_class
                    .cmp(&b.weight_class)
                    .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase())),
                _ => a
                    .display_name
                    .to_lowercase()
                    .cmp(&b.display_name.to_lowercase()),
            }
        });

        let offset = query.offset.unwrap_or(0);
        let limit = query.limit.unwrap_or(5000);
        Ok(scored
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(_, f)| f)
            .collect())
    }

    pub fn get_stats(&self) -> Result<FontStats, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM fonts", [], |r| r.get(0))
            .unwrap_or(0);
        let system_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE source_type = 'system' OR is_installed = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let folder_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE source_type = 'folder'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let cloud_only_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE source_type = 'cloud'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let activated_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE is_activated = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let favorite_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE is_favorite = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let synced_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE cloud_synced = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        Ok(FontStats {
            total,
            system_count,
            folder_count,
            cloud_only_count,
            activated_count,
            favorite_count,
            synced_count,
        })
    }

    pub fn list_collections(&self) -> Result<Vec<FontCollection>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.name, c.color, c.created_at,
                        (SELECT COUNT(*) FROM font_collections fc WHERE fc.collection_id = c.id) AS cnt
                 FROM collections c
                 ORDER BY c.created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(FontCollection {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    created_at: r.get(3)?,
                    font_count: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn create_collection(&self, name: &str, color: Option<&str>) -> Result<FontCollection, String> {
        let clean = name.trim();
        if clean.is_empty() {
            return Err("字体集名称不能为空".to_string());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().timestamp();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO collections (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![id, clean, color, now],
        )
        .map_err(|e| format!("创建字体集失败: {}", e))?;
        Ok(FontCollection {
            id,
            name: clean.to_string(),
            color: color.map(|s| s.to_string()),
            font_count: 0,
            created_at: now,
        })
    }

    pub fn delete_collection(&self, collection_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM font_collections WHERE collection_id = ?1",
            params![collection_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM collections WHERE id = ?1",
            params![collection_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn toggle_font_collection(
        &self,
        font_id: &str,
        collection_id: &str,
        member: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if member {
            conn.execute(
                "INSERT OR IGNORE INTO font_collections (font_id, collection_id) VALUES (?1, ?2)",
                params![font_id, collection_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "DELETE FROM font_collections WHERE font_id = ?1 AND collection_id = ?2",
                params![font_id, collection_id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn reset_session_activations(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET is_activated = 0 WHERE is_installed = 0",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn load_font_collections_map(conn: &Connection) -> Result<HashMap<String, Vec<String>>, String> {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        let mut stmt = conn
            .prepare("SELECT font_id, collection_id FROM font_collections")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            map.entry(row.0).or_default().push(row.1);
        }
        Ok(map)
    }

    fn row_to_font(
        r: &rusqlite::Row<'_>,
        col_map: &HashMap<String, Vec<String>>,
    ) -> rusqlite::Result<FontRecord> {
        let id: String = r.get(0)?;
        let tags_json: String = r.get(23)?;
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        let collection_ids = col_map.get(&id).cloned().unwrap_or_default();
        Ok(FontRecord {
            id,
            file_path: r.get(1)?,
            file_name: r.get(2)?,
            file_ext: r.get(3)?,
            file_size: r.get(4)?,
            file_sha256: r.get(5)?,
            source_type: r.get(6)?,
            folder_id: r.get(7)?,
            display_name: r.get(8)?,
            family_zh: r.get(9)?,
            family_en: r.get(10)?,
            subfamily: r.get(11)?,
            postscript_name: r.get(12)?,
            full_name: r.get(13)?,
            weight_class: r.get(14)?,
            is_italic: r.get::<_, i32>(15)? != 0,
            version: r.get(16)?,
            copyright: r.get(17)?,
            pinyin_full: r.get(18)?,
            pinyin_initials: r.get(19)?,
            is_installed: r.get::<_, i32>(20)? != 0,
            is_activated: r.get::<_, i32>(21)? != 0,
            is_favorite: r.get::<_, i32>(22)? != 0,
            tags,
            collection_ids,
            cloud_synced: r.get::<_, i32>(24)? != 0,
            cloud_key: r.get(25)?,
            updated_at: r.get(26)?,
        })
    }
}

fn score_font_match(f: &FontRecord, tokens: &[&str]) -> i32 {
    let display = f.display_name.to_lowercase();
    let fam_zh = f.family_zh.as_deref().unwrap_or("").to_lowercase();
    let fam_en = f.family_en.to_lowercase();
    let ps = f.postscript_name.to_lowercase();
    let full = f.full_name.to_lowercase();
    let file_name = f.file_name.to_lowercase();
    let py_full = f.pinyin_full.to_lowercase();
    let py_init = f.pinyin_initials.to_lowercase();
    let tags = f.tags.join(" ").to_lowercase();

    let mut total_score = 0;

    for token in tokens {
        let mut token_score = 0;

        // Exact / prefix display or family match
        if display == *token || fam_zh == *token || fam_en == *token || ps == *token {
            token_score = token_score.max(120);
        } else if display.starts_with(token)
            || fam_zh.starts_with(token)
            || fam_en.starts_with(token)
            || ps.starts_with(token)
        {
            token_score = token_score.max(100);
        } else if display.contains(token)
            || fam_zh.contains(token)
            || fam_en.contains(token)
            || full.contains(token)
            || ps.contains(token)
        {
            token_score = token_score.max(85);
        }

        // Pinyin initials match (e.g. "syht" for "思源黑体")
        for seg in py_init.split_whitespace() {
            if seg == *token {
                token_score = token_score.max(95);
            } else if seg.starts_with(token) {
                token_score = token_score.max(88);
            } else if seg.contains(token) {
                token_score = token_score.max(72);
            }
        }

        // Pinyin full match (e.g. "siyuan")
        for seg in py_full.split_whitespace() {
            if seg == *token {
                token_score = token_score.max(82);
            } else if seg.starts_with(token) {
                token_score = token_score.max(76);
            } else if seg.contains(token) {
                token_score = token_score.max(64);
            }
        }

        // Tags or filename match
        if tags.contains(token) {
            token_score = token_score.max(55);
        } else if file_name.contains(token) {
            token_score = token_score.max(45);
        }

        if token_score == 0 {
            return 0; // All tokens must match
        }
        total_score += token_score;
    }

    total_score
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pinyin_index::build_pinyin_fields;

    #[test]
    fn sqlite_pinyin_search_ranking_works() {
        let db = Database::open_in_memory().expect("open mem db");
        let (py_full_1, py_init_1) = build_pinyin_fields(&["思源黑体", "Source Han Sans CN"]);
        let (py_full_2, py_init_2) = build_pinyin_fields(&["方正小标宋", "FZXiaoBiaoSong"]);

        let f1 = FontRecord {
            id: "1".into(),
            file_path: "C:/fonts/SourceHanSans.otf".into(),
            file_name: "SourceHanSans.otf".into(),
            file_ext: "otf".into(),
            file_size: 1024,
            file_sha256: "aaa".into(),
            source_type: "folder".into(),
            folder_id: None,
            display_name: "思源黑体".into(),
            family_zh: Some("思源黑体".into()),
            family_en: "Source Han Sans CN".into(),
            subfamily: "Regular".into(),
            postscript_name: "SourceHanSansCN-Regular".into(),
            full_name: "思源黑体 Regular".into(),
            weight_class: 400,
            is_italic: false,
            version: None,
            copyright: None,
            pinyin_full: py_full_1,
            pinyin_initials: py_init_1,
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec!["标题".into()],
            collection_ids: vec![],
            cloud_synced: false,
            cloud_key: None,
            updated_at: 100,
        };
        let f2 = FontRecord {
            id: "2".into(),
            file_path: "C:/fonts/FZXBS.ttf".into(),
            file_name: "FZXBS.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 2048,
            file_sha256: "bbb".into(),
            source_type: "system".into(),
            folder_id: None,
            display_name: "方正小标宋".into(),
            family_zh: Some("方正小标宋".into()),
            family_en: "FZXiaoBiaoSong-B05S".into(),
            subfamily: "Regular".into(),
            postscript_name: "FZXBSJW--GB1-0".into(),
            full_name: "方正小标宋".into(),
            weight_class: 400,
            is_italic: false,
            version: None,
            copyright: None,
            pinyin_full: py_full_2,
            pinyin_initials: py_init_2,
            is_installed: true,
            is_activated: true,
            is_favorite: true,
            tags: vec![],
            collection_ids: vec![],
            cloud_synced: false,
            cloud_key: None,
            updated_at: 101,
        };

        db.upsert_fonts_batch(&[f1, f2]).expect("upsert");

        let res_syht = db
            .query_fonts(&FontQuery {
                q: Some("syht".into()),
                ..Default::default()
            })
            .expect("query syht");
        assert_eq!(res_syht.len(), 1);
        assert_eq!(res_syht[0].id, "1");

        let res_fzxbs = db
            .query_fonts(&FontQuery {
                q: Some("fzxbs".into()),
                ..Default::default()
            })
            .expect("query fzxbs");
        assert_eq!(res_fzxbs.len(), 1);
        assert_eq!(res_fzxbs[0].id, "2");
    }
}

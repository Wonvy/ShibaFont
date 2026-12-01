use crate::db::Database;
use crate::models::{AppSettings, FontRecord, R2Config, SyncSummary};
use crate::pinyin_index::build_pinyin_fields;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudManifestFont {
    pub sha256: String,
    pub cloud_key: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: i64,
    pub display_name: String,
    pub family_zh: Option<String>,
    pub family_en: String,
    pub subfamily: String,
    pub postscript_name: String,
    pub full_name: String,
    pub weight_class: i32,
    pub is_italic: bool,
    pub is_favorite: bool,
    pub tags: Vec<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudManifest {
    pub version: u32,
    pub updated_at: i64,
    pub fonts: Vec<CloudManifestFont>,
}

fn normalize_prefix(prefix: &str) -> String {
    let trimmed = prefix.trim().trim_start_matches('/');
    if trimmed.is_empty() {
        "shibafont/".to_string()
    } else if trimmed.ends_with('/') {
        trimmed.to_string()
    } else {
        format!("{}/", trimmed)
    }
}

pub fn build_r2_font_key(prefix: &str, sha256: &str, ext: &str) -> String {
    let p = normalize_prefix(prefix);
    let shard = if sha256.len() >= 2 { &sha256[..2] } else { "00" };
    let clean_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let final_ext = if clean_ext.is_empty() { "ttf" } else { &clean_ext };
    format!("{}fonts/{}/{}.{}", p, shard, sha256, final_ext)
}

fn build_manifest_key(prefix: &str) -> String {
    format!("{}manifest.json", normalize_prefix(prefix))
}

fn validate_r2(cfg: &R2Config) -> Result<(), String> {
    if cfg.endpoint.trim().is_empty()
        || cfg.bucket.trim().is_empty()
        || cfg.access_key_id.trim().is_empty()
        || cfg.secret_access_key.trim().is_empty()
    {
        return Err("请先填写完整的 R2 Endpoint、Bucket、Access Key ID 与 Secret Access Key".to_string());
    }
    Ok(())
}

/// Sign an S3 / Cloudflare R2 request using AWS Signature Version 4 (region = "auto").
pub fn sign_s3_v4_headers(
    method: &str,
    endpoint: &str,
    bucket: &str,
    object_key: &str,
    query: &str,
    access_key: &str,
    secret_key: &str,
    payload: &[u8],
    content_type: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(String, HeaderMap), String> {
    let clean_endpoint = endpoint.trim().trim_end_matches('/');
    let host = clean_endpoint
        .strip_prefix("https://")
        .or_else(|| clean_endpoint.strip_prefix("http://"))
        .unwrap_or(clean_endpoint)
        .split('/')
        .next()
        .ok_or_else(|| "无效的 R2 Endpoint".to_string())?;

    let clean_key = object_key.trim_start_matches('/');
    let encoded_key = encode_s3_path(clean_key);
    let canonical_uri = if encoded_key.is_empty() {
        format!("/{}", bucket.trim())
    } else {
        format!("/{}/{}", bucket.trim(), encoded_key)
    };
    let url = if query.is_empty() {
        format!("{}{}", clean_endpoint, canonical_uri)
    } else {
        format!("{}{}?{}", clean_endpoint, canonical_uri, query)
    };

    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let payload_hash = hex::encode(Sha256::digest(payload));

    let mut headers_map: BTreeMap<String, String> = BTreeMap::new();
    headers_map.insert("host".to_string(), host.to_string());
    headers_map.insert("x-amz-content-sha256".to_string(), payload_hash.clone());
    headers_map.insert("x-amz-date".to_string(), amz_date.clone());
    if let Some(ct) = content_type {
        headers_map.insert("content-type".to_string(), ct.to_string());
    }

    let mut canonical_headers = String::new();
    let mut signed_headers_list = Vec::new();
    for (k, v) in &headers_map {
        canonical_headers.push_str(k);
        canonical_headers.push(':');
        canonical_headers.push_str(v.trim());
        canonical_headers.push('\n');
        signed_headers_list.push(k.as_str());
    }
    let signed_headers = signed_headers_list.join(";");

    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method.to_ascii_uppercase(),
        canonical_uri,
        query,
        canonical_headers,
        signed_headers,
        payload_hash
    );

    let scope = format!("{}/auto/s3/aws4_request", date_stamp);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        scope,
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );

    let k_date = hmac_sha256(format!("AWS4{}", secret_key).as_bytes(), date_stamp.as_bytes())?;
    let k_region = hmac_sha256(&k_date, b"auto")?;
    let k_service = hmac_sha256(&k_region, b"s3")?;
    let k_signing = hmac_sha256(&k_service, b"aws4_request")?;
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes())?);

    let auth_header = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        access_key, scope, signed_headers, signature
    );

    let mut req_headers = HeaderMap::new();
    req_headers.insert(
        "x-amz-date",
        HeaderValue::from_str(&amz_date).map_err(|e| e.to_string())?,
    );
    req_headers.insert(
        "x-amz-content-sha256",
        HeaderValue::from_str(&payload_hash).map_err(|e| e.to_string())?,
    );
    req_headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&auth_header).map_err(|e| e.to_string())?,
    );
    if let Some(ct) = content_type {
        req_headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_str(ct).map_err(|e| e.to_string())?,
        );
    }

    Ok((url, req_headers))
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Result<Vec<u8>, String> {
    let mut mac = HmacSha256::new_from_slice(key).map_err(|e| e.to_string())?;
    mac.update(data);
    Ok(mac.finalize().into_bytes().to_vec())
}

fn encode_s3_path(path: &str) -> String {
    path.split('/')
        .map(encode_uri_component)
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' || ch == '~' {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub async fn test_connection(settings: &AppSettings) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先填写 Cloudflare Workers API URL".to_string());
        }
        let mut req = client.get(format!("{}/v1/health", base));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| format!("连接失败: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("Workers API 返回 HTTP {}", resp.status()));
        }
        return Ok("Cloudflare Workers 同步接口连接成功".to_string());
    }

    validate_r2(&settings.r2)?;
    let (url, headers) = sign_s3_v4_headers(
        "HEAD",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        "",
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    let resp = client
        .head(&url)
        .headers(headers)
        .send()
        .await
        .map_err(|e| format!("R2 连接失败: {}", e))?;

    if resp.status().is_success() || resp.status().as_u16() == 404 {
        Ok(format!("R2 存储桶「{}」连接成功", settings.r2.bucket))
    } else {
        Err(format!("R2 校验失败: HTTP {}", resp.status()))
    }
}

pub async fn upload_single_font(
    db: &Database,
    settings: &AppSettings,
    font: &FontRecord,
) -> Result<String, String> {
    let path = Path::new(&font.file_path);
    if !path.is_file() {
        return Err("本地字体文件不存在，无法上传".to_string());
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|e| format!("读取字体失败: {}", e))?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先配置 Workers API URL".to_string());
        }
        let url = format!("{}/v1/fonts/{}", base, font.file_sha256);
        let mut req = client
            .put(&url)
            .header(CONTENT_TYPE, "application/octet-stream")
            .header("x-font-ext", &font.file_ext)
            .body(bytes);
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Workers 上传失败: HTTP {}", resp.status()));
        }
        let key = build_r2_font_key("shibafont/", &font.file_sha256, &font.file_ext);
        db.mark_font_cloud_synced(&font.id, &key, None)?;
        return Ok(key);
    }

    validate_r2(&settings.r2)?;
    let key = build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext);

    // Check if object already exists in R2 (SHA-256 deduplication)
    let (head_url, head_headers) = sign_s3_v4_headers(
        "HEAD",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        &key,
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    if let Ok(head_resp) = client.head(&head_url).headers(head_headers).send().await {
        if head_resp.status().is_success() {
            db.mark_font_cloud_synced(&font.id, &key, None)?;
            return Ok(key);
        }
    }

    let (put_url, put_headers) = sign_s3_v4_headers(
        "PUT",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        &key,
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        &bytes,
        Some("application/octet-stream"),
        Utc::now(),
    )?;
    let resp = client
        .put(&put_url)
        .headers(put_headers)
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("上传 R2 失败: {}", e))?;

    if !resp.status().is_success() {
        let code = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("R2 PUT 失败 (HTTP {}): {}", code, body));
    }

    db.mark_font_cloud_synced(&font.id, &key, None)?;
    Ok(key)
}

pub async fn download_font_from_cloud(
    db: &Database,
    settings: &AppSettings,
    font: &FontRecord,
) -> Result<String, String> {
    let cache_dir = db.data_dir.join("cloud-cache");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;
    let safe_name = format!(
        "{}.{}",
        &font.file_sha256[..font.file_sha256.len().min(16)],
        if font.file_ext.is_empty() { "ttf" } else { &font.file_ext }
    );
    let dest = cache_dir.join(safe_name);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let bytes = if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先配置 Workers API URL".to_string());
        }
        let mut req = client.get(format!("{}/v1/fonts/{}", base, font.file_sha256));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("下载失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    } else {
        validate_r2(&settings.r2)?;
        let key = font
            .cloud_key
            .clone()
            .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext));
        let (url, headers) = sign_s3_v4_headers(
            "GET",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            &key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            b"",
            None,
            Utc::now(),
        )?;
        let resp = client
            .get(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("R2 下载失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    };

    tokio::fs::write(&dest, &bytes)
        .await
        .map_err(|e| e.to_string())?;
    let dest_str = dest.to_string_lossy().to_string();
    let key = font
        .cloud_key
        .clone()
        .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext));
    db.mark_font_cloud_synced(&font.id, &key, Some(&dest_str))?;
    Ok(dest_str)
}

pub async fn sync_all(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
) -> Result<SyncSummary, String> {
    if settings.sync_mode == "cloud_api" {
        return sync_via_cloud_api(db, settings, include_system).await;
    }
    sync_via_r2_direct(db, settings, include_system).await
}

async fn sync_via_r2_direct(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
) -> Result<SyncSummary, String> {
    validate_r2(&settings.r2)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let manifest_key = build_manifest_key(&settings.r2.prefix);
    let mut remote_manifest = fetch_r2_manifest(&client, &settings.r2, &manifest_key).await;

    let local_fonts = db.get_all_fonts()?;
    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();

    for f in &local_fonts {
        if f.source_type == "cloud" {
            continue;
        }
        if f.source_type == "system" && !include_system && !f.is_favorite {
            continue;
        }
        if f.cloud_synced {
            skipped += 1;
            continue;
        }
        match upload_single_font(db, settings, f).await {
            Ok(_) => uploaded += 1,
            Err(e) => {
                if errors.len() < 8 {
                    errors.push(format!("{}: {}", f.display_name, e));
                }
            }
        }
    }

    // Merge local & remote metadata into updated manifest
    let refreshed_local = db.get_all_fonts()?;
    let mut by_sha: HashMap<String, CloudManifestFont> = HashMap::new();
    for rf in remote_manifest.fonts.drain(..) {
        by_sha.insert(rf.sha256.clone(), rf);
    }

    for lf in &refreshed_local {
        if lf.cloud_synced {
            let key = lf
                .cloud_key
                .clone()
                .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &lf.file_sha256, &lf.file_ext));
            by_sha
                .entry(lf.file_sha256.clone())
                .and_modify(|e| {
                    e.is_favorite |= lf.is_favorite;
                    for t in &lf.tags {
                        if !e.tags.contains(t) {
                            e.tags.push(t.clone());
                        }
                    }
                    e.updated_at = e.updated_at.max(lf.updated_at);
                })
                .or_insert_with(|| CloudManifestFont {
                    sha256: lf.file_sha256.clone(),
                    cloud_key: key,
                    file_name: lf.file_name.clone(),
                    file_ext: lf.file_ext.clone(),
                    file_size: lf.file_size,
                    display_name: lf.display_name.clone(),
                    family_zh: lf.family_zh.clone(),
                    family_en: lf.family_en.clone(),
                    subfamily: lf.subfamily.clone(),
                    postscript_name: lf.postscript_name.clone(),
                    full_name: lf.full_name.clone(),
                    weight_class: lf.weight_class,
                    is_italic: lf.is_italic,
                    is_favorite: lf.is_favorite,
                    tags: lf.tags.clone(),
                    updated_at: lf.updated_at,
                });
        }
    }

    // Pull cloud-only fonts into local DB as cloud placeholders
    let local_shas: std::collections::HashSet<String> =
        refreshed_local.iter().map(|f| f.file_sha256.clone()).collect();
    let mut cloud_placeholders = Vec::new();
    for cf in by_sha.values() {
        if !local_shas.contains(&cf.sha256) {
            let (py_full, py_init) = build_pinyin_fields(&[
                cf.display_name.as_str(),
                cf.family_en.as_str(),
                cf.postscript_name.as_str(),
            ]);
            cloud_placeholders.push(FontRecord {
                id: format!("cloud_{}", &cf.sha256[..cf.sha256.len().min(18)]),
                file_path: format!("cloud://{}", cf.cloud_key),
                file_name: cf.file_name.clone(),
                file_ext: cf.file_ext.clone(),
                file_size: cf.file_size,
                file_sha256: cf.sha256.clone(),
                source_type: "cloud".to_string(),
                folder_id: None,
                display_name: cf.display_name.clone(),
                family_zh: cf.family_zh.clone(),
                family_en: cf.family_en.clone(),
                subfamily: cf.subfamily.clone(),
                postscript_name: cf.postscript_name.clone(),
                full_name: cf.full_name.clone(),
                weight_class: cf.weight_class,
                is_italic: cf.is_italic,
                version: None,
                copyright: None,
                pinyin_full: py_full,
                pinyin_initials: py_init,
                is_installed: false,
                is_activated: false,
                is_favorite: cf.is_favorite,
                tags: cf.tags.clone(),
                collection_ids: Vec::new(),
                cloud_synced: true,
                cloud_key: Some(cf.cloud_key.clone()),
                updated_at: cf.updated_at,
            });
        }
    }
    let downloaded_meta = cloud_placeholders.len();
    if !cloud_placeholders.is_empty() {
        db.upsert_fonts_batch(&cloud_placeholders)?;
    }

    // Push merged manifest back to R2
    let merged_manifest = CloudManifest {
        version: 1,
        updated_at: Utc::now().timestamp(),
        fonts: by_sha.into_values().collect(),
    };
    let manifest_bytes = serde_json::to_vec_pretty(&merged_manifest).map_err(|e| e.to_string())?;
    let (put_url, put_headers) = sign_s3_v4_headers(
        "PUT",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        &manifest_key,
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        &manifest_bytes,
        Some("application/json"),
        Utc::now(),
    )?;
    let put_resp = client
        .put(&put_url)
        .headers(put_headers)
        .body(manifest_bytes)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !put_resp.status().is_success() {
        errors.push(format!("更新 manifest.json 失败: HTTP {}", put_resp.status()));
    }

    Ok(SyncSummary {
        ok: errors.is_empty(),
        mode: "r2_s3".to_string(),
        uploaded,
        downloaded_meta,
        skipped,
        errors: errors.clone(),
        message: format!(
            "R2 同步完成：上传 {} 个，拉取云端索引 {} 个，跳过已同步 {} 个",
            uploaded, downloaded_meta, skipped
        ),
    })
}

async fn fetch_r2_manifest(
    client: &reqwest::Client,
    cfg: &R2Config,
    manifest_key: &str,
) -> CloudManifest {
    if let Ok((url, headers)) = sign_s3_v4_headers(
        "GET",
        &cfg.endpoint,
        &cfg.bucket,
        manifest_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    ) {
        if let Ok(resp) = client.get(&url).headers(headers).send().await {
            if resp.status().is_success() {
                if let Ok(parsed) = resp.json::<CloudManifest>().await {
                    return parsed;
                }
            }
        }
    }
    CloudManifest {
        version: 1,
        updated_at: 0,
        fonts: Vec::new(),
    }
}

async fn sync_via_cloud_api(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
) -> Result<SyncSummary, String> {
    let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("请先填写 Cloudflare Workers API URL".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let local_fonts = db.get_all_fonts()?;
    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();

    for f in &local_fonts {
        if f.source_type == "cloud" {
            continue;
        }
        if f.source_type == "system" && !include_system && !f.is_favorite {
            continue;
        }
        if f.cloud_synced {
            skipped += 1;
            continue;
        }
        match upload_single_font(db, settings, f).await {
            Ok(_) => uploaded += 1,
            Err(e) => {
                if errors.len() < 8 {
                    errors.push(format!("{}: {}", f.display_name, e));
                }
            }
        }
    }

    // Push metadata batch
    let refreshed = db.get_all_fonts()?;
    let push_items: Vec<CloudManifestFont> = refreshed
        .iter()
        .filter(|f| f.cloud_synced)
        .map(|f| CloudManifestFont {
            sha256: f.file_sha256.clone(),
            cloud_key: f
                .cloud_key
                .clone()
                .unwrap_or_else(|| build_r2_font_key("shibafont/", &f.file_sha256, &f.file_ext)),
            file_name: f.file_name.clone(),
            file_ext: f.file_ext.clone(),
            file_size: f.file_size,
            display_name: f.display_name.clone(),
            family_zh: f.family_zh.clone(),
            family_en: f.family_en.clone(),
            subfamily: f.subfamily.clone(),
            postscript_name: f.postscript_name.clone(),
            full_name: f.full_name.clone(),
            weight_class: f.weight_class,
            is_italic: f.is_italic,
            is_favorite: f.is_favorite,
            tags: f.tags.clone(),
            updated_at: f.updated_at,
        })
        .collect();

    let mut push_req = client
        .post(format!("{}/v1/sync/push", base))
        .json(&serde_json::json!({ "fonts": push_items }));
    if !settings.cloud_api.token.trim().is_empty() {
        push_req = push_req.bearer_auth(settings.cloud_api.token.trim());
    }
    if let Err(e) = push_req.send().await {
        errors.push(format!("推送元数据失败: {}", e));
    }

    // Pull changes
    let mut pull_req = client.get(format!("{}/v1/sync/changes?since=0", base));
    if !settings.cloud_api.token.trim().is_empty() {
        pull_req = pull_req.bearer_auth(settings.cloud_api.token.trim());
    }
    let mut downloaded_meta = 0usize;
    if let Ok(resp) = pull_req.send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = body.get("fonts").and_then(|v| v.as_array()) {
                    let local_shas: std::collections::HashSet<String> =
                        refreshed.iter().map(|f| f.file_sha256.clone()).collect();
                    let mut placeholders = Vec::new();
                    for item in arr {
                        if let Ok(cf) = serde_json::from_value::<CloudManifestFont>(item.clone()) {
                            if !local_shas.contains(&cf.sha256) {
                                let (py_full, py_init) = build_pinyin_fields(&[
                                    cf.display_name.as_str(),
                                    cf.family_en.as_str(),
                                    cf.postscript_name.as_str(),
                                ]);
                                placeholders.push(FontRecord {
                                    id: format!("cloud_{}", &cf.sha256[..cf.sha256.len().min(18)]),
                                    file_path: format!("cloud://{}", cf.cloud_key),
                                    file_name: cf.file_name,
                                    file_ext: cf.file_ext,
                                    file_size: cf.file_size,
                                    file_sha256: cf.sha256,
                                    source_type: "cloud".to_string(),
                                    folder_id: None,
                                    display_name: cf.display_name,
                                    family_zh: cf.family_zh,
                                    family_en: cf.family_en,
                                    subfamily: cf.subfamily,
                                    postscript_name: cf.postscript_name,
                                    full_name: cf.full_name,
                                    weight_class: cf.weight_class,
                                    is_italic: cf.is_italic,
                                    version: None,
                                    copyright: None,
                                    pinyin_full: py_full,
                                    pinyin_initials: py_init,
                                    is_installed: false,
                                    is_activated: false,
                                    is_favorite: cf.is_favorite,
                                    tags: cf.tags,
                                    collection_ids: Vec::new(),
                                    cloud_synced: true,
                                    cloud_key: Some(cf.cloud_key),
                                    updated_at: cf.updated_at,
                                });
                            }
                        }
                    }
                    downloaded_meta = placeholders.len();
                    if !placeholders.is_empty() {
                        db.upsert_fonts_batch(&placeholders)?;
                    }
                }
            }
        }
    }

    Ok(SyncSummary {
        ok: errors.is_empty(),
        mode: "cloud_api".to_string(),
        uploaded,
        downloaded_meta,
        skipped,
        errors,
        message: format!(
            "Workers API 同步完成：上传 {} 个，拉取云端索引 {} 个，跳过 {} 个",
            uploaded, downloaded_meta, skipped
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn builds_deduplicated_r2_font_key() {
        let key = build_r2_font_key("shibafont", "abcdef123456", ".OTF");
        assert_eq!(key, "shibafont/fonts/ab/abcdef123456.otf");
    }

    #[test]
    fn signs_r2_sigv4_headers_deterministically() {
        let dt = Utc.with_ymd_and_hms(2026, 12, 2, 10, 0, 0).unwrap();
        let (url, headers) = sign_s3_v4_headers(
            "PUT",
            "https://demo123.r2.cloudflarestorage.com",
            "fonts-bucket",
            "shibafont/fonts/ab/abcdef.ttf",
            "",
            "AKIAEXAMPLE",
            "SECRETEXAMPLE",
            b"hello",
            Some("application/octet-stream"),
            dt,
        )
        .expect("sigv4");

        assert_eq!(
            url,
            "https://demo123.r2.cloudflarestorage.com/fonts-bucket/shibafont/fonts/ab/abcdef.ttf"
        );
        let auth = headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert!(auth.starts_with("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261202/auto/s3/aws4_request"));
        assert!(auth.contains("SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date"));
        assert_eq!(
            headers.get("x-amz-date").unwrap().to_str().unwrap(),
            "20261202T100000Z"
        );
    }
}

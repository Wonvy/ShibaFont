CREATE TABLE IF NOT EXISTS fonts (
  sha256 TEXT PRIMARY KEY,
  cloud_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_ext TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  display_name TEXT NOT NULL,
  family_zh TEXT,
  family_en TEXT NOT NULL,
  subfamily TEXT NOT NULL,
  postscript_name TEXT NOT NULL,
  full_name TEXT NOT NULL,
  weight_class INTEGER NOT NULL DEFAULT 400,
  is_italic INTEGER NOT NULL DEFAULT 0,
  is_variable INTEGER NOT NULL DEFAULT 0,
  variable_axes_json TEXT NOT NULL DEFAULT '[]',
  name_aliases_json TEXT NOT NULL DEFAULT '[]',
  internal_info_json TEXT,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  tags_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_fonts (
  collection_id TEXT NOT NULL,
  font_sha256 TEXT NOT NULL,
  PRIMARY KEY (collection_id, font_sha256)
);

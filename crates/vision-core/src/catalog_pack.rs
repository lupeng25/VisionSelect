//! 官方资料的独立发布格式。离线包只读解析，不执行包内 SQL。
use crate::{Result, catalog, model::*};
use rusqlite::{Connection, OpenFlags, params};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::OnceLock,
};

pub const INITIAL_VERSION: i64 = 2026122401;
pub const LIMIT: usize = 40 * 1024 * 1024;
const SOURCES: [&str; 9] = [
    "mvotem_light_sources_20260928.csv",
    "coolens_lens_series_sources_20260928.csv",
    "daheng_camera_sources_20260928.csv",
    "daheng_legacy_db_verified_20260928.csv",
    "hikrobot_camera_sources_20260928.csv",
    "hikrobot_lens_sources_20260928.csv",
    "hikrobot_3d_sources_20260928.csv",
    "sincevision_source_verification_20260928.csv",
    "profile_specs.csv",
];
static ORIGINAL: OnceLock<PathBuf> = OnceLock::new();
pub fn set_legacy_package(path: &Path) {
    let _ = ORIGINAL.set(path.to_path_buf());
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
// 仅供旧方案快照兼容和资料包生成。新版设备已在发布时完成修正。
pub(crate) fn legacy_source(name: &str) -> std::io::Cursor<Vec<u8>> {
    let bytes = if let Some(path) = ORIGINAL.get() {
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .and_then(|db| {
                db.query_row("SELECT data FROM legacy WHERE name=?1", [name], |r| {
                    r.get(0)
                })
            })
            .unwrap_or_default()
    } else {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join(if name == "profile_specs.csv" {
            "data"
        } else {
            "../../resources/data"
        });
        std::fs::read(dir.join(name)).unwrap_or_else(|e| panic!("读取原厂资料 {name} 失败 {e}"))
    };
    std::io::Cursor::new(bytes)
}
pub(crate) struct Package {
    pub version: i64,
    pub digest: String,
    /// 预览只保留标识、分类与完整 JSON，避免缓存第二份解析后的规格。
    pub docs: Vec<(Hardware, String)>,
    pub counts: [usize; 4],
}
fn digest(version: i64, docs: impl Iterator<Item = impl AsRef<str>>) -> String {
    let mut h = Sha256::new();
    h.update(version.to_be_bytes());
    for doc in docs {
        let bytes = doc.as_ref().as_bytes();
        h.update((bytes.len() as u64).to_be_bytes());
        h.update(bytes);
    }
    format!("{:x}", h.finalize())
}
pub fn publish(path: &Path, version: i64, items: Vec<Hardware>) -> Result<()> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir).map_err(err)?;
    let temp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    {
        let mut files = BTreeMap::new();
        for mut item in items {
            item.specs.insert("catalogRevision".into(), version.into());
            let doc = serde_json::to_string(&item).map_err(err)?;
            if files.insert(item.id, doc).is_some() {
                return Err("资料包包含重复型号".into());
            }
        }
        let mut db = Connection::open(temp.path()).map_err(err)?;
        let tx = db.transaction().map_err(err)?;
        tx.execute_batch(
            "CREATE TABLE manifest(format TEXT,version INTEGER,digest TEXT);
        CREATE TABLE devices(id TEXT PRIMARY KEY,document TEXT NOT NULL) WITHOUT ROWID;
        CREATE TABLE legacy(name TEXT PRIMARY KEY,data BLOB NOT NULL);",
        )
        .map_err(err)?;
        tx.execute(
            "INSERT INTO manifest VALUES('VisionSelect.catalog.1',?1,?2)",
            params![version, digest(version, files.values())],
        )
        .map_err(err)?;
        for (id, doc) in files {
            tx.prepare_cached("INSERT INTO devices VALUES(?1,?2)")
                .map_err(err)?
                .execute(params![id, doc])
                .map_err(err)?;
        }
        for name in SOURCES {
            tx.execute(
                "INSERT INTO legacy VALUES(?1,?2)",
                params![name, legacy_source(name).into_inner()],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
    }
    Package::read(temp.path())?;
    temp.persist(path).map_err(err)?;
    Ok(())
}
impl Package {
    pub fn read(path: &Path) -> Result<Self> {
        if std::fs::metadata(path).map_err(err)?.len() > LIMIT as u64 {
            return Err("资料包超过 40 MB".into());
        }
        let db =
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        db.execute_batch("PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;BEGIN;")
            .map_err(err)?;
        let check: String = db
            .query_row("PRAGMA quick_check", [], |r| r.get(0))
            .map_err(err)?;
        let valid:bool=db.query_row("SELECT count(*)=2 FROM sqlite_schema WHERE name IN ('devices','manifest') AND type='table' AND upper(sql) NOT LIKE '%VIRTUAL%'",[],|r|r.get(0)).map_err(err)?;
        if check != "ok" || !valid {
            return Err("官方资料包损坏或格式错误".into());
        }
        let (version, expected): (i64, String) = db
            .query_row(
                "SELECT version,digest FROM manifest WHERE format='VisionSelect.catalog.1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| "不支持的资料包版本")?;
        if !(1..=9_999_999_999_999).contains(&version) {
            return Err("资料版本号无效".into());
        }
        let mut docs = Vec::new();
        let mut counts = [0; 4];
        let mut query = db
            .prepare("SELECT id,document FROM devices ORDER BY id COLLATE BINARY")
            .map_err(err)?;
        let mut rows = query.query([]).map_err(err)?;
        let mut size = 0;
        let mut previous = String::new();
        while let Some(row) = rows.next().map_err(err)? {
            let id: String = row.get(0).map_err(err)?;
            let doc: String = row.get(1).map_err(err)?;
            size += doc.len();
            if size > LIMIT || docs.len() >= 100000 {
                return Err("资料包记录过多".into());
            }
            let mut h: Hardware = serde_json::from_str(&doc).map_err(err)?;
            let canonical = catalog::from_specs(h.kind, std::mem::take(&mut h.specs), "内置资料")?;
            if h.origin != canonical.origin
                || h.manufacturer != canonical.manufacturer
                || h.model != canonical.model
                || h.id != canonical.id
                || h.id != id
                || id <= previous
                || canonical
                    .specs
                    .get("catalogRevision")
                    .and_then(serde_json::Value::as_i64)
                    != Some(version)
            {
                return Err(format!("设备标识、来源或资料版本错误 {id}"));
            }
            previous = id;
            counts[h.kind.index()] += 1;
            docs.push((h, doc));
        }
        let hash = digest(version, docs.iter().map(|d| &d.1));
        if hash != expected || counts.contains(&0) {
            return Err("资料包内容校验失败或缺少硬件分类".into());
        }
        Ok(Self {
            version,
            digest: hash,
            docs,
            counts,
        })
    }
}

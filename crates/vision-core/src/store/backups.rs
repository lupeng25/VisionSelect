use super::*;
use rusqlite::{OpenFlags, TransactionBehavior};

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

impl Store {
    pub(super) fn snapshot(&self, prefix: &str) -> Result<PathBuf> {
        let path = self.directory.join(format!(
            "{prefix}-{}.sqlite",
            Utc::now().format("%Y%m%d-%H%M%S-%f")
        ));
        self.connection
            .execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])
            .map_err(|e| format!("备份失败，未写入：{e}"))?;
        Ok(path)
    }
    fn files(&self) -> Result<Vec<(String, String, u64)>> {
        let mut files = vec![];
        for entry in std::fs::read_dir(&self.directory).map_err(err)? {
            let entry = entry.map_err(err)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !entry.file_type().map_err(err)?.is_file() {
                continue;
            }
            let Some((prefix, suffix)) = name.split_once('-') else {
                continue;
            };
            if !matches!(prefix, "导入前备份" | "恢复前备份") {
                continue;
            }
            if let Some(stamp) = suffix.strip_suffix(".sqlite")
                && chrono::NaiveDateTime::parse_from_str(stamp, "%Y%m%d-%H%M%S-%f").is_ok()
            {
                files.push((
                    stamp.to_owned(),
                    name.clone(),
                    entry.metadata().map_err(err)?.len(),
                ));
            }
        }
        files.sort_unstable_by(|a, b| b.cmp(a));
        Ok(files)
    }
    pub(super) fn backups(&self) -> Result<Value> {
        Ok(Value::Array(
            self.files()?
                .into_iter()
                .map(|(_, name, size)| json!({"name":name,"size":size}))
                .collect(),
        ))
    }
    pub(super) fn prune(&self, payload: &Value) -> Result<Value> {
        let keep = payload["keep"]
            .as_u64()
            .filter(|v| (1..=1000).contains(v))
            .ok_or("至少保留一份备份")? as usize;
        let files = self.files()?;
        let names: Vec<_> = files.iter().skip(keep).map(|(_, n, _)| n).collect();
        if payload["names"] != json!(names) {
            return Err("备份列表有变化，请重新检查".into());
        }
        for name in names {
            std::fs::remove_file(self.directory.join(name)).map_err(err)?;
        }
        self.backups()
    }
    pub(super) fn restore(&mut self, payload: &Value) -> Result<Value> {
        let name = payload["name"].as_str().ok_or("请选择备份")?;
        if !self.files()?.iter().any(|(_, n, _)| n == name) {
            return Err("未找到本机备份".into());
        }
        let db = Connection::open_with_flags(
            self.directory.join(name),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(err)?;
        db.execute_batch("PRAGMA trusted_schema=OFF; BEGIN")
            .map_err(err)?;
        let check: String = db
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .map_err(err)?;
        let schema: i64 = db
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(err)?;
        if check != "ok" || schema != 1 {
            return Err("备份完整性检查失败或版本不匹配".into());
        }
        let version = self.data_version()?;
        let backup = self.snapshot("恢复前备份")?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        if tx
            .query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .map_err(err)?
            != version
        {
            return Err("数据库已变化，请重试".into());
        }
        tx.execute_batch("DELETE FROM hardware; DELETE FROM projects; DELETE FROM metadata;")
            .map_err(err)?;
        let mut hardware = db
            .prepare("SELECT id,kind,document FROM hardware")
            .map_err(err)?;
        let mut rows = hardware.query([]).map_err(err)?;
        let mut count = 0;
        while let Some(row) = rows.next().map_err(err)? {
            let h: Hardware =
                serde_json::from_str(&row.get::<_, String>(2).map_err(err)?).map_err(err)?;
            h.validate()?;
            if h.id != row.get::<_, String>(0).map_err(err)?
                || h.kind.key() != row.get::<_, String>(1).map_err(err)?
            {
                return Err("备份设备标识不一致".into());
            }
            upsert(&tx, &h)?;
            count += 1;
        }
        if count == 0 {
            return Err("备份中没有硬件".into());
        }
        let mut projects = db
            .prepare("SELECT id,document FROM projects")
            .map_err(err)?;
        let mut rows = projects.query([]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let doc: String = row.get(1).map_err(err)?;
            let p: Project = serde_json::from_str(&doc).map_err(err)?;
            p.validate()?;
            if p.id != row.get::<_, String>(0).map_err(err)? {
                return Err("备份方案标识不一致".into());
            }
            tx.execute(
                "INSERT INTO projects VALUES(?1,?2,?3,?4)",
                params![p.id, p.name, doc, Utc::now().to_rfc3339()],
            )
            .map_err(err)?;
        }
        let mut metadata = db.prepare("SELECT key,value FROM metadata").map_err(err)?;
        let mut rows = metadata.query([]).map_err(err)?;
        let mut seeded = false;
        while let Some(row) = rows.next().map_err(err)? {
            let key: String = row.get(0).map_err(err)?;
            seeded |= key == "seeded";
            tx.execute(
                "INSERT INTO metadata VALUES(?1,?2)",
                params![key, row.get::<_, Option<String>>(1).map_err(err)?],
            )
            .map_err(err)?;
        }
        if !seeded {
            return Err("不是有效的工作台备份".into());
        }
        tx.commit().map_err(err)?;
        self.indexes.clear();
        self.pending_import = None;
        Ok(json!({"backup":backup,"restored":count}))
    }
}

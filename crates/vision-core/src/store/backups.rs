use super::*;
use rusqlite::{OpenFlags, TransactionBehavior};

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

impl Store {
    pub(super) fn snapshot(&self, prefix: &str) -> Result<PathBuf> {
        let root = if self.split {
            self.directory.join("backups")
        } else {
            self.directory.clone()
        };
        std::fs::create_dir_all(&root).map_err(err)?;
        let path = root.join(format!(
            "{prefix}-{}.sqlite",
            Utc::now().format("%Y%m%d-%H%M%S-%f")
        ));
        self.write_snapshot(&path, 16 * 1024 * 1024)
            .map_err(|e| format!("备份失败，未写入：{e}"))?;
        Ok(path)
    }
    fn write_snapshot(&self, path: &Path, memory_limit: u64) -> Result<()> {
        if self.split {
            let file = tempfile::NamedTempFile::new_in(&self.directory).map_err(err)?;
            self.connection
                .execute(
                    "ATTACH ?1 AS snapshot",
                    [file.path().to_string_lossy().as_ref()],
                )
                .map_err(err)?;
            let result = (|| -> Result<()> {
                let tx = self.connection.unchecked_transaction().map_err(err)?;
                tx.execute_batch(
                    "CREATE TABLE snapshot.hardware AS SELECT * FROM main.hardware;
                    CREATE TABLE snapshot.projects AS SELECT * FROM plans.projects;
                    CREATE TABLE snapshot.hardware_batches AS SELECT * FROM main.hardware_batches;
                    CREATE TABLE snapshot.hardware_changes AS SELECT * FROM main.hardware_changes;
                    CREATE TABLE snapshot.metadata AS SELECT * FROM main.metadata;
                    PRAGMA snapshot.user_version=2;",
                )
                .map_err(err)?;
                tx.commit().map_err(err)
            })();
            self.connection
                .execute_batch("DETACH snapshot")
                .map_err(err)?;
            result?;
            file.as_file().sync_all().map_err(err)?;
            file.persist_noclobber(path).map_err(err)?;
            return Ok(());
        }
        use std::io::Write;
        // 小库先在内存整理 WAL 一致快照，再顺序写盘。避免逐页写新文件的开销。
        // 大库及移动端仍走 SQLite 磁盘路径，限制额外内存。
        let (bytes, page_size): (u64, u32) = self
            .connection
            .query_row(
                "SELECT page_count * page_size, page_size FROM pragma_page_count, pragma_page_size",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(err)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.directory).map_err(err)?;
        if !cfg!(target_os = "android") && bytes <= memory_limit {
            let mut copy = Connection::open_in_memory().map_err(err)?;
            copy.pragma_update(None, "page_size", page_size)
                .map_err(err)?;
            let step = rusqlite::backup::Backup::new(&self.connection, &mut copy)
                .and_then(|backup| backup.step(-1))
                .map_err(err)?;
            if !matches!(step, rusqlite::backup::StepResult::Done) {
                return Err("数据库正忙，请重新尝试备份".into());
            }
            copy.execute_batch("VACUUM").map_err(err)?;
            file.write_all(&copy.serialize(rusqlite::MAIN_DB).map_err(err)?)
                .map_err(err)?;
        } else {
            self.connection
                .execute("VACUUM INTO ?1", [file.path().to_string_lossy().as_ref()])
                .map_err(err)?;
        }
        file.as_file().sync_all().map_err(err)?;
        file.persist_noclobber(path).map_err(err)?;
        Ok(())
    }
    fn files(&self) -> Result<Vec<(String, String, u64)>> {
        let mut files = vec![];
        let mut roots = vec![self.directory.clone()];
        if self.split && self.directory.join("backups").is_dir() {
            roots.push(self.directory.join("backups"));
        }
        for root in roots {
            for entry in std::fs::read_dir(&root).map_err(err)? {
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
                        if root == self.directory {
                            name.clone()
                        } else {
                            format!("backups/{name}")
                        },
                        entry.metadata().map_err(err)?.len(),
                    ));
                }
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
        if check != "ok" || !(schema == 1 || (self.split && schema == 2)) {
            return Err("备份完整性检查失败或版本不匹配".into());
        }
        let version = self.data_version()?;
        let plans_version = if self.split {
            Some(
                self.connection
                    .query_row("PRAGMA plans.data_version", [], |r| r.get::<_, i64>(0))
                    .map_err(err)?,
            )
        } else {
            None
        };
        let backup = self.snapshot("恢复前备份")?;
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        if hardware_version(&tx, self.split)? != version
            || (self.split
                && Some(
                    tx.query_row("PRAGMA plans.data_version", [], |r| r.get::<_, i64>(0))
                        .map_err(err)?,
                ) != plans_version)
        {
            return Err("数据库已变化，请重试".into());
        }
        tx.execute_batch("DELETE FROM hardware_batches;DELETE FROM hardware_changes;DELETE FROM main.hardware; DELETE FROM projects; DELETE FROM metadata;")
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
            if !self.split || h.origin != "内置资料" {
                upsert(&tx, &h)?;
            }
            count += 1;
        }
        if count == 0 && schema == 1 {
            return Err("备份中没有硬件".into());
        }
        let mut projects = db
            .prepare("SELECT id,document,updated_at FROM projects")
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
                params![p.id, p.name, doc, row.get::<_, String>(2).map_err(err)?],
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
        // 旧版备份没有批次表，恢复时不可沿用当前库的撤销记录。
        if db.table_exists(None, "hardware_batches").map_err(err)? {
            for (sql, insert, n) in [
                (
                    "SELECT id,created,label,count,undone FROM hardware_batches",
                    "INSERT INTO hardware_batches VALUES(?1,?2,?3,?4,?5)",
                    5,
                ),
                (
                    "SELECT batch,id,prior,after FROM hardware_changes",
                    "INSERT INTO hardware_changes VALUES(?1,?2,?3,?4)",
                    4,
                ),
            ] {
                let mut query = db.prepare(sql).map_err(err)?;
                let mut rows = query.query([]).map_err(err)?;
                let mut write = tx.prepare(insert).map_err(err)?;
                while let Some(row) = rows.next().map_err(err)? {
                    let values = (0..n)
                        .map(|index| row.get::<_, rusqlite::types::Value>(index))
                        .collect::<rusqlite::Result<Vec<_>>>()
                        .map_err(err)?;
                    write
                        .execute(rusqlite::params_from_iter(values))
                        .map_err(err)?;
                }
            }
        }
        tx.commit().map_err(err)?;
        self.report = None;
        self.indexes.clear();
        self.pending_import = None;
        Ok(json!({"backup":backup,"restored":count}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_snapshot_paths_include_committed_wal_and_never_replace_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open_legacy(dir.path()).unwrap();
        let project = Project::default();
        store.save(&project).unwrap();
        for limit in [0, 16 * 1024 * 1024] {
            let path = dir.path().join(format!("test-{limit}.sqlite"));
            store.write_snapshot(&path, limit).unwrap();
            let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
            assert_eq!(
                db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                    .unwrap(),
                "ok"
            );
            assert_eq!(
                db.query_row("SELECT id FROM projects", [], |r| r.get::<_, String>(0))
                    .unwrap(),
                project.id
            );
            drop(db);
            assert!(store.write_snapshot(&path, limit).is_err());
        }
    }
}

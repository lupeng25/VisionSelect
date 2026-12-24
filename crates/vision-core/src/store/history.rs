use super::*;
pub(super) fn start(tx: &Connection, label: &str, count: usize) -> Result<i64> {
    tx.execute(
        "INSERT INTO hardware_batches(created,label,count) VALUES(?1,?2,?3)",
        params![Utc::now().to_rfc3339(), label, count],
    )
    .map_err(db_error)?;
    Ok(tx.last_insert_rowid())
}
// 新增设备只记录编号和提交后指纹，更新和删除额外保留可恢复的原文。
pub(super) const RECORD: &str =
    "INSERT INTO hardware_changes(batch,id,prior,after) VALUES(?1,?2,?3,?4)";
pub(super) fn fingerprint(document: &str) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(document.as_bytes()).into()
}
impl Store {
    pub(super) fn history(&self, p: &Value) -> Result<Value> {
        let offset = p["offset"].as_u64().unwrap_or(0);
        let mut query=self.connection.prepare("SELECT id,created,label,count,undone FROM hardware_batches ORDER BY id DESC LIMIT 50 OFFSET ?1").map_err(db_error)?;
        let list = query
            .query_map([offset], |r| {
                Ok(json!({
                "id":r.get::<_,i64>(0)?,
                "created":r.get::<_,String>(1)?,
                "label":r.get::<_,String>(2)?,
                "count":r.get::<_,usize>(3)?,
                "undone":r.get::<_,bool>(4)?
                }))
            })
            .map_err(db_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_error)?;
        Ok(Value::Array(list))
    }
    pub(super) fn export_hardware(&self) -> Result<Value> {
        let mut query=self.connection.prepare("SELECT document FROM hardware WHERE json_extract(document,'$.origin')!='内置资料' ORDER BY id").map_err(db_error)?;
        let mut out = String::from(r#"{"format":"VisionSelect.hardware.1","items":["#);
        let mut rows = query.query([]).map_err(db_error)?;
        let mut count = 0;
        while let Some(row) = rows.next().map_err(db_error)? {
            if count > 0 {
                out.push(',')
            }
            out += &row.get::<_, String>(0).map_err(db_error)?;
            count += 1;
            if out.len() + 2 > 32 * 1024 * 1024 || count > 100000 {
                return Err("用户库超出单文件导入限制，请使用完整备份".into());
            }
        }
        if count == 0 {
            return Err("暂无用户硬件可导出".into());
        }
        Ok(Value::String(out + "]}"))
    }
    pub(super) fn remove_hardware(&mut self, p: &Value) -> Result<Value> {
        let id = p["id"].as_str().ok_or("缺少设备编号")?;
        let builtin = if self.split {
            self.connection
                .query_row(
                    "SELECT document FROM official.devices WHERE id=?1",
                    [id],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(db_error)?
                .map(|doc| serde_json::from_str(&doc).map_err(db_error))
                .transpose()?
        } else {
            catalog::built_in()?.into_iter().find(|h| h.id == id)
        };
        if p["confirm"] != true {
            return Ok(json!({"builtin":builtin.is_some()}));
        }
        let backup = self.snapshot("导入前备份")?;
        let tx = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current: String = tx
            .query_row("SELECT document FROM hardware WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .map_err(db_error)?;
        let item: Hardware = serde_json::from_str(&current).map_err(db_error)?;
        if item.origin == "内置资料"
            || !super::imports::matches_expected(&p["expected"], Some(&item))
        {
            return Err("设备已变更或为内置资料，请刷新".into());
        }
        let label = if builtin.is_some() {
            "恢复内置"
        } else {
            "删除"
        };
        let batch = start(&tx, &format!("{label} · {}", item.model), 1)?;
        if let Some(h) = builtin {
            let doc = serde_json::to_string(&h).map_err(db_error)?;
            tx.execute(
                RECORD,
                params![batch, id, current, fingerprint(&doc).as_slice()],
            )
            .map_err(db_error)?;
            if self.split {
                tx.execute("DELETE FROM main.hardware WHERE id=?1", [id])
                    .map_err(db_error)?;
            } else {
                upsert(&tx, &h)?;
            }
        } else {
            tx.execute(RECORD, params![batch, id, current, None::<&[u8]>])
                .map_err(db_error)?;
            tx.execute("DELETE FROM main.hardware WHERE id=?1", [id])
                .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        self.indexes.remove(&item.kind);
        self.pending_import = None;
        self.report = None;
        Ok(json!({"backup":backup,"batch":batch}))
    }
    pub(super) fn undo(&mut self, p: &Value) -> Result<Value> {
        let batch = p["batch"].as_i64().ok_or("缺少批次")?;
        let backup = self.snapshot("导入前备份")?;
        let tx = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let count: usize = tx
            .query_row(
                "SELECT count FROM hardware_batches WHERE id=?1 AND undone=0",
                [batch],
                |r| r.get(0),
            )
            .map_err(|_| "批次不存在或已撤销")?;
        // 先比对完整批次，后续修改连同删除都能阻止误撤销。
        {
            let mut check=tx.prepare("SELECT c.id,c.after,h.document FROM hardware_changes c LEFT JOIN hardware h ON c.id=h.id WHERE c.batch=?1").map_err(db_error)?;
            let mut rows = check.query([batch]).map_err(db_error)?;
            while let Some(r) = rows.next().map_err(db_error)? {
                let expected: Option<Vec<u8>> = r.get(1).map_err(db_error)?;
                let current: Option<String> = r.get(2).map_err(db_error)?;
                if expected.as_deref()
                    != current
                        .as_deref()
                        .map(fingerprint)
                        .as_ref()
                        .map(|f| f.as_slice())
                {
                    let id: String = r.get(0).map_err(db_error)?;
                    return Err(format!(
                        "{id} 已被后续修改，无法撤销整批。请先处理后续批次。"
                    ));
                }
            }
        }
        let mut changed = HashSet::new();
        {
            let mut query = tx
                .prepare("SELECT id,prior FROM hardware_changes WHERE batch=?1")
                .map_err(db_error)?;
            let mut rows = query.query([batch]).map_err(db_error)?;
            let mut n = 0;
            while let Some(row) = rows.next().map_err(db_error)? {
                let id: String = row.get(0).map_err(db_error)?;
                let before: Option<String> = row.get(1).map_err(db_error)?;
                if let Some(doc) = before {
                    let item: Hardware = serde_json::from_str(&doc).map_err(db_error)?;
                    if item.id != id {
                        return Err("批次硬件编号不匹配".into());
                    }
                    item.validate()?;
                    changed.insert(item.kind);
                    if self.split && item.origin == "内置资料" {
                        tx.execute("DELETE FROM main.hardware WHERE id=?1", [&id])
                            .map_err(db_error)?;
                    } else {
                        write_hardware(&tx, &item, &doc)?;
                    }
                } else {
                    let kind = Kind::ALL
                        .into_iter()
                        .find(|k| id.split_once(':').is_some_and(|(key, _)| key == k.key()))
                        .ok_or("批次硬件分类错误")?;
                    changed.insert(kind);
                    tx.prepare_cached("DELETE FROM main.hardware WHERE id=?1")
                        .map_err(db_error)?
                        .execute([id])
                        .map_err(db_error)?;
                }
                n += 1;
            }
            if n != count {
                return Err("批次记录不完整".into());
            }
        }
        tx.execute("UPDATE hardware_batches SET undone=1 WHERE id=?1", [batch])
            .map_err(db_error)?;
        tx.execute("DELETE FROM hardware_changes WHERE batch=?1", [batch])
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        self.indexes.retain(|k, _| !changed.contains(k));
        self.pending_import = None;
        self.report = None;
        Ok(json!({"backup":backup,"count":count}))
    }
}

use super::*;
impl Store {
    pub(super) fn preview_table(&mut self, payload: &Value) -> Result<Value> {
        self.pending_import = None;
        let version = self.data_version()?;
        let (items, errors) = crate::table_import::parse(payload)?;
        self.merge(payload, items, errors, version)
    }
    pub(super) fn merge(
        &mut self,
        payload: &Value,
        items: Vec<(usize, Hardware)>,
        mut errors: Vec<Value>,
        version: i64,
    ) -> Result<Value> {
        let policy = payload["policy"].as_str().unwrap_or("fill");
        if !["fill", "skip", "replace"].contains(&policy) {
            return Err("未知重复处理方式".into());
        }
        let mut pending = Vec::new();
        let mut rows = Vec::new();
        let (mut added, mut updated, mut skipped, mut unchanged) = (0, 0, 0, 0);
        let mut lookup = self
            .connection
            .prepare_cached("SELECT document FROM hardware WHERE id=?1")
            .map_err(db_error)?;
        for (row, incoming) in items {
            let body: Option<String> = lookup
                .query_row([&incoming.id], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            let original = body
                .map(|s| serde_json::from_str::<Hardware>(&s).map_err(|e| e.to_string()))
                .transpose()?;
            let mut changes = Vec::new();
            let action;
            if let Some(mut existing) = original {
                crate::catalog_corrections::apply(&mut existing);
                if policy == "skip" {
                    skipped += 1;
                    action = "skipped";
                } else {
                    for (key, value) in &incoming.specs {
                        if value.is_null() || value.as_str().is_some_and(|s| s.trim().is_empty()) {
                            continue;
                        }
                        let before = existing.specs.get(key);
                        let blank = before.is_none_or(|v| {
                            v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())
                        });
                        let equivalent = before.is_some_and(|v| {
                            v == value
                                || value.as_f64().is_some_and(|n| {
                                    v.as_str().and_then(|s| s.parse::<f64>().ok()) == Some(n)
                                })
                        });
                        if !equivalent && (policy == "replace" || blank) {
                            changes.push(json!({"key":key,"before":before,"after":value}));
                            existing.specs.insert(key.clone(), value.clone());
                        }
                    }
                    if changes.is_empty() {
                        unchanged += 1;
                        action = "unchanged";
                    } else {
                        existing.model = existing.text("model");
                        existing.manufacturer = existing.text("manufacturer");
                        existing.origin = "用户导入".into();
                        existing.validate()?;
                        if let Err(message) = validate_import(&existing) {
                            errors.push(json!({"row":row,"message":message}));
                            continue;
                        }
                        pending.push(existing);
                        updated += 1;
                        action = "updated";
                    }
                }
            } else {
                for (key, value) in &incoming.specs {
                    changes.push(json!({"key":key,"before":null,"after":value}));
                }
                if let Err(message) = validate_import(&incoming) {
                    errors.push(json!({"row":row,"message":message}));
                    continue;
                }
                pending.push(incoming.clone());
                added += 1;
                action = "added";
            }
            if rows.len() < 100 {
                rows.push(json!({"row":row,"model":incoming.model,"manufacturer":incoming.manufacturer,"action":action,"changes":changes}));
            }
        }
        let total = added + updated + skipped + unchanged + errors.len();
        let can_commit = !pending.is_empty()
            && (errors.is_empty() || payload["skip_invalid"].as_bool() == Some(true));
        let token = if can_commit {
            let token = uuid::Uuid::new_v4().to_string();
            self.pending_import = Some((token.clone(), pending, version));
            Some(token)
        } else {
            None
        };
        Ok(
            json!({"token":token,"added":added,"updated":updated,"skipped":skipped,"unchanged":unchanged,"total":total,"rows":rows,"invalid":errors.len(),"errors":errors.into_iter().take(100).collect::<Vec<_>>() }),
        )
    }
    pub(super) fn preview(&mut self, payload: &Value) -> Result<Value> {
        self.pending_import = None;
        let version = self.data_version()?;
        let kind: Kind =
            serde_json::from_value(payload["kind"].clone()).map_err(|_| "请选择硬件类型")?;
        let content = payload["content"].as_str().ok_or("缺少导入内容")?;
        if content.len() > 48 * 1024 * 1024 {
            return Err("导入内容超过大小限制".into());
        }
        let items = match payload["format"].as_str() {
            Some("csv") => catalog::parse_csv(kind, content, "用户导入")?,
            Some("json") => catalog::parse_three_d(content, "用户导入")?,
            Some("legacy") => {
                use base64::Engine;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(content)
                    .map_err(|_| "数据库内容编码无效")?;
                // 安卓应用无法写入系统临时目录，暂存文件必须位于自己的数据目录。
                catalog::parse_legacy_database_in(&bytes, &self.directory)?
            }
            _ => return Err("不支持的硬件文件格式".into()),
        };
        if items.len() > 100_000 {
            return Err("单次导入超过十万条记录".into());
        }
        let mut unique = HashSet::new();

        for item in &items {
            if !unique.insert(&item.id) {
                return Err(format!(
                    "文件中厂家和型号重复：{} {}",
                    item.manufacturer, item.model
                ));
            }
        }
        let mut result = self.merge(
            payload,
            items
                .into_iter()
                .enumerate()
                .map(|(i, h)| (i + 1, h))
                .collect(),
            vec![],
            version,
        )?;
        // 老 CSV 接口保留重复计数和幂等提交。
        if payload["format"] == "csv" && payload.get("policy").is_none() {
            result["updated"] = json!(
                result["updated"].as_u64().unwrap_or(0) + result["unchanged"].as_u64().unwrap_or(0)
            );
        }
        if result["token"].is_null() && result["errors"].as_array().is_none_or(|a| a.is_empty()) {
            let token = uuid::Uuid::new_v4().to_string();
            self.pending_import = Some((token.clone(), vec![], version));
            result["token"] = json!(token);
        }
        Ok(result)
    }
    pub(super) fn commit(
        &mut self,
        payload: &Value,
        progress: impl Fn(&str, usize, usize),
    ) -> Result<Value> {
        let token = payload["token"].as_str().ok_or("缺少导入预览标识")?;
        let (expected, items, version) = self.pending_import.as_ref().ok_or("请重新预览后导入")?;
        if token != expected {
            return Err("导入预览已过期，请重新预览".into());
        }
        if items.is_empty() {
            self.pending_import = None;
            return Ok(json!({"imported":0,"backup":null}));
        }
        progress("backup", 0, items.len());
        let backup = self.snapshot("导入前备份")?;
        let tx = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let current: i64 = tx
            .query_row("PRAGMA data_version", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if *version != current {
            return Err("资料库已更新，请重新预览".into());
        }
        let mut changed = HashSet::new();
        for (i, item) in items.iter().enumerate() {
            if i % 256 == 0 {
                progress("writing", i, items.len());
            }
            upsert(&tx, item)?;
            changed.insert(item.kind);
        }
        progress("committing", items.len(), items.len());
        tx.commit().map_err(|e| e.to_string())?;
        let count = items.len();
        self.indexes.retain(|kind, _| !changed.contains(kind));
        self.pending_import = None;
        Ok(json!({"imported":count,"backup":backup}))
    }
}
fn validate_import(item: &Hardware) -> Result<()> {
    if item.kind == Kind::ThreeD {
        for key in ["exposureTimeMinUs", "exposureTimeMaxUs", "encoderRateMaxHz"] {
            if !item.text(key).trim().is_empty() && item.number(key).is_none() {
                return Err(format!("{key} 必须为有效正数"));
            }
        }
        if item
            .number("exposureTimeMinUs")
            .zip(item.number("exposureTimeMaxUs"))
            .is_some_and(|(min, max)| min > max)
        {
            return Err("最短曝光不能超过最长曝光".into());
        }
        if item.flag("supportsEncoder") == Some(false) && item.number("encoderRateMaxHz").is_some()
        {
            return Err("不支持编码器时不能设置编码器频率上限".into());
        }
    }
    Ok(())
}

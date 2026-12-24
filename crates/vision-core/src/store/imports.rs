use super::*;
impl Store {
    pub(super) fn check_hardware(&mut self, payload: &Value, preview: bool) -> Result<Value> {
        if preview {
            self.pending_import = None;
            self.report = None;
        }
        let version = self.data_version()?;
        let item = crate::table_import::manual(payload)?;
        let body: Option<String> = self
            .connection
            .query_row(
                "SELECT document FROM hardware WHERE id=?1",
                [&item.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let mut existing = body
            .map(|doc| serde_json::from_str::<Hardware>(&doc).map_err(db_error))
            .transpose()?;
        if let Some(original) = &mut existing {
            crate::catalog_corrections::apply(original);
        }
        if !preview {
            validate_import(&item)?;
            let rate = (|| {
                Some(
                    engine::frame_bytes(
                        item.number("resolution_x")?,
                        item.number("resolution_y")?,
                        &item.text("pixel_format"),
                    )? * item.number("max_fps")?
                        / 1e6,
                )
            })();
            return Ok(json!({"item":item,"existing":existing,"rate":rate}));
        }
        if !matches_expected(&payload["expected"], existing.as_ref()) {
            return Err("该型号已变更，请重新核对".into());
        }
        if existing.is_some() && payload["confirmed"] != true {
            return Err("请确认同型号的处理方式".into());
        }
        self.merge(payload, vec![(1, item)], vec![], version)
    }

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
        self.report = None;
        let mut prior = std::collections::HashMap::new();
        let mut pending = Vec::with_capacity(items.len());
        let mut rows = Vec::with_capacity(items.len());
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
                .as_ref()
                .map(|s| serde_json::from_str::<Hardware>(s).map_err(|e| e.to_string()))
                .transpose()?;
            let mut changes = Vec::new();
            let action;
            if let Some(mut existing) = original {
                if !existing
                    .manufacturer
                    .to_lowercase()
                    .eq(&incoming.manufacturer.to_lowercase())
                    || !existing
                        .model
                        .to_lowercase()
                        .eq(&incoming.model.to_lowercase())
                {
                    errors.push(
                        json!({"row":row,"message":"设备标识冲突，请核对厂家和型号中的冒号"}),
                    );
                    continue;
                }
                let keep = payload["keep"][row.to_string()].as_array();
                crate::catalog_corrections::apply(&mut existing);
                if policy == "skip" {
                    skipped += 1;
                    action = "skipped";
                } else {
                    for (key, value) in &incoming.specs {
                        if value.is_null() || value.as_str().is_some_and(|s| s.trim().is_empty()) {
                            continue;
                        }
                        if payload.get("values").is_some()
                            && matches!(key.as_str(), "model" | "manufacturer")
                        {
                            continue;
                        }
                        if keep.is_some_and(|keys| keys.iter().any(|k| k == key)) {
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
                    if payload.get("values").is_some() && existing.origin != "内置资料" {
                        for key in payload["clear"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                        {
                            if !matches!(key, "model" | "manufacturer")
                                && let Some(before) = existing.specs.remove(key)
                            {
                                changes.push(json!({"key":key,"before":before,"after":null}));
                            }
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
                        prior.insert(existing.id.clone(), body.unwrap());
                        pending.push(existing);
                        updated += 1;
                        action = "updated";
                    }
                }
            } else {
                if let Err(message) = validate_import(&incoming) {
                    errors.push(json!({"row":row,"message":message}));
                    continue;
                }
                rows.push(Diff::Added(pending.len(), row));
                pending.push(incoming);
                added += 1;
                continue;
            }
            rows.push(Diff::Other(json!({"row":row,"model":incoming.model,"manufacturer":incoming.manufacturer,"action":action,"changes":changes})));
        }
        errors.sort_by_key(|v| v["row"].as_u64());
        let total = added + updated + skipped + unchanged + errors.len();
        let can_commit = !pending.is_empty()
            && (errors.is_empty() || payload["skip_invalid"].as_bool() == Some(true));
        let pending = std::sync::Arc::new(pending);
        let report = uuid::Uuid::new_v4().to_string();
        let invalid = errors.len();
        let token = if can_commit {
            let token = uuid::Uuid::new_v4().to_string();
            self.pending_import = Some((token.clone(), std::sync::Arc::clone(&pending), version));
            Some(token)
        } else {
            None
        };
        self.report = Some(Report {
            prior,
            id: report.clone(),
            rows,
            errors,
            pending,
        });
        let mut result = self.import_page(&json!({"report":report}))?;
        result.as_object_mut().unwrap().extend(json!({"report":report,"token":token,"added":added,"updated":updated,"skipped":skipped,"unchanged":unchanged,"total":total,"invalid":invalid}).as_object().unwrap().clone());
        Ok(result)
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
            Some("user") => {
                let data: Value = serde_json::from_str(content).map_err(db_error)?;
                if data["format"] != "VisionSelect.hardware.1" {
                    return Err("用户硬件文件格式错误".into());
                }
                let items: Vec<Hardware> =
                    serde_json::from_value(data["items"].clone()).map_err(db_error)?;
                items
                    .into_iter()
                    .map(|h| {
                        let item = catalog::from_specs(h.kind, h.specs, "用户导入")?;
                        if item.id != h.id || item.manufacturer.trim().is_empty() {
                            return Err("设备标识不一致".into());
                        }
                        Ok(item)
                    })
                    .collect::<Result<Vec<_>>>()?
            }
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
            self.pending_import = Some((token.clone(), Default::default(), version));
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
        let label = if items.len() == 1 {
            format!("{} · {}", items[0].manufacturer, items[0].model)
        } else {
            payload["name"]
                .as_str()
                .unwrap_or("批量导入")
                .chars()
                .take(180)
                .collect()
        };
        let batch = history::start(&tx, &label, items.len())?;
        let mut changed = HashSet::new();
        {
            let prior = &self.report.as_ref().ok_or("请重新预览")?.prior;
            let mut log = tx.prepare(history::RECORD).map_err(db_error)?;
            let mut write = tx.prepare(WRITE_HARDWARE).map_err(db_error)?;
            for (i, item) in items.iter().enumerate() {
                if i % 256 == 0 {
                    progress("writing", i, items.len());
                }
                let doc = serde_json::to_string(item).map_err(db_error)?;
                log.execute(params![
                    batch,
                    item.id,
                    prior.get(&item.id),
                    history::fingerprint(&doc).as_slice()
                ])
                .map_err(db_error)?;
                write
                    .execute(params![
                        item.id,
                        item.kind.key(),
                        item.manufacturer,
                        item.model,
                        doc
                    ])
                    .map_err(db_error)?;
                changed.insert(item.kind);
            }
        }
        progress("committing", items.len(), items.len());
        tx.commit().map_err(|e| e.to_string())?;
        self.report = None;
        let count = items.len();
        let saved = if count == 1 {
            Some(items[0].clone())
        } else {
            None
        };
        self.indexes.retain(|kind, _| !changed.contains(kind));
        self.pending_import = None;
        Ok(json!({"imported":count,"backup":backup,"batch":batch,"item":saved}))
    }
}
pub(super) fn matches_expected(expected: &Value, current: Option<&Hardware>) -> bool {
    let Some(h) = current else {
        return expected.is_null();
    };
    let Ok(mut expected) = serde_json::from_value::<Hardware>(expected.clone()) else {
        return false;
    };
    for (key, value) in &mut expected.specs {
        if let Some(v) = h.specs.get(key)
            && value.is_number()
            && value.as_f64() == v.as_f64()
        {
            *value = v.clone()
        }
    }
    expected == *h
}
fn validate_import(item: &Hardware) -> Result<()> {
    if item.kind == Kind::ThreeD {
        for (a, b) in [
            ("workingDistanceMinMm", "workingDistanceMaxMm"),
            ("workingDistanceMinMm", "referenceDistanceMm"),
            ("referenceDistanceMm", "workingDistanceMaxMm"),
        ] {
            if item
                .number(a)
                .zip(item.number(b))
                .is_some_and(|(a, b)| a > b)
            {
                return Err("工作距离范围或参考距离顺序错误".into());
            }
        }
        if item
            .number("scanRateMinHz")
            .zip(item.number("scanRateMaxHz"))
            .is_some_and(|(lo, hi)| lo > hi)
        {
            return Err("最低轮廓频率不能超过最高轮廓频率".into());
        }
        if let Some(min) = item.number("xFovMinMm")
            && ["xFovNearMm", "xFovReferenceMm", "xFovFarMm"]
                .iter()
                .filter_map(|k| item.number(k))
                .any(|v| v < min)
        {
            return Err("全量程最小视场不能大于已知截面的视场".into());
        }
        for key in [
            "exposureTimeMinUs",
            "exposureTimeMaxUs",
            "encoderRateMaxHz",
            "scanRateMinHz",
            "xFovMinMm",
            "zResolutionUm",
            "zLinearityPercentOfRange",
        ] {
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

enum Diff {
    Added(usize, usize),
    Other(Value),
}
pub(super) struct Report {
    prior: std::collections::HashMap<String, String>,
    id: String,
    rows: Vec<Diff>,
    errors: Vec<Value>,
    pending: std::sync::Arc<Vec<Hardware>>,
}
impl Store {
    pub(super) fn import_page(&self, p: &Value) -> Result<Value> {
        let r = self
            .report
            .as_ref()
            .filter(|r| p["report"] == r.id)
            .ok_or("请重新预览")?;
        if p["all_errors"] == true {
            return Ok(json!(r.errors));
        }
        let start = p["offset"].as_u64().unwrap_or_default() as usize;
        let error_start = p["error_offset"].as_u64().unwrap_or_default() as usize;
        let filter = p["filter"].as_str().unwrap_or_default();
        let search = p["search"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        let mut count = 0;
        let mut rows = vec![];
        for diff in &r.rows {
            let (brand, model, action) = match diff {
                Diff::Added(i, _) => {
                    let h = &r.pending[*i];
                    (h.manufacturer.as_str(), h.model.as_str(), "added")
                }
                Diff::Other(v) => (
                    v["manufacturer"].as_str().unwrap_or_default(),
                    v["model"].as_str().unwrap_or_default(),
                    v["action"].as_str().unwrap_or_default(),
                ),
            };
            if !filter.is_empty() && filter != action
                || !search.is_empty()
                    && !brand.to_lowercase().contains(&search)
                    && !model.to_lowercase().contains(&search)
            {
                continue;
            }
            count += 1;
            if count <= start || rows.len() >= 100 {
                continue;
            }
            rows.push(match diff{
 Diff::Other(v)=>v.clone(),
 Diff::Added(i,row)=>json!({"row":row,"manufacturer":brand,"model":model,"action":action,"changes":r.pending[*i].specs.iter().map(|(key,value)|json!({"key":key,"before":null,"after":value})).collect::<Vec<_>>()})
 });
        }
        Ok(
            json!({"matched":count,"rows":rows,"errors":r.errors.iter().skip(error_start).take(100).collect::<Vec<_>>()}),
        )
    }
}

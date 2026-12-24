use super::*;
use std::thread;

type Entry = (Hardware, String);

pub(super) struct CatalogIndex {
    version: i64,
    entries: Vec<Entry>,
    brands: BTreeMap<String, Vec<usize>>,
    schema: Vec<catalog_filter::Definition>,
}

fn append_value(text: &mut String, value: &Value) {
    match value {
        Value::Null => (),
        Value::Array(a) => {
            for v in a {
                append_value(text, v)
            }
        }
        Value::Object(m) => {
            for v in m.values() {
                append_value(text, v)
            }
        }
        Value::String(s) => {
            text.push('\n');
            text.push_str(s)
        }
        other => {
            text.push('\n');
            text.push_str(&other.to_string())
        }
    }
}

fn decode(document: &str) -> Result<Entry> {
    let mut item: Hardware = serde_json::from_str(document).map_err(db_error)?;
    // 旧资料库同样应用修正，查询不回写记录。
    crate::catalog_corrections::apply(&mut item);
    let mut text = String::with_capacity(document.len());
    text.push_str(&item.manufacturer);
    text.push(' ');
    text.push_str(&item.model);
    for v in item.specs.values() {
        append_value(&mut text, v);
    }
    Ok((item, text.to_lowercase()))
}

// SQLite 只在当前线程读取。限制额外的原始文档和线程数量，按 SQL 顺序合并。
fn decode_batch(batch: &[String], entries: &mut Vec<Entry>) -> Result<()> {
    let workers = thread::available_parallelism()
        .map_or(1, usize::from)
        .min(4)
        .min(batch.len().div_ceil(512));
    if workers <= 1 {
        for doc in batch {
            entries.push(decode(doc)?);
        }
        return Ok(());
    }
    thread::scope(|scope| {
        let mut parts = Vec::new();
        for chunk in batch.chunks(batch.len().div_ceil(workers)) {
            let parse = || {
                chunk
                    .iter()
                    .map(|doc| decode(doc))
                    .collect::<Result<Vec<_>>>()
            };
            // 系统线程资源不足时在本线程继续，无需重试数据库。
            let task = thread::Builder::new().spawn_scoped(scope, parse);
            parts.push((task, chunk));
        }
        for (task, chunk) in parts {
            match task {
                Ok(task) => entries.extend(task.join().map_err(|_| "解析设备资料失败")??),
                Err(_) => {
                    for doc in chunk {
                        entries.push(decode(doc)?);
                    }
                }
            }
        }
        Ok(())
    })
}

impl Store {
    fn build_index(&self, kind: Kind, version: i64) -> Result<CatalogIndex> {
        let mut schema = catalog_filter::definitions(kind);
        let mut entries = Vec::new();
        let mut statement = self
            .connection
            .prepare(
                "SELECT document FROM hardware WHERE kind=?1
             ORDER BY manufacturer COLLATE NOCASE,model COLLATE NOCASE,id",
            )
            .map_err(db_error)?;
        let mut rows = statement
            .query_map([kind.key()], |row| row.get::<_, String>(0))
            .map_err(db_error)?;
        loop {
            let batch = rows
                .by_ref()
                .take(4096)
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?;
            if batch.is_empty() {
                break;
            }
            decode_batch(&batch, &mut entries)?;
        }
        let mut brands = BTreeMap::<String, Vec<usize>>::new();
        for (row, (item, _)) in entries.iter().enumerate() {
            brands
                .entry(item.manufacturer.clone())
                .or_default()
                .push(row);
            for definition in &mut schema {
                definition.observe(item);
            }
        }
        for definition in &mut schema {
            definition.finish();
        }
        Ok(CatalogIndex {
            version,
            entries,
            brands,
            schema,
        })
    }

    fn cached_catalog(&mut self, kind: Kind) -> Result<&CatalogIndex> {
        let version = self.data_version()?;
        if self.indexes.get(&kind).is_none_or(|i| i.version != version) {
            let index = self.build_index(kind, version)?;
            self.indexes.insert(kind, index);
        }
        Ok(&self.indexes[&kind])
    }
    pub(super) fn scan_catalog(&mut self, op: &str, payload: &Value) -> Result<Value> {
        let index = self.cached_catalog(Kind::ThreeD)?;
        let cameras = index
            .entries
            .iter()
            .map(|(h, _)| h)
            .filter(|h| crate::scan::eligible(h));
        if op == "scan_camera" {
            let camera = cameras
                .into_iter()
                .find(|h| payload["id"] == h.id)
                .ok_or("未找到线激光轮廓仪，请刷新候选")?;
            return Ok(json!(camera));
        }
        let plan = crate::scan::plan(payload)?;
        let mut rows = vec![];
        for h in cameras {
            let e = crate::scan::evaluate(&plan.parameters, h)?;
            let issues = e.checks.iter().filter(|c| {
                matches!(c.status, Status::Failed | Status::Unknown) && c.key != "sampling_margin"
            });
            let (mut failed, mut unknown) = (vec![], vec![]);
            for c in issues {
                if c.status == Status::Failed {
                    failed.push(&c.title)
                } else {
                    unknown.push(&c.title)
                }
            }
            let group = if !failed.is_empty() {
                2
            } else if unknown.is_empty() {
                0
            } else {
                1
            };
            let preferred = h.number("scanRateMaxHz").is_some_and(|hz| {
                hz + 1e-9
                    >= plan.parameters.scan_speed
                        / plan.parameters.interval
                        / plan.parameters.safety
            });
            let confidence = unknown.len();
            let row = json!({
                "id": h.id,
                "manufacturer": h.manufacturer,
                "model": h.model,
                "failed": failed,
                "unknown": unknown,
                "group": group,
                "preferred": preferred,
                "fov": e.checks.iter().find(|c|c.key=="scan_fov").and_then(|c|c.actual),
                "range": h.number("zMeasurementRangeMm"),
                "pitch": h.number("profileDataIntervalUm"),
                "repeat": h.number("zRepeatabilityUm"),
                "rate": h.number("scanRateMaxHz"),
                "points": h.number("profilePoints")
            });
            rows.push(((group, failed.len(), confidence, !preferred), row));
        }
        rows.sort_by_key(|(k, _)| *k);
        Ok(Value::Array(rows.into_iter().map(|(_, r)| r).collect()))
    }
    pub(super) fn query(&mut self, payload: &Value) -> Result<Value> {
        let kind: Kind =
            serde_json::from_value(payload["kind"].clone()).map_err(|_| "请选择硬件类型")?;
        let search = payload["search"]
            .as_str()
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let CatalogIndex {
            schema,
            entries,
            brands,
            ..
        } = self.cached_catalog(kind)?;
        let category_total = entries.len();
        let filters = catalog_filter::Filters::parse(&payload["filters"], schema)?;
        let brand = payload["manufacturer"]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(|key| brands.get(key).map_or(&[][..], Vec::as_slice));
        let offset = payload["offset"].as_u64().unwrap_or(0).min(1_000_000) as usize;
        let limit = payload["limit"].as_u64().unwrap_or(60).clamp(1, 100) as usize;
        let mut rows = filters.matching_rows(schema, brand);
        let source = payload["source"].as_str().unwrap_or_default();
        if !search.is_empty() || !source.is_empty() {
            let matches = |row: &usize| {
                let (item, text) = &entries[*row];
                (source.is_empty() || (source == "builtin") == (item.origin == "内置资料"))
                    && (search.is_empty() || text.contains(&search))
            };
            match &mut rows {
                Some(rows) => rows.retain(matches),
                None => rows = Some((0..category_total).filter(matches).collect()),
            }
        }
        // 无筛选翻页只访问当前页，筛选后的行号与原始目录保持同序。
        let total = rows.as_ref().map_or(category_total, Vec::len);
        let items = (offset..total.min(offset + limit))
            .map(|i| {
                let row = rows.as_ref().map_or(i, |matches| matches[i]);
                &entries[row].0
            })
            .collect::<Vec<_>>();
        let brands = brands.keys().collect::<Vec<_>>();
        Ok(
            json!({"kind":kind,"items":items,"total":total,"category_total":category_total,
            "brands":brands,"offset":offset,"limit":limit,"filter_schema":schema}),
        )
    }
}

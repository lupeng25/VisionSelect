use super::*;
use std::collections::BTreeSet;
pub(super) struct CatalogIndex {
    version: i64,
    entries: Vec<(Hardware, String)>,
    brands: BTreeSet<String>,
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
impl Store {
    fn build_index(&self, kind: Kind, version: i64) -> Result<CatalogIndex> {
        let mut schema = catalog_filter::definitions(kind);
        let mut entries = Vec::new();
        let mut statement = self.connection.prepare("SELECT document FROM hardware WHERE kind=?1 ORDER BY manufacturer COLLATE NOCASE,model COLLATE NOCASE,id").map_err(|e|e.to_string())?;
        let rows = statement
            .query_map([kind.key()], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut brands = std::collections::BTreeSet::new();

        for row in rows {
            let mut item: Hardware = serde_json::from_str(&row.map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            // 旧资料库同样应用修正，查询不回写记录；筛选、详情和新快照使用同一组值。
            crate::catalog_corrections::apply(&mut item);
            brands.insert(item.manufacturer.clone());

            for definition in &mut schema {
                definition.observe(&item);
            }
            let mut text = format!("{} {}", item.manufacturer, item.model);
            for v in item.specs.values() {
                append_value(&mut text, v);
            }
            entries.push((item, text.to_lowercase()));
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
    pub(super) fn query(&mut self, payload: &Value) -> Result<Value> {
        let kind: Kind =
            serde_json::from_value(payload["kind"].clone()).map_err(|_| "请选择硬件类型")?;
        let search = payload["search"]
            .as_str()
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let version = self.data_version()?;
        if self.indexes.get(&kind).is_none_or(|i| i.version != version) {
            let index = self.build_index(kind, version)?;
            self.indexes.insert(kind, index);
        }
        let CatalogIndex {
            schema,
            entries,
            brands,
            ..
        } = &self.indexes[&kind];
        let category_total = entries.len();
        let filters = catalog_filter::Filters::parse(&payload["filters"], schema)?;
        let manufacturer = payload["manufacturer"].as_str().unwrap_or("");
        let offset = payload["offset"].as_u64().unwrap_or(0).min(1_000_000) as usize;
        let limit = payload["limit"].as_u64().unwrap_or(60).clamp(1, 100) as usize;
        let mut items = Vec::new();
        let mut total = 0;
        for (item, haystack) in entries {
            if !manufacturer.is_empty() && item.manufacturer != manufacturer {
                continue;
            }

            if !search.is_empty() && !haystack.contains(&search) {
                continue;
            }
            if !filters.matches(item) {
                continue;
            }
            if total >= offset && items.len() < limit {
                items.push(item);
            }
            total += 1;
        }

        Ok(
            json!({"kind":kind,"items":items,"total":total,"category_total":category_total,"brands":brands,"offset":offset,"limit":limit,"filter_schema":schema}),
        )
    }
}

use super::*;

impl Store {
    /// 保留旧客户端的全量响应。新版仅查询总数，按需加载方案页。
    pub(super) fn project_summary(&self, payload: &Value) -> Result<Value> {
        if payload["compact"] != true {
            return Ok(json!({"projects":self.projects()?}));
        }
        let count: i64 = self
            .connection
            .query_row("SELECT count(*) FROM projects", [], |r| r.get(0))
            .map_err(db_error)?;
        Ok(json!({"project_count":count}))
    }

    pub(super) fn project_page(&self, payload: &Value) -> Result<Value> {
        let limit = payload["limit"].as_u64().unwrap_or(36).clamp(1, 100);
        let search = payload["search"].as_str().unwrap_or("").to_lowercase();
        let tx = self.connection.unchecked_transaction().map_err(db_error)?;
        let total: u64 = if search.is_empty() {
            tx.query_row("SELECT count(*) FROM projects", [], |r| r.get(0))
        } else {
            tx.query_row(
                "SELECT count(*) FROM projects WHERE instr(project_lower(name),?1)>0",
                [&search],
                |r| r.get(0),
            )
        }
        .map_err(db_error)?;
        let last = total.saturating_sub(1) / limit;
        let page = payload["page"].as_u64().unwrap_or(0).min(last);
        let items = tx
            .prepare_cached(
                "SELECT id,name,updated_at FROM projects
            WHERE ?1='' OR instr(project_lower(name),?1)>0
            ORDER BY updated_at DESC,id LIMIT ?2 OFFSET ?3",
            )
            .map_err(db_error)?
            .query_map(params![search, limit, page * limit], project_row)
            .map_err(db_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(json!({"items":items,"total":total,"page":page,"limit":limit}))
    }
}

pub(super) fn project_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"updated_at":r.get::<_,String>(2)?}),
    )
}

pub(super) fn register_search(connection: &Connection) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    connection
        .create_scalar_function(
            "project_lower",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            |ctx| Ok(ctx.get::<String>(0)?.to_lowercase()),
        )
        .map_err(db_error)
}

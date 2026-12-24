pub mod calculator;
pub mod catalog;
pub mod catalog_corrections;
pub mod catalog_filter;
pub mod catalog_pack;
pub mod engine;
pub mod hardware_template;
mod import_values;
pub mod model;
pub mod scan;
pub mod store;
pub mod table_import;

pub type Result<T> = std::result::Result<T, String>;

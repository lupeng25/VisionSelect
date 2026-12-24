//! 导出空白工作表。示例独立放置，避免误入产品库。
use crate::{model::Kind, table_import::fields};
use std::io::{Cursor, Write};
const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
fn row(labels: &[&str]) -> String {
    let mut xml = "<row>".to_owned();
    for label in labels {
        xml += &format!(
            r#"<c t="inlineStr"><is><t>{}</t></is></c>"#,
            label.replace('&', "&amp;").replace('<', "&lt;")
        );
    }
    xml + "</row>"
}
fn worksheet(kind: Kind) -> String {
    let columns = fields(kind);
    let header = row(&columns
        .iter()
        .map(|f| match f.key {
            "model" => "型号 *",
            "manufacturer" => "厂家 *",
            _ => f.label,
        })
        .collect::<Vec<_>>());
    let mut validations = vec![];
    for (i, f) in columns.iter().enumerate() {
        let list = match f.key {
            "lens_type" => "定焦,远心,物方远心,双远心,线扫,Zoom",
            "shutter_type" => "全局快门,滚动快门",
            "color_mode" => "Mono,Color",
            "supportsEncoder" | "supportsExternalTrigger" => "是,否",
            "light_type" => "Bar,Ring,Coaxial,Dome,Backlight",
            "status" => "在售,停产,待确认",
            _ => continue,
        };
        let col = if i < 26 {
            char::from(b'A' + i as u8).to_string()
        } else {
            format!("A{}", char::from(b'A' + (i - 26) as u8))
        };
        validations.push(format!(r#"<dataValidation type="list" allowBlank="1" sqref="{col}2:{col}100001"><formula1>"{list}"</formula1></dataValidation>"#));
    }
    format!(
        r#"<worksheet xmlns="{MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="52" width="26" customWidth="1"/></cols><sheetData>{header}</sheetData><dataValidations count="{}">{}</dataValidations></worksheet>"#,
        validations.len(),
        validations.join("")
    )
}
pub fn workbook() -> std::io::Result<Vec<u8>> {
    let mut zip = zip::ZipWriter::new(Cursor::new(vec![]));
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut put = |path: &str, xml: String| -> std::io::Result<()> {
        zip.start_file(path, options)?;
        zip.write_all(xml.as_bytes())
    };
    let mut types=r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>"#.to_string();
    let mut sheets = format!(r#"<workbook xmlns="{MAIN}" xmlns:r="{REL}"><sheets>"#);
    let mut rels = format!(r#"<Relationships xmlns="{PACKAGE}">"#);
    let mut guide = format!(
        r#"<worksheet xmlns="{MAIN}"><cols><col min="1" max="4" width="44" customWidth="1"/></cols><sheetData>"#
    );
    guide += &row(&["星号为必填，未知值请留空", "按分类选择工作表，单位见表头"]);
    guide += &row(&["分类", "示例型号", "示例厂家", "参数填写示例"]);
    for k in Kind::ALL {
        guide += &row(&[
            k.title(),
            "DEMO-001",
            "示例厂家",
            [
                "水平像素 2592，垂直像素 1944",
                "倍率 0.5X，标称工作距离 120 mm",
                "光源类型 Ring，颜色 White",
                "最近工作距离 100，最远工作距离 160",
            ][k.index()],
        ]);
    }
    guide += "</sheetData></worksheet>";
    for (index, (title, xml)) in Kind::ALL
        .into_iter()
        .map(|k| (k.title(), worksheet(k)))
        .chain([("填写说明及示例", guide)])
        .enumerate()
    {
        let id = index + 1;
        let path = format!("worksheets/sheet{id}.xml");
        types += &format!(
            r#"<Override PartName="/xl/{path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#
        );
        sheets += &format!(r#"<sheet name="{title}" sheetId="{id}" r:id="rId{id}"/>"#);
        rels += &format!(r#"<Relationship Id="rId{id}" Type="{REL}/worksheet" Target="{path}"/>"#);
        put(&format!("xl/{path}"), xml)?;
    }
    put("[Content_Types].xml", types + "</Types>")?;
    put(
        "_rels/.rels",
        format!(
            r#"<Relationships xmlns="{PACKAGE}"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
        ),
    )?;
    put("xl/workbook.xml", sheets + "</sheets></workbook>")?;
    put("xl/_rels/workbook.xml.rels", rels + "</Relationships>")?;
    Ok(zip.finish()?.into_inner())
}

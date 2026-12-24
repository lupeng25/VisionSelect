use serde_json::json;
use vision_core::{catalog, catalog_corrections, model::Kind, store::Store};

#[test]
fn daheng_db_fields_follow_verified_model_pages_and_keep_unverified_values_out_of_checks() {
    let items = catalog::built_in().unwrap();
    let daheng: Vec<_> = items
        .iter()
        .filter(|item| item.kind == Kind::Camera && item.manufacturer == "Daheng Imaging")
        .collect();
    assert_eq!(daheng.len(), 561);
    assert_eq!(
        daheng
            .iter()
            .filter(|item| item.number("signal_noise_ratio_db").is_some())
            .count(),
        231
    );
    assert_eq!(
        daheng
            .iter()
            .filter(|item| item.number("dynamic_range_db").is_some())
            .count(),
        2
    );
    assert_eq!(
        daheng
            .iter()
            .filter(|item| item.number("unverifiedLegacyDb").is_some())
            .count(),
        203
    );
    for (model, snr) in [
        ("MER3-515-131X2M", 39.8),
        ("MER3-515-131X2C", 38.728),
        ("MER3-1610-18G3M-P", 40.07),
        ("MER2-041-302GC", 43.),
        ("MARS-251-1938X2C-NF", 45.331),
    ] {
        let item = daheng.iter().find(|item| item.model == model).unwrap();
        assert_eq!(item.number("signal_noise_ratio_db"), Some(snr));
        assert!(item.text("dataCorrectionSource").starts_with("https://"));
    }
    assert!(
        daheng
            .iter()
            .find(|item| item.model == "MER3-515-131X2M")
            .unwrap()
            .text("signal_noise_ratio_condition")
            .contains("Mono10")
    );
    for (model, official) in [
        ("MER2-134-90GC-P", 40.09),
        ("MER2-1070-10GM-P", 36.12),
        ("MER2-060-642U3M-L", 40.53),
        ("ME2P-1230-30U3C-HS", 40.27),
        ("ME2P-1230-30U3M-HS", 40.38),
        ("VE2S-501-23GM-P", 40.55),
    ] {
        let item = daheng.iter().find(|item| item.model == model).unwrap();
        assert_eq!(item.number("signal_noise_ratio_db"), Some(official));
        assert_eq!(item.number("dynamic_range_db"), None);
    }
    for (model, official) in [("ME2S-1260-9GM-P", 39.83), ("ME2S-1260-9GC-P", 40.09)] {
        let item = daheng.iter().find(|item| item.model == model).unwrap();
        assert_eq!(item.number("dynamic_range_db"), Some(official));
        assert_eq!(item.number("signal_noise_ratio_db"), None);
        assert!(item.text("dataCorrectionSource").starts_with("https://"));
    }
    // 其他厂商的真实动态范围不受大恒批次的修正影响。
    let coe = items
        .iter()
        .find(|item| item.model == "COE-023-M-USB-060-IR-C")
        .unwrap();
    assert_eq!(coe.number("dynamic_range_db"), Some(70.));

    let mut verified_later = catalog::parse_csv(
        Kind::Camera,
        include_str!("../../../resources/data/cameras.csv"),
        "内置资料",
    )
    .unwrap()
    .into_iter()
    .find(|item| item.model == "MER3-515-131X2M")
    .unwrap();
    verified_later.specs.insert(
        "dynamic_range_source".into(),
        json!("https://example.com/更新后的原厂规格"),
    );
    assert!(catalog_corrections::apply(&mut verified_later));
    assert_eq!(verified_later.number("dynamic_range_db"), Some(39.8));
    assert!(verified_later.text("dataCorrection").is_empty());
    assert!(!verified_later.text("source_status").is_empty());
}

#[test]
fn disputed_light_wavelengths_are_preserved_as_history_but_not_used_as_single_values() {
    let all = catalog::built_in().unwrap();
    for model in [
        "CST-2LPG300-W-TS",
        "CST-2SBS8228-W/B",
        "CST-2SBS10238-W/B",
        "CST-CULPG450-IR850",
    ] {
        let item = all.iter().find(|item| item.model == model).unwrap();
        assert_eq!(item.number("wavelength_nm"), None);
        assert_eq!(
            item.number("unverifiedCatalogWavelengthNm"),
            Some(if model.ends_with("IR850") { 630. } else { 475. })
        );
        assert!(!item.text("wavelength_status").is_empty());
    }
}

#[test]
fn lens_correction_and_old_database_query_preserve_raw_and_user_records() {
    let raw = catalog::parse_csv(
        Kind::Lens,
        include_str!("../../../resources/data/lenses.csv"),
        "内置资料",
    )
    .unwrap()
    .into_iter()
    .find(|item| item.model == "APO-DTJCA25M-2C-110-G")
    .unwrap();
    assert_eq!(raw.number("telecentricity_deg"), Some(0.1));
    let mut corrected = raw.clone();
    assert!(catalog_corrections::apply(&mut corrected));
    assert_eq!(corrected.number("telecentricity_deg"), Some(0.06));
    assert_eq!(corrected.number("dof_mm"), None);
    assert!(!catalog_corrections::apply(&mut corrected));

    let mut imported = raw.clone();
    imported.origin = "用户导入".into();
    assert!(!catalog_corrections::apply(&mut imported));
    assert_eq!(imported.number("telecentricity_deg"), Some(0.1));

    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open_legacy(dir.path()).unwrap();
    let connection = rusqlite::Connection::open(dir.path().join("visionselect.sqlite")).unwrap();
    let original_document = serde_json::to_string(&raw).unwrap();
    connection
        .execute(
            "UPDATE hardware SET document=?1 WHERE id=?2",
            rusqlite::params![original_document, raw.id],
        )
        .unwrap();
    let page = store
        .dispatch(
            "catalog",
            json!({"kind":"lens","search":"APO-DTJCA25M-2C-110-G"}),
        )
        .unwrap();
    assert_eq!(page["items"][0]["specs"]["telecentricity_deg"], "0.06");
    let stored: String = connection
        .query_row(
            "SELECT document FROM hardware WHERE id=?1",
            [raw.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, original_document);
}

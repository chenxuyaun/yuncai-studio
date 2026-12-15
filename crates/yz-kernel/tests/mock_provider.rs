use std::io::Read;

use yz_kernel::{
    AspectRatio, ImageJobRequest, ImageOperation, ImageProvider, MockImageProvider, UserData,
};

fn request(width: u32, height: u32) -> ImageJobRequest {
    ImageJobRequest {
        operation: ImageOperation::Generate,
        prompt: "雪山上的红房子".to_owned(),
        source_image: None,
        source_images: Vec::new(),
        mask_image: None,
        aspect_ratio: AspectRatio::Square,
        width,
        height,
        count: 1,
        negative_prompt: None,
        preferred_provider_id: None,
    }
}

#[test]
fn mock_generate_returns_png_of_requested_size() {
    let provider = MockImageProvider;
    let bytes = provider.generate(&request(512, 512)).expect("generate ok");
    assert!(!bytes.is_empty());
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n", "必须是 PNG 魔数");

    let image = image::load_from_memory(&bytes).expect("可解码 PNG");
    assert_eq!(image.width(), 512);
    assert_eq!(image.height(), 512);
}

#[test]
fn mock_edit_returns_png() {
    let provider = MockImageProvider;
    let mut req = request(768, 512);
    req.operation = ImageOperation::Edit;
    req.source_image = Some(std::path::PathBuf::from("whatever.png"));
    let bytes = provider.edit(&req).expect("edit ok");
    let image = image::load_from_memory(&bytes).expect("可解码 PNG");
    assert_eq!(image.width(), 768);
    assert_eq!(image.height(), 512);
}

#[test]
fn ensure_thumbnail_creates_cached_jpeg() {
    let dir = std::env::temp_dir().join(format!(
        "yz-thumb-test-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let data = UserData::at(dir.clone());
    data.ensure_assets_dir().unwrap();

    // 写一张演示 PNG 作为资产
    let asset = data.allocate_asset_path(ImageOperation::Generate, "png");
    let provider = MockImageProvider;
    std::fs::write(&asset, provider.generate(&request(1024, 1024)).unwrap()).unwrap();

    let thumb = yz_kernel::ensure_thumbnail(&data, &asset).expect("thumbnail ok");
    assert!(thumb.is_file());
    assert!(thumb.extension().and_then(|e| e.to_str()) == Some("jpg"));

    // 二次调用复用缓存（不抛错）
    let thumb2 = yz_kernel::ensure_thumbnail(&data, &asset).expect("thumbnail reuse");
    assert_eq!(thumb, thumb2);

    // 缩略图可解码
    let mut file = std::fs::File::open(&thumb).unwrap();
    let mut buffer = Vec::new();
    file.read_to_end(&mut buffer).unwrap();
    let img = image::load_from_memory(&buffer).expect("thumbnail 可解码");
    assert!(img.width() <= 256 && img.height() <= 256);

    let _ = std::fs::remove_dir_all(&dir);
}

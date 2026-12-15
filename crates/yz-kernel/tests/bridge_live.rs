// 真实媒体桥端到端冒烟：仅在设置 PC_BRIDGE_TOKEN_FILE（且媒体桥在 8792 监听）时运行。
// 用于人工验证链路：生成任务 → 桥 → worker → 回传 PNG。
// 设置 PC_BRIDGE_TIMEOUT_SECS 控制最长等待（默认 600 秒，冒烟建议 15-30）。
use yz_kernel::{AspectRatio, BridgeProvider, ImageJobRequest, ImageOperation, ImageProvider};

fn request() -> ImageJobRequest {
    ImageJobRequest {
        operation: ImageOperation::Generate,
        prompt: "扁平手绘插画：橘猫坐在窗台上看雨，暖黄色调".to_owned(),
        source_image: None,
        source_images: Vec::new(),
        mask_image: None,
        aspect_ratio: AspectRatio::Square,
        width: 1024,
        height: 1024,
        count: 1,
        negative_prompt: None,
        preferred_provider_id: None,
    }
}

#[test]
fn live_bridge_generate() {
    let token_file = match std::env::var("PC_BRIDGE_TOKEN_FILE") {
        Ok(value) => value,
        Err(_) => {
            eprintln!("skip: 未设置 PC_BRIDGE_TOKEN_FILE");
            return;
        }
    };
    let token = std::fs::read_to_string(&token_file)
        .expect("读取令牌文件")
        .trim()
        .to_owned();
    let provider = BridgeProvider::new("http://127.0.0.1:8792", token);
    if !provider.is_connected() {
        panic!("媒体桥未配置令牌");
    }
    let bytes = provider.generate(&request()).expect("真实生成应成功");
    let ext = yz_kernel::detect_image_ext(&bytes)
        .expect("产物必须是可识别图像（PNG/WebP/JPEG）");
    let image = image::load_from_memory(&bytes).expect("产物可解码");
    eprintln!(
        "真实生成成功：{ext} {}×{}，{} 字节",
        image.width(),
        image.height(),
        bytes.len()
    );
}

//! ComfyUI 执行后端适配（Phase 2 · 视觉控制与主体分割）：
//! - 连接本地/内网 ComfyUI（默认 `http://127.0.0.1:8188`，可通过 `PC_COMFY_URL` 覆盖）；
//! - 支持健康检查、ControlNet（Canny/Depth/OpenPose）与 SAM2 主体分割工作流下发；
//! - 服务未启动或节点缺失时如实返回中文错误，绝不伪造抠图或生成结果。

use std::path::Path;

use serde::{Deserialize, Serialize};

pub const DEFAULT_COMFY_URL: &str = "http://127.0.0.1:8188";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfyStatus {
    pub url: String,
    pub reachable: bool,
    pub queue_running: usize,
    pub queue_pending: usize,
    pub message: String,
}

pub fn resolve_comfy_url(override_url: Option<&str>) -> String {
    override_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            std::env::var("PC_COMFY_URL")
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| DEFAULT_COMFY_URL.to_owned())
}

pub fn check_health(base_url: &str) -> ComfyStatus {
    if let Err(err) = yz_kernel::validate_credential_url(base_url, false) {
        return ComfyStatus {
            url: base_url.to_owned(),
            reachable: false,
            queue_running: 0,
            queue_pending: 0,
            message: err,
        };
    }
    let url = format!("{}/queue", base_url.trim_end_matches('/'));
    match ureq::get(&url)
        .timeout(std::time::Duration::from_secs(3))
        .call()
    {
        Ok(resp) => {
            let text = resp.into_string().unwrap_or_default();
            let val: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            let running = val["queue_running"].as_array().map_or(0, |a| a.len());
            let pending = val["queue_pending"].as_array().map_or(0, |a| a.len());
            ComfyStatus {
                url: base_url.to_owned(),
                reachable: true,
                queue_running: running,
                queue_pending: pending,
                message: format!("ComfyUI 已连接（运行中 {running}，排队 {pending}）"),
            }
        }
        Err(err) => ComfyStatus {
            url: base_url.to_owned(),
            reachable: false,
            queue_running: 0,
            queue_pending: 0,
            message: format!(
                "未检测到 ComfyUI 服务（{base_url}）：{err}。请先启动 ComfyUI（默认 8188 端口）"
            ),
        },
    }
}

/// 构造 ControlNet 空间控制工作流模板（API Prompt JSON）。
pub fn build_controlnet_prompt(
    prompt: &str,
    control_kind: &str,
    control_image_name: &str,
    width: u32,
    height: u32,
) -> serde_json::Value {
    let cn_model = match control_kind {
        "depth" => "control_v11f1p_sd15_depth.pth",
        "openpose" => "control_v11p_sd15_openpose.pth",
        _ => "control_v11p_sd15_canny.pth",
    };
    serde_json::json!({
        "1": { "class_type": "LoadImage", "inputs": { "image": control_image_name } },
        "2": { "class_type": "ControlNetLoader", "inputs": { "control_net_name": cn_model } },
        "3": { "class_type": "EmptyLatentImage", "inputs": { "width": width, "height": height, "batch_size": 1 } },
        "4": { "class_type": "CLIPTextEncode", "inputs": { "text": prompt } },
        "5": {
            "class_type": "ControlNetApply",
            "inputs": { "conditioning": ["4", 0], "control_net": ["2", 0], "image": ["1", 0], "strength": 0.85 }
        }
    })
}

/// 构造 SAM 2 主体分割工作流模板。
pub fn build_sam2_segment_prompt(image_name: &str, target_label: &str) -> serde_json::Value {
    serde_json::json!({
        "1": { "class_type": "LoadImage", "inputs": { "image": image_name } },
        "2": {
            "class_type": "SAM2Segment",
            "inputs": { "image": ["1", 0], "prompt": target_label }
        }
    })
}

/// 向 ComfyUI 提交 `/prompt` 工作流并返回 `prompt_id`。
pub fn submit_prompt(base_url: &str, prompt_graph: serde_json::Value) -> Result<String, String> {
    yz_kernel::validate_credential_url(base_url, false)?;
    let url = format!("{}/prompt", base_url.trim_end_matches('/'));
    let body = serde_json::json!({ "prompt": prompt_graph });
    let resp = ureq::post(&url)
        .set("Content-Type", "application/json")
        .timeout(std::time::Duration::from_secs(15))
        .send_string(&body.to_string())
        .map_err(|e| format!("提交 ComfyUI 工作流失败（{url}）：{e}"))?;
    let raw = resp
        .into_string()
        .map_err(|e| format!("读取 ComfyUI 响应失败：{e}"))?;
    let val: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("ComfyUI 返回非 JSON：{e}"))?;
    val["prompt_id"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("ComfyUI 未返回 prompt_id：{raw}"))
}

/// 上传本地图片到 ComfyUI `/upload/image`，返回服务端文件名。
pub fn upload_image(base_url: &str, path: &Path) -> Result<String, String> {
    yz_kernel::validate_credential_url(base_url, false)?;
    let bytes = std::fs::read(path).map_err(|e| format!("读取待上传图片失败：{e}"))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("input.png");
    let boundary = format!("----YuncaiComfy{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(&bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let url = format!("{}/upload/image", base_url.trim_end_matches('/'));
    let resp = ureq::post(&url)
        .set(
            "Content-Type",
            &format!("multipart/form-data; boundary={boundary}"),
        )
        .timeout(std::time::Duration::from_secs(20))
        .send_bytes(&body)
        .map_err(|e| format!("上传图片到 ComfyUI 失败：{e}"))?;
    let raw = resp.into_string().unwrap_or_default();
    let val: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    val["name"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("ComfyUI 上传未返回文件名：{raw}"))
}

/// 查询 ComfyUI `/history/{prompt_id}`；若已完成则下载首张输出图并写入 CAS 资产库。
pub fn poll_result_to_cas(
    root: &Path,
    base_url: &str,
    prompt_id: &str,
) -> Result<Option<crate::design_db::DesignAssetMeta>, String> {
    yz_kernel::validate_credential_url(base_url, false)?;
    let url = format!("{}/history/{prompt_id}", base_url.trim_end_matches('/'));
    let resp = ureq::get(&url)
        .timeout(std::time::Duration::from_secs(10))
        .call()
        .map_err(|e| format!("查询 ComfyUI 任务失败：{e}"))?;
    let raw = resp.into_string().unwrap_or_default();
    let val: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    let outputs = match val
        .get(prompt_id)
        .and_then(|v| v.get("outputs"))
        .and_then(|v| v.as_object())
    {
        Some(obj) => obj,
        None => return Ok(None),
    };
    for node_out in outputs.values() {
        if let Some(arr) = node_out.get("images").and_then(|v| v.as_array()) {
            if let Some(first) = arr.first() {
                let filename = first["filename"].as_str().unwrap_or("");
                if filename.is_empty() {
                    continue;
                }
                let subfolder = first["subfolder"].as_str().unwrap_or("");
                let img_type = first["type"].as_str().unwrap_or("output");
                let view_url = format!(
                    "{}/view?filename={}&subfolder={}&type={}",
                    base_url.trim_end_matches('/'),
                    filename,
                    subfolder,
                    img_type
                );
                let img_resp = ureq::get(&view_url)
                    .timeout(std::time::Duration::from_secs(30))
                    .call()
                    .map_err(|e| format!("下载 ComfyUI 输出图失败：{e}"))?;
                let mut reader = img_resp.into_reader();
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(&mut reader, &mut bytes)
                    .map_err(|e| format!("读取 ComfyUI 图片流失败：{e}"))?;
                let meta = crate::design_db::import_asset_bytes(root, &bytes, filename)?;
                return Ok(Some(meta));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn health_reports_unreachable_honestly() {
        let status = check_health("http://127.0.0.1:9");
        assert!(!status.reachable);
        assert!(status.message.contains("未检测到 ComfyUI"));
    }

    #[test]
    fn controlnet_and_sam2_builders_produce_expected_nodes() {
        let cn = build_controlnet_prompt("香水海报", "depth", "ref.png", 1024, 1024);
        assert_eq!(
            cn["2"]["inputs"]["control_net_name"],
            "control_v11f1p_sd15_depth.pth"
        );
        let sam = build_sam2_segment_prompt("bottle.png", "perfume bottle");
        assert_eq!(sam["2"]["class_type"], "SAM2Segment");
    }

    #[test]
    fn submit_prompt_posts_to_comfy_and_reads_prompt_id() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let body = r#"{"prompt_id":"cid-123"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            // 优雅关闭：先发 FIN 再读到 EOF，避免并发负载下客户端读到 RST（10054）。
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let mut drain = [0u8; 512];
            while let Ok(n) = stream.read(&mut drain) {
                if n == 0 {
                    break;
                }
            }
        });
        let id = submit_prompt(
            &format!("http://{addr}"),
            build_sam2_segment_prompt("a.png", "cat"),
        )
        .unwrap_or_else(|e| panic!("submit failed: {e}"));
        assert_eq!(id, "cid-123");
    }
}

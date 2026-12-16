use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

use yz_kernel::{AspectRatio, BridgeProvider, ImageJobRequest, ImageOperation, ImageProvider};

/// 1x1 PNG（用于 fake 响应中的 b64_json）
const ONE_PX_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

fn png_bytes() -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(ONE_PX_PNG_B64)
        .unwrap()
}

/// 起一个极简 fake 媒体桥：验证请求路径与鉴权头，返回固定 JSON。
fn spawn_fake_bridge() -> (String, std::sync::mpsc::Receiver<(String, String)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();

    thread::spawn(move || {
        // 不限次数地接受连接：`take(2)` 那种写法在「一次请求恰好开了两条 TCP」时
        // 会让后面那次请求直接没服务器可连（实测过偶发失败）。线程随测试进程退出而结束。
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut buf = Vec::new();
            let mut chunk = [0u8; 1024];
            // 读到请求头结束（\r\n\r\n），残留 bytes 忽略（body 很小）
            loop {
                let n = stream.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            let request = String::from_utf8_lossy(&buf);
            let line = request.lines().next().unwrap_or("").to_string();
            let token = request
                .lines()
                .find(|line| line.to_ascii_lowercase().starts_with("x-bridge-token:"))
                .map(|line| line.trim().to_string())
                .unwrap_or_default();
            let _ = tx.send((line, token));

            let body = format!(
                r#"{{"created":1,"data":[{{"b64_json":"{ONE_PX_PNG_B64}"}}],"job_id":"fake"}}"#
            );
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
            // 写完不能马上 drop：Windows 上 close 时如果还有未读的入站数据，内核会发 RST，
            // 客户端就会偶发「你的主机中的软件中止了一个已建立的连接 (os error 10053)」。
            // 先关闭写方向（干净的 FIN），再把入站读到 EOF 再放手；带超时防客户端不关。
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(300)));
            let mut drain = [0u8; 256];
            loop {
                match stream.read(&mut drain) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => continue,
                }
            }
        }
    });

    (format!("http://{addr}"), rx)
}

fn request(operation: ImageOperation) -> ImageJobRequest {
    ImageJobRequest {
        operation,
        prompt: "雪山与红房子".to_owned(),
        source_image: if operation == ImageOperation::Edit {
            Some(std::path::PathBuf::from("tests/fixtures/source.png"))
        } else {
            None
        },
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
fn bridge_generate_calls_generations_with_token() {
    let (url, rx) = spawn_fake_bridge();
    let provider = BridgeProvider::new(url, "secret-token");
    assert!(provider.is_configured());
    assert!(provider.is_connected());

    // edit 也需要源图可读：先写临时 png
    let dir = std::env::temp_dir().join(format!("yz-bridge-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let source = dir.join("source.png");
    std::fs::write(&source, png_bytes()).unwrap();
    let mut req = request(ImageOperation::Edit);
    req.source_image = Some(source);

    let bytes = provider.edit(&req).expect("edit should succeed");
    assert_eq!(bytes, png_bytes());

    let (line, token) = rx.recv().expect("server should record request");
    assert!(
        line.starts_with("POST /v1/images/edits"),
        "实际请求: {line}"
    );
    assert_eq!(token, "X-Bridge-Token: secret-token");

    let bytes = provider
        .generate(&request(ImageOperation::Generate))
        .expect("generate ok");
    assert_eq!(bytes, png_bytes());
    let (line, token) = rx.recv().expect("server should record request");
    assert!(
        line.starts_with("POST /v1/images/generations"),
        "实际请求: {line}"
    );
    assert_eq!(token, "X-Bridge-Token: secret-token");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn bridge_not_configured_without_token() {
    let provider = BridgeProvider::new("http://127.0.0.1:1", "");
    assert!(!provider.is_configured());
    assert!(!provider.is_connected());
}

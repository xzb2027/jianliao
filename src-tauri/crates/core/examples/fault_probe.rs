// 会话分片故障注入探针（临时工具，不参与发布）
// 目的：在独立测试目录里构造各种损坏的分片文件，验证「一个坏分片不会影响其它会话」
// 运行：cargo run --release --example fault_probe -p jianlian-core

use serde_json::json;
use std::path::PathBuf;

fn main() {
    let dir = PathBuf::from(std::env::temp_dir()).join("jianlian_fault_probe");
    jianlian_core::store::set_data_dir_override(dir.clone());

    let sd = dir.join("sessions");
    let _ = std::fs::remove_dir_all(&sd);
    std::fs::create_dir_all(&sd).expect("创建测试目录失败");

    // 两个正常会话
    jianlian_core::store::session_put("ok_a", &json!({"id":"ok_a","title":"正常A","messages":[{"role":"user","content":"hi"}]}))
        .expect("写 ok_a 失败");
    jianlian_core::store::session_put("ok_b", &json!({"id":"ok_b","title":"正常B","messages":[]}))
        .expect("写 ok_b 失败");

    // 各种坏法
    let bads: Vec<(&str, Vec<u8>)> = vec![
        ("bad_truncated.json", r#"{"id":"bad_truncated","title":"截断"#.as_bytes().to_vec()),
        ("bad_binary.json", vec![0u8, 255, 19, 55, 0, 1, 2]),
        ("bad_empty.json", Vec::new()),
        ("bad_array.json", b"[1,2,3]".to_vec()),
        ("bad_string.json", b"\"just a string\"".to_vec()),
        ("bad_null.json", b"null".to_vec()),
        ("bad_noid.json", r#"{"title":"没有 id"}"#.as_bytes().to_vec()),
        ("bad_idtype.json", br#"{"id":{"nested":1}}"#.to_vec()),
        ("bad_huge.json", vec![b'{'; 8 * 1024 * 1024]),
        ("ok_a_copy.json", r#"{"id":"ok_a","title":"重复 id 副本"}"#.as_bytes().to_vec()),
        // 非 json 后缀应被忽略
        ("notes.txt", b"should be ignored".to_vec()),
        // 隐藏文件应被忽略
        (".ok_a.json.lock", b"stale lock".to_vec()),
    ];
    for (name, bytes) in &bads {
        std::fs::write(sd.join(name), bytes).expect("写坏样本失败");
    }

    let t0 = std::time::Instant::now();
    let loaded = jianlian_core::store::sessions_load_all();
    let elapsed = t0.elapsed();

    println!("load elapsed = {:?}", elapsed);
    println!("loaded count = {}", loaded.len());
    for v in &loaded {
        println!("  id={:?} title={:?}", v.get("id"), v.get("title"));
    }

    let has_a = loaded.iter().any(|v| v.get("id").and_then(|x| x.as_str()) == Some("ok_a"));
    let has_b = loaded.iter().any(|v| v.get("id").and_then(|x| x.as_str()) == Some("ok_b"));
    let bad_leaked: Vec<String> = loaded
        .iter()
        .filter_map(|v| v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string()))
        .filter(|id| id.starts_with("bad_"))
        .collect();
    let dup_a = loaded
        .iter()
        .filter(|v| v.get("id").and_then(|x| x.as_str()) == Some("ok_a"))
        .count();

    println!();
    println!("正常会话 A 加载 = {}", has_a);
    println!("正常会话 B 加载 = {}", has_b);
    println!("坏分片泄漏到结果 = {:?}", bad_leaked);
    println!("重复 id(ok_a) 出现次数 = {}", dup_a);

    let all_valid_id = loaded
        .iter()
        .all(|v| v.get("id").and_then(|x| x.as_str()).map(|s| !s.is_empty()).unwrap_or(false));
    println!("结果里每个 id 都是非空字符串 = {}", all_valid_id);
    assert!(all_valid_id, "结果里出现非字符串或空的 id");
    assert_eq!(loaded.len(), 2, "应只剩 2 个不重复的正常会话，实际 {}", loaded.len());

    assert!(has_a, "正常会话 A 丢失");
    assert!(has_b, "正常会话 B 丢失");
    assert!(bad_leaked.is_empty(), "坏分片被当成会话加载了: {:?}", bad_leaked);
    println!();
    println!("PASS: 坏分片全部被跳过，正常会话不受影响");
}

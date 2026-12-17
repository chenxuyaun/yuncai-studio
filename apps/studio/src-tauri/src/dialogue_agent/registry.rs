use super::*;

// ── 工具注册表（显式白名单 + Schema 契约） ────────────────────────────────

/// 对话智能体的工具清单。**唯一事实源是同目录的 `tool_registry.json`**：
/// 编译时用 `include_str!` 内嵌，首次使用时解析一次并缓存。
///
/// 改工具定义只改 JSON；字段与 [`ToolSpec`] 一一对应（camelCase）。
/// 内嵌内容由下面的测试保证能解析、名字唯一、schema 结构合法，所以运行时解析失败只可能是开发期错误。
const TOOL_REGISTRY_JSON: &str = include_str!("tool_registry.json");

fn registry() -> &'static [ToolSpec] {
    static REGISTRY: std::sync::OnceLock<Vec<ToolSpec>> = std::sync::OnceLock::new();
    REGISTRY.get_or_init(|| {
        serde_json::from_str(TOOL_REGISTRY_JSON).unwrap_or_else(|err| {
            panic!("内嵌的 tool_registry.json 无法解析为 ToolSpec 列表：{err}")
        })
    })
}

pub fn tool_registry() -> Vec<ToolSpec> {
    registry().to_vec()
}

pub(super) fn find_tool_spec(name: &str) -> Option<ToolSpec> {
    registry().iter().find(|t| t.name == name).cloned()
}

pub(super) fn validate_tool_args(spec: &ToolSpec, args: &Value) -> Result<(), String> {
    let obj = args
        .as_object()
        .ok_or_else(|| format!("工具 {} 参数必须是 JSON 对象", spec.name))?;
    let props = spec
        .input_schema
        .get("properties")
        .and_then(|v| v.as_object());

    // 拒绝未在 schema 中声明的多余字段（防参数注入）
    if let Some(prop_map) = props {
        for key in obj.keys() {
            if !prop_map.contains_key(key) {
                return Err(format!("工具 {} 不接受未声明参数: {}", spec.name, key));
            }
        }
    }

    if let Some(reqs) = spec.input_schema.get("required").and_then(|v| v.as_array()) {
        for req in reqs {
            if let Some(key) = req.as_str() {
                if !obj.contains_key(key) {
                    return Err(format!("工具 {} 缺少必填参数: {}", spec.name, key));
                }
            }
        }
    }

    if let Some(prop_map) = props {
        for (key, val) in obj {
            let Some(schema) = prop_map.get(key) else {
                continue;
            };
            if schema.get("type").and_then(|t| t.as_str()) == Some("string") {
                let s = val
                    .as_str()
                    .ok_or_else(|| format!("工具 {} 参数 {} 必须是字符串", spec.name, key))?;
                let char_len = s.trim().chars().count();
                if let Some(min_len) = schema.get("minLength").and_then(|m| m.as_u64()) {
                    if char_len < min_len as usize {
                        return Err(format!(
                            "工具 {} 参数 {} 长度不能少于 {} 个字符",
                            spec.name, key, min_len
                        ));
                    }
                }
                if let Some(max_len) = schema.get("maxLength").and_then(|m| m.as_u64()) {
                    if s.chars().count() > max_len as usize {
                        return Err(format!(
                            "工具 {} 参数 {} 超过最大长度 {}",
                            spec.name, key, max_len
                        ));
                    }
                }
                if let Some(enum_vals) = schema.get("enum").and_then(|e| e.as_array()) {
                    if !enum_vals.iter().any(|ev| ev.as_str() == Some(s)) {
                        return Err(format!(
                            "工具 {} 参数 {} 值「{}」不在允许范围内",
                            spec.name, key, s
                        ));
                    }
                }
            } else if schema.get("type").and_then(|t| t.as_str()) == Some("integer") {
                let n = val
                    .as_u64()
                    .ok_or_else(|| format!("工具 {} 参数 {} 必须是非负整数", spec.name, key))?;
                if let Some(min_v) = schema.get("minimum").and_then(|m| m.as_u64()) {
                    if n < min_v {
                        return Err(format!(
                            "工具 {} 参数 {} 不能小于 {}",
                            spec.name, key, min_v
                        ));
                    }
                }
                if let Some(max_v) = schema.get("maximum").and_then(|m| m.as_u64()) {
                    if n > max_v {
                        return Err(format!(
                            "工具 {} 参数 {} 不能大于 {}",
                            spec.name, key, max_v
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod registry_json_tests {
    use super::*;

    #[test]
    fn tool_names_are_unique() {
        let mut seen = std::collections::HashSet::new();
        for t in registry() {
            assert!(seen.insert(t.name.as_str()), "重复的工具名：{}", t.name);
        }
    }

    #[test]
    fn schemas_are_well_formed() {
        for t in registry() {
            let input = &t.input_schema;
            assert_eq!(
                input.get("type").and_then(|v| v.as_str()),
                Some("object"),
                "{} 的 inputSchema.type 必须是 object",
                t.name
            );
            let props = input.get("properties").and_then(|v| v.as_object());
            if let Some(reqs) = input.get("required").and_then(|v| v.as_array()) {
                for r in reqs {
                    let key = r
                        .as_str()
                        .unwrap_or_else(|| panic!("{} 的 required 里有非字符串项", t.name));
                    assert!(
                        props.is_some_and(|p| p.contains_key(key)),
                        "{} 的必填参数 {key} 没有在 properties 里声明",
                        t.name
                    );
                }
            }
            assert!(
                t.output_schema.is_object(),
                "{} 的 outputSchema 必须是对象",
                t.name
            );
        }
    }

    #[test]
    fn approval_flags_are_consistent() {
        for t in registry() {
            match t.executor {
                ToolExecutor::Readonly => {
                    assert!(
                        t.read_only,
                        "只读执行器工具 {} 必须标为 readOnly=true",
                        t.name
                    );
                    assert!(!t.requires_approval, "只读工具 {} 不应要求审批", t.name);
                }
                ToolExecutor::Write => {
                    assert!(
                        !t.read_only,
                        "写执行器工具 {} 必须标为 readOnly=false",
                        t.name
                    );
                    assert!(t.requires_approval, "写工具 {} 必须要求审批", t.name);
                }
                ToolExecutor::Handoff => {
                    assert!(!t.read_only, "交接工具 {} 必须标为 readOnly=false", t.name);
                    assert!(!t.requires_approval, "交接工具 {} 不应要求审批", t.name);
                }
            }
        }
    }

    #[test]
    fn executor_defaults_from_read_only_and_parses_explicit_values() {
        let sample = |read_only: bool, executor: Option<&str>| {
            let mut obj = json!({
                "name": "sample_tool",
                "title": "示例工具",
                "description": "desc",
                "mediaScope": "text",
                "readOnly": read_only,
                "costHint": "free",
                "cancellable": false,
                "requiresApproval": !read_only,
                "errorCategory": "none",
                "recoverableBehavior": "retry",
                "inputSchema": { "type": "object", "properties": {} },
                "outputSchema": { "type": "object", "properties": {} }
            });
            if let Some(ex) = executor {
                obj["executor"] = json!(ex);
            }
            serde_json::from_value::<ToolSpec>(obj)
        };

        assert_eq!(sample(true, None).unwrap().executor, ToolExecutor::Readonly);
        assert_eq!(sample(false, None).unwrap().executor, ToolExecutor::Write);
        assert_eq!(
            sample(false, Some("handoff")).unwrap().executor,
            ToolExecutor::Handoff
        );
        assert!(sample(false, Some("bogus")).is_err());

        let handoff = find_tool_spec("handoff_to_bot").expect("handoff_to_bot 应在注册表内");
        assert_eq!(handoff.executor, ToolExecutor::Handoff);
    }
}

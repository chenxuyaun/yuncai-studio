/**
 * 模型中心：添加 / 编辑一组服务。
 *
 * 类型决定这组模型能干什么（只有对话模型会被 harness 用上）；
 * 其余字段就是接口地址、模型名、密钥。
 */
import { Loader2, RefreshCw, Save } from "lucide-react";

import type { ModelForm } from "../../hooks/use-model-providers.hook";
import { MODEL_KINDS, kindMeta } from "../../lib/model-kinds";

type Props = {
  busy: boolean;
  catalog: string[];
  editingId: string | null;
  form: ModelForm;
  onCancel: () => void;
  onPullCatalog: () => void;
  onSave: () => void;
  onUpdate: (patch: Partial<ModelForm>) => void;
};

const inputClass =
  "h-8 w-full rounded-[6px] border border-hairline bg-canvas px-2 text-[12px] text-fg outline-none focus:border-brand";

export function ModelProviderForm({
  busy,
  catalog,
  editingId,
  form,
  onCancel,
  onPullCatalog,
  onSave,
  onUpdate,
}: Props) {
  const meta = kindMeta(form.kind);

  return (
    <div className="flex flex-col gap-2.5">
      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-fg-muted">类型</span>
        <select
          value={form.kind}
          onChange={(event) => onUpdate({ kind: event.target.value as ModelForm["kind"] })}
          className={inputClass}
        >
          {MODEL_KINDS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <span className="text-[10px] text-fg-muted">{meta.hint}</span>
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-fg-muted">名称</span>
        <input
          value={form.name}
          onChange={(event) => onUpdate({ name: event.target.value })}
          placeholder="例：DeepSeek 官方"
          className={inputClass}
        />
        <span className="text-[10px] text-fg-muted">只是给你自己看的标签，随便起。</span>
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-fg-muted">接口地址</span>
        <input
          value={form.baseUrl}
          onChange={(event) => onUpdate({ baseUrl: event.target.value })}
          placeholder="https://api.deepseek.com/v1"
          spellCheck={false}
          className={`${inputClass} font-mono`}
        />
        <span className="text-[10px] text-fg-muted">
          OpenAI 兼容地址，填到 <code>/v1</code> 为止；不要带 <code>/chat/completions</code>。
        </span>
      </label>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] text-fg-muted">模型名</span>
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <input
            value={form.model}
            onChange={(event) => onUpdate({ model: event.target.value })}
            placeholder={`例：${meta.example}`}
            spellCheck={false}
            className={`${inputClass} min-w-0 flex-1 font-mono`}
          />
          <button
            className="flex h-8 shrink-0 items-center gap-1 rounded-[6px] border border-hairline px-2 text-[11px] text-fg-muted hover:text-fg disabled:opacity-40"
            disabled={busy || !form.baseUrl.trim()}
            onClick={onPullCatalog}
            title="用上面的地址和密钥请求一次模型列表"
          >
            {busy ? (
              <Loader2 size={12} strokeWidth={2} className="animate-spin" />
            ) : (
              <RefreshCw size={12} strokeWidth={1.8} />
            )}
            获取模型列表
          </button>
        </div>
        {catalog.length > 0 ? (
          <select
            className="h-8 w-full rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg"
            value={catalog.includes(form.model) ? form.model : ""}
            onChange={(event) => onUpdate({ model: event.target.value })}
            aria-label="选择模型"
          >
            <option value="">从 {catalog.length} 个模型里选</option>
            {catalog.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-[10px] text-fg-muted">
            可以手填；填错的话点「检测」会提示模型不存在。
          </span>
        )}
      </div>

      {form.kind === "speech" ? (
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-fg-muted">朗读模型（可选）</span>
          <input
            value={form.modelTts}
            onChange={(event) => onUpdate({ modelTts: event.target.value })}
            placeholder="留空 = 与上面的模型相同"
            spellCheck={false}
            className={`${inputClass} font-mono`}
            data-model-tts
          />
          <span className="text-[10px] text-fg-muted">
            语音服务常常「识别一个模型、合成另一个模型」（例：转写 SenseVoice、朗读 CosyVoice2）。留空就沿用上面的模型。
          </span>
        </label>
      ) : null}
      <label className="flex flex-col gap-1">
        <span className="text-[11px] text-fg-muted">密钥</span>
        <input
          type="password"
          value={form.key}
          onChange={(event) => onUpdate({ key: event.target.value })}
          placeholder={editingId ? "留空表示不修改" : "粘贴 API Key"}
          autoComplete="off"
          spellCheck={false}
          className={inputClass}
        />
        <span className="text-[10px] text-fg-muted">
          只写进 Windows 凭据管理器（YunZhang/Model/&lt;id&gt;），不会保存在配置文件里。
        </span>
      </label>

      <div className="mt-1 flex items-center gap-2">
        <button
          className="flex h-8 items-center gap-1.5 rounded-[6px] bg-brand px-3 text-[12px] text-white hover:bg-brand-hover disabled:opacity-50"
          disabled={busy}
          onClick={onSave}
        >
          {busy ? <Loader2 size={13} strokeWidth={2} className="animate-spin" /> : <Save size={13} strokeWidth={1.8} />}
          {editingId ? "保存修改" : "添加服务"}
        </button>
        {editingId && (
          <button
            className="h-8 rounded-[6px] border border-hairline px-3 text-[12px] text-fg-muted hover:text-fg"
            onClick={onCancel}
          >
            取消编辑
          </button>
        )}
      </div>
    </div>
  );
}

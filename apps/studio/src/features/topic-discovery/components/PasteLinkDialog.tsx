import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, CheckCircle2, Link2, X } from "lucide-react";
import { BACKDROP_TRANSITION, DIALOG_SPRING } from "../../../redesign/utils/tactile-motion";
import { parsePlatformShareInput, type CreateManualTopicInput, type ParsedLinkPreview } from "../services/topicService";
import { TOPIC_CATEGORIES, type TopicCategory } from "../types/topic";

interface Props {
  open: boolean;
  onClose: () => void;
  onSaveTopic: (input: CreateManualTopicInput, startAnalysis: boolean) => Promise<{ ok: boolean; error?: string }>;
}

export function PasteLinkDialog({ open, onClose, onSaveTopic }: Props) {
  const [rawInput, setRawInput] = useState("");
  const [parsed, setParsed] = useState<ParsedLinkPreview | null>(null);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [category, setCategory] = useState<TopicCategory>("AI效率");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function handleParse() {
    const res = parsePlatformShareInput(rawInput);
    setParsed(res);
    setError(res.valid ? null : res.error ?? "解析失败");
    if (res.valid) {
      if (res.extractedTitleHint && !title.trim()) {
        setTitle(res.extractedTitleHint);
      }
    }
  }

  async function handleConfirm(startAnalysis: boolean) {
    if (!parsed?.valid || !parsed.platform) {
      setError("请先粘贴有效链接并点击「识别链接」");
      return;
    }
    if (!title.trim()) {
      setError("请填写或确认选题标题");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await onSaveTopic(
      {
        title: title.trim(),
        summary: summary.trim() || "通过粘贴平台链接导入的参考选题",
        category,
        platform: parsed.platform,
        originalUrl: parsed.normalizedUrl,
        notes: "由「粘贴链接拆解」导入；因平台权限限制未抓取实时互动数据。",
      },
      startAnalysis,
    );
    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? "保存失败");
      return;
    }
    setRawInput("");
    setParsed(null);
    setTitle("");
    setSummary("");
    onClose();
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={BACKDROP_TRANSITION}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17191D]/28 p-4 backdrop-blur-[2px]"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={DIALOG_SPRING}
            onClick={(e) => e.stopPropagation()}
            className="tactile-dialog relative z-10 w-full max-w-[520px] p-6 text-[#17191D]"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] bg-[#F5F4F1] text-[#17191D]">
                  <Link2 className="h-4 w-4 text-[#FF7545]" />
                </span>
                <div>
                  <h2 className="text-[17px] font-bold tracking-[-0.015em]">粘贴链接拆解</h2>
                  <p className="mt-0.5 text-[12px] text-[#777B83]">
                    支持粘贴抖音、小红书作品链接或手机端完整分享口令。
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="tactile-press grid h-8 w-8 place-items-center rounded-xl text-[#777B83] hover:bg-[#F5F4F1] hover:text-[#17191D]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[#525866]">作品链接或分享口令</label>
                <div className="flex gap-2">
                  <input
                    value={rawInput}
                    onChange={(e) => setRawInput(e.target.value)}
                    placeholder="https://www.douyin.com/... 或 https://www.xiaohongshu.com/..."
                    className="tactile-input h-10 flex-1 rounded-[12px] border border-black/[0.08] bg-[#FAF9F7] px-3 text-[13px]"
                  />
                  <button
                    type="button"
                    onClick={handleParse}
                    className="tactile-press h-10 shrink-0 rounded-[12px] bg-[#17191D] px-4 text-[12px] font-medium text-white hover:bg-[#24272D]"
                  >
                    识别链接
                  </button>
                </div>
              </div>

              <AnimatePresence>
              {parsed?.valid && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.985 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={DIALOG_SPRING}
                  className="space-y-3 rounded-[16px] border border-black/[0.07] bg-[#FAF9F7] p-3.5"
                >
                  <div className="flex items-start gap-2 text-[12px] text-[#525866]">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    <div>
                      <span className="font-semibold text-[#17191D]">
                        已识别为{parsed.platform === "douyin" ? "抖音" : "小红书"}链接
                      </span>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[#777B83]">{parsed.notice}</p>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#525866]">
                      选题标题 <span className="text-[#FF7545]">*</span>
                    </label>
                    <input
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="补充或确认原作品标题"
                      className="tactile-input h-9 w-full rounded-[10px] border border-black/[0.08] bg-white px-3 text-[12px]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#525866]">所属领域</label>
                      <select
                        value={category}
                        onChange={(e) => setCategory(e.target.value as TopicCategory)}
                        className="tactile-input h-9 w-full rounded-[10px] border border-black/[0.08] bg-white px-2.5 text-[12px]"
                      >
                        {TOPIC_CATEGORIES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[#525866]">内容要点（选填）</label>
                      <input
                        value={summary}
                        onChange={(e) => setSummary(e.target.value)}
                        placeholder="原片核心观点或钩子"
                        className="tactile-input h-9 w-full rounded-[10px] border border-black/[0.08] bg-white px-3 text-[12px]"
                      />
                    </div>
                  </div>
                </motion.div>
              )}
              </AnimatePresence>

              {error && (
                <div className="flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-[12px] text-rose-600">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="tactile-press h-9 rounded-[11px] border border-black/[0.08] px-4 text-[12px] font-medium text-[#525866] hover:bg-[#FAF9F7]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!parsed?.valid || saving}
                onClick={() => { void handleConfirm(false); }}
                className="tactile-press h-9 rounded-[11px] border border-black/[0.08] bg-white px-4 text-[12px] font-medium text-[#17191D] hover:bg-[#FAF9F7] disabled:opacity-45"
              >
                保存为我的选题
              </button>
              <button
                type="button"
                disabled={!parsed?.valid || saving}
                onClick={() => { void handleConfirm(true); }}
                className="tactile-press h-9 rounded-[11px] bg-[#17191D] px-4 text-[12px] font-medium text-white shadow-[0_2px_10px_rgba(23,25,29,0.16)] hover:bg-[#24272D] disabled:opacity-45"
              >
                保存并 AI 拆解
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

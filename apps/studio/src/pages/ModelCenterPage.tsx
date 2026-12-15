/**
 * 模型中心。
 *
 * 管理各种类型的模型服务：对话、文生图、图生图、视频、向量、重排、语音。
 * 只有**对话模型**会被 harness 拿去跑任务/评测；其余目前只是登记，
 * 出图仍走「设置 → 图片服务 / 火山方舟」。
 */
import { CheckCircle2, Cpu, RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { ImageChannels } from "../components/models/image-channels.component";
import { ModelProviderForm } from "../components/models/model-provider-form.component";
import { ModelProviderList } from "../components/models/model-provider-list.component";
import { useModelProviders } from "../hooks/use-model-providers.hook";
import type { ModelKind } from "../lib/api";
import { MODEL_KINDS, kindMeta } from "../lib/model-kinds";

export function ModelCenterPage() {
  const center = useModelProviders();
  const [tab, setTab] = useState<ModelKind>("chat");
  const [view, setView] = useState<"catalog" | "channels">("catalog");
  const providers = center.providers.filter((provider) => (provider.kind ?? "chat") === tab);
  const defaultProvider = center.providers.find((provider) => provider.id === center.defaultId) ?? null;
  const meta = kindMeta(tab);

  return (
    <div className="flex-1 overflow-auto px-6 py-5">
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5">
        <header>
          <div className="flex items-center gap-2">
            <Cpu size={18} strokeWidth={1.6} className="text-brand" />
            <h1 className="text-[16px] font-semibold text-fg">模型中心</h1>
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">
            <span className="text-fg">对话模型</span>给 harness 跑任务和评测；
            文生图 / 图生图 / 视频 / 向量 / 重排目前只做登记；
            语音模型从 M1 拟人助理起有消费方（转写 + 朗读）。
            一组服务 = 类型 + 接口地址 + 模型名 + 密钥。
          </p>
        </header>

        {/* 视图切换：模型目录 / 出图通道 */}
        <div className="flex items-center gap-2">
          {(
            [
              ["catalog", "模型目录"],
              ["channels", "出图通道"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              onClick={() => setView(value)}
              className={`rounded-[6px] px-3 py-1 text-[12px] ${
                view === value ? "bg-brand text-white" : "text-fg-muted hover:bg-surface hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {view === "channels" && (
          <>
            <section className="rounded-lg border border-hairline bg-surface px-4 py-3 text-[11px] leading-relaxed text-fg-muted">
              出图通道是「谁来画」：本地媒体桥（自己的 worker）或火山方舟（云端）。优先级：
              <span className="text-fg">模型目录里的图片服务 → 火山方舟 → 本地媒体桥 → 演示图</span>。
            </section>
            <ImageChannels />
          </>
        )}

        {view === "catalog" && (
          <>
        {/* 类型切换 */}
        <div className="flex flex-wrap items-center gap-1">
          {MODEL_KINDS.map((item) => {
            const count = center.providers.filter((provider) => (provider.kind ?? "chat") === item.id).length;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setTab(item.id);
                  center.resetForm(item.id);
                }}
                title={item.hint}
                className={`rounded-full px-3 py-1 text-[11px] ${
                  tab === item.id
                    ? "bg-brand-soft text-brand"
                    : "text-fg-muted hover:bg-surface hover:text-fg"
                }`}
              >
                {item.label} {count}
              </button>
            );
          })}
          <button
            className="ml-auto flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg"
            onClick={() => void center.load()}
          >
            <RefreshCw size={12} strokeWidth={1.8} />
            刷新
          </button>
        </div>

        {/* 当前默认（只对对话模型有意义） */}
        {tab === "chat" && (
          <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
            <div className="flex items-center gap-1.5 text-[11px] text-fg-muted">
              <CheckCircle2 size={13} strokeWidth={1.6} className="text-emerald-600" />
              当前默认服务
            </div>
            {defaultProvider ? (
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-[13px] font-medium text-fg">{defaultProvider.name}</span>
                <span className="font-mono text-[11px] text-fg-muted">{defaultProvider.model}</span>
                <span className="font-mono text-[10px] text-fg-muted/80">{defaultProvider.baseUrl}</span>
                {!defaultProvider.hasKey && (
                  <span className="rounded-full bg-amber-50 dark:bg-amber-950/45 px-1.5 py-0.5 text-[9px] text-amber-700 dark:text-amber-300">
                    未配密钥：需要鉴权的服务会失败（本地网关通常不需要）
                  </span>
                )}
              </div>
            ) : (
              <div className="mt-1 flex items-center gap-1.5 text-[12px] text-amber-700 dark:text-amber-300">
                <TriangleAlert size={13} strokeWidth={1.7} />
                还没有对话模型 —— 先加一组，否则 harness 只能用环境变量里的默认值。
              </div>
            )}
          </section>
        )}

        {/* 当前类型的用途说明 */}
        <section className="rounded-lg border border-hairline bg-surface px-4 py-3 text-[11px] leading-relaxed text-fg-muted">
          <span className="text-fg">{meta.label}：</span>
          {meta.hint}
          {meta.usedBy === "none" && (
            <span className="ml-1 text-amber-700 dark:text-amber-300">（云章还没有对应功能，这里只是登记）</span>
          )}
          {(meta.id === "image" || meta.id === "edit" || meta.id === "video") && (
            <span className="ml-1">实际出图仍以「设置 → 火山方舟 / 图片服务」为准。</span>
          )}
        </section>

        {/* 列表 */}
        <section className="flex flex-col gap-2">
          <h2 className="text-[13px] font-medium text-fg">{meta.label}</h2>
          <ModelProviderList
            busy={center.busy}
            defaultId={center.defaultId}
            imageId={center.imageId}
            onEdit={center.edit}
            onMakeDefault={(id) => void center.makeDefault(id)}
            onRemove={(id) => void center.remove(id)}
            onTest={(id) => void center.test(id)}
            onUseForImage={
              meta.id === "image" || meta.id === "edit"
                ? (id) => void center.useForImage(id)
                : undefined
            }
            providers={providers}
            showDefaultAction={meta.usedBy === "harness"}
          />
          {center.notice && (
            <div
              className={`rounded-[6px] border px-3 py-2 text-[11px] leading-relaxed ${
                center.notice.kind === "ok"
                  ? "border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300"
                  : "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300"
              }`}
            >
              {center.notice.text}
            </div>
          )}
        </section>

        {/* 表单 */}
        <section className="rounded-lg border border-hairline px-4 py-3">
          <h2 className="text-[13px] font-medium text-fg">
            {center.editingId ? "编辑服务" : `添加一组${meta.label}`}
          </h2>
          <p className="mb-3 mt-0.5 text-[11px] text-fg-muted">
            支持任何 OpenAI 兼容接口（DeepSeek 官方、火山方舟、本地网关等）。
          </p>
          <ModelProviderForm
            busy={center.busy}
            catalog={center.catalog}
            editingId={center.editingId}
            form={center.form}
            onCancel={() => center.resetForm(center.form.kind)}
            onPullCatalog={() => void center.pullCatalog()}
            onSave={() => void center.save()}
            onUpdate={center.update}
          />
        </section>

        {/* 说明 */}
        <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
          <h2 className="text-[12px] font-medium text-fg">这些设置会用在哪</h2>
          <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4 text-[11px] leading-relaxed text-fg-muted">
            <li>任务页「下单」和「评估套件」：自动用默认对话模型的地址、模型名和密钥。</li>
            <li>单次对比模型：在评估弹窗里填「模型覆盖」，只影响那一次运行。</li>
            <li>对话模型之外的类别目前只登记；出图去「出图通道」或直接用目录里的图片服务。</li>
          </ul>
        </section>
          </>
        )}
      </div>
    </div>
  );
}




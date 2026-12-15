/**
 * 模型中心：服务列表。
 *
 * 一行 = 一组服务（接口地址 + 模型名 + 密钥）。只负责展示与回调。
 */
import type { ModelProvider } from "../../lib/api";

type Props = {
  busy: boolean;
  defaultId: string;
  onEdit: (provider: ModelProvider) => void;
  onMakeDefault: (id: string) => void;
  onRemove: (id: string) => void;
  onTest: (id: string) => void;
  providers: ModelProvider[];
  /** 只有对话模型能当 harness 的默认服务。 */
  showDefaultAction: boolean;
  /** 当前出图用的那组（只在图片类里显示）。 */
  imageId?: string;
  onUseForImage?: (id: string) => void;
};

export function ModelProviderList({
  busy,
  defaultId,
  imageId,
  onEdit,
  onMakeDefault,
  onRemove,
  onTest,
  onUseForImage,
  providers,
  showDefaultAction,
}: Props) {
  if (providers.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-hairline bg-surface px-4 py-6 text-center">
        <div className="text-[12px] text-fg">还没有配置服务</div>
        <div className="mt-1 text-[11px] leading-relaxed text-fg-muted">
          harness 会退回环境变量里的默认值，通常跑不通。用下面的表单加一组：填接口地址、模型名和密钥即可。
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {providers.map((provider) => {
        const isDefault = provider.id === defaultId;
        return (
          <div
            key={provider.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-hairline bg-surface px-3 py-2.5"
          >
            <div className="min-w-0 flex-1 basis-[55%]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[12px] font-medium text-fg">{provider.name}</span>
                {isDefault && (
                  <span className="rounded-full bg-brand-soft px-1.5 py-0.5 text-[9px] text-brand">
                    默认
                  </span>
                )}
                {onUseForImage && provider.id === imageId && (
                  <span className="rounded-full bg-emerald-50 dark:bg-emerald-950/45 px-1.5 py-0.5 text-[9px] text-emerald-700 dark:text-emerald-300">
                    出图中
                  </span>
                )}
                {!provider.hasKey && (
                  <span className="rounded-full bg-amber-50 dark:bg-amber-950/45 px-1.5 py-0.5 text-[9px] text-amber-700 dark:text-amber-300">
                    未配密钥
                  </span>
                )}
              </div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-fg-muted">
                {provider.model} · {provider.baseUrl}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2 text-[10px]">
              <button
                className="text-fg-muted hover:text-fg disabled:opacity-40"
                disabled={busy}
                onClick={() => onTest(provider.id)}
                title="用这组地址和密钥请求一次模型列表"
              >
                检测
              </button>
              {onUseForImage && (
                <button
                  className="text-fg-muted hover:text-fg disabled:opacity-40"
                  disabled={busy || provider.id === imageId}
                  onClick={() => onUseForImage(provider.id)}
                  title="设为出图使用的服务（文生图 / 图生图）"
                >
                  用于出图
                </button>
              )}
              {showDefaultAction && (
                <button
                  className="text-fg-muted hover:text-fg disabled:opacity-40"
                  disabled={busy || isDefault}
                  onClick={() => onMakeDefault(provider.id)}
                  title="设为默认后，harness 下单和评测都用这组"
                >
                  设为默认
                </button>
              )}
              <button
                className="text-fg-muted hover:text-fg disabled:opacity-40"
                disabled={busy}
                onClick={() => onEdit(provider)}
                title="载入到下面的表单修改（密钥留空表示不改）"
              >
                编辑
              </button>
              <button
                className="text-destructive hover:opacity-80 disabled:opacity-40"
                disabled={busy}
                onClick={() => onRemove(provider.id)}
                title="删除这组服务（同时删除它的密钥）"
              >
                删除
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}





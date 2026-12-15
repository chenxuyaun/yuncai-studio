import { Component, type ErrorInfo, type ReactNode } from "react";
import { describeError, isChunkLoadError } from "./page-error-utils";

type PageErrorBoundaryProps = {
  /** 当前页面 id，用于错误提示与「重新加载页面」按钮的 key。 */
  pageId: string;
  /** 点击「返回首页」时调用（由宿主传入导航回调）。 */
  onBackHome: () => void;
  children: ReactNode;
};

type PageErrorBoundaryState = {
  error: Error | null;
};

/**
 * 问题 21：页面级错误边界。懒加载子页渲染/加载抛错时不再把整个桌面拖垮，
 * 只在内容区显示可恢复卡片：重试（仅限非 chunk 加载错误）/ 返回首页 / 整页刷新。
 */
export class PageErrorBoundary extends Component<PageErrorBoundaryProps, PageErrorBoundaryState> {
  state: PageErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): PageErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(describeError(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // 保留控制台痕迹便于定位，但不向上抛出（React 已处理）。
    console.error(`[PageErrorBoundary:${this.props.pageId}]`, error, info.componentStack);
  }

  componentDidUpdate(prevProps: PageErrorBoundaryProps): void {
    // 切换到其他页面时自动清掉上一次的错误状态。
    if (prevProps.pageId !== this.props.pageId && this.state.error) {
      this.setState({ error: null });
    }
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }
    const chunkBroken = isChunkLoadError(error);
    return (
      <div className="page-error-panel" role="alert">
        <strong>页面出错了</strong>
        <p className="page-error-message">{describeError(error)}</p>
        <div className="page-error-actions">
          {chunkBroken ? (
            // chunk 加载失败时 React lazy 会缓存失败结果，原地重试没有意义，只能整页刷新。
            <button type="button" className="page-error-btn page-error-btn-primary" onClick={() => window.location.reload()}>
              重新加载应用
            </button>
          ) : (
            <button type="button" className="page-error-btn page-error-btn-primary" onClick={this.retry}>
              重试
            </button>
          )}
          <button type="button" className="page-error-btn" onClick={this.props.onBackHome}>
            返回首页
          </button>
        </div>
      </div>
    );
  }
}

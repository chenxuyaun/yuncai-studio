/**
 * 画布上的浮层：预览、提示条、画布列表、历史抽屉、run 抽屉。
 *
 * 从 CanvasPage 抽出来，状态仍由页面持有（打开/关闭的开关都在页面）。
 */
import { BoardListPanel } from "./BoardListPanel";
import { HistoryDrawer } from "./HistoryDrawer";
import { RunDrawer } from "./RunDrawer";
import type { useCanvasActions } from "../../hooks/use-canvas-actions.hook";
import type { useCanvasDocument } from "../../hooks/use-canvas-document.hook";
import type { useCanvasInteraction } from "../../hooks/use-canvas-interaction.hook";

export function CanvasOverlays({
  setNotice,
  boardListOpen,
  setBoardListOpen,
  historyOpen,
  setHistoryOpen,
  runsOpen,
  setRunsOpen,
  nextImportOrigin,
  document,
  interaction,
  actions,
}: {
  setNotice: (message: string | null) => void;
  boardListOpen: boolean;
  setBoardListOpen: (open: boolean) => void;
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  runsOpen: boolean;
  setRunsOpen: (open: boolean) => void;
  nextImportOrigin: Parameters<typeof RunDrawer>[0]["origin"];
  document: ReturnType<typeof useCanvasDocument>;
  interaction: ReturnType<typeof useCanvasInteraction>;
  actions: ReturnType<typeof useCanvasActions>;
}) {
  return (
    <>
      {document.notice && (
        <div className="absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-[6px] border border-hairline bg-surface px-3 py-1.5 text-[11px] text-fg shadow">
          {document.notice}
          <button className="ml-2 text-fg-muted" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}
      {/* 写盘失败：红条常驻（不自动消失），「已保存」式提示绝不能对失败撒谎 */}
      {document.error && (
        <div className="absolute left-1/2 top-28 z-30 flex -translate-x-1/2 items-start gap-2 rounded-[6px] border border-red-300 bg-red-50 dark:bg-red-950/45 px-3 py-1.5 text-[11px] leading-relaxed text-red-700 dark:text-red-300 shadow">
          <span className="max-w-[420px]">{document.error}</span>
          <button
            className="shrink-0 text-red-400 hover:text-red-600"
            onClick={document.dismissError}
          >
            ×
          </button>
        </div>
      )}

      {boardListOpen && (
        <BoardListPanel
          current={document.boardName}
          onSwitch={(name) => {
            void document.switchBoard(name);
            setBoardListOpen(false);
          }}
          onCreate={(name) => {
            void document.createBoardNamed(name);
            setBoardListOpen(false);
          }}
          onClose={() => setBoardListOpen(false)}
        />
      )}

      {historyOpen && (
        <HistoryDrawer
          onAdd={(items) => {
            actions.addHistoryImages(items);
            setHistoryOpen(false);
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      {runsOpen && (
        <RunDrawer
          origin={nextImportOrigin}
          onImport={(nodes, edges) => {
            document.commit({
              ...document.boardRef.current,
              nodes: [...document.boardRef.current.nodes, ...nodes],
              edges: [...document.boardRef.current.edges, ...edges],
            });
            interaction.setSelected(new Set(nodes.slice(0, 1).map((node) => node.id)));
            setRunsOpen(false);
            setNotice(`已导入 run：${nodes.length} 个节点`);
          }}
          onClose={() => setRunsOpen(false)}
        />
      )}
    </>
  );
}


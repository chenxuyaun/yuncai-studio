/**
 * 画布文档层：当前是哪张画布、内容、保存、撤销/重做、画布增删改。
 *
 * 页面只关心「怎么显示和交互」，板子本身的生命周期都收在这里。
 * 撤销栈只留 50 步（内存里存的是 JSON 快照，太大没意义）。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  boards as listBoards,
  createBoard,
  flushSave,
  loadBoard,
  saveBoard,
  scheduleSave,
  setSaveErrorHandler,
} from "../lib/canvasStore";
import { createEmptyBoard, type CanvasBoard } from "../lib/canvasTypes";

const STORAGE_KEY_LAST = "canvas:last";
const HISTORY_LIMIT = 50;

export type CanvasDocument = ReturnType<typeof useCanvasDocument>;

export function useCanvasDocument() {
  const [boardName, setBoardName] = useState<string>(
    () => window.localStorage.getItem(STORAGE_KEY_LAST) ?? "默认",
  );
  const [board, setBoard] = useState<CanvasBoard>(() => createEmptyBoard("默认"));
  const [boardNames, setBoardNames] = useState<string[]>(["默认"]);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const boardRef = useRef(board);
  boardRef.current = board;
  const nameRef = useRef(boardName);
  nameRef.current = boardName;
  const undoRef = useRef<CanvasBoard[]>([]);
  const redoRef = useRef<CanvasBoard[]>([]);

  // 防抖链路上的写失败没有调用方可 return：注册处理器，错误进界面而不是进黑洞。
  // StudioPage 与 CanvasPage 互斥挂载（App 路由保证），同一时间只有一个处理器。
  useEffect(() => {
    setSaveErrorHandler((path, message) => {
      setError(`画布保存失败（${path}）：${message}`);
    });
    return () => {
      void flushSave();
      setSaveErrorHandler(null);
    };
  }, []);

  /** 深拷贝一份快照（避免撤销后原对象被就地改）。 */
  const snapshot = (source: CanvasBoard): CanvasBoard =>
    JSON.parse(JSON.stringify(source)) as CanvasBoard;

  const refreshNames = useCallback(async () => {
    setBoardNames(await listBoards());
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      await refreshNames();
      const { board: loaded, fresh } = await loadBoard(boardName);
      if (!alive) return;
      setBoard(loaded);
      setReady(true);
      if (fresh) {
        const failure = await saveBoard(boardName, loaded);
        if (failure && alive) setError(`新建画布没能落盘：${failure}`);
        await refreshNames();
        setNotice(`已新建画布「${boardName}」`);
      }
    })();
    return () => {
      alive = false;
      // 切画布/卸载前把没写完的落盘（旧 board 的待写内容不能写到新板子上）
      void flushSave();
    };
    // 只在挂载/切换画布时加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardName]);

  /** 把当前内容压进撤销栈（重做栈同时清空）。 */
  const pushHistory = useCallback((source: CanvasBoard) => {
    undoRef.current.push(snapshot(source));
    if (undoRef.current.length > HISTORY_LIMIT) undoRef.current.shift();
    redoRef.current = [];
    setUndoDepth(undoRef.current.length);
    setRedoDepth(0);
  }, []);

  /**
   * 提交一次画布变更：自动记一步撤销 + 触发保存。
   *
   * @param next {CanvasBoard} 变更后的画布
   * @param immediate {boolean} true = 立刻写盘（拖拽结束、导出前等）
   */
  const commit = useCallback(
    (next: CanvasBoard, immediate = false) => {
      pushHistory(boardRef.current);
      setBoard(next);
      scheduleSave(nameRef.current, next, immediate);
    },
    [pushHistory],
  );

  const clearSelection = () => {
    /* 由页面注入；保持 hook 不依赖选中态 */
  };

  const undo = useCallback((): boolean => {
    const previous = undoRef.current.pop();
    if (!previous) return false;
    redoRef.current.push(snapshot(boardRef.current));
    setBoard(previous);
    scheduleSave(nameRef.current, previous, true);
    setUndoDepth(undoRef.current.length);
    setRedoDepth(redoRef.current.length);
    return true;
  }, []);

  const redo = useCallback((): boolean => {
    const next = redoRef.current.pop();
    if (!next) return false;
    undoRef.current.push(snapshot(boardRef.current));
    setBoard(next);
    scheduleSave(nameRef.current, next, true);
    setUndoDepth(undoRef.current.length);
    setRedoDepth(redoRef.current.length);
    return true;
  }, []);

  const switchBoard = async (name: string) => {
    const failure = await flushSave();
    // 落盘失败就停在原画布上：带着没写出去的修改去加载另一张板子，
    // 下一次保存只会把半份内容盖在旧数据上 —— 宁可让用户重试也不能悄悄丢。
    if (failure) {
      setError(`切换前没能保存当前画布：${failure}。已留在「${boardName}」，可手动重试。`);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY_LAST, name);
    setBoardName(name);
  };

  const createBoardNamed = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const failureBefore = await flushSave();
    if (failureBefore) {
      setError(`新建前没能保存当前画布：${failureBefore}。已留在「${boardName}」。`);
      return;
    }
    const failure = await createBoard(trimmed);
    if (failure) {
      setError(`新建画布失败：${failure}`);
      return;
    }
    await refreshNames();
    window.localStorage.setItem(STORAGE_KEY_LAST, trimmed);
    setBoardName(trimmed);
    setNotice(`已新建画布「${trimmed}」`);
  };

  const renameBoard = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === boardName) return;
    const failureBefore = await flushSave();
    if (failureBefore) {
      setError(`重命名前没能保存当前画布：${failureBefore}。已留在「${boardName}」。`);
      return;
    }
    const failure = await saveBoard(trimmed, { ...board, title: trimmed });
    if (failure) {
      setError(`重命名失败：${failure}`);
      return;
    }
    await refreshNames();
    window.localStorage.setItem(STORAGE_KEY_LAST, trimmed);
    setBoardName(trimmed);
    setNotice(`已重命名为「${trimmed}」`);
  };

  const removeBoard = async () => {
    if (boardNames.length <= 1) {
      setNotice("至少保留一个画布");
      return;
    }
    const failure = await flushSave();
    if (failure) {
      setError(`删除前没能保存当前画布：${failure}。已留在「${boardName}」。`);
      return;
    }
    const next = boardNames.find((name) => name !== boardName)!;
    window.localStorage.setItem(STORAGE_KEY_LAST, next);
    setBoardName(next);
    setNotice(`已切换到「${next}」（旧文档未物理删除，账本只增不删）`);
  };

  const saveNow = async () => {
    await flushSave();
    // 以最终这一次为准：queued 的内容是同板更新前的子集，最后写成功 = 盘上是全的。
    const failure = await saveBoard(boardName, boardRef.current);
    if (failure) {
      setError(`保存失败：${failure}`);
      return;
    }
    setError(null);
    setNotice("已保存");
  };

  return {
    board,
    boardName,
    boardNames,
    boardRef,
    clearSelection,
    commit,
    createBoardNamed,
    error,
    dismissError: () => setError(null),
    historySizes: { undo: undoDepth, redo: redoDepth },
    nameRef,
    notice,
    pushHistory,
    ready,
    redo,
    refreshNames,
    removeBoard,
    renameBoard,
    saveNow,
    setBoard,
    setNotice,
    snapshot,
    switchBoard,
    undo,
  };
}


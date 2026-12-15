/**
 * 资产库状态：加载 / 新增 / 修改 / 删除 / 导入图片，每次改动都落 library.json。
 *
 * 保存失败不吞：`error` 会显示在页面上，列表仍保留在内存（用户还能复制/导出，
 * 但下一次刷新会丢），提示文案明确写清楚。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  loadAssets,
  saveAssets,
  type Asset,
} from "../lib/assets";

export function useAssets() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<Asset[]>([]);

  /**
   * 保存串行化：连续改动会排队，且**只写最新一份**。
   *
   * 为什么要这样：以前每次 apply 都直接 `void saveAssets(next)`，
   * 快速连点两次（或「新增」后立刻「改名」）会同时发两份写请求；
   * 先发的那份如果后落地，就把新数据盖回旧的（P2-9）。
   */
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef<Asset[] | null>(null);

  const flush = useCallback(() => {
    const snapshot = pending.current;
    if (!snapshot) return;
    pending.current = null;
    saveChain.current = saveChain.current.then(async () => {
      try {
        await saveAssets(snapshot);
        // 只有"没有更新的改动排队"时才清掉错误提示，避免把真实失败盖掉。
        if (!pending.current) setError(null);
      } catch (cause) {
        setError(`资产库保存失败：${cause}`);
      }
    });
  }, []);

  const apply = useCallback(
    (next: Asset[]) => {
      ref.current = next;
      setAssets(next);
      // 只记最新一份，等上一份写完再落盘 → 后写的一定是最新数据。
      pending.current = next;
      flush();
    },
    [flush],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const loaded = await loadAssets();
      ref.current = loaded;
      setAssets(loaded);
      setError(null);
    } catch (cause) {
      setError(`资产库读取失败：${cause}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => window.clearTimeout(t);
  }, [refresh]);

  const add = useCallback(
    (asset: Asset) => apply([asset, ...ref.current]),
    [apply],
  );

  const update = useCallback(
    (id: string, patch: Partial<Asset>) => {
      const next = ref.current.map((asset) =>
        asset.id === id ? { ...asset, ...patch, updatedAt: new Date().toISOString() } : asset,
      );
      apply(next);
    },
    [apply],
  );

  const remove = useCallback(
    (id: string) => apply(ref.current.filter((asset) => asset.id !== id)),
    [apply],
  );

  const removeMany = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const drop = new Set(ids);
      apply(ref.current.filter((asset) => !drop.has(asset.id)));
    },
    [apply],
  );

  return { add, assets, error, loading, refresh, remove, removeMany, update };
}

export type AssetsState = ReturnType<typeof useAssets>;

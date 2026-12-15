/**
 * 模型中心的数据层。
 *
 * 一组「服务」= 接口地址 + 模型名 + 密钥，另外带一个类型（对话 / 图片）。\n * 只有「对话模型」参与 harness 的默认服务；图片模型只是登记，出图仍走设置里的图片服务。
 * 密钥存 Windows 凭据管理器（YunZhang/Model/<id>），配置文件里只有非机密字段。
 */
import { useCallback, useEffect, useState } from "react";

import {
  deleteModelProvider,
  fetchModelCatalog,
  modelProviders,
  saveModelProvider,
  setDefaultModelProvider,
  setImageProvider,
  testModelProvider,
  type ModelKind,
  type ModelProvider,
  type ModelProvidersState,
} from "../lib/api";

export type ModelForm = {
  kind: ModelKind;
  name: string;
  baseUrl: string;
  model: string;
  /** 语音服务的朗读模型（可选，空=沿用 model）。 */
  modelTts: string;
  key: string;
};

export const EMPTY_FORM: ModelForm = {
  kind: "chat",
  name: "",
  baseUrl: "https://api.deepseek.com/v1",
  model: "",
  modelTts: "",
  key: "",
};

export type ModelCenter = ReturnType<typeof useModelProviders>;

export function useModelProviders() {
  const [state, setState] = useState<ModelProvidersState | null>(null);
  const [form, setForm] = useState<ModelForm>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await modelProviders();
      if (next) setState(next);
    } catch {
      /* 浏览器预览没有 Tauri 命令：保持空列表 */
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(t);
  }, [load]);

  const update = (patch: Partial<ModelForm>) => setForm((current) => ({ ...current, ...patch }));

  const resetForm = (kind: ModelKind = "chat") => {
    setForm({ ...EMPTY_FORM, kind });
    setEditingId(null);
    setCatalog([]);
    setNotice(null);
  };

  /** 把一行载入表单编辑（不回显密钥，留空表示不改）。 */
  const edit = (provider: ModelProvider) => {
    setEditingId(provider.id);
    setForm({
      kind: provider.kind ?? "chat",
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: provider.model,
      modelTts: provider.modelTts ?? "",
      key: "",
    });
    setCatalog([]);
    setNotice(null);
  };

  const save = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const next = await saveModelProvider({
        id: editingId,
        name: form.name.trim(),
        baseUrl: form.baseUrl.trim(),
        model: form.model.trim(),
        provider: "",
        kind: form.kind,
        key: form.key.trim() || undefined,
        // 只有语音服务有意义；其它类型传 undefined（保持原值/不写入）。
        modelTts: form.kind === "speech" ? form.modelTts.trim() : undefined,
        // 只有对话模型参与「默认服务」：图片模型不参与 harness
        makeDefault:
          form.kind === "chat" &&
          (!state || !state.providers.some((item) => item.kind !== "image")),
      });
      setState(next);
      setNotice({ kind: "ok", text: editingId ? "已保存修改" : "已添加服务" });
      setForm({ ...EMPTY_FORM, kind: form.kind });
      setEditingId(null);
      setCatalog([]);
    } catch (cause) {
      setNotice({ kind: "error", text: String(cause) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setNotice(null);
    try {
      setState(await deleteModelProvider(id));
      if (editingId === id) resetForm();
      setNotice({ kind: "ok", text: "已删除" });
    } catch (cause) {
      setNotice({ kind: "error", text: String(cause) });
    } finally {
      setBusy(false);
    }
  };

  const makeDefault = async (id: string) => {
    setBusy(true);
    try {
      setState(await setDefaultModelProvider(id));
      setNotice({ kind: "ok", text: "已设为默认服务" });
    } catch (cause) {
      setNotice({ kind: "error", text: String(cause) });
    } finally {
      setBusy(false);
    }
  };

  const test = async (id: string) => {
    setBusy(true);
    setNotice(null);
    // 用被检测那组自己的模型名，而不是表单里正在编辑的值
    const target = state?.providers.find((provider) => provider.id === id);
    try {
      const result = await testModelProvider(id);
      setNotice({
        kind: "ok",
        text: result.found
          ? `连通正常：服务返回 ${result.count} 个模型，包含「${target?.model ?? ""}」`
          : `连通正常：服务返回 ${result.count} 个模型，但列表里没有「${target?.model ?? ""}」`,
      });
    } catch (cause) {
      setNotice({ kind: "error", text: String(cause) });
    } finally {
      setBusy(false);
    }
  };

  /** 指定这组用于出图（文生图 / 图生图）。 */
  const useForImage = async (id: string) => {
    setBusy(true);
    setNotice(null);
    try {
      setState(await setImageProvider(id));
      setNotice({ kind: "ok", text: "已设为出图使用的服务" });
    } catch (cause) {
      setNotice({ kind: "error", text: String(cause) });
    } finally {
      setBusy(false);
    }
  };
  /** 用表单里的地址和密钥拉一次模型列表，供下拉选择。 */
  const pullCatalog = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await fetchModelCatalog(form.baseUrl.trim(), form.key.trim());
      setCatalog(result.models);
      if (result.models.length > 0 && !result.models.includes(form.model)) {
        update({ model: result.models[0] });
      }
      setNotice({
        kind: "ok",
        text: result.count > 0 ? `拉到 ${result.count} 个模型，可在下拉里选` : "服务返回了空列表",
      });
    } catch (cause) {
      setCatalog([]);
      setNotice({ kind: "error", text: String(cause) });
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    catalog,
    editingId,
    edit,
    form,
    load,
    makeDefault,
    notice,
    providers: state?.providers ?? [],
    defaultId: state?.defaultId ?? "",
    imageId: state?.imageId ?? "",
    pullCatalog,
    remove,
    resetForm,
    save,
    setNotice,
    test,
    update,
    useForImage,
  };
}






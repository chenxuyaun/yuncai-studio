/**
 * 下单弹窗的全部状态与副作用：草稿、工作区自动命名、模板库加载、校验与提交。
 *
 * 组件只负责摆放；这里保证 l 行为与拆分前一致（打开时重置、模板回退、Ctrl+Enter 提交）。
 */
import { useEffect, useRef, useState } from "react";

import { getAppInfo, harnessOrder, harnessTemplates, type HarnessTemplate } from "../lib/api";
import { ORDER_TEMPLATE_CATEGORIES, ORDER_TEMPLATES } from "../lib/orderTemplates";
import {
  ACCEPTANCE_TEMPLATE,
  acceptanceProblem,
  errorText,
  groupTemplates,
  homeFromDataDir,
  slugFromGoal,
  stamp,
  validateOrder,
} from "../lib/order-form.service";

export function useOrderForm(
  open: boolean,
  initialBody: string | undefined,
  initialWorkspace: string | undefined,
  onPlaced: (dir: string | null) => void,
  onOpenChange: (open: boolean) => void,
) {
  const [goal, setGoal] = useState("");
  const [bodyEdited, setBodyEdited] = useState(false);
  const [workspace, setWorkspace] = useState("");
  const [workspaceTouched, setWorkspaceTouched] = useState(false);
  const [rounds, setRounds] = useState("4");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [home, setHome] = useState<string>("C:\\Users\\<用户名>");
  const [templates, setTemplates] = useState<HarnessTemplate[]>(ORDER_TEMPLATES);
  const [templateCategories, setTemplateCategories] = useState<string[]>([
    ...ORDER_TEMPLATE_CATEGORIES,
  ]);
  const [templateSource, setTemplateSource] = useState<"server" | "local">("local");
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const fallbackSlug = useRef(`task-${stamp()}`);

  // 打开时重置表单，并从桌面壳拿真实用户目录（浏览器预览拿不到，保留占位符）。
  // initialBody / initialWorkspace 供别的页面带着草稿打开；不传就是原来的默认值。
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const draftBody = initialBody ?? "";
    const draftWorkspace = (initialWorkspace ?? "").trim();
    fallbackSlug.current = `task-${stamp()}`;
    Promise.resolve().then(() => {
      if (ctrl.signal.aborted) return;
      setGoal(draftBody);
      setBodyEdited(false);
    setRounds("4");
    setError(null);
    setBusy(false);
    setWorkspaceTouched(draftWorkspace.length > 0);
    setHome("C:\\Users\\<用户名>");
      setWorkspace(draftWorkspace || `C:\\Users\\<用户名>\\harness-ws\\${fallbackSlug.current}`);
    });
    getAppInfo()
      .then((info) => {
        const detected = homeFromDataDir(info?.dataDir);
        if (!ctrl.signal.aborted && detected) setHome(detected);
      })
      .catch(() => {
        /* 浏览器预览没有 Tauri 命令：占位符会提示用户自己改 */
      });
    return () => {
      ctrl.abort();
    };
  }, [open, initialBody, initialWorkspace]);

  // 用户没动过工作区时，跟着任务正文第一行自动命名。中文标题 → 时间戳。
  useEffect(() => {
    if (!open || workspaceTouched) return;
    const slug = slugFromGoal(goal) || fallbackSlug.current;
    setWorkspace(`${home}\\harness-ws\\${slug}`);
  }, [open, goal, home, workspaceTouched]);

  // 模板库：打开弹窗时读服务端 /api/templates；失败 / 为空 / 版本太旧都回退内置模板，
  // 面板底部如实注明「本地模板（服务端不可用）」。
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    void Promise.resolve().then(() => {
      if (ctrl.signal.aborted) return;
      setTemplatesLoading(true);
      return harnessTemplates()
        .then((catalog) => {
          if (ctrl.signal.aborted) return;
          if (catalog) {
            setTemplates(catalog.templates);
            setTemplateCategories(catalog.categories);
            setTemplateSource("server");
          } else {
            setTemplates(ORDER_TEMPLATES);
            setTemplateCategories([...ORDER_TEMPLATE_CATEGORIES]);
            setTemplateSource("local");
          }
        })
        .catch(() => {
          if (ctrl.signal.aborted) return;
          setTemplates(ORDER_TEMPLATES);
          setTemplateCategories([...ORDER_TEMPLATE_CATEGORIES]);
          setTemplateSource("local");
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setTemplatesLoading(false);
        });
    });
    return () => {
      ctrl.abort();
    };
  }, [open]);

  const problem = goal.trim() ? acceptanceProblem(goal) : null;
  const templateGroups = groupTemplates(templates, templateCategories);

  const focusAreaAt = (caret: number) => {
    requestAnimationFrame(() => {
      const area = areaRef.current;
      if (!area) return;
      area.focus();
      area.setSelectionRange(caret, caret);
    });
  };

  /** 套用模板：覆盖正文。用户手改过的话先确认，避免悄悄吃掉他的字。 */
  const applyTemplate = (template: HarnessTemplate) => {
    if (bodyEdited && goal.trim() && !window.confirm("当前正文已经改过，套用模板会覆盖它。继续？")) {
      return;
    }
    setGoal(template.body);
    setBodyEdited(false);
    setError(null);
    focusAreaAt(template.body.length);
  };

  /** 老行为：在光标处只补一个验收块，不动正文其余部分。 */
  const insertAcceptanceBlock = () => {
    const area = areaRef.current;
    const start = area?.selectionStart ?? goal.length;
    const end = area?.selectionEnd ?? goal.length;
    const next = goal.slice(0, start) + ACCEPTANCE_TEMPLATE + goal.slice(end);
    setGoal(next);
    setError(null);
    focusAreaAt(start + ACCEPTANCE_TEMPLATE.length);
  };

  const submit = async () => {
    if (busy) return;
    setError(null);
    const checked = validateOrder(goal, workspace, rounds);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    try {
      const result = await harnessOrder({
        goal: checked.goal,
        workspace: checked.workspace,
        maxRounds: checked.maxRounds,
      });
      if (result?.error) {
        setError(result.error);
        return;
      }
      onPlaced(result?.dir ?? null);
      onOpenChange(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return {
    goal,
    setGoal,
    setBodyEdited,
    workspace,
    setWorkspace,
    setWorkspaceTouched,
    rounds,
    setRounds,
    error,
    busy,
    home,
    templateGroups,
    templateSource,
    templateCount: templates.length,
    templatesLoading,
    areaRef,
    problem,
    applyTemplate,
    insertAcceptanceBlock,
    submit,
  };
}

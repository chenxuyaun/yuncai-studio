import { describe, expect, it } from "vitest";
import {
  classifyDesktopActionRisk,
  executePlannedDesktopAction,
  parsePlannedDesktopAction,
  parsePlannedDesktopActions,
  projectCaptureNormToGlobal,
  resolveDesktopActionTarget,
} from "./desktop-agent";

describe("Windows 全桌面 Computer-Use 规划器与安全门禁（方案 B）", () => {
  it("解析归一化坐标点击并安全钳制到 0..1000 范围", () => {
    const parsed = parsePlannedDesktopAction(
      '```json\n{"thought":"点击剪映开始创作","summary":"点击开始创作","action":"click","x":1250,"y":-15,"doubleClick":true}\n```',
    );
    expect(parsed.action).toBe("click");
    expect(parsed.x).toBe(1000);
    expect(parsed.y).toBe(0);
    expect(parsed.doubleClick).toBe(true);
  });

  it("解析窗口切换、文本输入与快捷键指令", () => {
    const focus = parsePlannedDesktopAction(
      '{"thought":"切到剪映","summary":"聚焦剪映窗口","action":"focus_window","windowTitle":"剪映"}',
    );
    expect(focus.action).toBe("focus_window");
    expect(focus.windowTitle).toBe("剪映");

    const hk = parsePlannedDesktopAction(
      '{"thought":"粘贴路径","summary":"按下 Ctrl+V","action":"hotkey","keys":["ctrl","v"]}',
    );
    expect(hk.action).toBe("hotkey");
    expect(hk.keys).toEqual(["ctrl", "v"]);

    const mv = parsePlannedDesktopAction(
      '{"thought":"把微信移到右屏","summary":"移动微信窗口到右屏","action":"move_window","windowTitle":"微信","x":560,"y":120}',
    );
    expect(mv.action).toBe("move_window");
    expect(mv.windowTitle).toBe("微信");
    expect(mv.x).toBe(560);
  });

  it("对高危发布、删除、支付与 Alt+F4 快捷键强制拦截等待人工确认", async () => {
    expect(
      classifyDesktopActionRisk({
        action: "click",
        x: 500,
        y: 800,
        thought: "准备发送消息",
        summary: "点击确认发送消息",
      }).requiresApproval,
    ).toBe(true);

    expect(
      classifyDesktopActionRisk({
        action: "hotkey",
        keys: ["Alt", "F4"],
        thought: "关闭窗口",
        summary: "关闭当前程序",
      }).requiresApproval,
    ).toBe(true);

    expect(
      classifyDesktopActionRisk({
        action: "click",
        x: 300,
        y: 200,
        thought: "点击导入素材按钮",
        summary: "点击导入按钮",
      }).requiresApproval,
    ).toBe(false);

    const outcome = await executePlannedDesktopAction({
      action: {
        action: "click",
        x: 500,
        y: 900,
        thought: "点击最终发布",
        summary: "点击发布按钮",
      },
      approved: false,
    });
    expect(outcome.status).toBe("paused");
    expect(outcome.pauseReason).toBe("approval");
  });

  it("支持单轮多步连招 actions 数组解析并限制最多 4 步", () => {
    const batch = parsePlannedDesktopActions(
      '{"thought":"搜索并发送","actions":[{"summary":"点击搜索框","action":"click","refId":"@u3"},{"summary":"粘贴名称","action":"paste","text":"文件传输助手","pressEnter":true},{"summary":"等待结果","action":"wait"},{"summary":"点击聊天","action":"click","refId":"u9"},{"summary":"超出上限应截断","action":"done"}]}',
    );
    expect(batch).toHaveLength(4);
    expect(batch[0].refId).toBe("u3");
    expect(batch[1].action).toBe("paste");
    expect(batch[1].pressEnter).toBe(true);
    expect(batch[3].refId).toBe("u9");
  });

  it("优先命中 UIA 控件中心全局坐标，无 refId 时按单窗截屏矩形精准投影到双屏虚拟桌面", () => {
    const screenshot = {
      dataUrl: "data:image/jpeg;base64,test",
      screenWidth: 960,
      screenHeight: 880,
      activeWindow: "微信",
      scope: "active_window",
      captureRect: { left: -1440, top: 100, width: 960, height: 880 },
      virtualRect: { left: -1920, top: 0, width: 3840, height: 1080 },
      elements: [
        {
          refId: "u7",
          name: "发送",
          controlType: "Button",
          xNorm: 900,
          yNorm: 920,
          widthNorm: 80,
          heightNorm: 40,
          globalXNorm: 350.5,
          globalYNorm: 842.2,
        },
      ],
    };

    const byRef = resolveDesktopActionTarget(
      { action: "click", refId: "u7", thought: "", summary: "点发送" },
      screenshot,
    );
    expect(byRef.globalX).toBeCloseTo(350.5, 2);
    expect(byRef.globalY).toBeCloseTo(842.2, 2);
    expect(byRef.displayX).toBe(900);
    expect(byRef.matchedElement?.name).toBe("发送");

    const projected = projectCaptureNormToGlobal(500, 500, screenshot.captureRect, screenshot.virtualRect);
    expect(projected.x).toBeCloseTo(250, 1);
    expect(projected.y).toBeCloseTo(500, 1);
  });
});

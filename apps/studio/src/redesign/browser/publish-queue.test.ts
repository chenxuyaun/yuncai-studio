import { beforeEach, describe, expect, it } from "vitest";
import {
  createPublishQueueItem,
  enqueuePublishItems,
  generateSmartSchedule,
  parseLocalDateTime,
  pickCooldownSeconds,
  readPublishQueue,
  readQueueSettings,
  saveQueueSettings,
  sliceUnicodeSafe,
  validatePublishItem,
} from "./publish-queue";

const backing = new Map<string, string>();
beforeEach(() => {
  backing.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
  };
});

describe("发版排期队列：错峰排期、发前预检与冷却策略", () => {
  it("智能错峰排期自动避开凌晨 02:00~06:00 与整点拥堵，并严格遵守每日上限", () => {
    const fixedNow = new Date(2026, 10, 29, 20, 15, 0); // 2026-11-29 20:15
    const slots = generateSmartSchedule(9, { dailyCap: 3, now: fixedNow, staggerOffHour: true });
    expect(slots).toHaveLength(9);

    const perDay = new Map<string, number>();
    for (const s of slots) {
      const dt = parseLocalDateTime(s);
      expect(dt).not.toBeNull();
      expect(dt!.getTime()).toBeGreaterThanOrEqual(fixedNow.getTime() + 75 * 60 * 1000);
      // 严禁落在凌晨 02:00~06:00 与整点 :00
      expect(dt!.getHours()).toBeGreaterThanOrEqual(8);
      expect(dt!.getHours()).toBeLessThanOrEqual(22);
      expect(dt!.getMinutes()).not.toBe(0);
      const dayKey = s.slice(0, 10);
      perDay.set(dayKey, (perDay.get(dayKey) ?? 0) + 1);
    }
    for (const cnt of perDay.values()) {
      expect(cnt).toBeLessThanOrEqual(3);
    }
  });

  it("小红书发前规范预检准确拦截空图/超字数/非法定时窗口", () => {
    const now = new Date(2026, 10, 29, 20, 0, 0);
    const bad = createPublishQueueItem({
      title: "这是一个明显超过小红书二十个字上限的超长测试标题哦哦哦",
      body: "测试正文",
      files: [],
      platform: "xiaohongshu",
      mode: "scheduled",
      scheduledAt: "2026-11-29 20:20", // 不足 1 小时
    });
    const resBad = validatePublishItem(bad, now);
    expect(resBad.valid).toBe(false);
    expect(resBad.errors.some((e) => e.includes("素材"))).toBe(true);
    expect(resBad.errors.some((e) => e.includes("1 小时"))).toBe(true);
    expect(resBad.warnings.some((w) => w.includes("20 字上限"))).toBe(true);

    const good = createPublishQueueItem({
      title: "早睡失败小猫贴图🐾",
      body: "治愈系双格小猫",
      files: ["C:/a.png"],
      platform: "xiaohongshu",
      mode: "scheduled",
      scheduledAt: "2026-11-30 09:18",
    });
    const resGood = validatePublishItem(good, now);
    expect(resGood.valid).toBe(true);
    expect(resGood.errors).toHaveLength(0);
    expect(resGood.warnings).toHaveLength(0);
  });

  it("批量入队持久化自动去重并限制冷却安全区间", () => {
    const a = createPublishQueueItem({ title: "贴图1", files: ["C:/1.png"] });
    const dup = createPublishQueueItem({ title: "贴图1", files: ["C:/1.png"] });
    const b = createPublishQueueItem({ title: "贴图2", files: ["C:/2.png"] });
    enqueuePublishItems([a, dup, b]);
    expect(readPublishQueue()).toHaveLength(2);

    const saved = saveQueueSettings({
      dailyCap: 10, // 超出上限应钳位到 6
      cooldownMinSec: 5, // 低于安全下限应钳位到 20
      cooldownMaxSec: 12,
      defaultMode: "draft",
      avoidNightHours: true,
      staggerOffHour: true,
    });
    expect(saved.dailyCap).toBe(6);
    expect(saved.cooldownMinSec).toBe(20);
    expect(saved.cooldownMaxSec).toBeGreaterThanOrEqual(25);
    expect(readQueueSettings().dailyCap).toBe(6);

    const cd = pickCooldownSeconds(saved, 0.5);
    expect(cd).toBeGreaterThanOrEqual(saved.cooldownMinSec);
    expect(cd).toBeLessThanOrEqual(saved.cooldownMaxSec);

    // Emoji UTF-16 代理对裁切不可产生孤立代理项导致 serde_json 报错
    const emojiTitle = "今晚一定早睡 vs 凌晨两点半的我🌙🐱";
    const cut = sliceUnicodeSafe(emojiTitle, 20);
    expect(cut).toBe(emojiTitle);
    expect(() => JSON.stringify({ title: cut })).not.toThrow();
    expect(/[\uD800-\uDFFF]/.test(cut.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))).toBe(false);
  });
});

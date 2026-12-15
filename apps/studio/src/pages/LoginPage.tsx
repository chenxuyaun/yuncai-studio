import { useEffect, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Clapperboard,
  Eye,
  EyeOff,
  Film,
  KeyRound,
  Layers,
  LayoutGrid,
  Lock,
  Mail,
  Moon,
  Play,
  Scissors,
  Sparkles,
  Sun,
  Volume2,
  Zap,
} from "lucide-react";
import loginHero from "../assets/login-hero.jpg";
import yuncaiLogo from "../assets/yuncai-logo.jpg";
import { authAuthenticate, authForgot, authReset, inTauri } from "../lib/api";
import {
  getAccentPreset,
  loadSavedAccentId,
  loadSavedThemeMode,
  persistYuncaiTheme,
  YUNCAI_ACCENT_PRESETS,
  type YuncaiAccentId,
  type YuncaiThemeMode,
} from "../lib/theme-presets";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../redesign/utils/tactile-motion";

type AuthMode = "login" | "register" | "forgot";

const SHOWCASE_CARDS = [
  { icon: Sparkles, title: "AI 导演工作台", desc: "自然语言改片与时间线涟漪顺延" },
  { icon: LayoutGrid, title: "剧本与故事板", desc: "三幕结构规划 · 分场节拍设计" },
  { icon: Layers, title: "作品状态引擎", desc: "角色 / 场景 / 声音全局一致性" },
] as const;

/**
 * 结合 AI-Video-OS-v2.2 双栏展示结构与云章暖纸浅色视觉规范的登录页（100% 接入真实桌面认证）。
 */
export function LoginPage({ onDone }: { onDone: (email: string) => void }) {
  const [themeMode, setThemeMode] = useState<YuncaiThemeMode>(() => loadSavedThemeMode());
  const [accentId, setAccentId] = useState<YuncaiAccentId>(() => loadSavedAccentId());

  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const isDark = themeMode === "dark";
  const accent = getAccentPreset(accentId);

  useEffect(() => {
    persistYuncaiTheme(themeMode, accentId);
  }, [themeMode, accentId]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  function switchMode(next: AuthMode) {
    setMode(next);
    setMessage(null);
  }

  async function runAuth(action: () => Promise<{ email: string } | null>, okText?: string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      if (!result) {
        setMessage({ ok: false, text: "当前为浏览器预览模式，真实登录需要在桌面版运行" });
        return;
      }
      if (okText) setMessage({ ok: true, text: okText });
      onDone(result.email);
    } catch (cause) {
      setMessage({ ok: false, text: String(cause) });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendCode() {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setMessage({ ok: false, text: "请先输入注册邮箱" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await authForgot(cleanEmail);
      setCooldown(60);
      setMessage({
        ok: true,
        text: "如果该邮箱已注册，6 位验证码已发送（10 分钟内有效）",
      });
    } catch (cause) {
      setMessage({ ok: false, text: String(cause) });
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setMessage({ ok: false, text: "请输入邮箱地址" });
      return;
    }
    if (mode === "login") {
      if (!password) {
        setMessage({ ok: false, text: "请输入密码" });
        return;
      }
      void runAuth(() => authAuthenticate("login", cleanEmail, password));
      return;
    }
    if (mode === "register") {
      if (password.length < 8) {
        setMessage({ ok: false, text: "密码至少需要 8 位字符" });
        return;
      }
      if (password !== confirmPassword) {
        setMessage({ ok: false, text: "两次输入的密码不一致" });
        return;
      }
      void runAuth(() => authAuthenticate("register", cleanEmail, password), "注册成功，正在进入…");
      return;
    }
    if (!code.trim()) {
      setMessage({ ok: false, text: "请输入 6 位验证码" });
      return;
    }
    if (password.length < 8) {
      setMessage({ ok: false, text: "新密码至少需要 8 位字符" });
      return;
    }
    void runAuth(() => authReset(cleanEmail, code.trim(), password), "密码已重设，正在进入…");
  }

  const primaryBg = isDark
    ? accent.solidDark
    : accentId === "mono"
      ? "#17191D"
      : accent.solidLight;
  const primaryFg = isDark ? accent.fgOnDark : accent.fgOnLight;

  const outerBg = isDark ? "bg-[#0E1119] text-[#F3F4F6]" : "bg-[#F4F3F0] text-[#17191D]";
  const leftBg = isDark ? "bg-[#151923]" : "bg-[#FBF9F5]";
  const cardBg = isDark
    ? "bg-[#1B202D] ring-1 ring-white/10 shadow-[0_20px_50px_rgba(0,0,0,0.45)]"
    : "bg-white ring-1 ring-black/[0.06] shadow-[0_18px_48px_rgba(23,25,29,0.06)]";
  const rightStageBg = isDark
    ? "bg-gradient-to-br from-[#121622] via-[#171B2A] to-[#0E1119]"
    : "bg-gradient-to-br from-[#EFECE5] via-[#F7F5F1] to-[#ECE8DF]";
  const mutedText = isDark ? "text-[#929AAD]" : "text-[#6D7380]";
  const inputBg = isDark
    ? "bg-[#131722] text-[#F3F4F6] placeholder:text-[#666E80] ring-1 ring-white/10 focus:ring-white/30"
    : "bg-[#F4F3F0] text-[#17191D] placeholder:text-[#8E95A5] focus:bg-white focus:ring-2 focus:ring-[#17191D]/20";

  return (
    <div
      className={`min-h-screen w-full transition-colors duration-200 ${outerBg}`}
      style={{ fontFamily: '"Inter", "Noto Sans SC", "PingFang SC", "Segoe UI", sans-serif' }}
    >
      <div className="mx-auto grid min-h-screen max-w-[1380px] grid-cols-1 lg:grid-cols-[440px_1fr]">
        {/* 左栏：品牌 + 真实账号表单 */}
        <section
          className={`flex flex-col justify-between border-b px-6 py-7 sm:px-9 lg:border-r lg:border-b-0 ${
            isDark ? "border-white/8" : "border-black/[0.06]"
          } ${leftBg}`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <img
                src={yuncaiLogo}
                alt="云章 Logo"
                className="h-10 w-10 rounded-xl object-cover shadow-sm ring-1 ring-black/10"
              />
              <div>
                <div className="text-[15px] font-bold tracking-tight">云章 · AI Video OS</div>
                <div className={`text-[11px] ${mutedText}`}>AI 原生图文与影视制作操作系统</div>
              </div>
            </div>
          </div>

          <div className="my-auto py-6">
            <h1 className="text-[28px] font-bold leading-tight tracking-tight">
              {mode === "login"
                ? "欢迎回来"
                : mode === "register"
                  ? "创建账号"
                  : "重设密码"}
            </h1>
            <p className={`mt-1.5 text-[13px] ${mutedText}`}>
              {mode === "login"
                ? "登录云章工作室，开启新一代 AI 视频创作之旅"
                : mode === "register"
                  ? "使用邮箱注册，开启你的创作工作台"
                  : "输入注册邮箱，通过验证码重设登录密码"}
            </p>

            {/* 源码特性胶囊 */}
            <div className="mt-4 grid grid-cols-3 gap-2">
              {[
                { icon: Clapperboard, label: "AI 导演" },
                { icon: Zap, label: "高效制作" },
                { icon: Scissors, label: "多轨成片" },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.label}
                    className={`flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-[11.5px] font-medium ${
                      isDark ? "bg-white/5 text-white/85" : "bg-white text-[#17191D] ring-1 ring-black/6"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-[#FF7545]" aria-hidden />
                    <span className="truncate">{item.label}</span>
                  </div>
                );
              })}
            </div>

            {/* 表单卡片 */}
            <div className={`mt-5 rounded-[20px] p-5 ${cardBg}`}>
              {mode !== "forgot" && (
                <div
                  className={`relative mb-4 grid grid-cols-2 rounded-xl p-1 text-[12.5px] font-medium ${
                    isDark ? "bg-[#121622]" : "bg-[#F4F3F0]"
                  }`}
                >
                  {(
                    [
                      { id: "login", label: "账号登录" },
                      { id: "register", label: "注册账号" },
                    ] as const
                  ).map((t) => {
                    const active = mode === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => switchMode(t.id)}
                        className={`relative z-10 rounded-lg py-1.5 transition-colors ${
                          active
                            ? isDark
                              ? "text-white"
                              : "text-[#17191D]"
                            : mutedText
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="login-auth-mode"
                            transition={TACTILE_SPRING}
                            aria-hidden="true"
                            className={`pointer-events-none absolute inset-0 -z-10 rounded-lg shadow-sm ${
                              isDark ? "bg-[#262C3D]" : "bg-white"
                            }`}
                          />
                        )}
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-3">
                <div className="relative">
                  <Mail className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                  <input
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="邮箱地址"
                    className={`h-10 w-full rounded-xl pr-4 pl-10 text-[13px] outline-none transition-all ${inputBg}`}
                  />
                </div>

                <AnimatePresence initial={false}>
                  {mode === "forgot" && (
                    <motion.div
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={TOP_DRAWER_TRANSITION}
                      className="flex gap-2"
                    >
                      <div className="relative flex-1">
                        <KeyRound className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                        <input
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
                          placeholder="6 位数字验证码"
                          className={`h-10 w-full rounded-xl pr-3 pl-10 text-[13px] outline-none transition-all ${inputBg}`}
                        />
                      </div>
                      <button
                        type="button"
                        disabled={busy || !email.trim() || cooldown > 0}
                        onClick={() => {
                          void handleSendCode();
                        }}
                        className={`h-10 shrink-0 rounded-xl px-3 text-[12px] font-medium tabular-nums transition-colors disabled:opacity-45 ${
                          isDark
                            ? "bg-[#242A3B] text-slate-200 hover:bg-[#2F364B]"
                            : "bg-[#EAE8E2] text-[#17191D] hover:bg-[#DFDCD4]"
                        }`}
                      >
                        {cooldown > 0 ? `${cooldown}s` : "发送验证码"}
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>

                <div className="relative">
                  <Lock className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                  <input
                    type={showPassword ? "text" : "password"}
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === "forgot" ? "设置新密码（至少 8 位）" : "密码"}
                    className={`h-10 w-full rounded-xl pr-10 pl-10 text-[13px] outline-none transition-all ${inputBg}`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "隐藏密码" : "显示密码"}
                    className={`absolute top-1/2 right-3 -translate-y-1/2 p-1 ${mutedText}`}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                {mode === "register" && (
                  <div className="relative">
                    <Lock className={`pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                    <input
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="确认密码"
                      className={`h-10 w-full rounded-xl pr-4 pl-10 text-[13px] outline-none transition-all ${inputBg}`}
                    />
                  </div>
                )}

                {message && (
                  <p
                    className={`rounded-xl px-3 py-2 text-[12px] leading-relaxed ${
                      message.ok
                        ? isDark
                          ? "bg-emerald-500/10 text-emerald-300"
                          : "bg-emerald-50 text-emerald-700"
                        : isDark
                          ? "bg-rose-500/10 text-rose-300"
                          : "bg-rose-50 text-rose-600"
                    }`}
                  >
                    {message.text}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="tactile-press h-10 w-full rounded-xl text-[13.5px] font-semibold shadow-sm transition-opacity hover:opacity-92 disabled:opacity-50"
                  style={{ backgroundColor: primaryBg, color: primaryFg }}
                >
                  {busy
                    ? "处理中…"
                    : mode === "login"
                      ? "登录进入工作台 →"
                      : mode === "register"
                        ? "注册并进入 →"
                        : "重设密码并进入 →"}
                </button>
              </form>

              <div className="mt-4 flex items-center justify-between text-[11.5px]">
                {mode === "login" ? (
                  <button
                    type="button"
                    onClick={() => switchMode("forgot")}
                    className={`hover:underline ${mutedText}`}
                  >
                    忘记密码？
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => switchMode("login")}
                    className={`hover:underline ${mutedText}`}
                  >
                    返回登录
                  </button>
                )}
                <span className={mutedText}>
                  {inTauri ? "本地加密凭据保护" : "Web 预览模式"}
                </span>
              </div>
            </div>
          </div>

          <div className={`text-[11px] ${mutedText}`}>
            创作 · 探索 · 灵感 — 真实模型、FFmpeg 多轨合成与本地持久化就绪
          </div>
        </section>

        {/* 右栏：AI Video OS 「从创意到成片」展示舞台 */}
        <section
          className={`relative hidden flex-col justify-between overflow-hidden px-10 py-7 lg:flex ${rightStageBg}`}
        >
          {/* 右上角主题色点与明暗模式开关 */}
          <div className="flex items-center justify-between">
            <span
              className={`rounded-full px-3 py-1 text-[11px] font-medium ${
                isDark ? "bg-white/8 text-white/80" : "bg-white/80 text-[#17191D] ring-1 ring-black/6"
              }`}
            >
              AI Video OS · 暖纸创作台
            </span>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5" title="切换主题色">
                {YUNCAI_ACCENT_PRESETS.map((preset) => {
                  const active = preset.id === accentId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setAccentId(preset.id)}
                      title={preset.name}
                      aria-label={`主题色：${preset.name}`}
                      className={`h-3 w-3 rounded-full transition-transform ${
                        active ? "scale-115" : "opacity-55 hover:scale-105 hover:opacity-100"
                      }`}
                      style={{
                        backgroundColor: preset.swatch,
                        boxShadow: active
                          ? `0 0 0 2px ${isDark ? "#121622" : "#F4F3F0"}, 0 0 0 3.5px ${preset.swatch}`
                          : undefined,
                      }}
                    />
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setThemeMode((prev) => (prev === "dark" ? "light" : "dark"))}
                aria-label={isDark ? "切换浅色模式" : "切换深色模式"}
                className={`ml-1 grid h-8 w-8 place-items-center rounded-full transition-colors ${
                  isDark
                    ? "bg-white/8 text-slate-200 hover:bg-white/15"
                    : "bg-white text-[#17191D] shadow-sm ring-1 ring-black/6 hover:bg-white/80"
                }`}
              >
                {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {/* 核心展示标题 + 模拟工作台预览舞台 */}
          <div className="mx-auto my-auto w-full max-w-[760px]">
            <div className="text-center">
              <h2 className="text-[36px] font-bold tracking-tight">
                从创意到<span className="text-[#FF7545]">成片</span>
              </h2>
              <p className={`mx-auto mt-2 max-w-[520px] text-[13.5px] leading-relaxed ${mutedText}`}>
                集 AI 导演、三幕剧本、故事板分镜、作品世界状态引擎与 FFmpeg 真多轨剪辑于一体。
              </p>
            </div>

            {/* 居中拟物工作台展示卡 */}
            <div className="relative mt-7">
              <div className={`mx-auto max-w-[580px] rounded-[22px] p-3.5 ${cardBg}`}>
                <div className="mb-2 flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <Film className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                    AI Video OS · 导演监视台
                  </span>
                  <span className={`font-mono tabular-nums ${mutedText}`}>16:9 · 4K · 24fps</span>
                </div>
                <div className="relative aspect-video overflow-hidden rounded-2xl bg-[#17191D]">
                  <img
                    src={loginHero}
                    alt="AI Video OS 预览"
                    className="h-full w-full object-cover opacity-90"
                  />
                  <div className="absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-xl bg-black/65 px-3 py-1.5 text-[11px] text-white backdrop-blur-md">
                    <Play className="h-3.5 w-3.5 fill-current text-[#FF7545]" aria-hidden />
                    <span className="font-mono tabular-nums">01:24 / 03:30</span>
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
                      <div className="h-full w-[42%] rounded-full bg-[#FF7545]" />
                    </div>
                    <Volume2 className="h-3.5 w-3.5 text-white/80" aria-hidden />
                  </div>
                </div>

                {/* 简化时间线与双音轨波形 */}
                <div className="mt-2.5 grid grid-cols-4 gap-1.5">
                  {["#1 建立环境", "#2 主角登场", "#3 高潮推进", "#4 结尾落点"].map((s, idx) => (
                    <div
                      key={s}
                      className={`rounded-xl px-2 py-1.5 text-[10.5px] font-medium ${
                        idx === 1
                          ? "bg-[#17191D] text-white"
                          : isDark
                            ? "bg-white/6 text-white/75"
                            : "bg-[#F4F3F0] text-[#4B505B]"
                      }`}
                    >
                      {s}
                    </div>
                  ))}
                </div>
                <svg
                  viewBox="0 0 360 22"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  className="mt-2 h-5 w-full opacity-65"
                >
                  <path d="M0 11 H360" stroke="#7959F5" strokeOpacity="0.35" />
                  {Array.from({ length: 72 }, (_, i) => {
                    const h = 2 + ((Math.sin(i * 0.45) + 1) * 4 + (i % 3) * 1.4);
                    return (
                      <rect
                        key={i}
                        x={i * 5 + 1}
                        y={11 - h / 2}
                        width={2.5}
                        height={h}
                        rx={1}
                        fill={i < 34 ? "#FF7545" : "#7959F5"}
                      />
                    );
                  })}
                </svg>
              </div>

              {/* 浮动轻量标签 */}
              <div
                className={`absolute top-5 -left-2 hidden rounded-2xl px-3 py-2 text-[11px] xl:block ${cardBg}`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <Sparkles className="h-3.5 w-3.5 text-[#7959F5]" aria-hidden />
                  AI 导演
                </div>
                <div className={`mt-0.5 text-[10px] ${mutedText}`}>延长镜头自动顺延全轨</div>
              </div>
              <div
                className={`absolute right-0 bottom-12 hidden rounded-2xl px-3 py-2 text-[11px] xl:block ${cardBg}`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <Layers className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                  世界状态引擎
                </div>
                <div className={`mt-0.5 text-[10px] ${mutedText}`}>连续性与音画实时体检</div>
              </div>
            </div>
          </div>

          {/* 底部 3 张能力概览卡 */}
          <div className="grid grid-cols-3 gap-3">
            {SHOWCASE_CARDS.map((c) => {
              const Icon = c.icon;
              return (
                <div key={c.title} className={`rounded-2xl p-3.5 ${cardBg}`}>
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                    <Icon className="h-4 w-4 text-[#FF7545]" aria-hidden />
                    {c.title}
                  </div>
                  <p className={`mt-1 text-[11px] leading-relaxed ${mutedText}`}>{c.desc}</p>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

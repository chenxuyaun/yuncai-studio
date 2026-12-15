import { defineConfig } from "vitest/config";

// 独立的 vitest 配置：不加载 vite.config.ts（其 tailwind/react 插件与原生
// .node 二进制对 vitest 的配置打包不友好），单测只跑纯 TS 逻辑，无需 DOM。
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});

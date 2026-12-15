/** 「代码」分类的任务模板（完整正文，可直接下单）。 */
import type { OrderTemplate } from "./types";

export const CODE_TEMPLATES: OrderTemplate[] = [
  {
    id: "code-fix-test",
    category: "代码",
    title: "修好一个失败的测试",
    summary: "定位失败用例并做最小修改，验收 npm test 退出码为 0。",
    body: `# 修好一个失败的测试

## 目标
让当前工作区的测试重新全绿：只能改实现或测试里的错误假设，不允许删除、跳过或用 only 掩盖失败。

## 要做的
1. 先跑一遍测试，记录失败用例名与断言信息。
2. 读失败的测试和它调用的实现，判断是实现错了还是测试过期了。
3. 做最小修改；如果改测试，必须在完成说明里写清为什么原断言不再成立。
4. 再跑一次完整测试，确认没有引入新的失败。
5. 如果项目没有测试，就先补一个覆盖本次改动的最小测试，再让它通过。

## 验收标准
测试命令按项目实际脚本填写；下面的默认值假设是 npm 项目。
\`\`\`yaml acceptance
- id: tests
  kind: command
  cmd: npm test
  expect_exit: 0
\`\`\`
`,
  },
  {
    id: "code-rust-fn",
    category: "代码",
    title: "加一个函数并让 cargo test 通过",
    summary: "新增 slugify 与 4 个单测，验收 cargo test 和 cargo fmt --check。",
    body: `# 加一个函数并让 cargo test 通过

## 目标
在 Rust crate 里新增一个小而完整的公共函数，带单元测试，cargo test 与 cargo fmt --check 都通过。

## 要做的
1. 在库代码里新增 pub fn slugify(input: &str) -> String：
   - 小写化；空白与标点折叠成单个连字符；去掉首尾连字符；输入为空时返回空串。
2. 在同一个模块的 #[cfg(test)] 里补至少 4 个用例：普通句子、连续空格、首尾符号、纯符号或空输入。
3. 不要改公共 API 的既有签名；新增逻辑要写文档注释。
4. 运行 cargo fmt、cargo test、cargo fmt --check。

## 验收标准
\`\`\`yaml acceptance
- id: tests
  kind: command
  cmd: cargo test
  expect_exit: 0
- id: fmt
  kind: command
  cmd: cargo fmt --check
  expect_exit: 0
\`\`\`
`,
  },
  {
    id: "code-types",
    category: "代码",
    title: "补齐类型并让构建通过",
    summary: "补显式类型、不用 any，验收 tsc --noEmit 与 npm run build。",
    body: `# 补齐类型并让构建通过

## 目标
给一个前端模块补齐 TypeScript 类型，让 npx tsc --noEmit 与生产构建都通过，且不引入 any。

## 要做的
1. 找到最近改动或报错的模块，先跑 npx tsc --noEmit 看完整错误。
2. 为函数参数、返回值、事件回调补显式类型；能用既有类型就别新造。
3. 不允许用 any、@ts-ignore、@ts-expect-error 或关闭 strict 来过关。
4. 修完再跑类型检查与构建，确认产物正常。
5. 如果项目没有 tsc，改用项目自己的类型检查脚本，并在完成说明里写清命令。

## 验收标准
\`\`\`yaml acceptance
- id: types
  kind: command
  cmd: npx tsc --noEmit
  expect_exit: 0
- id: build
  kind: command
  cmd: npm run build
  expect_exit: 0
\`\`\`
`,
  },

];

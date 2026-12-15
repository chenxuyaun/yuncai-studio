import { ArrowUpRight, Lightbulb, Sparkles } from "lucide-react";
import "./workspace-empty-state.css";

const SCENE_PROMPT = "一间安静的湖边阅读室，落地窗外是初秋的树影，午后的柔光落在木桌与一本翻开的书上。自然材质，温暖的米白与鼠尾草绿，细腻真实的建筑摄影，横向构图。";
const CHARACTER_PROMPT = "创作一张原创成年角色的设定展示图：一位热爱自然观察的旅行记录员，短发，穿鼠尾草绿色防风外套、米白内搭与深灰长裤，随身带一本旧笔记和一只帆布包。保持人物五官、服装和配饰一致，在暖白背景上展示全身正面、侧面与背面，辅以三个简洁的表情特写。干净的编辑插画风格，构图清晰，材质细节适度，不添加文字、水印或现有作品角色。";

export function WorkspaceEmptyState({ onPickPrompt }: { onPickPrompt: (text: string) => void }) {
  return (
    <section className="creative-empty" data-field="workspace-empty" aria-labelledby="workspace-empty-title">
      <div className="creative-empty-heading"><span aria-hidden="true"><Sparkles size={15} /></span><div><h3 id="workspace-empty-title">从一个场景开始</h3><p>选择示例填入输入框，调整后再提交</p></div></div>
      <div className="creative-empty-examples" aria-label="描述示例">
        <button type="button" className="creative-empty-example" onClick={() => onPickPrompt(SCENE_PROMPT)}>
          <span><Lightbulb size={15} aria-hidden="true" />场景示例</span>
          <strong>湖边阅读室 · 初秋午后</strong>
          <small>填入描述，不会自动提交</small>
          <ArrowUpRight size={15} aria-hidden="true" />
        </button>
        <button type="button" className="creative-empty-example" onClick={() => onPickPrompt(CHARACTER_PROMPT)}>
          <span><Sparkles size={15} aria-hidden="true" />角色示例</span>
          <strong>旅行记录员 · 多视图设定</strong>
          <small>填入描述，不会自动提交</small>
          <ArrowUpRight size={15} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

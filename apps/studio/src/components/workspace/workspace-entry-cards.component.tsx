import { ArrowUpRight, BookOpen, Clapperboard, FolderOpen, Image, LayoutGrid, Pencil } from "lucide-react";

type Props = {
  onStart: () => void;
  onEdit: () => void;
  onInspiration: () => void;
  onWorks: () => void;
  onCanvas: () => void;
  onVideo: () => void;
};

const ENTRIES = [
  { id: "generate", title: "生图", detail: "用文字生成图片", label: "开始生图", Icon: Image, image: "/branding/quick-generate-v1.webp" },
  { id: "edit", title: "编辑", detail: "添加图片继续打磨", label: "选择图片编辑", Icon: Pencil, image: "/branding/quick-edit-v1.webp" },
  { id: "inspiration", title: "灵感库", detail: "搜索并复用提示词", label: "打开灵感库", Icon: BookOpen, image: null },
  { id: "works", title: "我的作品", detail: "浏览并继续创作", label: "打开我的作品", Icon: FolderOpen, image: null },
  { id: "canvas", title: "自由画布", detail: "排布图片与创作素材", label: "打开自由画布", Icon: LayoutGrid, image: "/branding/quick-canvas-v1.webp" },
  { id: "video", title: "视频", detail: "用图片与转场合成视频", label: "打开视频工作台", Icon: Clapperboard, image: "/branding/quick-video-v1.webp" },
] as const;

export function WorkspaceEntryCards({ onStart, onEdit, onInspiration, onWorks, onCanvas, onVideo }: Props) {
  const actions = { generate: onStart, edit: onEdit, inspiration: onInspiration, works: onWorks, canvas: onCanvas, video: onVideo };
  return (
    <section className="creative-entry-section" aria-labelledby="creative-entry-title">
      <div className="creative-entry-heading">
        <div><span>QUICK START</span><h2 id="creative-entry-title">创作快捷入口</h2></div>
      </div>
      <div className="creative-entry-grid" role="group" aria-label="创作快捷入口">
        {ENTRIES.map(({ id, title, detail, label, Icon, image }) => (
          <button key={id} type="button" className={`creative-entry-card is-${id}`} onClick={actions[id]} aria-label={label}>
            <span className="creative-entry-art" aria-hidden="true">{image && <img src={image} alt="" loading="lazy" />}</span>
            <span className="creative-entry-icon"><Icon size={20} strokeWidth={1.8} aria-hidden="true" /></span>
            <span className="creative-entry-copy"><strong>{title}</strong><small>{detail}</small></span>
            <span className="creative-entry-arrow" aria-hidden="true"><ArrowUpRight size={15} /></span>
          </button>
        ))}
      </div>
    </section>
  );
}

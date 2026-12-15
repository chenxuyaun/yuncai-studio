import { useState } from "react";
import { BookOpen, Copy, Sparkles, Users, Film } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  buildCharacterPromptFromPack,
  type YuncaiStoryPack,
} from "../../lib/workspace/story-pack-import";

type TabKey = "shots" | "characters" | "chapters" | "rules";

export function WorkspaceStoryPackDialog({
  open,
  onOpenChange,
  pack,
  onApplyPrompt,
  onCopyText,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pack: YuncaiStoryPack | null;
  onApplyPrompt: (prompt: string, label: string) => void;
  onCopyText: (text: string, label: string) => void;
}) {
  const [tab, setTab] = useState<TabKey>("shots");
  if (!pack) return null;

  const { project, storyboardPrompts, characters, chapters, worldRules } = pack;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[720px] max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookOpen size={17} />
            <span>设定包剧本 · {project.title}</span>
          </DialogTitle>
          <DialogDescription>
            {[project.genreName, project.dimension, project.style, project.place]
              .filter(Boolean)
              .join(" · ")}
            {" — 点击任意镜头或角色即可一键填入创作指令框。"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-2 border-b border-border pb-2.5 text-xs">
          {(
            [
              ["shots", `分镜提示词 (${storyboardPrompts.length})`, Film],
              ["characters", `角色卡 (${characters.length})`, Users],
              ["chapters", `章节细纲 (${chapters.length})`, BookOpen],
              ["rules", `世界规则 (${worldRules.length})`, Sparkles],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 transition-colors ${
                tab === key
                  ? "border-primary bg-primary/10 text-primary font-medium"
                  : "border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              }`}
            >
              <Icon size={13} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 text-sm">
          {tab === "shots" && (
            <>
              {storyboardPrompts.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  当前设定包暂无分镜提示词。
                </p>
              ) : (
                storyboardPrompts.map((shot) => (
                  <div
                    key={shot.shot}
                    className="rounded-lg border border-border bg-muted/20 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-xs font-medium">{shot.title}</strong>
                      <button
                        type="button"
                        onClick={() => {
                          onApplyPrompt(shot.prompt, shot.title);
                          onOpenChange(false);
                        }}
                        className="rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:opacity-90"
                      >
                        填入生图框
                      </button>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {shot.prompt}
                    </p>
                  </div>
                ))
              )}
            </>
          )}

          {tab === "characters" && (
            <>
              {characters.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  当前设定包暂无角色卡。
                </p>
              ) : (
                characters.map((ch, idx) => (
                  <div
                    key={`${ch.name}-${idx}`}
                    className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-xs font-medium">
                        {ch.name}
                        {ch.role ? (
                          <span className="ml-2 font-normal text-muted-foreground">
                            {ch.role}
                          </span>
                        ) : null}
                      </strong>
                      <button
                        type="button"
                        onClick={() => {
                          onApplyPrompt(
                            buildCharacterPromptFromPack(pack, ch),
                            `角色「${ch.name}」定妆`,
                          );
                          onOpenChange(false);
                        }}
                        className="rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:opacity-90"
                      >
                        生成角色立绘
                      </button>
                    </div>
                    {ch.appearance && (
                      <p className="text-xs text-muted-foreground">
                        外形：{ch.appearance}
                      </p>
                    )}
                    {ch.behavior && (
                      <p className="text-xs text-muted-foreground">
                        行为：{ch.behavior}
                      </p>
                    )}
                    {ch.weakness && (
                      <p className="text-xs text-muted-foreground">
                        破绽：{ch.weakness}
                      </p>
                    )}
                  </div>
                ))
              )}
            </>
          )}

          {tab === "chapters" && (
            <>
              {chapters.map((ch) => {
                const text = [
                  `第 ${ch.chapter} 章：${ch.title}`,
                  ch.goal ? `目标：${ch.goal}` : "",
                  ch.conflict ? `冲突：${ch.conflict}` : "",
                  ch.hook ? `钩子：${ch.hook}` : "",
                ]
                  .filter(Boolean)
                  .join("\n");
                return (
                  <div
                    key={ch.chapter}
                    className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-xs font-medium">
                        第 {ch.chapter} 章 · {ch.title}
                      </strong>
                      <button
                        type="button"
                        onClick={() => onCopyText(text, `第 ${ch.chapter} 章细纲`)}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Copy size={12} />
                        复制
                      </button>
                    </div>
                    {ch.goal && (
                      <p className="text-xs text-muted-foreground">目标：{ch.goal}</p>
                    )}
                    {ch.conflict && (
                      <p className="text-xs text-muted-foreground">
                        冲突：{ch.conflict}
                      </p>
                    )}
                    {ch.hook && (
                      <p className="text-xs text-muted-foreground">钩子：{ch.hook}</p>
                    )}
                  </div>
                );
              })}
            </>
          )}

          {tab === "rules" && (
            <div className="space-y-3">
              {project.logline && (
                <div className="rounded-lg border border-border bg-muted/20 p-3">
                  <strong className="block text-xs font-medium mb-1">故事梗概</strong>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {project.logline}
                  </p>
                </div>
              )}
              {(project.mechanism || project.truth) && (
                <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-1">
                  <strong className="block text-xs font-medium">底层机制与真相</strong>
                  {project.mechanism && (
                    <p className="text-xs text-muted-foreground">
                      机制：{project.mechanism}
                    </p>
                  )}
                  {project.truth && (
                    <p className="text-xs text-muted-foreground">
                      真相：{project.truth}
                    </p>
                  )}
                </div>
              )}
              <div className="rounded-lg border border-border bg-muted/20 p-3">
                <strong className="block text-xs font-medium mb-1.5">世界规则</strong>
                <ol className="list-decimal pl-4 space-y-1 text-xs text-muted-foreground">
                  {worldRules.map((rule, idx) => (
                    <li key={idx}>{rule}</li>
                  ))}
                </ol>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

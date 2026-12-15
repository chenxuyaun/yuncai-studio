import { describe, expect, it } from "vitest";
import {
  applyControlledEditScript,
  assignHeuristicSpeakersByPause,
  computeRetainedSegments,
  createEmptyAutoCutState,
  hydrateAutoCutProjectFromVideoRecord,
  inspectAutoCutQuality,
  listTranscriptSpeakers,
  mapCuesToOutputTimeline,
  parseSubtitleText,
  renameTranscriptSpeaker,
  serializeAutoCutProjectToVideoRecord,
  setCueSpeaker,
  splitSegmentsAtTime,
  type AutoCutSuggestion,
} from "./autocut-engine";

describe("autocut-engine", () => {
  it("parses both SRT and WebVTT subtitles with timestamps", () => {
    const srt = `1
00:00:01,200 --> 00:00:03,450
大家好，今天聊自动剪辑

2
00:00:05,000 --> 00:00:07,500
<i>第二段内容</i>
`;
    const cues = parseSubtitleText(srt);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ start: 1.2, end: 3.45, text: "大家好，今天聊自动剪辑" });
    expect(cues[1]).toMatchObject({ start: 5.0, end: 7.5, text: "第二段内容" });

    const vtt = `WEBVTT

00:02.500 --> 00:04.100
短格式 VTT
`;
    const vttCues = parseSubtitleText(vtt);
    expect(vttCues).toHaveLength(1);
    expect(vttCues[0]).toMatchObject({ start: 2.5, end: 4.1, text: "短格式 VTT" });
  });

  it("computes retained segments and remaps subtitles onto cut output timeline", () => {
    const suggestions: AutoCutSuggestion[] = [
      {
        id: "sil-1",
        kind: "remove_silence",
        start: 2.0,
        end: 4.0,
        cutStart: 2.0,
        cutEnd: 4.0,
        source: "ffmpeg_silencedetect",
        confidence: 0.92,
        reason: "静音",
        needsReview: false,
        defaultAccepted: true,
      },
    ];
    const segs = computeRetainedSegments(8.0, suggestions, ["sil-1"]);
    expect(segs).toEqual([
      { id: "seg-1", start: 0, end: 2, label: "片段 1" },
      { id: "seg-2", start: 4, end: 8, label: "片段 2" },
    ]);

    const mapped = mapCuesToOutputTimeline(
      [
        { id: "c1", start: 0.5, end: 1.5, text: "前段" },
        { id: "c2", start: 2.2, end: 3.5, text: "被删静音里的噪声" },
        { id: "c3", start: 5.0, end: 6.5, text: "后段" },
      ],
      segs,
    );
    expect(mapped).toHaveLength(2);
    expect(mapped[0]).toMatchObject({ start: 0.5, end: 1.5, text: "前段" });
    // 原 5.0–6.5 在删掉 2.0–4.0（2 秒）后应落到 3.0–4.5
    expect(mapped[1]).toMatchObject({ start: 3.0, end: 4.5, text: "后段" });
  });

  it("splits segments at playhead and flags speech clipping risk in QC", () => {
    const split = splitSegmentsAtTime([{ id: "seg-1", start: 0, end: 6, label: "片段 1" }], 2.5);
    expect(split).toHaveLength(2);
    expect(split[0].end).toBe(2.5);
    expect(split[1].start).toBe(2.5);

    const state = {
      ...createEmptyAutoCutState(),
      sourcePath: "D:/demo.mp4",
      probe: {
        path: "D:/demo.mp4",
        fileName: "demo.mp4",
        fileSize: 1024,
        fingerprint: "abc",
        durationSec: 10,
        formatName: "mp4",
        hasVideo: true,
        hasAudio: true,
        isVfr: false,
        rotationDeg: 0,
        warnings: [],
      },
      suggestions: [
        {
          id: "sil-1",
          kind: "remove_silence",
          start: 1.0,
          end: 2.0,
          cutStart: 1.0,
          cutEnd: 2.0,
          source: "ffmpeg_silencedetect",
          confidence: 0.7,
          reason: "短停顿",
          needsReview: true,
          defaultAccepted: true,
        },
      ],
      acceptedSuggestionIds: ["sil-1"],
      segments: [
        { id: "seg-1", start: 0, end: 1, label: "片段 1" },
        { id: "seg-2", start: 2, end: 10, label: "片段 2" },
      ],
      transcript: [{ id: "c1", start: 0.8, end: 1.8, text: "这里还在说话不要切断" }],
    };

    const issues = inspectAutoCutQuality(state);
    expect(issues.some((i) => i.code === "SPEECH_CLIP_RISK")).toBe(true);
  });

  it("enforces whitelist in controlled edit script and roundtrips project persistence", () => {
    const state = {
      ...createEmptyAutoCutState(),
      projectId: "vidp-ac-1",
      title: "口播粗剪测试",
      sourcePath: "D:/talk.mp4",
      probe: {
        path: "D:/talk.mp4",
        fileName: "talk.mp4",
        fileSize: 2048,
        fingerprint: "fp-1",
        durationSec: 12,
        formatName: "mp4",
        hasVideo: true,
        hasAudio: true,
        isVfr: false,
        rotationDeg: 0,
        warnings: [],
      },
      segments: [{ id: "seg-1", start: 0, end: 12, label: "片段 1" }],
    };

    const res = applyControlledEditScript(
      state,
      JSON.stringify([
        { action: "cut_range", start: 3, end: 5 },
        { action: "set_subtitle_mode", subtitleMode: "sidecar" },
        { action: "exec_shell", cmd: "rm -rf /" },
      ]),
    );
    expect(res.applied).toBe(2);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain("白名单");
    expect(res.nextState.segments).toHaveLength(2);
    expect(res.nextState.subtitleMode).toBe("sidecar");

    const record = serializeAutoCutProjectToVideoRecord(res.nextState);
    expect(record.kind).toBe("autocut");
    const restored = hydrateAutoCutProjectFromVideoRecord(record);
    expect(restored.projectId).toBe("vidp-ac-1");
    expect(restored.segments).toEqual(res.nextState.segments);
    expect(restored.subtitleMode).toBe("sidecar");
  });

  it("parses VTT/SRT speaker labels, segments turns by pause, renames speakers, and preserves speaker on timeline remap", () => {
    const vtt = `WEBVTT

00:00.500 --> 00:02.000
<v 主持人>欢迎来到访谈节目</v>

00:02.500 --> 00:04.000
[嘉宾]: 谢谢邀请
`;
    const cues = parseSubtitleText(vtt);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ speaker: "主持人", text: "欢迎来到访谈节目" });
    expect(cues[1]).toMatchObject({ speaker: "嘉宾", text: "谢谢邀请" });
    expect(listTranscriptSpeakers(cues)).toEqual(["主持人", "嘉宾"]);

    const renamed = renameTranscriptSpeaker(cues, "嘉宾", "李教授");
    expect(renamed[1].speaker).toBe("李教授");

    const singleUpdated = setCueSpeaker(renamed, renamed[0].id, "小王");
    expect(singleUpdated[0].speaker).toBe("小王");

    const mapped = mapCuesToOutputTimeline(singleUpdated, [{ id: "seg-1", start: 0, end: 5, label: "全片" }]);
    expect(mapped[0].speaker).toBe("小王");
    expect(mapped[1].speaker).toBe("李教授");

    // 离线按停顿轮次切分测试
    const plain = [
      { id: "p1", start: 0.0, end: 1.5, text: "第一句" },
      { id: "p2", start: 1.8, end: 3.0, text: "连贯第二句" },
      { id: "p3", start: 5.2, end: 6.5, text: "停顿超过 1.6s 后换人" },
    ];
    const segmented = assignHeuristicSpeakersByPause(plain, 1.6);
    expect(segmented[0].speaker).toBe("说话人 1");
    expect(segmented[1].speaker).toBe("说话人 1");
    expect(segmented[2].speaker).toBe("说话人 2");
  });
});

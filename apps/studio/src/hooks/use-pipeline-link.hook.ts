/** 当前选中的 run 属于哪条流水线（用于详情里的回链）。 */
import { useEffect, useState } from "react";

import { pipelineForRun } from "../lib/harness-pipeline.service";

export type PipelineLink = { pipeline: string; node: string } | null;

export function usePipelineLink(runDir: string): PipelineLink {
  const [fetched, setFetched] = useState<{ runDir: string; link: PipelineLink } | null>(null);

  useEffect(() => {
    if (!runDir) return;
    const ctrl = new AbortController();
    pipelineForRun(runDir)
      .then((found) => {
        if (!ctrl.signal.aborted) setFetched({ runDir, link: found });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFetched({ runDir, link: null });
      });
    return () => ctrl.abort();
  }, [runDir]);

  return runDir && fetched?.runDir === runDir ? fetched.link : null;
}

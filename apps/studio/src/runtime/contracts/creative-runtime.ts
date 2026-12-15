/**
 * CreativeRuntime 统一业务契约（M2）：
 * 通过 saiosRpc 同时适配 Tauri 桌面端与 HTTP Bridge 浏览器模式，
 * 保证两套运行环境共享完全一致的 DesignDocument / SHA-256 资产 / 版本持久化逻辑。
 */
import { saiosRpc } from "../../saios/saios-api";
import type { DesignDocument } from "../../core/document/schema/document.schema";
import type { DesignNode } from "../../core/document/schema/node.schema";
import { parseDesignDocument, serializeDesignDocument } from "../../core/document/migrations/migration";

export type DesignAssetMeta = {
  sha256: string;
  filePath: string;
  originalName: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  createdAt: number;
};

export type DesignDocSummary = {
  id: string;
  projectId: string;
  title: string;
  schemaVersion: number;
  hasAutosave: boolean;
  updatedAt: number;
};

export type DesignDocRecord = {
  id: string;
  projectId: string;
  title: string;
  schemaVersion: number;
  docJson: string;
  autosaveJson: string | null;
  updatedAt: number;
};

export type DesignVersionRecord = {
  id: string;
  docId: string;
  label: string;
  docJson: string;
  createdAt: number;
};

export type AssetCollectionRecord = {
  id: string;
  kind: "character" | "brand" | "style";
  name: string;
  specJson: string;
  assetIds: string[];
  updatedAt: number;
};

export type ComfyStatus = {
  url: string;
  reachable: boolean;
  queueRunning: number;
  queuePending: number;
  message: string;
};

export type KernelMemoryRecord = {
  id: string;
  domain: "image" | "novel" | "video" | "global";
  kind: "fact" | "lesson" | "preference";
  key: string;
  value: string;
  confidence: number;
  source: "user_confirmed" | "ai_inferred";
  expiresAt: number | null;
  updatedAt: number;
};

export type KernelRunRecord = {
  id: string;
  goal: string;
  domain: string;
  status: string;
  stateJson: string;
  updatedAt: number;
};

function collectAssetIds(nodes: DesignNode[]): string[] {
  const ids = new Set<string>();
  const walk = (list: DesignNode[]) => {
    for (const n of list) {
      if (n.type === "image" || n.type === "mask") {
        if (n.assetId) ids.add(n.assetId);
      }
      if (n.maskAssetId) ids.add(n.maskAssetId);
      if (n.type === "group") walk(n.children);
    }
  };
  walk(nodes);
  return [...ids];
}

export const creativeRuntime = {
  documents: {
    list(projectId?: string): Promise<DesignDocSummary[]> {
      return saiosRpc<DesignDocSummary[]>("design_doc_list", { projectId: projectId ?? null });
    },
    async load(id: string): Promise<{
      record: DesignDocRecord;
      document: DesignDocument;
      autosaveDocument: DesignDocument | null;
    } | null> {
      const record = await saiosRpc<DesignDocRecord | null>("design_doc_load", { id });
      if (!record) return null;
      const parsed = parseDesignDocument(record.docJson);
      if (!parsed.ok) throw new Error(parsed.error);
      let autosaveDocument: DesignDocument | null = null;
      if (record.autosaveJson) {
        const autoParsed = parseDesignDocument(record.autosaveJson);
        if (autoParsed.ok) autosaveDocument = autoParsed.document;
      }
      return { record, document: parsed.document, autosaveDocument };
    },
    save(doc: DesignDocument): Promise<DesignDocSummary> {
      return saiosRpc<DesignDocSummary>("design_doc_save", {
        id: doc.id,
        projectId: doc.projectId,
        title: doc.title,
        schemaVersion: doc.schemaVersion,
        docJson: serializeDesignDocument(doc),
        assetIds: collectAssetIds(doc.children),
      });
    },
    autosave(doc: DesignDocument): Promise<void> {
      return saiosRpc<void>("design_doc_autosave", {
        id: doc.id,
        autosaveJson: serializeDesignDocument(doc),
      });
    },
    delete(id: string): Promise<void> {
      return saiosRpc<void>("design_doc_delete", { id });
    },
  },
  assets: {
    importBase64(dataBase64: string, originalName: string): Promise<DesignAssetMeta> {
      return saiosRpc<DesignAssetMeta>("design_asset_import_base64", { dataBase64, originalName });
    },
    importFile(path: string): Promise<DesignAssetMeta> {
      return saiosRpc<DesignAssetMeta>("design_asset_import_file", { path });
    },
    list(query?: string): Promise<DesignAssetMeta[]> {
      return saiosRpc<DesignAssetMeta[]>("design_asset_list", { query: query ?? null });
    },
    get(sha256: string): Promise<DesignAssetMeta | null> {
      return saiosRpc<DesignAssetMeta | null>("design_asset_get", { sha256 });
    },
    gc(): Promise<number> {
      return saiosRpc<number>("design_asset_gc");
    },
  },
  versions: {
    create(doc: DesignDocument, label: string): Promise<DesignVersionRecord> {
      return saiosRpc<DesignVersionRecord>("design_version_create", {
        docId: doc.id,
        label,
        docJson: serializeDesignDocument(doc),
      });
    },
    list(docId: string): Promise<DesignVersionRecord[]> {
      return saiosRpc<DesignVersionRecord[]>("design_version_list", { docId });
    },
  },
  collections: {
    list(kind?: "character" | "brand" | "style"): Promise<AssetCollectionRecord[]> {
      return saiosRpc<AssetCollectionRecord[]>("design_collection_list", { kind: kind ?? null });
    },
    save(params: {
      id: string;
      kind: "character" | "brand" | "style";
      name: string;
      specJson: string;
      assetIds: string[];
    }): Promise<AssetCollectionRecord> {
      return saiosRpc<AssetCollectionRecord>("design_collection_save", params);
    },
    delete(id: string): Promise<void> {
      return saiosRpc<void>("design_collection_delete", { id });
    },
  },
  comfy: {
    health(url?: string): Promise<ComfyStatus> {
      return saiosRpc<ComfyStatus>("comfy_health", { url: url ?? null });
    },
    runControlNet(params: {
      url?: string;
      prompt: string;
      controlKind: "canny" | "depth" | "openpose";
      imagePath: string;
      width?: number;
      height?: number;
    }): Promise<string> {
      return saiosRpc<string>("comfy_run_controlnet", {
        url: params.url ?? null,
        prompt: params.prompt,
        controlKind: params.controlKind,
        imagePath: params.imagePath,
        width: params.width ?? 1024,
        height: params.height ?? 1024,
      });
    },
    runSam2(params: { url?: string; imagePath: string; targetLabel: string }): Promise<string> {
      return saiosRpc<string>("comfy_run_sam2", {
        url: params.url ?? null,
        imagePath: params.imagePath,
        targetLabel: params.targetLabel,
      });
    },
    pollResult(promptId: string, url?: string): Promise<DesignAssetMeta | null> {
      return saiosRpc<DesignAssetMeta | null>("comfy_poll_result", {
        promptId,
        url: url ?? null,
      });
    },
  },
  memory: {
    upsert(params: {
      id: string;
      domain: "image" | "novel" | "video" | "global";
      kind: "fact" | "lesson" | "preference";
      key: string;
      value: string;
      confidence: number;
      source: "user_confirmed" | "ai_inferred";
      expiresAt?: number | null;
    }): Promise<KernelMemoryRecord> {
      return saiosRpc<KernelMemoryRecord>("kernel_memory_upsert", {
        ...params,
        expiresAt: params.expiresAt ?? null,
      });
    },
    query(domain?: string, query?: string): Promise<KernelMemoryRecord[]> {
      return saiosRpc<KernelMemoryRecord[]>("kernel_memory_query", {
        domain: domain ?? null,
        query: query ?? null,
      });
    },
    forget(id: string): Promise<void> {
      return saiosRpc<void>("kernel_memory_forget", { id });
    },
    prune(): Promise<number> {
      return saiosRpc<number>("kernel_memory_prune");
    },
  },
  runs: {
    save(params: {
      id: string;
      goal: string;
      domain: string;
      status: string;
      stateJson: string;
    }): Promise<KernelRunRecord> {
      return saiosRpc<KernelRunRecord>("kernel_run_save", params);
    },
    list(): Promise<KernelRunRecord[]> {
      return saiosRpc<KernelRunRecord[]>("kernel_run_list");
    },
  },
};

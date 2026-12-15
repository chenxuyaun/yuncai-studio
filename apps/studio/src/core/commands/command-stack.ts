import type { DesignDocument } from "../document/schema/document.schema";
import type { DesignNode } from "../document/schema/node.schema";

export interface EditorCommand {
  id: string;
  label: string;
  apply(doc: DesignDocument): DesignDocument;
  revert(doc: DesignDocument): DesignDocument;
}

function bumpMeta(doc: DesignDocument, children: DesignNode[]): DesignDocument {
  return {
    ...doc,
    children,
    metadata: {
      ...doc.metadata,
      updatedAt: Date.now(),
      revision: doc.metadata.revision + 1,
    },
  };
}

export function addNodeCommand(node: DesignNode, index?: number): EditorCommand {
  return {
    id: `cmd-add-${node.id}`,
    label: `新增图层「${node.name}」`,
    apply(doc) {
      const next = [...doc.children];
      if (typeof index === "number" && index >= 0 && index <= next.length) {
        next.splice(index, 0, node);
      } else {
        next.push(node);
      }
      return bumpMeta(doc, next);
    },
    revert(doc) {
      return bumpMeta(
        doc,
        doc.children.filter((n) => n.id !== node.id),
      );
    },
  };
}

export function removeNodeCommand(node: DesignNode): EditorCommand {
  let removedIdx = -1;
  return {
    id: `cmd-del-${node.id}`,
    label: `删除图层「${node.name}」`,
    apply(doc) {
      removedIdx = doc.children.findIndex((n) => n.id === node.id);
      return bumpMeta(
        doc,
        doc.children.filter((n) => n.id !== node.id),
      );
    },
    revert(doc) {
      const next = [...doc.children];
      const at = removedIdx >= 0 && removedIdx <= next.length ? removedIdx : next.length;
      next.splice(at, 0, node);
      return bumpMeta(doc, next);
    },
  };
}

export function updateNodeCommand(
  nodeId: string,
  prevSnapshot: DesignNode,
  nextSnapshot: DesignNode,
  label = "修改图层属性",
): EditorCommand {
  return {
    id: `cmd-upd-${nodeId}-${Date.now()}`,
    label,
    apply(doc) {
      return bumpMeta(
        doc,
        doc.children.map((n) => (n.id === nodeId ? nextSnapshot : n)),
      );
    },
    revert(doc) {
      return bumpMeta(
        doc,
        doc.children.map((n) => (n.id === nodeId ? prevSnapshot : n)),
      );
    },
  };
}

export function reorderNodeCommand(fromIndex: number, toIndex: number): EditorCommand {
  return {
    id: `cmd-reorder-${fromIndex}-${toIndex}`,
    label: "调整图层顺序",
    apply(doc) {
      const next = [...doc.children];
      if (fromIndex < 0 || fromIndex >= next.length || toIndex < 0 || toIndex >= next.length) {
        return doc;
      }
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return bumpMeta(doc, next);
    },
    revert(doc) {
      const next = [...doc.children];
      if (fromIndex < 0 || fromIndex >= next.length || toIndex < 0 || toIndex >= next.length) {
        return doc;
      }
      const [moved] = next.splice(toIndex, 1);
      next.splice(fromIndex, 0, moved);
      return bumpMeta(doc, next);
    },
  };
}

export class CommandHistory {
  private undoStack: EditorCommand[] = [];
  private redoStack: EditorCommand[] = [];
  private readonly maxDepth: number;

  constructor(maxDepth = 80) {
    this.maxDepth = maxDepth;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  execute(doc: DesignDocument, cmd: EditorCommand): DesignDocument {
    const next = cmd.apply(doc);
    this.undoStack.push(cmd);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    return next;
  }

  undo(doc: DesignDocument): DesignDocument {
    const cmd = this.undoStack.pop();
    if (!cmd) return doc;
    this.redoStack.push(cmd);
    return cmd.revert(doc);
  }

  redo(doc: DesignDocument): DesignDocument {
    const cmd = this.redoStack.pop();
    if (!cmd) return doc;
    this.undoStack.push(cmd);
    return cmd.apply(doc);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

export type ViewKey = "chat" | "roundtable" | "creator-flow" | "autocut" | "story-video" | "handraw" | "browser" | "works" | "inspire" | "image-inspiration" | "settings" | "workspace";

export interface Params {
  variation: number;
  light: number;
  consistency: number;
}

export interface Version {
  id: string;
  no: number;
  title: string;
  note: string;
  src: string;
  filter?: string;
  saved: boolean;
  params: Params;
  locks: string[];
  ts: string;
}

export interface Msg {
  id: string;
  role: "user" | "agent";
  text: string;
  version?: Version;
  status?: "running" | "done";
  botLabel?: string;
  steps?: string[];
  stepIdx?: number;
  elapsed?: string;
  refs?: string[];
  /** Present only when this row came from the persisted Yuncai dialogue runtime. */
  sourceMessage?: import("../saios/saios-api").DialogueMessage;
}

export interface CanonEntry {
  kind: string;
  name: string;
}

export interface Canon {
  name: string;
  entries: CanonEntry[];
}

export interface Project {
  id: string;
  title: string;
  canon: Canon | null;
  canonOn: boolean;
  cover?: string;
  coverKind?: "image" | "video";
  coverVideoSrc?: string;
  coverRunning?: boolean;
  coverFilter?: string;
  msgs: Msg[];
  activeVersion?: string;
  updated: string;
  contextLabel?: string;
}

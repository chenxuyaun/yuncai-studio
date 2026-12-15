import { migrateLegacyProject, type Project } from "./model";
const db = new Promise<IDBDatabase>((resolve, reject) => {
  const r = indexedDB.open("worldbuilding-copilot", 1);
  r.onupgradeneeded = () =>
    r.result.createObjectStore("projects", { keyPath: "id" });
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
export async function list(): Promise<Project[]> {
  const r = (await db).transaction("projects").objectStore("projects").getAll();
  return new Promise((ok, fail) => {
    r.onsuccess = () => ok((r.result as unknown[]).map((item) => migrateLegacyProject(item)));
    r.onerror = () => fail(r.error);
  });
}
export async function save(p: Project, previous?: string) {
  const t = (await db).transaction("projects", "readwrite"),
    s = t.objectStore("projects"),
    r = s.get(p.id);
  r.onsuccess = () => {
    if (r.result?.updated !== previous) t.abort();
    else s.put(p);
  };
  return new Promise<void>((ok, fail) => {
    t.oncomplete = () => ok();
    t.onabort = () =>
      fail(Error("保存失败。请检查空间，或刷新以读取另一窗口的更新。"));
  });
}

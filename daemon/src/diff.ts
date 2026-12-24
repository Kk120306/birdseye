import fs from "node:fs";
import path from "node:path";
import { createTwoFilesPatch, FILE_HEADERS_ONLY } from "diff";

export type Entry =
  | { kind: "file"; size: number; executable: boolean }
  | { kind: "link"; target: string };

export type Change = { path: string; change: "added" | "modified" | "deleted" };

export type FileDiff = Change & {
  before?: Entry;
  after?: Entry;
  patch?: string;
  skipped?: "binary" | "too large";
};

const MAX_PATCH_BYTES = 1024 * 1024;

export function walk(root: string): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const visit = (rel: string) => {
    for (const item of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (item.name === ".git") continue;
      const child = rel ? `${rel}/${item.name}` : item.name;
      const full = path.join(root, child);
      if (item.isSymbolicLink()) {
        entries.set(child, { kind: "link", target: fs.readlinkSync(full) });
      } else if (item.isDirectory()) {
        visit(child);
      } else if (item.isFile()) {
        const { size, mode } = fs.lstatSync(full);
        entries.set(child, { kind: "file", size, executable: (mode & 0o111) !== 0 });
      }
    }
  };
  visit("");
  return entries;
}

export function compare(before: string, after: string): Change[] {
  return changesBetween(before, after).map(({ path, change }) => ({ path, change }));
}

export function diffFolders(before: string, after: string): FileDiff[] {
  return changesBetween(before, after).map((c) => {
    if (c.before?.kind === "link" || c.after?.kind === "link") return c;
    const oldBytes = c.before ? readFileSafely(path.join(before, c.path)) : Buffer.alloc(0);
    const newBytes = c.after ? readFileSafely(path.join(after, c.path)) : Buffer.alloc(0);
    if (oldBytes.length > MAX_PATCH_BYTES || newBytes.length > MAX_PATCH_BYTES)
      return { ...c, skipped: "too large" };
    if (oldBytes.includes(0) || newBytes.includes(0)) return { ...c, skipped: "binary" };
    const patch = createTwoFilesPatch(
      c.before ? `a/${c.path}` : "/dev/null",
      c.after ? `b/${c.path}` : "/dev/null",
      oldBytes.toString(),
      newBytes.toString(),
      undefined,
      undefined,
      { headerOptions: FILE_HEADERS_ONLY }
    );
    return { ...c, patch };
  });
}

function changesBetween(before: string, after: string): FileDiff[] {
  const old = walk(before);
  const now = walk(after);
  const changes: FileDiff[] = [];
  for (const p of new Set([...old.keys(), ...now.keys()])) {
    const a = old.get(p);
    const b = now.get(p);
    if (!b) changes.push({ path: p, change: "deleted", before: a });
    else if (!a) changes.push({ path: p, change: "added", after: b });
    else if (!same(a, b, path.join(before, p), path.join(after, p)))
      changes.push({ path: p, change: "modified", before: a, after: b });
  }
  return changes.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

export function same(a: Entry | undefined, b: Entry | undefined, fileA: string, fileB: string): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "link" || b.kind === "link")
    return a.kind === "link" && b.kind === "link" && a.target === b.target;
  return (
    a.size === b.size &&
    a.executable === b.executable &&
    readFileSafely(fileA).equals(readFileSafely(fileB))
  );
}

export function readFileSafely(file: string): Buffer {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`${file} changed while it was being read`);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

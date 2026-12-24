import fs from "node:fs";
import path from "node:path";
import { readFileSafely, same, walk, type Change, type Entry } from "./diff";

export type Problem = { path: string; reason: string };
export type ApplyResult = { applied: Change[]; problems: Problem[] };

export function applyChanges(base: string, snapshot: string, project: string): ApplyResult {
  const was = walk(base);
  const now = walk(snapshot);
  const real = walk(project);
  const todo: Change[] = [];
  const problems: Problem[] = [];

  for (const p of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const before = was.get(p);
    const after = now.get(p);
    const current = real.get(p);
    if (same(before, after, path.join(base, p), path.join(snapshot, p))) continue;
    if (same(current, after, path.join(project, p), path.join(snapshot, p))) continue;

    let reason = "";
    if (!same(current, before, path.join(project, p), path.join(base, p)))
      reason = "changed both in the VM and on your Mac";
    else if (after?.kind === "link" && !staysInside(p, after.target))
      reason = `a link to ${after.target}, outside the project`;
    else reason = inTheWay(project, p, after);
    if (reason) problems.push({ path: p, reason });
    else todo.push({ path: p, change: !after ? "deleted" : !before ? "added" : "modified" });
  }

  if (problems.length > 0) return { applied: [], problems };
  for (const change of todo) write(project, snapshot, change.path, now.get(change.path));
  return { applied: todo, problems };
}

function staysInside(p: string, target: string): boolean {
  if (path.isAbsolute(target)) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(p), target));
  return resolved !== ".." && !resolved.startsWith("../");
}

function inTheWay(project: string, p: string, after: Entry | undefined): string {
  const parts = p.split("/");
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    const stat = fs.lstatSync(path.join(project, folder), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) return `${folder} on your Mac is not a folder`;
  }
  const stat = fs.lstatSync(path.join(project, p), { throwIfNoEntry: false });
  if (after && stat && !stat.isFile() && !stat.isSymbolicLink())
    return "something on your Mac that is not a file is in the way";
  return "";
}

function write(project: string, snapshot: string, p: string, after: Entry | undefined) {
  const target = path.join(project, p);
  if (!after) {
    fs.rmSync(target);
    for (let folder = path.posix.dirname(p); folder !== "."; folder = path.posix.dirname(folder)) {
      try {
        fs.rmdirSync(path.join(project, folder));
      } catch {
        break;
      }
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.birdseye-${crypto.randomUUID()}`);
  if (after.kind === "link") fs.symlinkSync(after.target, temp);
  else
    fs.writeFileSync(temp, readFileSafely(path.join(snapshot, p)), {
      mode: after.executable ? 0o755 : 0o644,
    });
  fs.renameSync(temp, target);
}

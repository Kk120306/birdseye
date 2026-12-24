import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyChanges } from "./apply";

const made: string[] = [];

function folder(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "birdseye-apply-"));
  made.push(root);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

function read(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (rel: string) => {
    for (const item of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${item.name}` : item.name;
      if (item.isSymbolicLink()) out[child] = "-> " + fs.readlinkSync(path.join(root, child));
      else if (item.isDirectory()) visit(child);
      else out[child] = fs.readFileSync(path.join(root, child), "utf8");
    }
  };
  visit("");
  return out;
}

afterEach(() => {
  for (const root of made.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test("applies the agent's changes and leaves your own changes alone", () => {
  const base = folder({ "README.md": "v1", "a.ts": "a1", "old.txt": "x", "mine.txt": "m1" });
  const snapshot = folder({ "README.md": "v1", "a.ts": "a2", "src/new.ts": "n", "mine.txt": "m1" });
  const project = folder({ "README.md": "v2 by you", "a.ts": "a1", "old.txt": "x", "mine.txt": "m2 by you" });

  expect(applyChanges(base, snapshot, project)).toEqual({
    applied: [
      { path: "a.ts", change: "modified" },
      { path: "old.txt", change: "deleted" },
      { path: "src/new.ts", change: "added" },
    ],
    problems: [],
  });
  expect(read(project)).toEqual({ "README.md": "v2 by you", "a.ts": "a2", "mine.txt": "m2 by you", "src/new.ts": "n" });
});

test("refuses everything when you and the agent changed the same file", () => {
  const base = folder({ "a.ts": "v1", "b.ts": "b1" });
  const snapshot = folder({ "a.ts": "agent", "b.ts": "b2" });
  const project = folder({ "a.ts": "you", "b.ts": "b1" });

  expect(applyChanges(base, snapshot, project)).toEqual({
    applied: [],
    problems: [{ path: "a.ts", reason: "changed both in the VM and on your Mac" }],
  });
  expect(read(project)).toEqual({ "a.ts": "you", "b.ts": "b1" });
});

test("the same change on both sides is not a conflict", () => {
  const base = folder({ "a.ts": "v1" });
  const snapshot = folder({ "a.ts": "fixed" });
  const project = folder({ "a.ts": "fixed" });
  expect(applyChanges(base, snapshot, project)).toEqual({ applied: [], problems: [] });
});

test("refuses links that lead outside the project, and applies links that stay inside", () => {
  const base = folder({ "README.md": "r" });
  const snapshot = folder({ "README.md": "r" });
  const project = folder({ "README.md": "r" });
  fs.symlinkSync("/Users/someone/.ssh/id_ed25519", path.join(snapshot, "steal"));
  fs.symlinkSync("../../../etc/passwd", path.join(snapshot, "sneaky"));

  expect(applyChanges(base, snapshot, project).problems).toEqual([
    { path: "sneaky", reason: "a link to ../../../etc/passwd, outside the project" },
    { path: "steal", reason: "a link to /Users/someone/.ssh/id_ed25519, outside the project" },
  ]);
  expect(read(project)).toEqual({ "README.md": "r" });

  fs.rmSync(path.join(snapshot, "steal"));
  fs.rmSync(path.join(snapshot, "sneaky"));
  fs.mkdirSync(path.join(snapshot, "docs"));
  fs.symlinkSync("../README.md", path.join(snapshot, "docs/readme"));
  expect(applyChanges(base, snapshot, project).applied).toEqual([{ path: "docs/readme", change: "added" }]);
  expect(read(project)).toEqual({ "README.md": "r", "docs/readme": "-> ../README.md" });
});

test("never writes through a link on your Mac", () => {
  const elsewhere = folder({});
  const base = folder({});
  const snapshot = folder({ "vendor/x.js": "agent code" });
  const project = folder({});
  fs.symlinkSync(elsewhere, path.join(project, "vendor"));

  expect(applyChanges(base, snapshot, project).problems).toEqual([
    { path: "vendor/x.js", reason: "vendor on your Mac is not a folder" },
  ]);
  expect(fs.readdirSync(elsewhere)).toEqual([]);
});

test("keeps the executable bit, and removes folders a delete leaves empty", () => {
  const base = folder({ "deep/er/gone.txt": "x", "deep/keep.txt": "k" });
  const snapshot = folder({ "deep/keep.txt": "k", "run.sh": "echo hi" });
  fs.chmodSync(path.join(snapshot, "run.sh"), 0o755);
  const project = folder({ "deep/er/gone.txt": "x", "deep/keep.txt": "k" });

  applyChanges(base, snapshot, project);
  expect(read(project)).toEqual({ "deep/keep.txt": "k", "run.sh": "echo hi" });
  expect(fs.statSync(path.join(project, "run.sh")).mode & 0o111).not.toBe(0);
});

test("never copies .git", () => {
  const base = folder({ "a.txt": "a" });
  const snapshot = folder({ "a.txt": "a", ".git/hooks/pre-commit": "evil" });
  const project = folder({ "a.txt": "a" });
  expect(applyChanges(base, snapshot, project)).toEqual({ applied: [], problems: [] });
  expect(fs.existsSync(path.join(project, ".git"))).toBe(false);
});

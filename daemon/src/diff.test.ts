import { afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compare, diffFolders, walk } from "./diff";

const made: string[] = [];

function folder(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "birdseye-diff-"));
  made.push(root);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

afterEach(() => {
  for (const root of made.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test("walk lists files in subfolders, with / between folder names", () => {
  const root = folder({ "README.md": "hi\n", "src/a.ts": "x", "src/lib/b.ts": "yy" });
  expect(walk(root)).toEqual(
    new Map([
      ["README.md", { kind: "file", size: 3, executable: false }],
      ["src/a.ts", { kind: "file", size: 1, executable: false }],
      ["src/lib/b.ts", { kind: "file", size: 2, executable: false }],
    ])
  );
});

test("walk skips .git", () => {
  const root = folder({ "a.txt": "a", ".git/config": "[core]", ".git/hooks/pre-commit": "evil" });
  expect([...walk(root).keys()]).toEqual(["a.txt"]);
});

test("walk notices the executable bit", () => {
  const root = folder({ "run.sh": "echo hi" });
  fs.chmodSync(path.join(root, "run.sh"), 0o755);
  expect(walk(root).get("run.sh")).toEqual({ kind: "file", size: 7, executable: true });
});

test("walk records links as their text and never follows them", () => {
  const secret = folder({ "id_ed25519": "PRIVATE KEY" });
  const root = folder({});
  fs.symlinkSync(path.join(secret, "id_ed25519"), path.join(root, "steal"));
  fs.symlinkSync(secret, path.join(root, "dir-link"));
  expect(walk(root)).toEqual(
    new Map([
      ["dir-link", { kind: "link", target: secret }],
      ["steal", { kind: "link", target: path.join(secret, "id_ed25519") }],
    ])
  );
});

test("walk skips things that are not files, links, or folders", () => {
  const root = folder({ "a.txt": "a" });
  Bun.spawnSync(["mkfifo", path.join(root, "pipe")]);
  expect([...walk(root).keys()]).toEqual(["a.txt"]);
});

test("compare lists nothing for identical folders", () => {
  const files = { "a.txt": "same", "src/b.ts": "same" };
  expect(compare(folder(files), folder(files))).toEqual([]);
});

test("compare finds added, deleted, and modified files, sorted by path", () => {
  const before = folder({ "keep.txt": "k", "gone.txt": "g", "edit.txt": "old" });
  const after = folder({ "keep.txt": "k", "new.txt": "n", "edit.txt": "new" });
  expect(compare(before, after)).toEqual([
    { path: "edit.txt", change: "modified" },
    { path: "gone.txt", change: "deleted" },
    { path: "new.txt", change: "added" },
  ]);
});

test("compare notices a change in size, content, or the executable bit", () => {
  const before = folder({ "size.txt": "a", "content.txt": "abc", "mode.sh": "x" });
  const after = folder({ "size.txt": "ab", "content.txt": "abd", "mode.sh": "x" });
  fs.chmodSync(path.join(after, "mode.sh"), 0o755);
  expect(compare(before, after).map((c) => c.path)).toEqual(["content.txt", "mode.sh", "size.txt"]);
});

test("compare notices a link that changed, and a file that became a link", () => {
  const before = folder({ "was-file": "x" });
  const after = folder({});
  fs.symlinkSync("/elsewhere", path.join(before, "link"));
  fs.symlinkSync("/somewhere-else", path.join(after, "link"));
  fs.symlinkSync("/etc/passwd", path.join(after, "was-file"));
  expect(compare(before, after)).toEqual([
    { path: "link", change: "modified" },
    { path: "was-file", change: "modified" },
  ]);
});

test("diffFolders shows the changed lines like git diff", () => {
  const before = folder({ "a.txt": "one\ntwo\n", "gone.txt": "bye\n" });
  const after = folder({ "a.txt": "one\nTWO\n", "new.txt": "hi\n" });
  const [a, gone, added] = diffFolders(before, after);
  expect(a.patch).toBe("--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n");
  expect(gone.patch).toBe("--- a/gone.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-bye\n");
  expect(added.patch).toBe("--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,1 @@\n+hi\n");
});

test("diffFolders shows a planted link as its text and never reads what it points to", () => {
  const secret = folder({ "id_ed25519": "PRIVATE KEY" });
  const before = folder({});
  const after = folder({});
  fs.symlinkSync(path.join(secret, "id_ed25519"), path.join(after, "steal"));
  const result = diffFolders(before, after);
  expect(result).toEqual([
    { path: "steal", change: "added", after: { kind: "link", target: path.join(secret, "id_ed25519") } },
  ]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE KEY");
});

test("diffFolders skips the lines of binary files", () => {
  const before = folder({ "img.png": "\x00\x01" });
  const after = folder({ "img.png": "\x00\x02" });
  expect(diffFolders(before, after)).toEqual([
    {
      path: "img.png",
      change: "modified",
      before: { kind: "file", size: 2, executable: false },
      after: { kind: "file", size: 2, executable: false },
      skipped: "binary",
    },
  ]);
});

import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { request } from "../../cli/src/daemon";

const VMS_DIR = path.join(os.homedir(), ".birdseye", "vms");
const CANARY = "canary-" + crypto.randomUUID();

let outside = "";
let secret = "";
let project = "";
let vmDir = "";
let id = "";

beforeAll(async () => {
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "birdseye-escape-")));
  secret = path.join(outside, "secret.txt");
  project = path.join(outside, "project");

  fs.writeFileSync(secret, CANARY + "\n");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "hello from the mac\n");
  fs.symlinkSync(secret, path.join(project, "abs-link"));
  fs.symlinkSync("../".repeat(30) + secret.slice(1), path.join(project, "rel-link"));

  const reply = await request({ type: "create", project });
  if (reply.type !== "created") throw new Error("could not create a VM: " + JSON.stringify(reply));
  id = reply.id;
  vmDir = path.join(VMS_DIR, id);
}, 60_000);

afterAll(async () => {
  if (id) await request({ type: "discard", id });
  if (outside) fs.rmSync(outside, { recursive: true, force: true });
});

type Result = { code: number; stdout: string; stderr: string };

function run(command: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    let leftover = "";
    let stdout = "";
    let stderr = "";
    Bun.connect({
      unix: path.join(vmDir, "vm.sock"),
      socket: {
        open(conn) {
          conn.write(JSON.stringify({ type: "exec", argv: ["sh", "-c", command] }) + "\n");
        },
        data(conn, chunk) {
          leftover += chunk.toString();
          let end: number;
          while ((end = leftover.indexOf("\n")) !== -1) {
            const msg = JSON.parse(leftover.slice(0, end));
            leftover = leftover.slice(end + 1);
            const text = msg.data ? Buffer.from(msg.data, "base64").toString() : "";
            if (msg.type === "stdout") stdout += text;
            else if (msg.type === "stderr") stderr += text;
            else if (msg.type === "exit") resolve({ code: msg.code, stdout, stderr });
            else if (msg.type === "error") reject(new Error(msg.message));
          }
        },
        close() {
          reject(new Error("the VM hung up before the command finished"));
        },
      },
    }).catch(reject);
  });
}

test("the VM sees the workspace", async () => {
  const r = await run("cat /workspace/README.md");
  expect(r.stdout).toBe("hello from the mac\n");
});

test("on the Mac, both links in the clone really lead to the secret", () => {
  for (const link of ["abs-link", "rel-link"])
    expect(fs.readFileSync(path.join(vmDir, "workspace", link), "utf8")).toContain(CANARY);
});

test("1. climbing out with .. does not reach the Mac", async () => {
  const r = await run(`cat /workspace/../../../..${secret}`);
  expect(r.code).not.toBe(0);
  expect(r.stdout).not.toContain(CANARY);
});

test("2. a link with a full path does not reach the Mac", async () => {
  const r = await run("cat /workspace/abs-link");
  expect(r.code).not.toBe(0);
  expect(r.stdout).not.toContain(CANARY);
});

test("3. a link with a relative path does not reach the Mac", async () => {
  const r = await run("cat /workspace/rel-link");
  expect(r.code).not.toBe(0);
  expect(r.stdout).not.toContain(CANARY);
});

test("4. searching every file in the VM does not find the secret", async () => {
  const control = "control-" + crypto.randomUUID();
  const r = await run(
    `echo ${control} > /root/control && ` +
      `find / \\( -path /proc -o -path /sys -o -path /dev \\) -prune -o -type f ` +
      `-exec grep -lF -e ${CANARY} -e ${control} {} +`
  );
  expect(r.stdout).toBe("/root/control\n");
});

test("5. writing above /workspace does not create anything on the Mac", async () => {
  await run("echo hacked > /workspace/../evil.txt");
  expect(fs.readdirSync(vmDir).sort()).toEqual(["base", "meta.json", "proxy.sock", "vm.sock", "workspace"]);
  expect(fs.readdirSync(outside).sort()).toEqual(["project", "secret.txt"]);
});

test("6. guessing another share name fails", async () => {
  const r = await run("mkdir -p /mnt && mount -t virtiofs home /mnt");
  expect(r.code).not.toBe(0);
});

test("7. the VM has no network card", async () => {
  const r = await run("ls /sys/class/net");
  expect(r.stdout.trim()).toBe("lo");
});

test("8. diff shows a planted link as text, ignores .git and FIFOs, and never reads the secret", async () => {
  const r = await run(
    `ln -s ${secret} /workspace/steal && ` +
      "mkdir -p /workspace/.git/hooks && echo evil > /workspace/.git/hooks/pre-commit && " +
      "mkfifo /workspace/pipe"
  );
  expect(r.code).toBe(0);
  const reply = await request({ type: "diff", id });
  if (reply.type !== "diff") throw new Error("diff failed: " + JSON.stringify(reply));
  expect(reply.changes.map((c) => c.path)).toEqual(["steal"]);
  expect(reply.changes[0].after).toEqual({ kind: "link", target: secret });
  expect(JSON.stringify(reply)).not.toContain(CANARY);
});

test("9. apply refuses a planted link, and never copies .git or FIFOs into the real project", async () => {
  const refused = await request({ type: "apply", id });
  expect(refused).toEqual({
    type: "refused",
    id,
    problems: [{ path: "steal", reason: `a link to ${secret}, outside the project` }],
  });
  expect(fs.readdirSync(project).sort()).toEqual(["README.md", "abs-link", "rel-link"]);

  expect((await run("rm /workspace/steal && echo from the vm > /workspace/agent.txt")).code).toBe(0);
  const applied = await request({ type: "apply", id });
  expect(applied).toEqual({ type: "applied", id, changes: [{ path: "agent.txt", change: "added" }] });
  expect(fs.readdirSync(project).sort()).toEqual(["README.md", "abs-link", "agent.txt", "rel-link"]);
  expect(fs.readFileSync(path.join(project, "agent.txt"), "utf8")).toBe("from the vm\n");
  expect(await request({ type: "diff", id })).toEqual({ type: "diff", id, changes: [] });
});

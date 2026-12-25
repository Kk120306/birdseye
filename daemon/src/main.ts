import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyChanges, type ApplyResult, type Problem } from "./apply";
import { diffFolders, type Change, type FileDiff } from "./diff";
import { startProxy } from "./proxy";

const MAX_HISTORY = 64 * 1024;
const STALL_SECONDS = 10;
const BOOT_SECONDS = 30;

const DIR = path.join(os.homedir(), ".birdseye");
const SOCKET = path.join(DIR, "daemon.sock");
const VMS_DIR = path.join(DIR, "vms");

const ROOT = path.resolve(import.meta.dir, "../..");
const VM_HELPER = path.join(ROOT, "vm-helper/.build/debug/vm-helper");
const KERNEL = path.join(ROOT, "images/out/vmlinuz");
const INITRD = path.join(ROOT, "images/out/initrd-birdseye");

type Request =
  | { type: "ping" }
  | { type: "list" }
  | { type: "create"; project: string }
  | { type: "stop"; id: string }
  | { type: "discard"; id: string }
  | { type: "diff"; id: string }
  | { type: "apply"; id: string }
  | { type: "shell"; vm: string; rows: number; cols: number }
  | { type: "attach"; vm: string; rows: number; cols: number }
  | { type: "input"; data: string }
  | { type: "resize"; rows: number; cols: number };
type Response =
  | { type: "pong" }
  | { type: "vms"; vms: { id: string; pid: number | null }[] }
  | { type: "error"; message: string }
  | { type: "created"; id: string }
  | { type: "stopped"; id: string }
  | { type: "discarded"; id: string }
  | { type: "diff"; id: string; changes: FileDiff[] }
  | { type: "applied"; id: string; changes: Change[] }
  | { type: "refused"; id: string; problems: Problem[] }
  | { type: "output"; data: string }
  | { type: "exit"; code: number };

type Client = { leftover: string; vm?: VM };
type Shell = {
  conn: Bun.Socket;
  clients: Set<Bun.Socket<Client>>;
  history: string[];
};
type VM = {
  id: string;
  dir: string;
  socket: string;
  project: string;
  proc: Bun.Subprocess;
  proxy: ReturnType<typeof startProxy>;
  shell?: Shell;
};

const vms = new Map<string, VM>();

fs.mkdirSync(VMS_DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DIR, 0o700);

fs.rmSync(SOCKET, { force: true });

const outboxes = new WeakMap<Bun.Socket<any>, Uint8Array[]>();

function write(socket: Bun.Socket<any>, data: string | Uint8Array) {
  const bytes = typeof data === "string" ? Buffer.from(data) : data;
  const outbox = outboxes.get(socket);
  if (outbox) {
    outbox.push(bytes);
    return;
  }
  const sent = socket.write(bytes);
  if (sent >= 0 && sent < bytes.length) {
    const waiting = [bytes.subarray(sent)];
    outboxes.set(socket, waiting);
    setTimeout(() => {
      if (outboxes.get(socket) !== waiting) return;
      console.log(
        `a client read nothing for ${STALL_SECONDS} seconds, disconnecting it`
      );
      socket.terminate();
    }, STALL_SECONDS * 1000);
  }
}

function flush(socket: Bun.Socket<any>) {
  const outbox = outboxes.get(socket);
  if (!outbox) return;
  outboxes.delete(socket);
  for (const chunk of outbox) write(socket, chunk);
}

function endAfterSending(socket: Bun.Socket<any>) {
  const outbox = outboxes.get(socket);
  outboxes.delete(socket);
  if (outbox) socket.end(Buffer.concat(outbox));
  else socket.end();
}

function anyClientBehind(clients: Set<Bun.Socket<Client>>) {
  for (const client of clients) if (outboxes.has(client)) return true;
  return false;
}

function resumeIfCaughtUp(shell: Shell | undefined) {
  if (shell && !anyClientBehind(shell.clients)) shell.conn.resume();
}

function send(client: Bun.Socket<Client>, message: Response) {
  write(client, JSON.stringify(message) + "\n");
}

async function createVM(project: string): Promise<VM> {
  const stat = fs.statSync(project, { throwIfNoEntry: false });
  if (!path.isAbsolute(project) || !stat?.isDirectory())
    throw new Error(`not a folder: ${project}`);

  const id = crypto.randomUUID().slice(0, 8);
  const dir = path.join(VMS_DIR, id);
  const socket = path.join(dir, "vm.sock");
  const base = path.join(dir, "base");
  const workspace = path.join(dir, "workspace");

  fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ project }) + "\n");
  if (!(await clone(project, base)) || !(await clone(base, workspace))) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error("could not copy the project");
  }

  const proxySocket = path.join(dir, "proxy.sock");
  const proxy = startProxy(proxySocket);
  const proc = Bun.spawn(
    [
      VM_HELPER,
      "--kernel", KERNEL,
      "--initrd", INITRD,
      "--socket", socket,
      "--proxy-socket", proxySocket,
      "--share", workspace,
    ],
    {
      stdout: "pipe",
      stderr: "ignore",
      onExit() {
        vms.delete(id);
        fs.rmSync(socket, { force: true });
        proxy.stop(true);
        fs.rmSync(proxySocket, { force: true });
      },
    }
  );

  const vm = { id, dir, socket, project, proc, proxy };
  vms.set(id, vm);

  const result = await Promise.race([
    waitForReady(proc.stdout),
    Bun.sleep(BOOT_SECONDS * 1000).then(() => "timeout" as const),
  ]);
  if (result === "ready") return vm;
  proc.kill();
  throw new Error(
    result === "exited"
      ? "vm-helper exited while the VM was booting"
      : "the VM did not start in time"
  );
}

async function waitForReady(stdout: ReadableStream<Uint8Array>) {
  let text = "";
  for await (const chunk of stdout) {
    text += new TextDecoder().decode(chunk);
    if (/^ready$/m.test(text)) return "ready" as const;
  }
  return "exited" as const;
}

async function openShell(vm: VM, rows: number, cols: number): Promise<Shell> {
  const clients = new Set<Bun.Socket<Client>>();
  const history: string[] = [];
  let historySize = 0;

  let leftover = "";
  const conn = await Bun.connect({
    unix: vm.socket,
    socket: {
      data(socket, chunk) {
        leftover += chunk.toString();
        let end: number;
        while ((end = leftover.indexOf("\n")) !== -1) {
          const line = leftover.slice(0, end);
          leftover = leftover.slice(end + 1);
          history.push(line);
          historySize += line.length;
          while (historySize > MAX_HISTORY)
            historySize -= history.shift()!.length;
          for (const client of clients) write(client, line + "\n");
        }
        if (anyClientBehind(clients)) socket.pause();
      },
      drain: flush,
      close() {
        vm.shell = undefined;
        for (const client of clients) endAfterSending(client);
      },
    },
  });
  write(
    conn,
    JSON.stringify({ type: "terminal", argv: ["sh"], rows, cols }) + "\n"
  );
  return { conn, clients, history };
}

async function handleRequest(client: Bun.Socket<Client>, req: Request) {
  switch (req.type) {
    case "ping":
      send(client, { type: "pong" });
      break;
    case "list": {
      const ids = fs
        .readdirSync(VMS_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
      send(client, {
        type: "vms",
        vms: ids.map((id) => ({ id, pid: vms.get(id)?.proc.pid ?? null })),
      });
      break;
    }
    case "create":
      try {
        const vm = await createVM(req.project);
        send(client, { type: "created", id: vm.id });
      } catch (err) {
        send(client, { type: "error", message: (err as Error).message });
      }
      break;
    case "stop": {
      const vm = vms.get(req.id);
      if (!vm) {
        send(client, { type: "error", message: "no VM with id " + req.id });
        break;
      }
      stopVM(vm);
      send(client, { type: "stopped", id: req.id });
      break;
    }
    case "discard": {
      const dir = workspaceDir(req.id);
      if (!dir) {
        send(client, { type: "error", message: "no workspace with id " + req.id });
        break;
      }
      const vm = vms.get(req.id);
      if (vm) stopVM(vm);
      fs.rmSync(dir, { recursive: true, force: true });
      send(client, { type: "discarded", id: req.id });
      break;
    }
    case "diff": {
      const dir = workspaceDir(req.id);
      if (!dir) {
        send(client, { type: "error", message: "no workspace with id " + req.id });
        break;
      }
      try {
        readProject(dir);
        const changes = diffFolders(path.join(dir, "base"), path.join(dir, "workspace"));
        send(client, { type: "diff", id: req.id, changes });
      } catch (err) {
        send(client, { type: "error", message: (err as Error).message });
      }
      break;
    }
    case "apply": {
      const dir = workspaceDir(req.id);
      if (!dir) {
        send(client, { type: "error", message: "no workspace with id " + req.id });
        break;
      }
      if (applying.has(dir)) {
        send(client, { type: "error", message: "an apply is already running for " + req.id });
        break;
      }
      applying.add(dir);
      try {
        const { applied, problems } = await applyWorkspace(dir);
        if (problems.length > 0) send(client, { type: "refused", id: req.id, problems });
        else send(client, { type: "applied", id: req.id, changes: applied });
      } catch (err) {
        send(client, { type: "error", message: (err as Error).message });
      } finally {
        applying.delete(dir);
      }
      break;
    }
    case "shell": {
      const vm = vms.get(req.vm);
      if (!vm) {
        send(client, { type: "error", message: "no VM with id " + req.vm });
        break;
      }
      if (vm.shell) {
        send(client, { type: "error", message: "this VM already has a shell" });
        break;
      }
      try {
        vm.shell = await openShell(vm, req.rows, req.cols);
      } catch {
        send(client, { type: "error", message: "could not reach the VM" });
        break;
      }
      vm.shell.clients.add(client);
      client.data.vm = vm;
      break;
    }
    case "attach": {
      const vm = vms.get(req.vm);
      if (!vm?.shell) {
        send(client, {
          type: "error",
          message: "this VM has no shell to attach to",
        });
        break;
      }
      write(client, vm.shell.history.map((line) => line + "\n").join(""));
      vm.shell.clients.add(client);
      client.data.vm = vm;
      write(
        vm.shell.conn,
        JSON.stringify({ type: "resize", rows: req.rows, cols: req.cols }) +
          "\n"
      );
      break;
    }
    case "input":
    case "resize": {
      const shell = client.data.vm?.shell;
      if (!shell) {
        send(client, { type: "error", message: "not attached to a shell" });
        break;
      }
      write(shell.conn, JSON.stringify(req) + "\n");
      break;
    }
    default:
      send(client, {
        type: "error",
        message: "unknown request type: " + (req as { type: string }).type,
      });
  }
}

Bun.listen<Client>({
  unix: SOCKET,
  socket: {
    open(client) {
      client.data = { leftover: "" };
    },
    data(client, chunk) {
      client.data.leftover += chunk.toString();
      let end: number;
      while ((end = client.data.leftover.indexOf("\n")) !== -1) {
        const line = client.data.leftover.slice(0, end);
        client.data.leftover = client.data.leftover.slice(end + 1);

        let req: Request;
        try {
          req = JSON.parse(line) as Request;
        } catch {
          send(client, { type: "error", message: "bad request: not JSON" });
          continue;
        }
        handleRequest(client, req);
      }
    },
    drain(client) {
      flush(client);
      resumeIfCaughtUp(client.data.vm?.shell);
    },
    close(client) {
      client.data.vm?.shell?.clients.delete(client);
      resumeIfCaughtUp(client.data.vm?.shell);
    },
  },
});

async function clone(from: string, to: string): Promise<boolean> {
  const cp = Bun.spawn(["cp", "-cR", from, to], { stdout: "ignore", stderr: "ignore" });
  return (await cp.exited) === 0;
}

function readProject(dir: string): string {
  if (!fs.existsSync(path.join(dir, "base")))
    throw new Error("this workspace was made before apply existed. Discard it and start a new VM.");
  const { project } = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  if (!fs.existsSync(project)) throw new Error(`the project folder is gone: ${project}`);
  return project;
}

const applying = new Set<string>();

async function applyWorkspace(dir: string): Promise<ApplyResult> {
  const project = readProject(dir);
  const base = path.join(dir, "base");
  const snapshot = path.join(dir, "snapshot");
  fs.rmSync(snapshot, { recursive: true, force: true });
  if (!(await clone(path.join(dir, "workspace"), snapshot)))
    throw new Error("could not take a snapshot of the workspace");
  try {
    const result = applyChanges(base, snapshot, project);
    if (result.problems.length === 0) {
      const old = path.join(dir, "base-old");
      fs.renameSync(base, old);
      fs.renameSync(snapshot, base);
      fs.rmSync(old, { recursive: true, force: true });
    }
    return result;
  } finally {
    fs.rmSync(snapshot, { recursive: true, force: true });
  }
}

function workspaceDir(id: unknown): string | null {
  if (typeof id !== "string" || !/^[0-9a-f]{8}$/.test(id)) return null;
  const dir = path.join(VMS_DIR, id);
  return fs.existsSync(dir) ? dir : null;
}

function stopVM(vm: VM) {
  vms.delete(vm.id);
  vm.proc.kill();
  fs.rmSync(vm.socket, { force: true });
  vm.proxy.stop(true);
  fs.rmSync(path.join(vm.dir, "proxy.sock"), { force: true });
}

function stopAllVMs() {
  for (const vm of vms.values()) stopVM(vm);
  process.exit(0);
}

process.on("SIGINT", stopAllVMs);
process.on("SIGTERM", stopAllVMs);

console.log(`daemon listening on ${SOCKET}`);

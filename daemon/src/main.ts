import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_HISTORY = 64 * 1024;
const STALL_SECONDS = 10;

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
  const workspace = path.join(dir, "workspace");

  fs.mkdirSync(dir, { mode: 0o700 });
  const cp = Bun.spawn(["cp", "-cR", project, workspace], {
    stdout: "ignore",
    stderr: "ignore",
  });
  if ((await cp.exited) !== 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error("could not copy the project");
  }

  const proc = Bun.spawn(
    [VM_HELPER, "--kernel", KERNEL, "--initrd", INITRD, "--socket", socket, "--share", workspace],
    {
      stdout: "ignore",
      stderr: "ignore",
      onExit() {
        vms.delete(id);
        fs.rmSync(socket, { force: true });
      },
    }
  );

  const vm = { id, dir, socket, project, proc };
  vms.set(id, vm);

  for (let attempt = 0; attempt < 150; attempt++) {
    if (await vmAnswers(socket)) return vm;
    if (proc.exitCode !== null || proc.signalCode !== null)
      throw new Error("vm-helper exited while the VM was booting");
    await Bun.sleep(200);
  }
  proc.kill();
  throw new Error("the VM did not start in time");
}

function vmAnswers(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    let leftover = "";
    Bun.connect({
      unix: socket,
      socket: {
        open(conn) {
          conn.write(JSON.stringify({ type: "exec", argv: ["true"] }) + "\n");
        },
        data(conn, chunk) {
          leftover += chunk.toString();
          let end: number;
          while ((end = leftover.indexOf("\n")) !== -1) {
            const msg = JSON.parse(leftover.slice(0, end));
            leftover = leftover.slice(end + 1);
            if (msg.type === "exit") resolve(msg.code === 0);
          }
        },
        close() {
          resolve(false);
        },
      },
    }).catch(() => resolve(false));
  });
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
      const valid = typeof req.id === "string" && /^[0-9a-f]{8}$/.test(req.id);
      const dir = valid ? path.join(VMS_DIR, req.id) : "";
      if (!valid || !fs.existsSync(dir)) {
        send(client, { type: "error", message: "no workspace with id " + req.id });
        break;
      }
      const vm = vms.get(req.id);
      if (vm) stopVM(vm);
      fs.rmSync(dir, { recursive: true, force: true });
      send(client, { type: "discarded", id: req.id });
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

function stopVM(vm: VM) {
  vms.delete(vm.id);
  vm.proc.kill();
  fs.rmSync(vm.socket, { force: true });
}

function stopAllVMs() {
  for (const vm of vms.values()) stopVM(vm);
  process.exit(0);
}

process.on("SIGINT", stopAllVMs);
process.on("SIGTERM", stopAllVMs);

console.log(`daemon listening on ${SOCKET}`);

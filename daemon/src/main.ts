import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
  | { type: "create" }
  | { type: "stop"; id: string }
  | { type: "shell"; vm: string; rows: number; cols: number }
  | { type: "input"; data: string }
  | { type: "resize"; rows: number; cols: number };
type Response =
  | { type: "pong" }
  | { type: "vms"; vms: { id: string; pid: number }[] }
  | { type: "error"; message: string }
  | { type: "created"; id: string }
  | { type: "stopped"; id: string }
  | { type: "output"; data: string }
  | { type: "exit"; code: number };

type Client = { leftover: string; vm?: VM };
type Shell = { conn: Bun.Socket; clients: Set<Bun.Socket<Client>> };
type VM = { id: string; socket: string; proc: Bun.Subprocess; shell?: Shell };

const vms = new Map<string, VM>();

fs.mkdirSync(VMS_DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DIR, 0o700);

fs.rmSync(SOCKET, { force: true });

function send(client: Bun.Socket<Client>, message: Response) {
  client.write(JSON.stringify(message) + "\n");
}

async function createVM(): Promise<VM> {
  const id = crypto.randomUUID().slice(0, 8);
  const socket = path.join(VMS_DIR, id + ".sock");

  const proc = Bun.spawn(
    [VM_HELPER, "--kernel", KERNEL, "--initrd", INITRD, "--socket", socket],
    {
      stdout: "ignore",
      stderr: "ignore",
      onExit() {
        vms.delete(id);
        fs.rmSync(socket, { force: true });
      },
    }
  );

  const vm = { id, socket, proc };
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
  let leftover = "";
  const conn = await Bun.connect({
    unix: vm.socket,
    socket: {
      data(_conn, chunk) {
        leftover += chunk.toString();
        let end: number;
        while ((end = leftover.indexOf("\n")) !== -1) {
          const line = leftover.slice(0, end);
          leftover = leftover.slice(end + 1);
          for (const client of clients) client.write(line + "\n");
        }
      },
      close() {
        vm.shell = undefined;
        for (const client of clients) client.end();
      },
    },
  });
  conn.write(JSON.stringify({ type: "terminal", argv: ["sh"], rows, cols }) + "\n");
  return { conn, clients };
}

async function handleRequest(client: Bun.Socket<Client>, req: Request) {
  switch (req.type) {
    case "ping":
      send(client, { type: "pong" });
      break;
    case "list":
      send(client, {
        type: "vms",
        vms: [...vms.values()].map((vm) => ({ id: vm.id, pid: vm.proc.pid })),
      });
      break;
    case "create":
      try {
        const vm = await createVM();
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
    case "input":
    case "resize": {
      const shell = client.data.vm?.shell;
      if (!shell) {
        send(client, { type: "error", message: "not attached to a shell" });
        break;
      }
      shell.conn.write(JSON.stringify(req) + "\n");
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
    close(client) {
      client.data.vm?.shell?.clients.delete(client);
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

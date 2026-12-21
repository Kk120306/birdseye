import os from "node:os";
import path from "node:path";

const SOCKET = path.join(os.homedir(), ".birdseye", "daemon.sock");

const vm = process.argv[2];
if (!vm) {
  console.error("usage: bun cli/src/terminal.ts <vm-id>");
  process.exit(1);
}

type VMMessage =
  | { type: "output"; data: string } 
  | { type: "exit"; code: number }
  | { type: "error"; message: string };

let leftover = ""; 

function handleMessage(msg: VMMessage) {
  switch (msg.type) {
    case "output":
      process.stdout.write(Buffer.from(msg.data, "base64"));
      break;
    case "exit":
      process.exit(msg.code);
    case "error":
      console.error("terminal:", msg.message);
      process.exit(1);
  }
}

const socket = await Bun.connect({
  unix: SOCKET,
  socket: {
    data(socket, chunk) {
      leftover += chunk.toString();
      let end = leftover.indexOf("\n");
      while (end !== -1) {
        const line = leftover.slice(0, end);
        leftover = leftover.slice(end + 1);
        handleMessage(JSON.parse(line) as VMMessage);
        end = leftover.indexOf("\n");
      }
    },
    close() {
      console.error("terminal: the connection closed before the session finished. Is the daemon running?");
      process.exit(1);
    },
  },
});

const rows = process.stdout.rows || 24;
const cols = process.stdout.columns || 80;
socket.write(JSON.stringify({ type: "shell", vm, rows, cols }) + "\n");

if (process.stdin.isTTY) process.stdin.setRawMode(true);

// Put the Mac terminal back to normal whenever this program ends, however it ends.
process.on("exit", () => {
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
});

// The window changed size: tell the VM, so programs there redraw to fit.
process.on("SIGWINCH", () => {
  const rows = process.stdout.rows;
  const cols = process.stdout.columns;
  socket.write(JSON.stringify({ type: "resize", rows, cols }) + "\n");
});

process.stdin.on("data", (keys: Buffer) => {
  const data = keys.toString("base64");
  socket.write(JSON.stringify({ type: "input", data }) + "\n");
});

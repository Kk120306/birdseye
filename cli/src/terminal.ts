import { SOCKET } from "./daemon";

const DETACH_KEY = 0x1d;

type Message =
  | { type: "output"; data: string }
  | { type: "exit"; code: number }
  | { type: "error"; message: string };

export async function runTerminal(start: "shell" | "attach", vm: string) {
  let leftover = "";
  let waiting = Buffer.alloc(0);

  function handleMessage(msg: Message) {
    switch (msg.type) {
      case "output":
        process.stdout.write(Buffer.from(msg.data, "base64"));
        break;
      case "exit":
        process.exit(msg.code);
      case "error":
        console.error("birdseye:", msg.message);
        process.exit(1);
    }
  }

  function flush() {
    if (waiting.length === 0) return;
    const sent = socket.write(waiting);
    if (sent < 0) return;
    waiting = waiting.subarray(sent);
    if (waiting.length > 0) process.stdin.pause();
    else process.stdin.resume();
  }

  function send(message: object) {
    waiting = Buffer.concat([waiting, Buffer.from(JSON.stringify(message) + "\n")]);
    flush();
  }

  const socket = await Bun.connect({
    unix: SOCKET,
    socket: {
      data(_socket, chunk) {
        leftover += chunk.toString();
        let end: number;
        while ((end = leftover.indexOf("\n")) !== -1) {
          const line = leftover.slice(0, end);
          leftover = leftover.slice(end + 1);
          handleMessage(JSON.parse(line) as Message);
        }
      },
      drain: flush,
      close() {
        console.error("birdseye: lost the connection to the daemon");
        process.exit(1);
      },
    },
  });

  const rows = process.stdout.rows || 24;
  const cols = process.stdout.columns || 80;
  send({ type: start, vm, rows, cols });

  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.on("exit", () => {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  });

  process.on("SIGWINCH", () => {
    send({ type: "resize", rows: process.stdout.rows, cols: process.stdout.columns });
  });

  process.stdin.on("data", (keys: Buffer) => {
    if (keys.includes(DETACH_KEY)) {
      process.stderr.write(`\r\ndetached from ${vm}. Reattach with: birdseye attach ${vm}\r\n`);
      process.exit(0);
    }
    send({ type: "input", data: keys.toString("base64") });
  });
}

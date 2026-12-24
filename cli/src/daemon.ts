import os from "node:os";
import path from "node:path";

export const SOCKET = path.join(os.homedir(), ".birdseye", "daemon.sock");

export type Entry =
  | { kind: "file"; size: number; executable: boolean }
  | { kind: "link"; target: string };

export type FileDiff = {
  path: string;
  change: "added" | "modified" | "deleted";
  before?: Entry;
  after?: Entry;
  patch?: string;
  skipped?: "binary" | "too large";
};

export type Reply =
  | { type: "pong" }
  | { type: "vms"; vms: { id: string; pid: number | null }[] }
  | { type: "created"; id: string }
  | { type: "stopped"; id: string }
  | { type: "discarded"; id: string }
  | { type: "diff"; id: string; changes: FileDiff[] }
  | { type: "applied"; id: string; changes: { path: string; change: FileDiff["change"] }[] }
  | { type: "refused"; id: string; problems: { path: string; reason: string }[] }
  | { type: "error"; message: string };

export function request(message: object): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let leftover = "";
    let answered = false;
    Bun.connect({
      unix: SOCKET,
      socket: {
        open(socket) {
          socket.write(JSON.stringify(message) + "\n");
        },
        data(socket, chunk) {
          leftover += chunk.toString();
          const end = leftover.indexOf("\n");
          if (end === -1) return;
          answered = true;
          resolve(JSON.parse(leftover.slice(0, end)) as Reply);
          socket.end();
        },
        close() {
          if (!answered) reject(new Error("the daemon hung up without answering"));
        },
      },
    }).catch(() => reject(new Error(`can't reach the daemon at ${SOCKET}. Is it running?`)));
  });
}

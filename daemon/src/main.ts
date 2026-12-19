import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = path.join(os.homedir(), ".birdseye");
const SOCKET = path.join(DIR, "daemon.sock");

type Request = { type: "ping" };

type Client = { leftover: string };

fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DIR, 0o700);

fs.rmSync(SOCKET, { force: true });

function send(client: Bun.Socket<Client>, message: object) {
  client.write(JSON.stringify(message) + "\n");
}

function handleRequest(client: Bun.Socket<Client>, req: Request) {
  switch (req.type) {
    case "ping":
      send(client, { type: "pong" });
      break;
    default:
      send(client, { type: "error", message: "unknown request type: " + (req as { type: string }).type });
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
  },
});

console.log(`daemon listening on ${SOCKET}`);

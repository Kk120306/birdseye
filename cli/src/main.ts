#!/usr/bin/env bun
import { request, type Entry, type FileDiff } from "./daemon";
import { runTerminal } from "./terminal";

const USAGE = `usage:
  birdseye shell          start a VM and open a shell in it
  birdseye attach <id>    reconnect to a VM's shell
  birdseye ls             list VMs, running and stopped
  birdseye stop <id>      stop a VM, keeping its workspace
  birdseye diff <id>      show what changed in a VM's workspace
  birdseye apply <id>     copy those changes into the real project
  birdseye discard <id>   stop a VM and delete its workspace`;

const [command, id] = process.argv.slice(2);

try {
  switch (command) {
    case "shell": {
      const reply = await request({ type: "create", project: process.cwd() });
      if (reply.type === "error") throw new Error(reply.message);
      if (reply.type !== "created")
        throw new Error("unexpected reply: " + reply.type);
      console.log(`started VM ${reply.id}`);
      await runTerminal("shell", reply.id);
      break;
    }
    case "attach": {
      if (!id)
        throw new Error("attach needs a VM id. Run `birdseye ls` to see them.");
      await runTerminal("attach", id);
      break;
    }
    case "ls": {
      const reply = await request({ type: "list" });
      if (reply.type === "error") throw new Error(reply.message);
      if (reply.type !== "vms")
        throw new Error("unexpected reply: " + reply.type);
      if (reply.vms.length === 0) {
        console.log("no VMs");
        break;
      }
      console.log("ID".padEnd(10) + "STATE");
      for (const vm of reply.vms) {
        const state = vm.pid === null ? "stopped" : `running (pid ${vm.pid})`;
        console.log(vm.id.padEnd(10) + state);
      }
      break;
    }
    case "stop": {
      if (!id)
        throw new Error("stop needs a VM id. Run `birdseye ls` to see them.");
      const reply = await request({ type: "stop", id });
      if (reply.type === "error") throw new Error(reply.message);
      console.log(`stopped VM ${id}`);
      break;
    }
    case "diff": {
      if (!id)
        throw new Error("diff needs a VM id. Run `birdseye ls` to see them.");
      const reply = await request({ type: "diff", id });
      if (reply.type === "error") throw new Error(reply.message);
      if (reply.type !== "diff")
        throw new Error("unexpected reply: " + reply.type);
      if (reply.changes.length === 0) console.log("no changes");
      else console.log(reply.changes.map(formatChange).join("\n\n"));
      break;
    }
    case "apply": {
      if (!id)
        throw new Error("apply needs a VM id. Run `birdseye ls` to see them.");
      const reply = await request({ type: "apply", id });
      if (reply.type === "error") throw new Error(reply.message);
      if (reply.type === "refused") {
        console.error("nothing was applied, because:");
        for (const p of reply.problems) console.error(`  ${p.path}: ${p.reason}`);
        process.exit(1);
      }
      if (reply.type !== "applied")
        throw new Error("unexpected reply: " + reply.type);
      if (reply.changes.length === 0) console.log("nothing to apply");
      for (const c of reply.changes) console.log(`${c.change.padEnd(9)} ${c.path}`);
      break;
    }
    case "discard": {
      if (!id)
        throw new Error("discard needs a VM id. Run `birdseye ls` to see them.");
      const reply = await request({ type: "discard", id });
      if (reply.type === "error") throw new Error(reply.message);
      console.log(`discarded VM ${id} and its workspace`);
      break;
    }
    default:
      console.error(USAGE);
      process.exit(1);
  }
} catch (err) {
  console.error("birdseye:", (err as Error).message);
  process.exit(1);
}

function color(code: number, text: string) {
  return process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text;
}

function describe(entry: Entry) {
  if (entry.kind === "link") return `a link to ${entry.target}`;
  return entry.executable ? "an executable file" : "a regular file";
}

function formatChange(c: FileDiff) {
  const colors = { added: 32, modified: 33, deleted: 31 };
  const lines = [color(1, color(colors[c.change], `${c.change} ${c.path}`))];
  if (c.before && c.after && describe(c.before) !== describe(c.after))
    lines.push(`  was ${describe(c.before)}, now ${describe(c.after)}`);
  else if (c.after?.kind === "link") lines.push(`  link to ${c.after.target}`);
  else if (c.before?.kind === "link") lines.push(`  link to ${c.before.target}`);
  if (c.skipped === "binary") lines.push("  binary file, contents not shown");
  if (c.skipped === "too large") lines.push("  larger than 1 MB, contents not shown");
  for (const line of c.patch?.split("\n").slice(2) ?? []) {
    if (line === "") continue;
    if (line.startsWith("@@")) lines.push(color(36, line));
    else if (line.startsWith("+")) lines.push(color(32, line));
    else if (line.startsWith("-")) lines.push(color(31, line));
    else lines.push(line);
  }
  return lines.join("\n");
}

#!/usr/bin/env bun
import { request } from "./daemon";
import { runTerminal } from "./terminal";

const USAGE = `usage:
  birdseye shell          start a VM and open a shell in it
  birdseye attach <id>    reconnect to a VM's shell
  birdseye ls             list running VMs
  birdseye stop <id>      stop a VM`;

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
        console.log("no VMs running");
        break;
      }
      console.log("ID".padEnd(10) + "PID");
      for (const vm of reply.vms) console.log(vm.id.padEnd(10) + vm.pid);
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
    default:
      console.error(USAGE);
      process.exit(1);
  }
} catch (err) {
  console.error("birdseye:", (err as Error).message);
  process.exit(1);
}

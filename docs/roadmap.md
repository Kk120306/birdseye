# Roadmap

Each milestone ends with something you can run and demo.
Do not start the next milestone until the current one works end to end.

M1 to M7 build the engine with only a CLI on top.
The app comes after, as a client of a daemon that already works.

## Engine

### M1 - Boot Linux from Swift

- vm-helper boots a Linux kernel and initramfs with `VZLinuxBootLoader`.
- Serial console output streams to the terminal.
- **Done when:** `vm-helper boot` prints the guest kernel log and drops into a shell.

### M2 - Supervisor over vsock

- The Go supervisor runs as PID 1 and listens on vsock.
- vm-helper bridges the vsock port to a Unix socket on the Mac.
- **Done when:** a command sent from the Mac runs in the VM, with stdout, stderr, and the exit code streamed back, and an interactive PTY session works.

### M3 - Daemon and CLI

- The daemon owns VMs and exposes an API over a Unix socket: create a task, run a command, attach a terminal, subscribe to events.
- The `birdseye` CLI is a thin client of that API.
- **Done when:** `birdseye shell` opens a shell in a VM, you detach, and `birdseye attach` reconnects to the same running VM.

### M4 - Workspace

- APFS clone of the project, shared into the VM at `/workspace` with VirtioFS.
- Diff and apply as daemon API calls, exposed as `birdseye diff` and `birdseye apply`.
- **Done when:** you edit a file inside the VM, see it in `birdseye diff`, and apply it to the real repo.

### M5 - Network policy

- No network device in the VM.
- Egress proxy over vsock with a domain allowlist, and every request logged as a daemon event.
- **Done when:** `npm install` works, `curl https://example.com` is blocked, and both show up in `birdseye log`.

### M6 - Real agents

- Debian-based root filesystem with Node, Claude Code, and Codex.
- Credentials copied in from the Mac, with refresh sync-back.
- Port forwarding for OAuth callbacks and dev servers.
- **Done when:** `birdseye run -- claude` starts already logged in, and you use it for your own daily work.

### M7 - Escape test suite

- `tests/escape/` contains scripted attacks that must fail: reading host files, reaching blocked domains, writing outside the workspace, fork bombs.
- Runs on every commit.
- **Done when:** CI is green and the suite is documented.

## App

### M8 - App shell

- Electron and React app that connects to the daemon.
- Sidebar of projects and tasks, a "new task" flow, and the agent session rendered with xterm.js.
- **Done when:** you run Claude Code in a VM entirely from the app, quit the app, reopen it, and the session is still there.

### M9 - Review

- Review panel with the Monaco diff editor, live as the agent edits.
- Apply everything, apply per file, or discard.
- **Done when:** task, review, and apply all happen in the app without touching the CLI.

### M10 - The bird's-eye view

- Live activity feed per task: commands, file writes, network requests.
- Network approval prompts: allow once, always allow for this project, or deny.
- Several tasks running in parallel, with an overview of all of them.
- Embedded preview pane for forwarded dev servers.
- **Done when:** you run three agents at once and can see exactly what each one is doing from one screen.

### M11 - Speed

- Minimal custom kernel, VM state save and restore, warm VM pool.
- **Done when:** a new task starts in under one second, with cold and warm benchmarks published in the README.

### M12 - Launch

- Signed and notarized app, README with a demo video, a blog post about the hardest problem, Show HN.

## Stretch

- Structured mode: a native chat UI driven by the agents' machine-readable interfaces.
- Proxy-side credential injection, so the VM never holds real tokens.
- Clipboard bridge, so pasting images into the agent works.
- Checkpoints and rollback during a run.

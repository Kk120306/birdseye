# Architecture

## Overview

BirdsEye is a desktop app that runs existing agents (Claude Code, Codex) inside isolated microVMs.
It does not implement its own agent.

```
YOUR MAC                                                       MICROVM (one per task)
─────────────────────────────────────────────────              ─────────────────────────────
BirdsEye app (Electron)          birdseye CLI (TS)
        │                                │
        └──── Unix socket: requests + event stream
                         │
                  daemon (TS, Bun) ──Unix socket──► vm-helper (Swift) ──boots──► supervisor (Go, PID 1)
                         │                               │                          │ starts
                         │                               └──── vsock ───────────────┤
                         │                                                          ▼
                  proxy (TS) ◄───────────── vsock ──────────────────────── Claude Code / Codex
                         │                                                          │
                         ▼                                                          ▼
                internet (allowlist only)                       /workspace (VirtioFS share of the clone)
```

The daemon owns everything: VMs, workspaces, the proxy, credentials, and the audit log.
The app and the CLI are both thin clients of the daemon.
The Mac only orchestrates, and the VMs do all the work.

## Components

| Component | Language | Responsibility |
|---|---|---|
| `app/` | TypeScript (Electron, React) | The desktop UI: tasks, agent sessions, diff review, activity feed, approvals |
| `daemon/` | TypeScript (Bun) | Task and VM lifecycle, workspace cloning, diff and apply, proxy, credentials, audit log, client API |
| `cli/` | TypeScript (Bun) | Thin client of the daemon API, for scripting and debugging |
| `vm-helper/` | Swift | Thin wrapper over Apple's Virtualization framework: boot, stop, snapshot, bridge vsock to Unix sockets |
| `supervisor/` | Go | PID 1 inside the VM: mounts filesystems, starts the agent in a PTY, streams I/O, reaps processes |
| `images/` | Shell | Builds the guest kernel and root filesystem |
| `protocol/` | Schemas | Message formats shared by TypeScript, Swift, and Go |

## Why the daemon is separate from the app

- Agents keep running when the app window closes or crashes, and the app reattaches when it reopens.
- The app and the CLI share one implementation, so the CLI doubles as a test harness for everything the app does.
- The app stays a pure UI.
  It renders state and sends requests, and never touches VMs, files, or credentials directly.

## Why Electron

- The UI stays in TypeScript and React.
- The two hardest UI pieces have mature web components: xterm.js for terminals and the Monaco diff editor for review.
- A native SwiftUI app was considered and rejected.
  Its terminal and diff components are weaker, and it would push far more code into Swift.

## Agent sessions

There are two ways to show an agent in the app.

1. **Terminal mode (first).**
   The agent's normal terminal UI runs in a PTY inside the VM, and the app renders it with xterm.js.
   It works with any agent, unchanged.
2. **Structured mode (later).**
   The agent runs in its machine-readable mode, such as the Claude Agent SDK or Codex's app server, and the supervisor forwards its events.
   The app renders its own chat UI, tool calls, and file edits.
   Check each tool's current headless interface before building this, because they change often.

## Approvals move to the network

Inside a VM, commands do not need approval, because nothing they do can reach the Mac.
The decision that still matters is network egress.
When an agent reaches a host that is not on the allowlist, the proxy holds the connection and the app asks: allow once, always allow for this project, or deny.

## Why this language split

TypeScript is the default.
Two parts cannot be TypeScript:

- **vm-helper is Swift** because the Virtualization framework only exposes Swift and Objective-C APIs.
  On the host side, vsock is also only reachable through that API, so the helper bridges vsock ports to plain Unix sockets.
  Everything else on the host then talks ordinary sockets.
- **supervisor is Go** because PID 1 must call `mount`, `setsid`, and PTY ioctls, and reap zombie processes.
  Node and Bun cannot do this cleanly.
  Go builds a single static binary with no runtime to ship into the VM.

Keep the Swift and Go parts small.
If logic does not need the OS, it belongs in TypeScript.

## Channels

| What | Channel | Direction |
|---|---|---|
| App and CLI to daemon | Unix socket: JSON requests plus a subscribable event stream | Mac only |
| Daemon to vm-helper | Unix socket, newline-delimited JSON | Mac only |
| Control messages and terminal I/O | vsock | Both ways |
| Project files | VirtioFS share of the APFS clone, mounted at `/workspace` | Both ways, live |
| Files the user sends (screenshots) | VirtioFS share mounted read-only at `/inbox` | Mac to VM |
| Internet traffic | HTTP `CONNECT` proxy over vsock | VM to allowlisted hosts |
| Logins and dev servers | Port forwarding over vsock, previewed in the app | Both ways |

The VM has no network device.
This is the core security property, not an optimization.

## Workspace lifecycle

1. The daemon clones the project with `cp -c -R` (APFS `clonefile`), which is instant and costs no extra disk space.
2. vm-helper shares the clone into the VM with VirtioFS.
3. The agent edits `/workspace`, which is the clone.
4. The review panel shows a git diff between the clone and the real project.
5. Applying brings the chosen changes into the real project.

## Credentials

On start, the daemon copies the user's existing logins into the VM:

- Claude Code: read from the macOS Keychain, written to `~/.claude/.credentials.json` in the VM.
- Codex: read from `~/.codex/auth.json`, written to the same path in the VM.

Credentials live on tmpfs inside the VM and never touch the guest disk.
OAuth refresh tokens rotate, so when a tool refreshes inside the VM, the new tokens must be synced back to the Mac.
Otherwise the Mac and VM copies diverge and one of them gets logged out.
The long-term design is proxy-side injection, where the VM only ever holds placeholder tokens.

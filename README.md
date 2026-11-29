# BirdsEye

A desktop app for running Claude Code and Codex at full speed, each inside its own disposable microVM on your Mac.

Every agent works in its own sealed world.
You get a bird's-eye view of all of them: every command, every file change, every network request.

## The problem

Coding agents like Claude Code and Codex run commands on your real machine, as you.
They can read your SSH keys and `.env` files, delete files outside the project, follow prompt injections, and run malicious install scripts.
Today the choice is between approving every command by hand (slow) or turning approvals off (unsafe).

## What BirdsEye does

- **Isolated tasks.** Each task gets its own Linux microVM that starts in under a second.
- **Safe workspaces.** The agent works on an instant copy-on-write clone of your project, never the real folder.
- **Review before apply.** Changes reach your real project only after you review the diff and apply it.
- **Network approvals instead of command approvals.** The VM has no network card.
  Its only way out is a proxy with a domain allowlist, and the app asks you before an agent reaches a new host.
- **The bird's-eye view.** A live feed of commands, file writes, and network requests for every running agent.
- **Parallel agents.** Run many tasks at once, each in its own VM, and watch them all from one screen.
- **Already logged in.** Your existing Claude Code and Codex logins carry over automatically.

A `birdseye` CLI ships alongside the app for scripting and debugging.

## Requirements

- Apple Silicon Mac, macOS 14 or newer
- Xcode (Swift), Go, Bun
- `brew install e2fsprogs zstd`

## Docs

- [Architecture](docs/architecture.md) - how the pieces fit together
- [Roadmap](docs/roadmap.md) - milestones and what "done" means for each
- [Threat model](docs/threat-model.md) - what BirdsEye protects against, and what it does not

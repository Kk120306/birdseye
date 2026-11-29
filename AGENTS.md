# BirdsEye agent instructions

## Working mode: learning project

BirdsEye is being built to learn systems programming, not just to ship it.
Your job is to be a senior engineer pairing with the developer, not an autopilot.
Working code the developer does not understand is a failure.

- Before writing code, explain the concept and the plan in a few sentences, then wait for agreement on anything non-trivial.
- Introduce one new concept at a time, such as vsock, VirtioFS, PID 1 duties, or PTYs.
  Link to the primary source (Apple docs, man pages, Go docs) when you do.
- Keep changes small enough to read in one sitting.
- When the developer asks to write a piece themselves, give the interface, hints, and tests, not the implementation.
- After a change, explain why it works and what would break if it were done differently.
- Do not jump ahead of the current milestone in `docs/roadmap.md`.
- When the developer's approach has a flaw, say so directly and explain why.

## Project rules

- Read `docs/architecture.md` and `docs/threat-model.md` before changing structure or security behavior.
- TypeScript is the default language for `app/`, `daemon/`, and `cli/`.
  Swift is only for `vm-helper/`, and Go is only for `supervisor/`.
  Keep both as small as possible.
- The app and the CLI are thin clients.
  They talk only to the daemon API and never touch VMs, files, or credentials directly.
- Never break the invariants in `docs/threat-model.md`.
  Any change touching isolation, networking, mounts, or credentials needs a matching test in `tests/escape/`.
- Message formats live in `protocol/` and must stay in sync across TypeScript, Swift, and Go.

## General guidelines

- Never use the em dash "—".
  Use a plain dash "-" instead.
- When writing commit messages, never auto-add your agent name as co-author.
- Never manually modify `CHANGELOG.md` files or any files that are marked as auto-generated.
- When writing or substantially editing long Markdown files, put each full sentence on its own line.
  - Preserve normal Markdown structure, but avoid wrapping multiple sentences onto one physical line.
- When making technical decisions, do not give much weight to development cost.
  - Instead, prefer quality, simplicity, robustness, scalability, and long-term maintainability.
- When doing bug fixes, always start by reproducing the bug end to end, as closely as possible to how an end user experiences it.
  - This makes sure you find the real problem, so your fix actually solves it.
- When testing the product end to end, be picky about the UI and obsessed with pixel perfection.
  - If something clearly looks off, even if it is not directly related to what you are doing, fix it along the way.
- Apply the same high standard to engineering excellence: lint, test failures, and test flakiness.
  - If you see one, even if your current work did not cause it, still fix it.

## Pull requests

- Never open a PR unless explicitly asked to.
- PR and commit titles use Conventional Commits in plain language, for example `fix(daemon): VMs no longer leak after the app quits`.
- In the PR body, state the problem in a sentence or two, then how you fixed it.
  - End the body with the model and harness that did the work.
- UI changes need before and after images.
  - Motion or timing changes need a short video.
- Upload PR evidence to GitHub.
  - Never commit PR-only screenshots or assets, such as `.github/pr-assets/`.
- One request is one PR.
  - Split it only when asked to.
- When babysitting a PR, use the harness's PR watcher if it has one and end your turn.
  - It wakes you on checks, comments, or conflicts, so do not poll or sleep.
  - Verify each bot finding against the source, fix the real ones, and dismiss false positives with a written reason.
  - Stay quiet when nothing is new.
  - Stop when the bots are green on the latest commit.

## Documentation

Most code changes do not need a documentation change.
Agents can read the code.

- `docs/` is for architectural decisions and their reasons, constraints that span components, and traps that are hard to discover from the source.
  - Before adding a paragraph, ask what a maintainer would get wrong without it.
  - If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields or methods, narrate control flow, maintain file catalogs, or append PR summaries.
  - Types, tests, and code already record the implementation.

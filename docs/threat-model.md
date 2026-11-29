# Threat model

## Assumptions

- The agent inside the VM may be fully hostile, either through a mistake, a prompt injection, or a malicious dependency.
- Apple's hypervisor is trusted.
- The user's Mac and the BirdsEye host processes are trusted.

## BirdsEye protects against

- Reading files outside the workspace, including `~/.ssh`, `.env` files, and cloud credentials.
- Writing or deleting anything outside the workspace clone.
- Network requests to hosts that are not on the allowlist.
- Malicious install scripts gaining access to the user's account.
- Changes reaching the real project without review.
- Tampering with the user's global agent instructions, which are mounted read-only.

## BirdsEye does not protect against

- Escaping the VM through a hypervisor vulnerability.
- Bad code the user reviews and applies anyway.
- Data sent to allowlisted hosts.
  If `github.com` is allowed, a hostile agent could post to it.
- Theft of credentials the VM holds, until proxy-side injection is built.

## Invariants

These must never be broken.
The escape test suite exists to enforce them.

1. The VM has no network device.
2. The user's home directory is never shared into the VM.
3. Only the workspace clone is writable from the VM.
4. Credentials live only on tmpfs inside the VM.

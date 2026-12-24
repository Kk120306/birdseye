# ready: the VM says it can take calls

When a VM boots, nobody on the Mac knows when the supervisor starts listening.
Instead of the Mac asking again and again, the VM says so itself, once.

## Supervisor to vm-helper

As soon as the supervisor listens on vsock port 1024, it connects to the Mac on vsock port 1025 and hangs up.
The connection carries no bytes: connecting at all is the message.

- vm-helper starts accepting clients on its Unix socket only after this.
  A client that connects earlier waits until the VM is ready.
- If the supervisor restarts, it connects again, and vm-helper ignores every connection after the first.

## vm-helper to its parent

vm-helper then writes one line to its stdout:

```
ready
```

- stdout carries nothing else.
  The VM's console and vm-helper's logs go to stderr.
- The daemon waits for this line, for up to 30 seconds, before it answers `create`.

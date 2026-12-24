# daemon: the API that clients use

The CLI and the app talk only to the daemon.
The daemon owns the VMs, and it is the only program that talks to vm-helper and the supervisor.

## Where it travels

The daemon listens on the Unix socket `~/.birdseye/daemon.sock`.
`~/.birdseye` is readable only by its owner, so only that user can connect.

## Framing

Each message is one JSON object on one line, ending with `\n`.
Every message has a `type` field that says which kind it is.

A connection is used in one of two ways:

- **One question, one answer.**
  The client sends one request and reads one reply.
  Used for `ping`, `list`, `create`, and `stop`.
- **A terminal session.**
  The client sends `shell` or `attach`, then stays connected and streams input and output until the session ends.

## Errors

Any request can be answered with an error instead of its normal reply:

```json
{"type":"error","message":"no VM with id a1b2c3d4"}
```

- `message` is for people to read, and its wording may change.
- A line that is not JSON, or has an unknown `type`, is also answered with an error, and the connection stays open.

## Requests with one answer

### ping

Checks that the daemon is running.

```
client: {"type":"ping"}
daemon: {"type":"pong"}
```

### list

Lists every VM that still has a workspace, running or stopped.

```
client: {"type":"list"}
daemon: {"type":"vms","vms":[{"id":"a1b2c3d4","pid":45683},{"id":"9f8e7d6c","pid":null}]}
```

- `id` is the name used in every other request.
- `pid` is the process id of the VM's vm-helper on the Mac, or `null` when the VM is stopped.

### create

Copies a project into a new workspace, starts a VM for it, and answers once the VM is ready to run commands.

```
client: {"type":"create","project":"/Users/kai/code/myproject"}
daemon: {"type":"created","id":"a1b2c3d4"}
```

- `project` is the absolute path of a folder on the Mac.
- The daemon clones it into `~/.birdseye/vms/<id>/workspace` with an APFS clone, which is instant and takes no extra disk space until files change.
  The VM works on that copy, and the real project is never touched.
- The answer can take a few seconds, because the VM boots first.
- It is an error if vm-helper exits during boot, or if the VM does not report [ready](ready.md) within 30 seconds.

### stop

Stops a VM and everything running in it.

```
client: {"type":"stop","id":"a1b2c3d4"}
daemon: {"type":"stopped","id":"a1b2c3d4"}
```

- It is an error if no VM has that id, including one that was already stopped.
- Clients attached to its shell see their connection close.
- The workspace is kept, so the work done in it is not lost.
  It is also kept when the VM crashes or the daemon stops.

### discard

Stops the VM if it is running, and deletes its workspace.

```
client: {"type":"discard","id":"a1b2c3d4"}
daemon: {"type":"discarded","id":"a1b2c3d4"}
```

- Any work in the workspace that was not applied to the real project is lost.
- It is an error if no workspace has that id.

### diff

Compares a workspace with the real project it was copied from, and lists every file that differs.

```
client: {"type":"diff","id":"a1b2c3d4"}
daemon: {"type":"diff","id":"a1b2c3d4","changes":[
  {"path":"README.md","change":"modified",
   "before":{"kind":"file","size":12,"executable":false},
   "after":{"kind":"file","size":17,"executable":false},
   "patch":"--- a/README.md\n+++ b/README.md\n@@ -1,1 +1,1 @@\n-hello\n+hello world\n"},
  {"path":"steal","change":"added","after":{"kind":"link","target":"/Users/kai/.ssh/id_ed25519"}}
]}
```

- It works on stopped VMs too, because the workspace stays on the Mac.
  The daemon remembers each workspace's project in `~/.birdseye/vms/<id>/meta.json`, outside what the VM can reach.
- `changes` is sorted by `path`, which uses `/` between folder names.
  `change` is `added`, `modified`, or `deleted`.
- `before` and `after` describe the path in the real project and in the workspace, and one is missing when the path exists on one side only.
  An entry is a `file` with its `size` and `executable` bit, or a `link` with its `target`.
- `patch` holds the changed lines of a text file as a unified diff, like `git diff`.
  It is missing for links, and `skipped` is `binary` or `too large` (over 1 MB) instead when the lines are not shown.
- Everything in the workspace was written by the VM, so the daemon treats it as data:
  - it never follows a link, and shows only the link's `target` as text
  - it skips `.git`, and never runs `git` on the workspace, whose config and hooks could make git run programs on the Mac
  - it skips anything that is not a file, link, or folder, such as a FIFO that would block a read forever
- It is an error if no workspace has that id, or if the real project folder no longer exists.

## Terminal sessions

Each VM has at most one shell.
The shell belongs to the daemon, not to a client, so it keeps running when every client leaves.

### Starting

The first message on the connection is one of these:

```json
{"type":"shell","vm":"a1b2c3d4","rows":24,"cols":80}
{"type":"attach","vm":"a1b2c3d4","rows":24,"cols":80}
```

- `shell` starts the VM's shell.
  It is an error if the VM already has one.
- `attach` joins the shell that is already running.
  It is an error if the VM has no shell.
- `rows` and `cols` are the size of the client's terminal window, as in [terminal](terminal.md).
  On `attach`, the shell is resized to the newest client's window.

### Client to daemon

Then any number of these, with the same meaning as in [terminal](terminal.md):

```json
{"type":"input","data":"bHMN"}
{"type":"resize","rows":40,"cols":120}
```

- It is an error to send them before `shell` or `attach` has succeeded.

### Daemon to client

```json
{"type":"output","data":"JCA="}
{"type":"exit","code":0}
```

- These are the supervisor's messages, forwarded unchanged.
- After `attach`, the client first receives the shell's recent output, up to about 64 KB, so it can redraw what was on the screen.
  Live output follows.
- Every attached client receives the same output.
- `exit` is the last message, after which the daemon closes the connection and the VM has no shell.

### Leaving

A client leaves by closing its connection.
The shell keeps running, and any client can `attach` to it later.
The CLI does this when you press Ctrl-], and that key is not sent to the shell.

## Slow clients

The daemon never drops output for a client that is reading slowly.
While any attached client is behind, the daemon stops reading from the shell, so the program in the VM waits instead of output being lost.
A client that reads nothing for 10 seconds is disconnected, so one stuck client cannot freeze the shell for everyone.

# exec: run a command in the VM

The Mac asks the supervisor to run one command, and the supervisor streams back its output and exit code.

## Where it travels

The supervisor listens on vsock port 1024 inside the VM.
On the Mac, vm-helper listens on a Unix socket and copies bytes unchanged between each client and a new vsock connection.
So a client on the Mac sees exactly the messages below, as if it were talking to the supervisor directly.

## Framing

Each message is one JSON object on one line, ending with `\n`.
Every message has a `type` field that says which kind it is.
One connection carries one command.

## Messages

### Mac to VM

Sent exactly once, as the first message:

```json
{"type":"exec","argv":["ls","-l","/"]}
```

- `argv` is the command and its arguments, as a non-empty array of strings.
- `argv[0]` is the program to run: a full path like `/bin/ls`, or a bare name like `ls`, which the supervisor finds in `/bin`.
- The command runs directly, not through a shell, so `*`, `|`, and `>` reach it as plain text.
  To use shell features, run the shell yourself: `["sh","-c","ls | wc -l"]`.
- The command starts in `/workspace`, the VM's view of the project copy on the Mac.

The Mac sends nothing after the request.
Input to the command (stdin) is not supported yet.

### VM to Mac

Any number of output messages, as the command produces output:

```json
{"type":"stdout","data":"aGVsbG8K"}
{"type":"stderr","data":"b29wcwo="}
```

- `data` is the raw bytes, encoded as standard base64 with padding.
  Program output can contain any bytes, and JSON strings can only carry text.
- A message holds whatever chunk was ready, not a full line.
  Join the decoded `data` of all messages of one type to get the full output.
- Messages of one type arrive in order.
  The order between `stdout` and `stderr` messages is not guaranteed.

Then exactly one final message, after which the VM closes the connection.
When the command ran, it is:

```json
{"type":"exit","code":0}
```

- `code` is the command's exit code, which is always present, including when it is `0`.
- `code` is `-1` if a signal ended the command instead of a normal exit.

When the request was malformed or the command could not start, the final message is an error instead, with no output messages before it:

```json
{"type":"error","message":"exec: \"nope\": executable file not found in $PATH"}
```

- `message` is for people to read, and its wording may change.

## Example

Running `sh -c 'echo hi; echo oops >&2; exit 3'`:

```
Mac: {"type":"exec","argv":["sh","-c","echo hi; echo oops >&2; exit 3"]}
VM:  {"type":"stdout","data":"aGkK"}
VM:  {"type":"stderr","data":"b29wcwo="}
VM:  {"type":"exit","code":3}
```

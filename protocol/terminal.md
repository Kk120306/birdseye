# terminal: an interactive session in the VM

The Mac starts a program in the VM attached to a terminal, sends it keystrokes, and receives what its screen shows.
Use it for interactive programs, such as a shell or a coding agent's terminal UI.
To run a command and collect its output, use [exec](exec.md) instead.

## Where it travels

Like exec, a session travels over vsock port 1024 and through vm-helper's Unix socket on the Mac.
The `type` of the first message on a connection decides whether it is an exec or a terminal session.

## Framing

Each message is one JSON object on one line, ending with `\n`.
Every message has a `type` field that says which kind it is.
One connection carries one session.

## Why a terminal and not exec

The program runs attached to a PTY, a terminal the kernel imitates, instead of to pipes.
Programs behave differently when they see a terminal: a shell prints its prompt and supports line editing, full-screen programs can draw, and Ctrl-C stops the running command.

## Messages

### Mac to VM

Sent exactly once, as the first message, to start the session:

```json
{"type":"terminal","argv":["sh"],"rows":24,"cols":80}
```

- `argv` is the program and its arguments, as a non-empty array of strings, with the same rules as exec.
- `rows` and `cols` are the size of the Mac's terminal window in characters, as positive integers.
  The program needs them from the start, so its first screen fits the window.
- The program runs with `TERM=xterm-256color`, which tells it what kind of terminal it is drawing on.
- It starts in `/workspace`, like exec.

Then any number of these, in any order, until the Mac receives the final message:

```json
{"type":"input","data":"bHMN"}
{"type":"resize","rows":40,"cols":120}
```

- `input` carries keystrokes as raw bytes, encoded as standard base64 with padding.
  The example is `ls` followed by Enter, which a terminal sends as `\r`.
- Special keys are ordinary input bytes.
  Ctrl-C is the single byte `0x03` (`"Aw=="`), and the PTY turns it into a signal that stops the running command.
- `resize` reports a new window size, and the program is told to redraw.

### VM to Mac

Any number of output messages, as the program draws its screen:

```json
{"type":"output","data":"JCA="}
```

- `data` is the raw bytes the terminal would display, encoded as standard base64 with padding.
  It includes text, colors, and cursor movement, and a terminal emulator on the Mac turns them back into a screen.
- There is no separate stderr.
  On a terminal, everything the program writes appears on the same screen, so it all arrives as one stream, in order.
- A message holds whatever chunk was ready, not a full line.

Then exactly one final message, after which the VM closes the connection.
When the program ran, it is:

```json
{"type":"exit","code":0}
```

- `exit` comes after all of the program's output.
- `code` follows the same rules as exec: always present, and `-1` if a signal ended the program.

When the request was malformed or the program could not start, the final message is an error instead, with no output messages before it:

```json
{"type":"error","message":"rows and cols must be positive"}
```

- `message` is for people to read, and its wording may change.

## When the Mac hangs up

If the Mac closes the connection, or stops sending, before the final message, the VM ends the session as if its terminal window were closed.
The program and the commands it is running in the foreground receive a hangup signal, and most programs exit on it.
As on a real terminal, background jobs the program started with `&` keep running.

## Example

Starting a shell, running `echo hi`, and exiting:

```
Mac: {"type":"terminal","argv":["sh"],"rows":24,"cols":80}
VM:  {"type":"output","data":"JCA="}                    "$ "
Mac: {"type":"input","data":"ZWNobyBoaQ0="}             "echo hi" + Enter
VM:  {"type":"output","data":"ZWNobyBoaQ0KaGkNCiQg"}    echo, "hi", new prompt
Mac: {"type":"input","data":"ZXhpdA0="}                 "exit" + Enter
VM:  {"type":"output","data":"ZXhpdA0K"}                echo of "exit"
VM:  {"type":"exit","code":0}
```

Notice that the program's output includes the characters you typed.
That is the terminal's echo: like any terminal, the PTY shows your keystrokes on the screen, so the Mac does not print them itself.

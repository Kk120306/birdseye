// Runs one command for the Mac and streams the result back, following protocol/exec.md.

package main

import (
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"sync"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

// Request is any message the Mac sends: the first one that starts an exec or terminal session,
// and, in a terminal session, the input and resize messages after it. Each type uses only some fields.
type Request struct {
	Type string   `json:"type"`
	Argv []string `json:"argv"`
	Rows int      `json:"rows"`
	Cols int      `json:"cols"`
	Data []byte   `json:"data"`
}

// Reply is every message the VM sends back: stdout, stderr, exit, or error.
type Reply struct {
	Type string `json:"type"`
	Data []byte `json:"data,omitempty"`

	Code    *int   `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

func runExec(req Request, encoder *json.Encoder) {
	cmd := exec.Command(req.Argv[0], req.Argv[1:]...)
	cmd.Dir = "/workspace"
	s := &sender{encoder: encoder}
	cmd.Stdout = streamWriter{kind: "stdout", s: s}
	cmd.Stderr = streamWriter{kind: "stderr", s: s}

	if err := cmd.Start(); err != nil {
		s.send(Reply{Type: "error", Message: err.Error()})
		return
	}
	cmd.Wait()
	if cmd.ProcessState == nil {
		s.send(Reply{Type: "error", Message: "lost track of the command"})
		return
	}
	code := cmd.ProcessState.ExitCode()
	s.send(Reply{Type: "exit", Code: &code})
}

func runTerminal(req Request, decoder *json.Decoder, encoder *json.Encoder) {
	cmd := exec.Command(req.Argv[0], req.Argv[1:]...)
	cmd.Dir = "/workspace"
	s := &sender{encoder: encoder}
	if req.Rows <= 0 || req.Cols <= 0 || req.Rows > 65535 || req.Cols > 65535 {
		s.send(Reply{Type: "error", Message: "rows and cols must be between 1 and 65535"})
		return
	}

	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: uint16(req.Rows), Cols: uint16(req.Cols)})
	if err != nil {
		s.send(Reply{Type: "error", Message: err.Error()})
		return
	}
	defer f.Close()

	done := make(chan struct{})
	go func() {
		io.Copy(streamWriter{kind: "output", s: s}, f)
		close(done)
	}()

	go func() {
		for {
			var msg Request // fresh each time, so no field is left over from the previous message
			if err := decoder.Decode(&msg); err != nil {
				// The Mac hung up, so do what closing a terminal window does: send the program SIGHUP.
				// Closing f is not enough, because Go waits for the output goroutine's read of f to
				// return before really closing it, and that read waits until the program prints again.
				// pty.StartWithSize put the program in its own process group, numbered by its PID,
				// so the minus sign signals the whole group, including anything it started.
				unix.Kill(-cmd.Process.Pid, unix.SIGHUP)
				return
			}
			switch msg.Type {
			case "input":
				if _, err := f.Write(msg.Data); err != nil {
					return // the program is ending, so there is nothing left to type into
				}
			case "resize":
				if msg.Rows <= 0 || msg.Cols <= 0 || msg.Rows > 65535 || msg.Cols > 65535 {
					continue // ignore a bad size and keep the session going
				}
				pty.Setsize(f, &pty.Winsize{Rows: uint16(msg.Rows), Cols: uint16(msg.Cols)})
			}
		}
	}()

	cmd.Wait()
	<-done

	if cmd.ProcessState == nil {
		s.send(Reply{Type: "error", Message: "lost track of the command"})
		return
	}
	code := cmd.ProcessState.ExitCode()
	s.send(Reply{Type: "exit", Code: &code})
}

// handle runs one command for one caller, then hangs up.
func handle(conn net.Conn) {
	defer conn.Close()

	decoder := json.NewDecoder(conn)
	encoder := json.NewEncoder(conn)

	var req Request
	if err := decoder.Decode(&req); err != nil {
		encoder.Encode(Reply{Type: "error", Message: "bad request: " + err.Error()})
		return
	}

	if len(req.Argv) == 0 {
		encoder.Encode(Reply{Type: "error", Message: "argv is empty"})
		return
	}
	switch req.Type {
	case "exec":
		runExec(req, encoder)
	case "terminal":
		runTerminal(req, decoder, encoder)
	default:
		encoder.Encode(Reply{Type: "error", Message: "unknown request type: " + req.Type})
	}
}

type sender struct {
	mu      sync.Mutex
	encoder *json.Encoder
}

func (s *sender) send(r Reply) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.encoder.Encode(r)
}

type streamWriter struct {
	kind string // "stdout" or "stderr" for exec, "output" for a terminal
	s    *sender
}

func (w streamWriter) Write(p []byte) (int, error) {
	if err := w.s.send(Reply{Type: w.kind, Data: p}); err != nil {
		return 0, err
	}
	return len(p), nil
}

// Runs one command for the Mac and streams the result back, following protocol/exec.md.

package main

import (
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"sync"

	"github.com/creack/pty"
)

// Request is the one message the Mac sends, like {"type":"exec","argv":["ls","/"]}.
type Request struct {
	Type string   `json:"type"`
	Argv []string `json:"argv"`
	Rows int      `json:"rows"`
	Cols int      `json:"cols"`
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

	s.send(Reply{Type: "error", Message: "Terminal not supported yet"})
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
	kind string // "stdout" or "stderr"
	s    *sender
}

func (w streamWriter) Write(p []byte) (int, error) {
	if err := w.s.send(Reply{Type: w.kind, Data: p}); err != nil {
		return 0, err
	}
	return len(p), nil
}

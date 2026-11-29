# supervisor

Go, runs as PID 1 inside the VM.
Mounts filesystems, starts the agent in a PTY, streams I/O over vsock, and reaps processes.
Build with `GOOS=linux GOARCH=arm64 CGO_ENABLED=0`.

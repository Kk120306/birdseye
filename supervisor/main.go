// The supervisor runs as PID 1 inside the VM: it sets up the system, then answers calls from the Mac.
// Build and pack it into images/out/initrd-birdseye with images/build-initrd.sh.

package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"

	"github.com/mdlayher/vsock"
	"golang.org/x/sys/unix"
)

func main() {
	fmt.Println("Supervisor started")
	c := make(chan os.Signal, 1)
	signal.Notify(c, os.Interrupt)

	if err := unix.Mount("proc", "/proc", "proc", 0, ""); err != nil {
		fmt.Println("mount /proc failed:", err)
	}
	if err := unix.Mount("sysfs", "/sys", "sysfs", 0, ""); err != nil {
		fmt.Println("mount /sys failed:", err)
	}
	if err := unix.Mount("devtmpfs", "/dev", "devtmpfs", 0, ""); err != nil {
		fmt.Println("mount /dev failed:", err)
	}
	// Terminal sessions need PTYs, and the kernel creates each one inside devpts at /dev/pts.
	// The folder is made here, not in the initrd, because mounting devtmpfs on /dev hides the initrd's /dev.
	// ptmxmode lets /dev/ptmx (which makes new PTYs) be opened, and mode sets each new PTY's permissions.
	if err := os.MkdirAll("/dev/pts", 0755); err != nil {
		fmt.Println("mkdir /dev/pts failed:", err)
	}
	if err := unix.Mount("devpts", "/dev/pts", "devpts", unix.MS_NOSUID|unix.MS_NOEXEC, "ptmxmode=0666,mode=0620"); err != nil {
		fmt.Println("mount /dev/pts failed:", err)
	}

	// Prove /proc is mounted: the kernel generates this text live on every read.
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		fmt.Println("read /proc/meminfo failed:", err)
	} else {
		os.Stdout.Write(data)
	}

	// busybox is one program that acts as ls, sh, cat, and hundreds more.
	cmd := exec.Command("/bin/busybox", "--install", "-s", "/bin")
	if err := cmd.Run(); err != nil {
		fmt.Println("busybox install failed:", err)
	}
	// The kernel starts PID 1 with no PATH, so short names like "ls" can't be found without it.
	os.Setenv("PATH", "/bin")

	// Listen only after mounting /dev: vsock.Listen opens /dev/vsock to learn this VM's address.
	listener, err := vsock.Listen(1024, nil)
	if err != nil {
		fmt.Println("vsock listen failed:", err)
	} else {
		fmt.Println("Listening on vsock port 1024")
		go serve(listener)
	}

	cmd = exec.Command("ls", "/bin")
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		fmt.Println("ls /bin failed:", err)
	}

	// Wait for signals forever. PID 1 must never return.
	for {
		s := <-c
		fmt.Println("Got signal:", s)
	}
}

// serve answers every call on the listener, forever.
func serve(listener net.Listener) {
	for {
		conn, err := listener.Accept()
		if err != nil {
			fmt.Println("vsock accept failed:", err)
			continue
		}

		go handle(conn)
	}
}

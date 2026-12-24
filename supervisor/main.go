// The first program the VM runs. As PID 1 it starts a second copy of itself as the supervisor,
// which sets up the system and answers calls from the Mac, while PID 1 collects finished processes.
// Build and pack it into images/out/initrd-birdseye with images/build-initrd.sh.

package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"time"

	"github.com/mdlayher/vsock"
	"golang.org/x/sys/unix"
)

func main() {
	if os.Getpid() == 1 {
		runInit()
	}
	runSupervisor()
}

func runInit() {
	setUpSystem()
	supervisorPID := startSupervisor()
	for {
		var status unix.WaitStatus
		// -1 means any child.
		pid, err := unix.Wait4(-1, &status, 0, nil)
		if err != nil {
			fmt.Println("init: wait failed:", err)
			time.Sleep(time.Second)
			continue
		}
		if pid == supervisorPID {
			fmt.Printf("init: the supervisor ended (exit code %d, signal %v), restarting it\n", status.ExitStatus(), status.Signal())
			time.Sleep(time.Second)
			supervisorPID = startSupervisor()
		}
	}
}

// startSupervisor starts this same program again. That copy isn't PID 1, so main sends it to runSupervisor.
// It keeps trying until the copy starts, and returns the copy's PID.
func startSupervisor() int {
	for {
		cmd := exec.Command("/init")
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		if err := cmd.Start(); err != nil {
			fmt.Println("init: starting the supervisor failed:", err)
			time.Sleep(time.Second)
			continue
		}
		return cmd.Process.Pid
	}
}

func setUpSystem() {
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

	if err := os.MkdirAll("/workspace", 0755); err != nil {
		fmt.Println("mkdir /workspace failed:", err)
	}
	if err := unix.Mount("workspace", "/workspace", "virtiofs", unix.MS_NOSUID|unix.MS_NODEV, ""); err != nil {
		fmt.Println("mount /workspace failed:", err)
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

	if err := bringUpLoopback(); err != nil {
		fmt.Println("bringing up lo failed:", err)
	}
	for _, name := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"} {
		os.Setenv(name, "http://127.0.0.1:3128")
	}

	cmd = exec.Command("ls", "/bin")
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		fmt.Println("ls /bin failed:", err)
	}
}

func runSupervisor() {
	fmt.Println("Supervisor started")
	c := make(chan os.Signal, 1)
	signal.Notify(c, os.Interrupt)

	// vsock.Listen opens /dev/vsock to learn this VM's address, so it needs setUpSystem's /dev mount.
	listener, err := vsock.Listen(1024, nil)
	if err != nil {
		fmt.Println("vsock listen failed:", err)
	} else {
		fmt.Println("Listening on vsock port 1024")
		go serve(listener)
		go relayProxy()
		tellMacReady()
	}

	// Wait for signals forever. If the supervisor returned, PID 1 would have to restart it.
	for {
		s := <-c
		fmt.Println("Got signal:", s)
	}
}

func bringUpLoopback() error {
	fd, err := unix.Socket(unix.AF_INET, unix.SOCK_DGRAM, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	ifr, err := unix.NewIfreq("lo")
	if err != nil {
		return err
	}
	if err := unix.IoctlIfreq(fd, unix.SIOCGIFFLAGS, ifr); err != nil {
		return err
	}
	ifr.SetUint16(ifr.Uint16() | unix.IFF_UP)
	return unix.IoctlIfreq(fd, unix.SIOCSIFFLAGS, ifr)
}

// tellMacReady connects to vm-helper's ready port and hangs up, following protocol/ready.md.
func tellMacReady() {
	conn, err := vsock.Dial(vsock.Host, 1025, nil)
	if err != nil {
		fmt.Println("telling the Mac we are ready failed:", err)
		return
	}
	conn.Close()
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

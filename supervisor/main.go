// M2: you write the supervisor here. The kernel runs it as /init, PID 1.
//
// 2a. Print a message, then never exit. If PID 1 exits, the kernel panics.
// 2b. Mount /proc, /sys, and /dev, then read /proc/meminfo to prove it worked.
//
// Build and pack it into images/out/initrd-birdseye with images/build-initrd.sh.

package main

import (
	"fmt"
	"os"
	"os/signal"
)

func main() {
	fmt.Println("Supervisor started")
	c := make(chan os.Signal, 1)
	signal.Notify(c, os.Interrupt)

	// waits for signal forever, PID1 never exits
	for {
		s := <-c
		fmt.Println("Got signal:", s)
	}
}

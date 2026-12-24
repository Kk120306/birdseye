package main

import (
	"fmt"
	"io"
	"net"

	"github.com/mdlayher/vsock"
)

func relayProxy() {
	listener, err := net.Listen("tcp", "127.0.0.1:3128")
	if err != nil {
		fmt.Println("Failed to listen on proxy:", err)
		return
	}
	for {
		conn, err := listener.Accept()
		if err != nil {
			fmt.Println("Failed to accept connection:", err)
			continue
		}
		go relay(conn)
	}
}

func relay(conn net.Conn) {
	mac, err := vsock.Dial(vsock.Host, 1026, nil)
	if err != nil {
		fmt.Println("Failed to connect to host through vsock:", err)
		conn.Close()
		return
	}
	go func() {
		io.Copy(mac, conn)
		conn.Close()
		mac.Close()
	}()
	io.Copy(conn, mac)
	conn.Close()
	mac.Close()
}

package main

import (
	"net"
	"os"
	"os/signal"
	"strings"
	"syscall"
)

func main() {
	port := strings.TrimSpace(os.Getenv("PORT"))
	var ln net.Listener
	if port != "" {
		if l, err := net.Listen("tcp", "127.0.0.1:"+port); err == nil {
			ln = l
			go func() {
				for {
					conn, err := l.Accept()
					if err != nil {
						return
					}
					_, _ = conn.Write([]byte("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"))
					_ = conn.Close()
				}
			}()
		}
	}

	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGTERM, syscall.SIGINT)
	<-ch
	if ln != nil {
		_ = ln.Close()
	}
}

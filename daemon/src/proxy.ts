export function startProxy(socketPath: string) {
  return Bun.listen({
    unix: socketPath,
    socket: {
      data(socket) {
        socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      },
    },
  });
}

import Foundation

/// Creates a Unix socket file at `path` and starts listening for calls on it.
/// Returns the socket's file descriptor: a number that stands for the open socket,
/// which you pass to `accept` to wait for the next caller.
func listenOnUnixSocket(path: String) -> Int32 {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
        fatalError("socket() failed: \(String(cString: strerror(errno)))")
    }

    // A socket file left over from an earlier run makes bind fail with "Address already in use".
    unlink(path)

    // sockaddr_un is the C struct that holds a Unix socket's path, in a fixed-size byte array.
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(path.utf8)
    let capacity = MemoryLayout.size(ofValue: address.sun_path)
    guard pathBytes.count < capacity else {
        fatalError("Socket path is \(pathBytes.count) bytes, but the limit is \(capacity - 1): \(path)")
    }
    // sockaddr_un() starts zeroed, so the byte after the path already ends the C string.
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: pathBytes) }

    // bind takes the generic sockaddr type, so pass the address as one.
    let bindResult = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    guard bindResult == 0 else {
        fatalError("bind(\(path)) failed: \(String(cString: strerror(errno)))")
    }

    // 16 is how many callers can wait in line before accept picks them up.
    guard listen(fd, 16) == 0 else {
        fatalError("listen() failed: \(String(cString: strerror(errno)))")
    }
    return fd
}

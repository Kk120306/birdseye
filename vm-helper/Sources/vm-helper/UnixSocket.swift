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

    guard var address = unixAddress(path: path) else {
        fatalError("Socket path is too long: \(path)")
    }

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

/// Connects to the Unix socket at `path`, where another program is listening.
/// Returns the connected socket's file descriptor, or -1 if nobody answered.
func connectToUnixSocket(path: String) -> Int32 {
    guard var address = unixAddress(path: path) else {
        NSLog("Socket path is too long: \(path)")
        return -1
    }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
        NSLog("socket() failed: \(String(cString: strerror(errno)))")
        return -1
    }
    let connectResult = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    guard connectResult == 0 else {
        NSLog("connect(\(path)) failed: \(String(cString: strerror(errno)))")
        close(fd)
        return -1
    }
    return fd
}

/// sockaddr_un is the C struct that holds a Unix socket's path, in a fixed-size byte array.
/// Returns nil when the path does not fit.
private func unixAddress(path: String) -> sockaddr_un? {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(path.utf8)
    guard pathBytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
    // sockaddr_un() starts zeroed, so the byte after the path already ends the C string.
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: pathBytes) }
    return address
}

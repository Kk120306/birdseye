import Foundation
import Virtualization

// Usage: vm-helper --kernel <path> --initrd <path> --socket <path> --proxy-socket <path> --share <folder>
// Whoever starts vm-helper (the daemon, or you while testing) chooses these, so several VMs
// can run at once, each with its own socket.
func argument(_ name: String) -> String {
    let args = CommandLine.arguments
    guard let index = args.firstIndex(of: name), index + 1 < args.count else {
        fatalError(
            "missing \(name)\nusage: vm-helper --kernel <path> --initrd <path> --socket <path> --proxy-socket <path> --share <folder>"
        )
    }
    return args[index + 1]
}

let virtualMachineConfiguration = VZVirtualMachineConfiguration()

virtualMachineConfiguration.cpuCount = 2
virtualMachineConfiguration.memorySize = 2 * 1024 * 1024 * 1024

let socketFD = listenOnUnixSocket(path: argument("--socket"))
let proxySocketPath = argument("--proxy-socket")
let kernelURL = URL(fileURLWithPath: argument("--kernel"))
let bootLoader = VZLinuxBootLoader(kernelURL: kernelURL)

bootLoader.initialRamdiskURL = URL(fileURLWithPath: argument("--initrd"))
bootLoader.commandLine = "console=hvc0"
virtualMachineConfiguration.bootLoader = bootLoader

let serialPort = VZVirtioConsoleDeviceSerialPortConfiguration()
serialPort.attachment = VZFileHandleSerialPortAttachment(
    fileHandleForReading: FileHandle.standardInput,
    fileHandleForWriting: FileHandle.standardError
)
virtualMachineConfiguration.serialPorts = [serialPort]

let socketConfiguration = VZVirtioSocketDeviceConfiguration()
virtualMachineConfiguration.socketDevices = [socketConfiguration]

let sharedDirectory = VZSharedDirectory(
    url: URL(fileURLWithPath: argument("--share")), readOnly: false)
let fileSystem = VZVirtioFileSystemDeviceConfiguration(tag: "workspace")
fileSystem.share = VZSingleDirectoryShare(directory: sharedDirectory)
virtualMachineConfiguration.directorySharingDevices = [fileSystem]

do {
    try virtualMachineConfiguration.validate()
} catch {
    fatalError("Virtual machine configuration is invalid: \(error)")
}

let virtualMachine = VZVirtualMachine(configuration: virtualMachineConfiguration)

class ReadyListener: NSObject, VZVirtioSocketListenerDelegate {
    var ready = false

    func listener(
        _ listener: VZVirtioSocketListener,
        shouldAcceptNewConnection connection: VZVirtioSocketConnection,
        from socketDevice: VZVirtioSocketDevice
    ) -> Bool {
        if !ready {
            ready = true
            startServingClients()
            print("ready")
            fflush(stdout)
        }
        DispatchQueue.main.async { connection.close() }
        return true
    }
}

let readyDelegate = ReadyListener()
let readyListener = VZVirtioSocketListener()
readyListener.delegate = readyDelegate
(virtualMachine.socketDevices[0] as! VZVirtioSocketDevice).setSocketListener(
    readyListener, forPort: 1025)

// The VM's proxy relay connects here, and each connection is passed on to the daemon's proxy socket.
class ProxyListener: NSObject, VZVirtioSocketListenerDelegate {
    func listener(
        _ listener: VZVirtioSocketListener,
        shouldAcceptNewConnection connection: VZVirtioSocketConnection,
        from socketDevice: VZVirtioSocketDevice
    ) -> Bool {
        DispatchQueue.global().async {
            let daemonFD = connectToUnixSocket(path: proxySocketPath)
            DispatchQueue.main.async {
                guard daemonFD != -1 else {
                    connection.close()
                    return
                }
                bridge(daemonFD, connection)
            }
        }
        return true
    }
}

let proxyDelegate = ProxyListener()
let proxyListener = VZVirtioSocketListener()
proxyListener.delegate = proxyDelegate
(virtualMachine.socketDevices[0] as! VZVirtioSocketDevice).setSocketListener(
    proxyListener, forPort: 1026)

virtualMachine.start(completionHandler: { (result) in
    switch result {
    case .failure(let error):
        fatalError("Virtual machine failed to start: \(error)")
    case .success:
        NSLog("Virtual machine started successfully")
    }
})

// Writing to a socket whose caller already hung up makes macOS send SIGPIPE, which kills
// vm-helper (and the VM with it) by default. Ignore it, so write just returns -1 instead.
signal(SIGPIPE, SIG_IGN)

var openConnections: [Int32: VZVirtioSocketConnection] = [:]

func startServingClients() {
    Thread.detachNewThread {
        while true {
            let clientFD = accept(socketFD, nil, nil)
            if clientFD == -1 {
                NSLog("Failed to accept client: \(String(cString: strerror(errno)))")
                continue
            }

            NSLog("Accepted client: \(clientFD)")

            DispatchQueue.main.async {
                dialVM(clientFD: clientFD)
            }
        }
    }
}

func dialVM(clientFD: Int32) {
    let device = virtualMachine.socketDevices[0] as! VZVirtioSocketDevice

    device.connect(
        toPort: 1024,
        completionHandler: { (result) in
            switch result {
            case .failure(let error):
                NSLog("Failed to connect to port 1024: \(error)")
                close(clientFD)
            case .success(let connection):
                NSLog("Connected to port 1024")
                bridge(clientFD, connection)
            }
        })
}

/// Copies bytes both ways between a Unix socket and a VM connection, then closes both.
/// Call it on the main queue, which owns openConnections.
func bridge(_ unixFD: Int32, _ connection: VZVirtioSocketConnection) {
    openConnections[unixFD] = connection

    let group = DispatchGroup()
    DispatchQueue.global().async(group: group) {
        copyUntilEOF(from: unixFD, to: connection.fileDescriptor)
    }
    DispatchQueue.global().async(group: group) {
        copyUntilEOF(from: connection.fileDescriptor, to: unixFD)
    }

    group.notify(queue: .main) {
        close(unixFD)
        openConnections.removeValue(forKey: unixFD)?.close()
        NSLog("Closed connection: \(unixFD)")
    }
}

func copyUntilEOF(from source: Int32, to destination: Int32) {
    defer { shutdown(destination, SHUT_WR) }

    var buffer = [UInt8](repeating: 0, count: 65536)
    while true {
        let readBytes = read(source, &buffer, buffer.count)
        if readBytes == 0 {
            return
        } else if readBytes == -1 {
            NSLog("Error reading into the buffer: \(String(cString: strerror(errno)))")
            return
        }
        var written = 0
        while written < readBytes {
            let writeBytes = buffer.withUnsafeBytes {
                write(destination, $0.baseAddress! + written, readBytes - written)
            }
            if writeBytes == -1 {
                NSLog("Error writing from the buffer: \(String(cString: strerror(errno)))")
                return
            }
            written += writeBytes
        }
    }
}

dispatchMain()

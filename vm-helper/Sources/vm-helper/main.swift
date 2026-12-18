import Foundation
import Virtualization

let virtualMachineConfiguration = VZVirtualMachineConfiguration()

virtualMachineConfiguration.cpuCount = 2
virtualMachineConfiguration.memorySize = 2 * 1024 * 1024 * 1024

let kernelURL = URL(fileURLWithPath: "../images/out/vmlinuz")
let bootLoader = VZLinuxBootLoader(kernelURL: kernelURL)

bootLoader.initialRamdiskURL = URL(fileURLWithPath: "../images/out/initrd-birdseye")
bootLoader.commandLine = "console=hvc0"
virtualMachineConfiguration.bootLoader = bootLoader

let serialPort = VZVirtioConsoleDeviceSerialPortConfiguration()
serialPort.attachment = VZFileHandleSerialPortAttachment(
    fileHandleForReading: FileHandle.standardInput,
    fileHandleForWriting: FileHandle.standardOutput
)
virtualMachineConfiguration.serialPorts = [serialPort]

let socketConfiguration = VZVirtioSocketDeviceConfiguration()
virtualMachineConfiguration.socketDevices = [socketConfiguration]

do {
    try virtualMachineConfiguration.validate()
} catch {
    fatalError("Virtual machine configuration is invalid: \(error)")
}

let virtualMachine = VZVirtualMachine(configuration: virtualMachineConfiguration)
virtualMachine.start(completionHandler: { (result) in
    switch result {
    case .failure(let error):
        fatalError("Virtual machine failed to start: \(error)")
    case .success:
        NSLog("Virtual machine started successfully")
    }
})

let socketFD = listenOnUnixSocket(path: "/tmp/vm-helper.sock")

Thread.detachNewThread {
    while true {
        let clientFD = accept(socketFD, nil, nil)
        if clientFD == -1 {
            NSLog("Failed to accept client: \(String(cString: strerror(errno)))")
            continue
        }

        NSLog("Accepted client: \(clientFD)")

        DispatchQueue.main.async {
            dialVM(clientFD: clientFD, attempt: 1)
        }
    }
}

func dialVM(clientFD: Int32, attempt: Int) {
    let maxAttempts = 100
    let device = virtualMachine.socketDevices[0] as! VZVirtioSocketDevice
    var openConnections: [Int32: VZVirtioSocketConnection] = [:]
    device.connect(
        toPort: 1024,
        completionHandler: { (result) in
            switch result {
            case .failure(let error):
                if attempt < maxAttempts {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                        dialVM(clientFD: clientFD, attempt: attempt + 1)
                    }
                } else {
                    NSLog("Gave up connecting to port 1024 after \(attempt) attempts: \(error)")
                    close(clientFD)

                }
            case .success(let connection):
                openConnections[clientFD] = connection
                NSLog("Connected to port 1024 on attempt \(attempt)")

                DispatchQueue.global().async {
                    copyUntilEOF(from: clientFD, to: connection.fileDescriptor)
                }

                DispatchQueue.global().async {
                    copyUntilEOF(from: connection.fileDescriptor , to: clientFD)
                }


                connection.close()
                close(clientFD)
                NSLog("Closed client: \(clientFD)")
            }
        })
}

func copyUntilEOF(from source: Int32, to destination: Int32) {
    var buffer = [UInt8](repeating: 0, count: 65536)
    while true {
        let readBytes = read(source, &buffer, buffer.count)
        if readBytes == 0 {
            return
        } else if readBytes == -1 {
            NSLog("Error reading into the buffer")
            return
        }
        let writeBytes = write(destination, &buffer, readBytes)
        if writeBytes == -1 {
            NSLog("Error writing from the buffer")
            return
        }
    }
}

dispatchMain()

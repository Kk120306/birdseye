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

dispatchMain()
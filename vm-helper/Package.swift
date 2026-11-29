// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "vm-helper",
    // VM state save and restore, used later for fast starts, needs macOS 14.
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "vm-helper",
            // Swift 5 mode avoids Swift 6 strict-concurrency errors while learning the
            // Virtualization framework. Revisit once vm-helper grows beyond a single file.
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)

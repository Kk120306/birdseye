# vm-helper

Swift package over Apple's Virtualization framework.
Boots, stops, and snapshots microVMs, and bridges vsock ports to Unix sockets on the Mac.
Keep it thin: anything that does not need the framework belongs in `cli/`.

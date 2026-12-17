# Third-party notices

The [MIT License](LICENSE) in this repository applies to the plugin bridge, tool layer, scripts, and documentation originally authored here. It does not relicense the third-party components listed below; those remain under their own terms.

## zod

- Used by the Host remote descriptors and bundled into `dist/client.js`.
- License: MIT. The license text is included at [`licenses/zod-LICENSE.txt`](licenses/zod-LICENSE.txt).
- Copyright (c) 2025 Colin McDonnell and contributors.

## libusb 1.0.30

- Files: `native/showcome/macos_arm64/libusb-1.0.dylib`, `native/showcome/macos_x64/libusb-1.0.dylib`, `native/showcome/windows_x64/libusb-1.0.dll`
- License: GNU Lesser General Public License, version 2.1 or later (LGPL-2.1-or-later).
- The license text is included at [`licenses/libusb-1.0-COPYING.txt`](licenses/libusb-1.0-COPYING.txt).
- Source: `MSpeechDriver-rs/third_party/libusb/source/libusb-1.0.30/`. This is a dynamically linked dependency so the library can be replaced by the user, consistent with LGPL redistribution.

## Microsoft Visual C++ runtime

- Files: `native/showcome/windows_x64/vcruntime140.dll`, `native/showcome/windows_x64/vcruntime140_1.dll`
- These runtime DLLs are included so `mspeech_device.dll` and `libusb-1.0.dll` can load on Windows machines where the matching VC++ runtime is not installed globally. They are redistributable Microsoft runtime components; use is governed by the Microsoft Visual Studio license terms. They are copied verbatim from the Assistant5 native Windows staging directory.

## MSpeechDriver-rs device library

- Files: `native/showcome/*/libmspeech_device.dylib`, `native/showcome/windows_x64/mspeech_device.dll`, and the ABI headers under `docs/`.
- Source: the MSpeechDriver-rs project, showcome channel build. See [`docs/ANALYSIS.md`](docs/ANALYSIS.md) for the exact source commits and SHA-256 digests.
- These binaries and headers are redistributed from MSpeechDriver-rs and are not relicensed by this repository's MIT License. No separate license file was present in the inspected MSpeechDriver-rs tree at the time of packaging; redistribute them only under the terms the project owner permits.

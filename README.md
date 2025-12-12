# Origami

A WebView2-based PDF viewer.

## Building

### Prerequisites

To build this project, you must have the following installed:
- Rust
- Tauri
- Bun
- VS Build Tools 2019 (only the 2019 version is supported)
- MSYS2 and the following packages: mingw-w64-ucrt-x86_64-clang, mingw-w64-ucrt-x86_64-llvm

Then run the following command to install frontend dependencies:

```bash
bun install
```

Then run the following command to build a release version:
```bash
bun tauri build
```

# Origami

A WebView2-based PDF viewer.

> [!WARNING]
> This project is 99% vibe-coded, expect unreadable code, useless comments and the lazyness from the author.

## Building

### Prerequisites

To build this project, you must have the following installed:
- Rust
- Tauri
- Bun (package manager)

#### Windows

You also need these tools for building the project:

- VS Build Tools 2019 (only the 2019 version is supported)
- MSYS2 and the following packages: mingw-w64-ucrt-x86_64-clang, mingw-w64-ucrt-x86_64-llvm
- `poppler-windows` put at `src-tauri/external/poppler/`, you can grab one here: https://github.com/oschwartz10612/poppler-windows

#### Linux and other platforms

Unsupported for now, please wait until I make a proper solution to integrate or use system `pdftotext`.

#### Actually building

Then run the following command to install frontend dependencies:

```bash
bun install
```

Then run the following command to build a release version:
```bash
bun tauri build
```

## License

[Apache-2.0 license](./LICENSE)

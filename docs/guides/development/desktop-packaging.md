# Desktop packaging

Shared file selection lives in [`electron-builder.yml`](../../../electron-builder.yml).
The macOS CI configuration extends it, so exclusions apply to every platform.

The package excludes the repository-root `dist/` and `logs/` trees and root files
matching `*.log*`. These are build outputs and local diagnostics. Git ignore
rules do not control Electron Builder file selection. Keep packaging exclusions
in the builder configuration; local logs remain on disk.

## macOS build time

`pnpm build:mac` builds the Swift helper, runs Electron Vite, then packages and
signs the app and creates DMG and ZIP artifacts. It does not run TypeScript
checks; run `pnpm run typecheck` separately for release verification.

Reduce archive input before changing compression. Inspect `app.asar` to ensure
local diagnostics are absent, and retain `out/`, production dependencies and
the resources declared by `extraResources`.

Electron Builder 26.4.0 uses ZIP Deflate level 7 for normal compression.
The local `build:mac` script sets `ELECTRON_BUILDER_COMPRESSION_LEVEL=1` for
Electron Builder, so faster compression is enabled with:

```sh
pnpm build:mac
```

This trades archive size for speed. The shared builder configuration and
`build:mac:ci` retain Electron Builder's default compression.
Measure both size and time before changing shared defaults. For app-only local
verification, `pnpm exec electron-builder --mac --dir` skips DMG/ZIP generation;
it uses the existing compiled output, so build that output first when needed.

On 2026-09-30, sequential ZIP tests on the same unsigned arm64 app measured
57.51 seconds / 268.5 MiB at level 7 and 4.26 seconds / 283.3 MiB at level 1.
Both archives passed `7za t`. The app was 723 MiB with a 256 MiB `app.asar`;
`logs/`, `dist/` and root log files were absent, while compiled output,
production dependencies and extra resources were present. These measurements
exclude signing, DMG generation and block maps; they are not a full build time.

## macOS signing selection

`mac.signIgnore` skips data resources under `Resources/` with the extensions
`pak`, `nib`, `dat`, `bin`, `webp`, `icns`, `onnx` and `asar`. Their containing
bundles seal these resources. Executables, native modules and frameworks still
receive code signatures.

The four bundled frameworks (Electron Framework, Mantle, ReactiveObjC and
Squirrel) are signed through their physical `Versions/A/` paths. Their root
aliases and `Versions/Current/` aliases are skipped to avoid signing the same
code repeatedly. Recheck this layout when upgrading Electron; a change to the
physical version directory requires updating the selection rule.

After changing these rules, run a full signed build and verify:

```sh
codesign --verify --deep --strict --verbose=2 dist/mac-arm64/at-i.app
```

Also check packaged native module loading, helper diagnostics and app startup.
On 2026-09-30, signing selection reduced candidates from 789 to 50 and signing
time from 291.04 seconds to 19.85 seconds. The full build took 51.44 seconds,
compared with 324.25 seconds before this selection change. Notarization remained
disabled in both builds.

## Electron 44 compatibility

The project targets Electron `44.11.3`. Electron 44 requires macOS 13 or later
and drops Windows ia32 and Linux armv7l distributions. See the upstream
[breaking changes](https://www.electronjs.org/docs/latest/breaking-changes#breaking-api-changes-440).
The packaged macOS `Info.plist` declares `LSMinimumSystemVersion: 13.0`.

The native rebuild tool uses a scoped `@electron/rebuild>node-abi` override to
`^4.35.0` in `pnpm-workspace.yaml`: the previously locked 4.26.0 cannot resolve
Electron 44's ABI. `better-sqlite3` requires `^12.11.1`; the previously locked
12.6.2 fails to compile against Electron 44's V8 headers. These updates retain
the existing database API and do not introduce an application schema migration.
pnpm records the explicitly selected Electron 44.11.3 release in
`minimumReleaseAgeExclude`; the exception is limited to that version.

The project postinstall runs `install-electron` to download the Electron
runtime, then `electron-builder install-app-deps` to rebuild native modules.
Run `pnpm run postinstall` to complete setup after an install that skipped
lifecycle scripts. Verify the installed runtime with `pnpm exec electron --version`.

The 2026-09-30 arm64 upgrade passed both typechecks, all-suite coverage
(327 test files / 2181 tests passed, 5 files / 20 tests skipped), full signed
macOS packaging, strict recursive signature verification, packaged SQLite
transactions and sqlite-vec loading, Sharp/ONNX loading and helper diagnostics.
An isolated packaged startup rendered the Welcome screen, exposed the preload
bridge and completed the `db:config:get` IPC request under Electron 44.5.0.
All four frameworks retained `Versions/A/`; all Mach-O candidates retained a
signing path. The build took 74.93 seconds, including a 16.62-second first-time
Electron archive download, with 22.34 seconds spent signing.

Windows/Linux packaging and detailed platform-specific interaction acceptance
remain unverified by this macOS check.

## Windows release runner

Release CI uses `windows-2022` with Visual Studio 2022. The locked
`node-gyp` 11.5.0 used by Electron Rebuild recognizes Visual Studio through
2022; `windows-latest` now selects a VS 2026 image and fails when rebuilding
`better-sqlite3`. Keep the runner pinned until the native rebuild toolchain
supports the newer compiler.

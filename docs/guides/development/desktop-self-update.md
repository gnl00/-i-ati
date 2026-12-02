# Develop ati from an A/B desktop

For agent-assisted development, open the ati source checkout as the chat
workspace. The app includes the [A/B self-update skill](../../../resources/skills/ati-self-a-b-update/SKILL.md).
Select it with `/sk:ati-self-a-b-update` in chat or describe the change you
want ati to make to itself.

Run the following in the source checkout with Node 22.13+ (including
`node:sqlite`), pnpm, and the platform's desktop build dependencies. On macOS,
this includes the Swift toolchain for the native helper.

```sh
pnpm slots start --skip-test
```

Keep this terminal running. On first start, `--skip-test` builds the current
source with Electron Vite using the dependencies from `pnpm install`, then opens
A with the managed profile. The slot keeps its own copy of the installed Electron
runtime, `node_modules` and resources so it can still boot after the checkout
changes. Dependencies linked outside the installed tree need a local install
for this snapshot. Use `pnpm slots start` for a fully tested first build.
Both commands reopen the last committed slot directly on subsequent starts.

After editing, run this command in another terminal in the same checkout to
preview your current code, including uncommitted changes. It builds the
inactive slot with the checkout's installed dependencies and skips the test
suite for this update.

```sh
pnpm slots update --skip-test
```

If the command reports that the running supervisor needs a restart, run
`pnpm slots stop`, wait for the original terminal to exit, then run
`pnpm slots start` there. Retry `pnpm slots update --skip-test` in the
second terminal.

For a tested and packaged update, use the command below. An agent updating
its own desktop runs it through the command tool, then finishes the initiating
turn so the supervisor can hand off.

```sh
pnpm slots update
```

Both update commands return once queued. Each `pnpm slots update` without
flags runs the full candidate checks. With either command, the supervisor builds
B while A is available, then hands off the managed profile after the chat turn
and background jobs finish. The next update builds A. Check progress from a
separate terminal in the same checkout. A `running` phase with a nonempty
`detail` records the most recent failed request. A `waiting` phase explains
which interaction or job needs to finish. Close the named dialog or stop a
live preview server if requested.

```sh
pnpm slots status
pnpm slots stop
```

## Data and first-time import

The default managed home is `~/.ati/desktop-slots`. Its `profile/` directory
holds chats, settings, memory, indexes, Chromium storage and profile-relative
workspaces for both releases. External workspaces keep their original paths.
Choose another private, empty directory outside the checkout by setting
`ATI_SLOT_HOME` for all commands. Reserve that directory for the supervisor.

To bring existing data into a fresh managed home, quit the source desktop,
CLI, and TUI processes that use that profile, then give the first start the
absolute path to the directory containing `chat.db`. For example, a macOS
development install may use the following path.

```sh
pnpm slots start --skip-test --from-profile "$HOME/Library/Application Support/at-i-app"
```

The import copies the closed profile and leaves the source available.
Subsequent writes belong to the managed profile. Stored absolute paths to
external files keep their meaning. Use the managed desktop as the writer for
`profile/`; point independent CLI/TUI sessions at their own profiles.

## What transfers

The handoff includes the selected chat and its persisted history, model and
approval selections, unsent composer text, attachments and caret, paused input
queues, the transcript reading position when its message is loaded, panel state,
theme, welcome name and native window geometry. Work that needs a live process
finishes on the outgoing release. Dialogs and uncommitted in-flight edits that
cannot transfer keep the old window available until resolved.

## What the update checks

The default `pnpm slots update` builds from tracked files as currently present
on disk and nonignored untracked files. Deleted tracked files stay deleted in
the snapshot. The isolated build installs the locked dependencies, runs the
Vitest suite and Node script tests, typechecks, builds the Electron bundles,
prepares the macOS helper where applicable, packages the host platform's
unpacked app, and verifies its provider resources. A hidden launch with a
disposable profile must then reach renderer readiness. Both packaged and
preview updates must rehydrate the real profile and acknowledge renderer
readiness before activation.

The final window handoff takes time to checkpoint the closed profile and start
the new app. Keep enough free space for building a release and copying the
profile. After a supervisor interruption, rerun `pnpm slots start` in the same
checkout. The on-disk trial and activation receipt determine whether to restore
the old profile or reopen the new slot with its latest writes.
The controller's recovery rules are documented in [ADR 0060](../../decisions/0060-desktop-ab-self-update.md).

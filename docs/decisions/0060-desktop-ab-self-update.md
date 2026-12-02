# ADR 0060. Desktop A/B self-update

Date: 2026-12-01

Status: Accepted

## Context

A desktop agent developing its own repository needs to finish its current run,
test the code it edited, and open the resulting application. Overwriting the
running bundle can mix two builds. Starting a second writer on the live profile
can also duplicate scheduled work and lose renderer-only state.

## Decision

A foreground Node supervisor runs outside both packaged Electron instances. It
snapshots the checkout, including eligible uncommitted files, and tests and
packages that snapshot. It verifies the new package in a disposable profile
while the current desktop keeps serving. Only a successful probe replaces the
standby slot. Repeated updates alternate A and B. This borrows the inactive-slot
preparation and successful-boot selection from [Android A/B updates](https://source.android.com/docs/core/ota/ab).

For manual development, `slots start --skip-test` initializes an empty A slot
from the current checkout and its installed dependencies. Once a slot is active,
`slots update --skip-test` builds a fresh preview in the inactive slot. Each
preview uses the managed profile lease, renderer readiness check and activation
receipt. The flag applies to one command. Plain `slots update` runs the full
test, packaging and probe sequence.

Both releases open the same absolute profile path in sequence. The desktop
saves its renderer handoff, flushes Chromium storage, and exits. A SQLite write
lease fences profile owners across supervisor crashes. Before starting a trial
the supervisor journals its slot and ticket, renames the closed profile to a
checkpoint, and clones it back to its stable path. A filesystem that supports
copy-on-write cloning can share unchanged file blocks. External project
directories continue to use their original paths.

The candidate opens the databases, rehydrates the selected chat, restores the
versioned renderer state and acknowledges readiness from its own top-level
frame. It prepares the native window with input disabled. Immediately before
accepting input or starting external services it publishes a durable receipt
for its launch ticket. The supervisor then records the selected slot and removes
the checkpoint.

Recovery first fences the previous writer. An interrupted trial without a
matching receipt restores the checkpoint before reopening the prior release.
A matching receipt means the candidate may have served user actions. Recovery
retains its current data and selects that release even if the final IPC reply
was lost.

## Consequences

- The shell command that requests an update returns when the supervisor queues
  it. The initiating agent can finish its turn and release its own run.
- Building and probing keep the original window usable. The final pause includes
  checkpoint creation, startup and UI rehydration. Running tools, open editors
  and external processes with live state can postpone handoff.
- The managed profile has one writer. Two-way data merges and downgrade
  migrations are unnecessary. External workspaces and services are outside the
  checkpoint, so trial startup must defer calls with external side effects.
- Persistent records use the normal database formats. Transient state has an
  explicit handoff version. Changes to this contract must support the outgoing
  version to promote an update with a live handoff.
- The supervisor protocol is local to one checkout. Updating supervisor code
  itself takes effect the next time the supervisor starts.

See the [desktop self-update guide](../guides/development/desktop-self-update.md)
for commands, data ownership and failure handling.

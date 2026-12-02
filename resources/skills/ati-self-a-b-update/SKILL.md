---
name: ati-self-a-b-update
description: Use when developing ati itself from its source checkout, testing a change in its managed desktop, or diagnosing an A/B slot update or handoff.
---

# ati-self-a/b-update

## Develop in the source checkout

Open the ati source checkout as the chat workspace. Run the slot commands from the checkout that owns the supervisor. A packaged app includes this skill, but building an update requires the source, pnpm and the platform build dependencies. Keep edits in the checkout so each new slot can be rebuilt from them.

For a new managed desktop, run `pnpm slots start` in a separate terminal and keep it open. The first start builds and tests A. For a manual first preview, `pnpm slots start --skip-test` builds A using the checkout's installed dependencies. Once an active slot exists, either start command reopens its saved build. Use `update` to pick up later edits.

## Deliver an iteration

1. Implement the requested change in the checkout and run the checks appropriate to the files you touched. Use `pnpm slots status` to identify the active slot and confirm the supervisor is running. If a custom `ATI_SLOT_HOME` is in use, use that same directory for every command.
2. For a self-update, run `pnpm slots update`. The supervisor builds the inactive slot from the current working tree, including uncommitted changes, runs tests and typechecks, packages the app, and probes it with a disposable profile. For a requested quick preview, use `pnpm slots update --skip-test` instead. It builds the current code with local dependencies and skips the test and packaging steps for this update only.
3. When the command reports that the update is queued, tell the user which mode you requested and **finish the initiating chat turn**. The supervisor waits for active work to finish before handing over the desktop. It saves chat and window state, checkpoints the managed profile and gives the next slot exclusive access to it.

## Confirm the handoff

From another terminal or a later turn, check `pnpm slots status`. A successful update shows the opposite slot as `active`, `phase: running`, no trial and an empty `detail`. Verify the requested change in the new window. The next update alternates back.

If `phase` is `waiting`, read `detail` to identify the active job or open interaction. A build failure leaves the current slot serving. After a failed trial, inspect the active slot and the reported error before retrying with a fix. If the supervisor was interrupted, restart it with `pnpm slots start` and the same slot home so it can recover the profile. For first-time profile import or an older supervisor, consult `docs/guides/development/desktop-self-update.md` in the source checkout.

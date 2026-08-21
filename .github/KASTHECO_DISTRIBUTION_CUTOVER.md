# Kastheco Orca distribution cutover

## Staged state

- Canonical fork: `kastheco/orca`
- Upstream: `stablyai/orca`
- Application identity: `co.kasthe.orca`
- Public executable names: `orca-ide` and `orca`
- Update repository: `kastheco/orca`
- Linux artifacts are built against the Ubuntu 20.04/glibc 2.31 floor.
- The upstream `stably-orca-bin` package and active launchers remain untouched until cutover approval.

The fork keeps upstream plugin publisher identities intact. Those names describe the plugin source
and trust boundary, not the desktop distribution owner.

The Android download remains on the upstream release asset until Kastheco publishes its own mobile
build. CLI help examples and historical issue links may also name upstream; they are documentation,
not desktop update or support routing.

## Pre-cutover verification

1. Launch the staged AppImage with its isolated user-data directory.
2. Verify startup, terminal creation, the Lane Dashboard, updater status, and packaged CLI help.
3. Record the staged AppImage SHA-256 and retain the currently installed package version.
4. Back up the active launcher targets, desktop entry, and user-data directory.
5. Stop every desktop and headless Orca process before changing launchers or package ownership.

## Destructive cutover boundary

Do not run these steps without explicit approval:

1. Remove `stably-orca-bin` and its `/opt/stably-orca` payload.
2. Replace `~/.local/bin/orca` and `~/.local/bin/orca-ide` with Kastheco launcher targets.
3. Replace the active desktop entry and register the `orca://` protocol handler.
4. Move or merge an existing user-data directory.

## Intended cutover layout

```text
~/.local/opt/orca-kastheco/releases/<version>/orca-linux.AppImage
~/.local/opt/orca-kastheco/releases/<version>/app/AppRun
~/.local/opt/orca-kastheco/releases/<version>/app/resources/bin/orca-ide
~/.local/opt/orca-kastheco/releases/<version>/launch-isolated
~/.local/opt/orca-kastheco/current -> releases/<version>
~/.local/bin/orca-ide -> ~/.local/opt/orca-kastheco/current/app/AppRun
~/.local/bin/orca -> ~/.local/opt/orca-kastheco/current/app/resources/bin/orca-ide
```

The initial canonical launcher should continue using `~/.config/orca-custom`. Renaming the data
directory is a separate migration because desktop sessions, daemon sockets, CLI registrations, and
encrypted state must move together.

## Rollback

1. Stop every Kastheco Orca process.
2. Restore the saved `orca` and `orca-ide` launcher targets and desktop entry.
3. Reinstall the recorded `stably-orca-bin` version if `/opt/stably-orca` was removed.
4. Restore the saved user-data directory only if the cutover migrated or modified it.
5. Launch upstream Orca and verify terminal attachment before deleting any staged artifact.

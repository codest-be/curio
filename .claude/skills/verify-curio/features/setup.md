# Install and setup

## Sub-features
`install.sh`, `install.ps1`, `curio setup`, `curio open`, `curio schedule on|off`, `curio share on|off`, and the page opened from disk.

## How to get to it (user POV)
One line in a terminal, then a few questions, then the page opens.

## Driving it with the shell
1. `bun run build <system>`, then `bun scripts/smoke.ts dist/curio-<system>`: every line says ok.
2. Install from disk into a throwaway HOME: `CURIO_REPO=o/curio CURIO_VERSION=test CURIO_DOWNLOAD_BASE=file://$PWD/dist sh install.sh`. For Linux, do it in a clean container per distro.
3. Drive `curio setup <folder with a space>` with `expect` in a real terminal: a site, a wrong address, an empty answer, want, mute, schedule yes. Wait for text you know is plain ASCII.
4. Check that the scheduler itself can use Claude: delete today's edition, start the job (`launchctl kickstart gui/$(id -u)/curio.daily`, `systemctl --user start curio.service`, `Start-ScheduledTask Curio`) and look for "Write-ups: ok".
5. Open `site/index.html` with `file://` in two browsers and click "Earlier".
6. `curio schedule off`: the job and its files are gone.

## The always-on part
A Debian container with systemd (`--privileged --cgroupns=host`), a user with sudo, and a stand-in `tailscale` that keeps what `serve` is told. Answer yes to "stay on" and give a zone. Then: linger is on, the timer shows the zone, `127.0.0.1:8090` answers 200 and the machine's other address does not. Restart the container: with nobody logged in the page answers and the timer is active. `share off` and `schedule off` leave only the workspace.

## Gotchas
- An x64 build says "Script not found" under Docker's emulation on an Apple chip. Test it on real x64.
- Docker on a Mac does not see `/private/tmp`; put helper files under the checkout.
- Use a throwaway HOME for the installer: it adds a line to the shell profile.
`expect` hangs in Debian's container; feed the answers through `script -qec "curio setup"` with pauses.

# Every day by itself

## Sub-features
The systemd user timer, the failure note, the page over Tailscale, the "this page is old" banner.

## How to get to it (user POV)
Open the address on your phone in the morning.

## Driving it with the shell
On the Linux machine:
1. `systemctl --user start curio.service`, then `systemctl --user status curio.service`: success.
2. `systemctl --user list-timers curio.timer`: the next run is 06:30 or 12:30 local time.
3. `curio doctor --dir ~/curio`: schedule, linger and claude are `ok`.
4. From another device on the tailnet, open the address. From a device that is not on it, the address does not answer.
5. After the next build, reload: the new page is there without starting `tailscale serve` again.

## Gotchas
Only a real morning proves the timer. Until then this feature is inconclusive.

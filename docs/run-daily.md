# Run it every day

```sh
curio schedule on --dir ~/curio      # curio setup asks this too
curio schedule off
```

This runs `curio up` at 06:30 and 12:30. The day is picked once, in the first run that works. The second only retries summaries that are missing, for when Claude was busy or you were offline.

| System | What it uses | Was the machine asleep or off? |
| --- | --- | --- |
| Mac | launchd, `~/Library/LaunchAgents/curio.daily.plist` | runs when it wakes up or you log in; the log is `.curio/schedule.log` |
| Linux | a systemd user timer, `~/.config/systemd/user/curio.timer` | runs when it is on again; the log is `journalctl --user -u curio` |
| Windows | Task Scheduler, the task `Curio` | runs when it is on again and you are logged in |

Without systemd, `curio schedule on` prints the line for cron. Curio never overwrites a schedule it did not make. On a Mac it also runs right after `curio schedule on` and each time you log in; that is safe, because a day is picked once.

- Two runs cannot overlap: a second `curio up` in the same workspace stops with exit code 3.
- `curio doctor` says whether the schedule is on, and when the last page was built.

## A Linux machine that is always on

`curio setup` asks whether the machine stays on. Say yes and it does the three things below; without it, or later, do them one by one.

1. **Run without you logged in.** User timers stop when you log out, unless you say otherwise once: `sudo loginctl enable-linger "$USER"`.
2. **Use your morning.** Many servers run on UTC (`timedatectl` tells you). Put your zone in `~/.config/curio/env` and set the schedule again, so that both the timer and Curio's day follow it:

   ```sh
   mkdir -p ~/.config/curio && echo 'TZ=Europe/Brussels' >> ~/.config/curio/env
   curio schedule on --dir ~/curio
   ```
3. **Show the page on your phone**, with [Tailscale](https://tailscale.com/download) on both:

   ```sh
   curio share on --dir ~/curio      # prints the address
   curio share off
   ```

`curio share on` runs a small server on the machine itself (`curio-web.service`, `127.0.0.1` only) and lets `tailscale serve` show that to your own devices. It takes a port that Tailscale does not use yet, from 8443 up, and shows the `sudo` command before running it. The first time, Tailscale may ask you to turn on HTTPS for your tailnet; it prints the link.

This is `serve`, not `funnel`. Do not use `funnel`: it would put the page on the public internet. Curio has no public mode on purpose: the page holds publishers' summaries and links, and publishers reserve rights on AI use and republishing.

**Settings**, such as `CURIO_TRANSCRIBE` ([listen.md](listen.md)) or an `ANTHROPIC_API_KEY` if you use a key instead of your Claude sign-in, go in `~/.config/curio/env` too, mode 0600. Curio never prints a key.

## An always-on Mac or Windows machine

The schedule runs while you are logged in, so leave the machine logged in. `curio share` does not work there yet. On such a machine, keep `curio serve 8090` running and point Tailscale at it: `tailscale serve --bg --https=8443 http://127.0.0.1:8090`. This has not been tried.

## Copy the page elsewhere

`site/` is a link: every `curio up` builds into `.site-a` or `.site-b` and then points `site` at the new one in one step. Use `rsync -L` or `cp -rL`.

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
- When a run fails, today's page says when and why, and so does `curio doctor`.
- On Linux the run gives way to other programs and may use 4 GB of memory at most.

## Backups

After every good run Curio copies its database to `.curio/backup`, one file for each day of the week. It holds your archive, the write-ups and what was heard. To go back to one, stop the schedule, put the file in place of `.curio/db.sqlite`, and delete `db.sqlite-wal` and `db.sqlite-shm` next to it if they are there.

These copies are on the same disk. To survive a broken disk, copy the folder to another machine too, for example each evening from there:

```sh
rsync -a --exclude '.site-*' --exclude site you@server:curio/ ~/backups/curio/
```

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

**Put it on your home screen.** Open that address on your phone. On an iPhone, in Safari: Share > Add to Home Screen. On Android, in Chrome: the menu > Add to Home screen. The icon opens like an app, always on today's page, and a page you left open changes to the new day when you come back to it.

If the icon keeps showing the same old day, it was added from that day's page by an older Curio. Remove it, and add it again from the address without a date.

**Get a notification when the page is ready.** Open Curio from that icon, go to the foot of today's page and tap **Notify me when a new page is ready**. A first message comes right away, so you know that it works. After that you get one each morning with the day's headline, and a tap on it opens Curio. An iPhone needs iOS 16.4 or later, and has notifications only in the app on the home screen, not in Safari. The notification comes without Tailscale; opening the page still needs it. `curio doctor` says how many devices get one.

The saved list lives there too, so your phone and laptop show the same one when both open that address. The installer restarts this server when you update. If you replace the program yourself, run `systemctl --user restart curio-web`, or the old one keeps answering.

This is `serve`, not `funnel`. Do not use `funnel`: it would put the page on the public internet. Curio has no public mode on purpose: the page holds publishers' summaries and links, and publishers reserve rights on AI use and republishing.

**Settings**, such as `CURIO_TRANSCRIBE` ([listen.md](listen.md)) or an `ANTHROPIC_API_KEY` if you use a key instead of your Claude sign-in, go in `~/.config/curio/env` too, mode 0600. Curio never prints a key.

## An always-on Mac or Windows machine

The schedule runs while you are logged in, so leave the machine logged in. `curio share` does not work there yet. On such a machine, keep `curio serve 8090` running and point Tailscale at it: `tailscale serve --bg --https=8443 http://127.0.0.1:8090`. This has not been tried.

## Copy the page elsewhere

`site/` is a link: every `curio up` builds into `.site-a` or `.site-b` and then points `site` at the new one in one step. Use `rsync -L` or `cp -rL`.

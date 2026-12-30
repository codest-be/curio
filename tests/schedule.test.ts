import { expect, test } from "bun:test";
import { cronLine, isZone, launchdPlist, systemdUnits, windowsTask } from "../src/schedule.ts";

const odd = { curio: "/opt/my tools/curio", workspace: `/home/ann/50% "mine" & $HOME <x>`, path: "/a b/bin:/usr/bin" };

test("the systemd units keep an odd folder name as one argument", () => {
  const units = systemdUnits(odd);
  expect(units["curio.service"]).toContain(`ExecStart="/opt/my tools/curio" up --dir "/home/ann/50%% \\"mine\\" & $$HOME <x>"\n`);
  expect(units["curio.service"]).toContain(`Environment="PATH=/a b/bin:/usr/bin"\n`);
  expect(units["curio.service"]).toContain("Nice=10\nMemoryMax=4G\n");
  expect(units["curio.timer"]).toContain("OnCalendar=*-*-* 06:30:00\nOnCalendar=*-*-* 12:30:00\nPersistent=true");
});

test("the launchd plist escapes the folder and runs at login too", () => {
  const plist = launchdPlist(odd);
  expect(plist).toContain(`<string>/home/ann/50% "mine" &amp; $HOME &lt;x&gt;</string>`);
  expect(plist).toContain("<key>RunAtLoad</key><true/>");
  expect(plist).toContain("<key>Hour</key><integer>6</integer><key>Minute</key><integer>30</integer>");
});

test("the Windows task quotes a folder with a space and an apostrophe", () => {
  const script = windowsTask({ curio: "C:\\Users\\Ann O'Neil\\curio.exe", workspace: "C:\\Users\\Ann O'Neil\\curio", path: "" });
  expect(script).toContain(`-Argument '--headless "C:\\Users\\Ann O''Neil\\curio.exe" up --dir "C:\\Users\\Ann O''Neil\\curio"'`);
  expect(script).toContain("-StartWhenAvailable");
  expect(windowsTask({ curio: "C:\\curio.exe", workspace: "D:\\", path: "" })).toContain('--dir "D:\\\\"');
  expect(script).toContain("-At '12:30'");
});

test("the cron line finds claude and keeps a percent sign", () => {
  expect(cronLine({ curio: "/c", workspace: "/home/ann's/50%", path: "/x/bin:/bin" })).toBe(`30 6,12 * * * PATH='/x/bin:/bin' '/c' up --dir '/home/ann'\\''s/50\\%'`);
});

test("a zone of its own goes to the timer and to curio's day", () => {
  const units = systemdUnits({ ...odd, zone: "Europe/Brussels" });
  expect(units["curio.timer"]).toContain("OnCalendar=*-*-* 06:30:00 Europe/Brussels\nOnCalendar=*-*-* 12:30:00 Europe/Brussels\n");
  expect(units["curio.service"]).toContain("\nEnvironment=TZ=Europe/Brussels\n");
  expect(["Europe/Brussels", "UTC"].every(isZone)).toBe(true);
  expect(["Brussels/Nowhere", ":/etc/localtime", "+01:00", "UTC\nExecStart=x"].some(isZone)).toBe(false);
});

import { expect, test } from "bun:test";
import { run } from "../src/programs.ts";

test("a program we start sees what loadSettings put in the environment", async () => {
  process.env.CURIO_SPAWN_PROBE = "seen";
  const { out } = await run(["sh", "-c", "echo $CURIO_SPAWN_PROBE"]);
  delete process.env.CURIO_SPAWN_PROBE;
  expect(out).toBe("seen");
});

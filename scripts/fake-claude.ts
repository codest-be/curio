// Stands in for claude in the smoke test: answers only when every argument and the text arrived whole.
import { FLAGS } from "../src/writeup.ts";

const args = Bun.argv.slice(2);
const text = await Bun.stdin.text();
if (args[0] === "auth") console.log(JSON.stringify({ loggedIn: true }));
else if (JSON.stringify(args) !== JSON.stringify(FLAGS)) {
  console.error(`the arguments arrived changed: ${JSON.stringify(args)}`);
  process.exit(1);
} else {
  const writeUps = [...text.matchAll(/<item id="([^"]+)">/g)].map((m) => ({ id: m[1], in_short: "Told by the stand-in – é ok.", takeaways: [] }));
  const day = { headline: "The stand-in opens the day", throughline: "What ties it together.", groups: [] };
  console.log(JSON.stringify({ structured_output: { writeUps, day } }));
}

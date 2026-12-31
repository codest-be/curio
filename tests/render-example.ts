import type { Day, Edition, Item, Pick } from "../src/types";

type Seed = [source: string, title: string, minutes: number | null, kind: Item["kind"], teaser: string, inShort?: string, takeaways?: string[], why?: string];

const SEEDS: Seed[] = [
  ["The Harbour Ledger", "The ferry that nobody wanted to cancel keeps getting a new timetable", 7, "article", "A small crossing between two fishing towns has outlived four councils and two bankruptcies.", "A forty-minute ferry between two fishing towns has survived four councils because the people who use it keep turning up to meetings. The piece follows one timetable change and who it actually helped.", ["The crossing carries more freight than passengers, which nobody budgeted for.", "A 2019 vote to end it was reversed after a week of public comment.", "The new timetable adds one late sailing and drops two empty midday ones."], "The newest of 22 new items"],
  ["Field Notes on Bread", "What a seventy-two hour dough does that a two hour dough cannot", 5, "article", "Long cold fermentation changes flavour, not just timing.", "Cold fermentation lets enzymes break starch down into sugars before the yeast has used them, which is why the crust browns darker and the crumb tastes sweeter.", ["Two days in the fridge is the practical sweet spot for home ovens.", "Less yeast, not more patience, is the real variable."], "Matches your rule: want bread"],
  ["Slow Radio Collective", "Episode 212: The night shift at a lighthouse that was automated in 1989", 46, "episode", "Three people who still visit the tower talk about what automation took away and what it quietly left behind. Recorded on location, with the wind.", undefined, undefined, "New from Slow Radio Collective"],
  ["Lumen Quarterly", "Why the cheapest streetlights are getting more expensive to run", 9, "article", "Cities swapped to LEDs and then discovered the maintenance contract.", "LED conversion cut energy bills by about half, but replacement cycles and proprietary controllers moved the cost into service contracts that few councils read closely.", ["Open standards for controllers are the main lever.", "Dimming at night saves more than the lamp swap did."], "New from Lumen Quarterly"],
  ["Brambles & Co", "A small guide to reading a bank statement you did not write", 4, "article", "Whose name is on the line matters less than the date.", "Start with dates and recurring amounts, not merchants. Recurring lines tell you what the account is for.", ["Group by amount, then by day of month.", "Unfamiliar merchants are usually a parent company's trade name."], "New from Brambles & Co"],
  ["The Tidewater Review", "Notes from a winter of counting oystercatchers on one stretch of mud", 11, "article", "A volunteer survey, a flask of tea, and four hundred and six birds.", "A volunteer count found the same flock on the same stretch of estuary every winter morning, and the numbers quietly track the tide table better than the weather.", ["Counts are best two hours before low water.", "The flock moves as one when a harrier passes."], "New from The Tidewater Review"],
  ["Nine Minute Physics", "Why a spinning coin always wobbles before it stops", 9, "video", "A slow-motion look at the last second of a spinning coin, and the maths of the sound it makes.", undefined, undefined, "New from Nine Minute Physics"],
  ["Orchard Street Weekly", "Six things the local library will lend you that are not books", 3, "article", "Tools, seeds, a telescope, a sewing machine and a quiet room.", "Many branches lend tools, seed packets, telescopes and instruments. Most are free with a library card and need no reservation beyond a name on a list.", ["Seed libraries open in February.", "Check the reference desk, not the catalogue."], "New from Orchard Street Weekly"],
];

const iso = (date: string, hhmm: string, daysBack = 0) => {
  const d = new Date(`${date}T${hhmm}:00`);
  d.setDate(d.getDate() - daysBack);
  return d.toISOString();
};

export function examplePicks(date: string, count: number, writeUps = true): Pick[] {
  return SEEDS.slice(0, count).map(([sourceName, title, minutes, kind, teaser, inShort, takeaways, why], i) => {
    const item: Item = {
      id: `${date}-${i}`, url: `https://example.org/${date}/${i}`, sourceUrl: "https://example.org/feed", sourceName, title, teaser, text: "", kind, minutes,
      publishedAt: iso(date, "05:10", i % 3 === 2 ? 1 : 0), firstSeenAt: iso(date, "06:30"),
    };
    return { item, position: i + 1, why: why ?? "", writeUp: writeUps && inShort ? { itemId: item.id, inShort, takeaways: takeaways ?? [] } : null };
  });
}

export function exampleEdition(date = "2026-12-30", count = SEEDS.length, over: Partial<Edition> = {}): Edition {
  return { date, builtAt: iso(date, "06:31"), picks: examplePicks(date, count), leftOut: 14, missed: [], day: null, writeUps: "ok", writeUpNote: null, failedSources: [], busySources: [], ...over };
}

const ids = (date: string, takes: [number, string][]) => takes.map(([i, take]) => ({ id: `${date}-${i}`, take }));

/** The example with the opening of the day, its groups, and what was left out. */
export function exampleDay(date = "2026-12-30"): Edition {
  const day: Day = {
    headline: "Old things that refuse to be switched off",
    throughline: "A ferry two towns would not give up, a lighthouse people still visit 37 years after it was automated, and streetlights that cost more to run now that they use half the power. Three pieces on what stays behind when something gets modern. Below them, 406 oystercatchers and a dough that needs three days.",
    groups: [
      { label: "What automation left behind", takes: ids(date, [[2, "Three people who still climb the tower. Worth it for the wind on the recording alone."], [3, "The lamps halved the bill, the service contract took it back. Read it for the controllers."]]) },
      { label: "Patience, measured", takes: ids(date, [[1, "Why the cold does the work: two days in the fridge is enough, and less yeast matters more than waiting."], [5, "A winter of counts that follow the tide table better than the weather."], [6, "One second of a coin, slowed down until the wobble makes sense."]]) },
    ],
  };
  const left: [string, string, Item["kind"], number | null][] = [["The Harbour Ledger", "Who pays when the pier needs paint", "article", 4], ["Slow Radio Collective", "Episode 211: A ferry timetable, read aloud", "episode", 38], ["Lumen Quarterly", "A bench, a lamp and forty years of minutes", "article", 6]];
  const missed = left.map(([sourceName, title, kind, minutes], i): Item => ({ ...examplePicks(date, 1)[0]!.item, id: `${date}-left-${i}`, url: `https://example.org/${date}/left-${i}`, sourceName, title, kind, minutes }));
  return exampleEdition(date, SEEDS.length, { day, missed });
}

// Prints one machine's share of the journeys' spec files: `node shard.mjs <browser> <index> <total>`,
// with the index counted from 1. CI runs each browser's journeys on several machines at once, and
// every spec file runs on exactly one of them.
//
// The files are shared out by how long each takes, so the machines finish at about the same time:
// the longest file goes first, each to the machine with the least to do so far. The seconds are in
// spec-seconds.json, measured on GitHub's runners. A file it doesn't list counts as one minute, so
// a new journey runs without an entry, and gets one when the machines' times drift apart.
import { readdirSync, readFileSync } from "node:fs";

const [browser, index, total] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
if (!browser || !Number.isInteger(index) || !Number.isInteger(total) || index < 1 || index > total) {
  console.error("Usage: node shard.mjs <browser> <index> <total>, with 1 <= index <= total.");
  process.exit(2);
}

const seconds = JSON.parse(readFileSync(new URL("spec-seconds.json", import.meta.url), "utf8"));
const specs = readdirSync(new URL("tests", import.meta.url)).filter((name) => name.endsWith(".spec.ts"));
for (const name of Object.keys(seconds.specs)) {
  if (!specs.includes(name)) {
    console.error(`spec-seconds.json lists ${name}, which isn't in tests/. Remove its entry.`);
    process.exit(1);
  }
}

// Chromium runs every journey. The other browsers skip the ones that don't use a browser, which
// then take no time.
const weight = (name) => {
  const entry = seconds.specs[name] ?? { chromium: 60, others: 60 };
  return browser === "chromium" ? entry.chromium : entry.others;
};
const machines = Array.from({ length: total }, () => ({ seconds: 0, specs: [] }));
for (const name of specs.sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
  const least = machines.reduce((best, machine) => (machine.seconds < best.seconds ? machine : best));
  least.seconds += weight(name);
  least.specs.push(name);
}

const mine = machines[index - 1].specs;
if (mine.length === 0) {
  // It would pass with nothing run, and Argos would wait for a part that never comes.
  console.error(`Machine ${index} of ${total} got no spec files: there are more machines than spec files.`);
  process.exit(1);
}
console.log(mine.sort().map((name) => `tests/${name}`).join("\n"));

import { readFileSync } from "node:fs";
import { runLocalOceanComparison, validateOceanJsPolicy } from "./oceanRunner";

const input = JSON.parse(readFileSync(0, "utf8"));
try {
  const value = input.check ? validateOceanJsPolicy(input.check) : runLocalOceanComparison(input);
  process.stdout.write(JSON.stringify({ value }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: String(error) }));
}

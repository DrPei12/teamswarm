import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));

// The checkout owns fixtures even when the test is launched from an editor.
export function testOutput(kind) {
  if (!["running", "evidence", "failures"].includes(kind))
    throw new Error("Unknown test output type");
  let dir = root;
  for (const segment of [".local", "tests", kind]) {
    dir = path.join(dir, segment);
    try {
      mkdirSync(dir);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const stat = lstatSync(dir);
    if (
      stat.isSymbolicLink() ||
      !stat.isDirectory() ||
      realpathSync(dir) !== dir
    )
      throw new Error(
        "Test output must be an ordinary directory inside this checkout",
      );
  }
  return dir;
}

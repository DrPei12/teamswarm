import { after } from "node:test";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
} from "node:fs";
import path from "node:path";
import { testOutput } from "../../../../tests/helpers/outputs.mjs";

export const scratchRoot = mkdtempSync(
  path.join(testOutput("running"), "s-"),
);
export const evidenceRoot = testOutput("evidence");
const owner = lstatSync(scratchRoot, { bigint: true });

after(() => {
  const live = lstatSync(scratchRoot, { bigint: true });
  if (
    !live.isDirectory() ||
    live.isSymbolicLink() ||
    live.dev !== owner.dev ||
    live.ino !== owner.ino ||
    live.birthtimeNs !== owner.birthtimeNs
  )
    throw Error("Test workspace was replaced");
  if (!readdirSync(scratchRoot).length) return rmdirSync(scratchRoot);
  // A setup failure may have interrupted fixture teardown. Keep that evidence.
  const target = path.join(testOutput("failures"), path.basename(scratchRoot));
  renameSync(scratchRoot, target);
  throw Error("Unreleased test workspace retained at " + target);
});

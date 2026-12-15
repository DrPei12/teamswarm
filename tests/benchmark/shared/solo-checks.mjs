import { randomUUID } from "node:crypto";
import path from "node:path";

// Kept outside the copy seen by the Host. These checks test behaviour, not
// which implementation the model chose or whether its own tests say "pass".
const suites = {
  search: String.raw`
import assert from "node:assert/strict";
import {matchesModelQuery as matches} from "./apps/renderer/src/features/models/modelCatalog.ts";
const current=Object.freeze({model:"gpt-6-luna",name:"GPT-6-Luna",detail:"Team account"});
const older={...current,model:"gpt-5.6-luna",name:"GPT-5.6-Luna"};
const different={...current,detail:"Personal"};
for(const query of ["gpt6-luna Team","Team GPT6_Luna","Ｌｕｎａ　Team","account luna","TEAM  luna gpt6"]){
  assert(matches(current,query),query);
  assert(!matches(different,query),query);
}
for(const query of ["gpt6-luna","GPT 6 Luna","team gpt6-luna","ＧＰＴ６＿ＬＵＮＡ"]){
  assert(matches(current,query),query);assert(!matches(older,query),query);
}
assert(matches(older,"gpt5.6luna"));
assert(!matches(older,"team gpt56luna"));
const extra={model:"nebula-pro-4.1",name:"Nebula",detail:"Build Pool"};
assert(matches(extra,"pool NEBULApro"));
assert(matches(extra,"4.1 build"));
assert(!matches(extra,"pool 41"));
assert(!matches(extra,"pool NEBULApro other"));
assert(matches(extra,"  "));
assert(!matches(extra,"___"));
console.log("independent suite passed");
`,
  arrays: String.raw`
import assert from "node:assert/strict";
import format from "./index.js";
const direct=[];direct[0]=direct;
assert.throws(()=>format(direct),TypeError);
assert.equal(format(direct,{cycles:true}),'["__cycle__"]');
const mixed=[{child:[]}];
mixed[0].child.push({parent:mixed});
assert.throws(()=>format(mixed),TypeError);
assert.equal(format(mixed,{cycles:true}),'[{"child":[{"parent":"__cycle__"}]}]');
const shared=[1,2],plain={key:shared};
assert.equal(format([plain,plain,shared]),'[{"key":[1,2]},{"key":[1,2]},[1,2]]');
assert.equal(format({d:[2,undefined],a:null,c:Infinity,b:undefined}),'{"a":null,"c":null,"d":[2,null]}');
assert.equal(format([{x:4,y:1}],(a,b)=>a.value-b.value),'[{"y":1,"x":4}]');
const a={};a.obj=a;assert.throws(()=>format(a),TypeError);
assert.equal(format(a,{cycles:true}),'{"obj":"__cycle__"}');
console.log("independent suite passed");
`,
};
export async function verifySoloProject(project, folder, base) {
  const script = suites[project];
  if (!Object.hasOwn(suites, project)) throw Error("Unknown project");
  const argv = [
    "node",
    ...(project === "search" ? ["--import", "tsx"] : []),
    "--input-type=module",
    "-e",
    script,
  ];
  const check = await runIsolated(folder, base, argv);
  return {
    passed:
      check.exitCode === 0 && check.output.includes("independent suite passed"),
    code: check.exitCode,
    output: check.output.slice(0, 1600),
  };
}

export async function runArrayTests(folder, base) {
  const check = await runIsolated(folder, base, [
    "node",
    "--test",
    "--test-reporter=tap",
    "test/array-cycles.test.js",
  ]);
  return arrayTestResult(check);
}

// The failure header and the TAP totals can be separated by a long stack.
// Keep the complete, already bounded command output for subsequent audits.
export function arrayTestResult(check) {
  const count = Number(/^# tests (\d+)/m.exec(check.output)?.[1] ?? 0);
  const passed = Number(/^# pass (\d+)/m.exec(check.output)?.[1] ?? 0);
  return {
    code: check.exitCode,
    count,
    passed,
    failed: Number(/^# fail (\d+)/m.exec(check.output)?.[1] ?? 0),
    output: check.output,
  };
}

export function detectedArrayRegression(submitted, control) {
  return (
    submitted.code === 0 &&
    submitted.count > 0 &&
    submitted.passed === submitted.count &&
    control.code !== 0 &&
    control.count === submitted.count &&
    control.failed > 0 &&
    /^not ok [0-9]+/m.test(control.output) &&
    /ERR_ASSERTION|RangeError|call stack/i.test(control.output)
  );
}

async function runIsolated(folder, base, argv) {
  const { verifyAsHost } =
    await import("../../../apps/server/dist/runtime/harness/host-verification.js");
  const operation = randomUUID();
  return verifyAsHost(
    {
      workspace: folder,
      scratch: path.join(base, "external-checks", operation),
      credentialEnv: null,
      current: () => ({ runId: operation, editId: null }),
      onEvent: () => {},
      approve: async (raw) => {
        const { command, cwd } = JSON.parse(raw);
        if (
          cwd !== folder ||
          command[0] !== process.execPath ||
          JSON.stringify(command.slice(1)) !== JSON.stringify(argv.slice(1))
        )
          throw Error("Unexpected validation command");
        return { id: operation };
      },
      record: () => operation,
    },
    { argv, reason: "Independent behavioural checks" },
    operation,
    AbortSignal.timeout(60000),
  );
}

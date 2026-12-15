import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { conflict } from "../../src/api/errors.js";
import { ModelGateway } from "../../src/runtime/models/model-gateway.js";
import { TeamHostHarness, teamHostDirect } from "../../src/runtime/harness/team-host.js";
import { hash } from "../../src/runtime/core/store.js";
import type { ExecutionConfig, HarnessEvent } from "../../src/runtime/core/types.js";

type Request = Parameters<TeamHostHarness["execute"]>[0];
import { toolSpecs } from "../../src/runtime/core/validation.js";
import { discoveryName, nativeToolPlan } from "../../src/runtime/harness/host-tools.js";
import { unsupportedClaims, type HostFacts } from "../../src/runtime/host/host-delivery.js";
import { HostChecks } from "../../src/runtime/harness/host-checks.js";

const endpoint = "TEAMS_WARM_HOST_FIXTURE_KEY";
const headers = { "Content-Type": "text/event-stream" };
const permissions = {
  name: "team_read_file", description: "Read a scoped workspace file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
};
const list = { name: "team_list_files", description: "List a scoped workspace", inputSchema: { type: "object", properties: {} } };

function respond(res: ServerResponse, body: any, value: string | { name: string; id: string; input: object }) {
  res.writeHead(200, headers);
  const base = { id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: body.model };
  const event = (choice: object) => res.write(`data: ${JSON.stringify({ ...base, choices: [choice] })}\n\n`);
  const chunk = typeof value === "string" ? { role: "assistant", content: value } : {
    role: "assistant", tool_calls: [{ index: 0, id: value.id, type: "function", function: { name: value.name, arguments: JSON.stringify(value.input) } }],
  };
  event({ index: 0, delta: chunk, finish_reason: null });
  event({ index: 0, delta: {}, finish_reason: typeof value === "string" ? "stop" : "tool_calls" });
  res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 240, completion_tokens: 20, total_tokens: 260 } })}\n\n`);
  res.end("data: [DONE]\n\n");
}

async function fixture(callback: (body: any, res: ServerResponse) => void, protocol: NonNullable<ExecutionConfig["protocol"]> = "chat-completions") {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-host-test-"));
  const file = path.join(root, "db.sqlite");
  const db = new DatabaseSync(file);
  const gateway = new ModelGateway(root);
  const previous = process.env[endpoint];
  process.env[endpoint] = "fixture-only-auth";
  const failures: unknown[] = [], requests: any[] = [];
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization ?? `Bearer ${req.headers["x-api-key"]}`, "Bearer fixture-only-auth");
      assert.equal(req.url, `/v1/${protocol === "responses" ? "responses" : protocol === "anthropic-messages" ? "messages" : "chat/completions"}`);
      let input = "";
      for await (const part of req) input += String(part);
      const body = JSON.parse(input);
      requests.push(body);
      callback(body, res);
    } catch (error) {
      failures.push(error);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Fixture expectation failed" }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const config: ExecutionConfig = { harness: "codex", model: "fixture-main", baseUrl: `http://127.0.0.1:${address.port}/v1`, provider: "Fixture",
    credentialEnv: endpoint, access: "read-only", effort: null, protocol };
  const host = new TeamHostHarness(gateway, db);
  const events: HarnessEvent[] = [], sessions: string[] = [], turns: string[] = [], stages: string[] = [];
  const request: Request = { config, workspace: root, instructions: "Be a precise engineering collaborator.", input: "Explain the parser.",
    hostSessionBinding: { teamId: "team-1", memberId: "host-1", branchId: "branch-1", conversationId: "conversation-1" }, tools: [permissions, list],
    async onTool(name) { throw Error(`Unexpected tool: ${name}`); }, onEvent: event => events.push(event),
    onSession(session, actual) { sessions.push(session); assert.equal(actual.executor, "teamswarm-host"); stages.push("session"); },
    onTurn(turn) { turns.push(turn); stages.push("turn"); }, onDispatch() { stages.push("dispatch"); },
  };
  return { root, file, db, gateway, config, host, requests, events, sessions, turns, failures, stages, request, async close() {
    await host.close();
    await gateway.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
    if (previous === undefined) delete process.env[endpoint]; else process.env[endpoint] = previous;
    rmSync(root, { recursive: true, force: true });
  } };
}

const lastTool = (body: { messages: any[] }) => body.messages.filter(m => m.role === "tool").at(-1);

const scopedTools = toolSpecs.filter(t => [
  "team_read_file", "team_list_files", "team_context_index", "team_define_requirements", "team_state",
  "team_delegate", "team_plan_workflow", "team_save_handoff_memo", "team_add_member", "team_read_work", "team_review",
].includes(t.name));
const noDelivery = (): HostFacts => ({
  assigned: 0, files: [], accepted: 0, checks: 0, pending: 0, delivered: false,
});

test("the discovery catalogue is restricted to this turn and coordination sees review tools immediately", () => {
  const dialogue = nativeToolPlan(scopedTools, "dialogue");
  const coordination = nativeToolPlan(scopedTools, "coordination");
  assert(!dialogue.initial.some(t => t.name === "team_review"));
  assert(coordination.initial.some(t => t.name === "team_review"));
  assert.equal(dialogue.lookup("team_host_inline_edit"), undefined);
  assert.equal(dialogue.lookup("team_set_member_permissions"), undefined);
  assert.equal(dialogue.lookup("__proto__"), undefined);
  assert(!JSON.stringify(dialogue.initial).includes("team_set_member_permissions"));
  const reachable = [...dialogue.initial.filter(t => t.name !== discoveryName),
    ...dialogue.groups.flatMap(group => dialogue.lookup(group)!.tools)];
  assert.deepEqual(reachable.map(t=>t.name).sort(), [...scopedTools.map(t=>t.name),"host_read_probe"].sort());
  assert.deepEqual(nativeToolPlan([permissions,list]).initial.map(t=>t.name),["team_read_file","team_list_files","host_read_probe"]);
});

test("loading metadata never calls a Team tool and the next turn starts with a fresh visible subset", async () => {
  let step = 0;
  const calls: string[] = [];
  const f = await fixture((body,res) => {
    const names = body.tools.map((t:any)=>t.function.name);
    assert(names.includes(discoveryName));
    assert(!names.includes("team_set_member_permissions"));
    if (step++ === 0) {
      assert(!names.includes("team_add_member"));
      return respond(res,body,{name:discoveryName,id:"members",input:{group:"members"}});
    }
    if(step===2){
      assert(names.includes("team_add_member"));
      assert.deepEqual(JSON.parse(lastTool(body).content).availableNext, ["team_add_member"]);
      return respond(res,body,{name:"team_add_member",id:"add",input:{name:"Editor"}});
    }
    if(step===3)assert.equal(JSON.parse(lastTool(body).content).name,"Editor");
    else assert(!names.includes("team_add_member"));
    respond(res,body,"Ready.");
  });
  try{
    const req={...f.request,tools:scopedTools,onTool:async(name:string)=>{calls.push(name);return {name:"Editor"}}};
    assert.equal((await f.host.execute(req)).status,"completed");
    assert.equal((await f.host.execute({...req,sessionId:f.sessions[0],input:"Next question"})).status,"completed");
    assert.equal(f.sessions[1],f.sessions[0]);
    assert.deepEqual(calls,["team_add_member"]);
    assert.deepEqual(f.events.filter(e=>e.type==="host.tools_exposed").map(e=>e.data.reason),["initial","discovery","initial"]);
    assert.deepEqual(f.failures,[]);
  }finally{await f.close()}
});

test("a hidden mutation never executes on a guessed name, and requirements reveal the full assignment schema",async()=>{
  let step=0;
  const calls:string[]=[];
  const f=await fixture((body,res)=>{
    const names = body.tools.map((t:any)=>t.function.name);
    if(step++===0)return respond(res,body,{name:"team_add_member",id:"guess",input:{}});
    if(step===2){
      assert.match(lastTool(body).content,/not executed/);
      assert(names.includes("team_add_member") && !names.includes("team_delegate"));
      return respond(res,body,{name:"team_define_requirements",id:"establish",input:{}});
    }
    assert(names.includes("team_delegate"));
    assert(names.includes("team_plan_workflow"));
    return respond(res,body,"Requirements received.");
  });
  try{
    const result=await f.host.execute({...f.request,tools:scopedTools,onTool:async(name)=>{
      calls.push(name);return {status:"effective"};
    }});
    assert.deepEqual(f.failures,[]);
    assert.equal(result.status,"completed");
    assert.deepEqual(calls,["team_define_requirements"]);
  }finally{await f.close()}
});

test("outcome writes bind the observed branch revision without rebinding the Host session", async () => {
  const seen: unknown[] = [];
  let messages=0;
  const specification = { valueGoal:"Deliver the report",criteria:[{key:"rows",text:"Totals match."}],invariants:[],nonGoals:[] };
  const f = await fixture((body, res) => {
    const tool = body.tools.find((t:any) => t.function.name === "team_define_requirements");
    const outcome=tool.function.parameters.properties.outcome;
    assert.deepEqual(outcome.required,["specification"]);
    assert.equal(outcome.properties.expectedRequirementId,undefined);
    if(++messages%2===1) {
      const outcome = messages===7 ? {specification,expectedRequirementId:"other"} : {specification};
      return respond(res,body,{name:"team_define_requirements",id:"def"+messages,input:{outcome,affectedWorkIds:[],content:"Deliver the report"}});
    }
    if(messages===8) assert.match(lastTool(body).content,/outcome_changed/);
    respond(res, body, "Ready.");
  });
  try {
    for (const snapshot of [null, "prior-outcome", null,"prior-outcome"]) {
      const turn = await f.host.execute({ ...f.request, tools: scopedTools, sessionId: f.sessions.at(-1),
        hostExpectedOutcome: snapshot,onTool:async (name,args)=>{
          assert.equal(name,"team_define_requirements");
          seen.push((args as any).outcome);return {status:"effective"};
        } });
      assert.equal(turn.status, "completed");
    }
    assert.deepEqual(f.failures, []);
    assert.deepEqual(seen,[null,"prior-outcome",null].map(expectedRequirementId=>({specification,expectedRequirementId})));
    assert.equal(new Set(f.sessions).size, 1);
    const template = scopedTools.find(t => t.name === "team_define_requirements")!.inputSchema as any;
    assert.ok(template.properties.outcome.properties.expectedRequirementId.anyOf);
  } finally { await f.close(); }
});

test("a text tool envelope after a failed read is never displayed, run or stored as the final answer", async () => {
  const calls: string[] = [];
  const envelope = JSON.stringify({name:"team_read_file", arguments:{path:"never-run.txt"}});
  let step = 0;
  const f = await fixture((body, res) => {
    if (++step === 1) return respond(res, body, {name:"team_read_file", id:"read", input:{path:"missing.txt"}});
    if (step === 2) return respond(res, body, envelope);
    if (step === 3) {
      assert.doesNotMatch(JSON.stringify(body), /never-run/);
      assert.match(body.messages.at(-1).content, /structured tool call/i);
      return respond(res, body, {name:"team_list_files", id:"list", input:{}});
    }
    return respond(res, body, "Only index.ts exists.");
  });
  try {
    const result = await f.host.execute({...f.request, hostDeliveryFacts:noDelivery, onTool:async (name) => {
      calls.push(name);
      if (name==="team_read_file") throw conflict("missing", "Choose an existing file.");
      return ["index.ts"];
    }});
    assert.deepEqual(f.failures, []);
    assert.deepEqual(result, {status:"completed", text:"Only index.ts exists."});
    assert.deepEqual(calls, ["team_read_file","team_list_files"]);
    assert.doesNotMatch(JSON.stringify(f.events), /never-run/);
    assert.doesNotMatch(String(f.db.prepare("SELECT turns FROM team_host_sessions").get()?.turns), /never-run|structured tool call/i);
  } finally { await f.close(); }
});

test("a repeat of the same rejected write is stopped at the tool boundary, and a revised request can proceed", async () => {
  let step = 0;
  const executed: string[] = [];
  const f = await fixture((body,res) => {
    ++step;
    if (step === 3) {
      const receipt = JSON.parse(lastTool(body).content);
      assert.equal(receipt.code, "workflow_dependency_missing");
      assert.equal(receipt.repeated, true);
    }
    if (step <= 3) return respond(res,body,{name:"team_plan_workflow",id:"plan"+step,input:
      step===1 ? {key:"item",dependsOn:["missing"]} : {dependsOn:step===2 ? ["missing"] : [],key:"item"}});
    return respond(res, body, "The plan is ready.");
  });
  try {
    const result = await f.host.execute({...f.request, tools:scopedTools.filter(t => t.name==="team_plan_workflow"),
      onTool:async (_,args) => {
        const key=(args.dependsOn as string[])[0];
        executed.push(key??"none");
        if(key) throw conflict("workflow_dependency_missing","Choose another node key.");
        return {revision:1};
      }});
    assert.deepEqual(f.failures, []);
    assert.equal(result.status,"completed");
    assert.deepEqual(executed,["missing","none"]);
    assert.equal(f.events.filter(e=>e.type==="host.tool_no_progress").length,1);
  } finally { await f.close(); }
});

test("a memo-only reply that claims a patch is corrected without leaking the draft or replaying an action",async()=>{
  const unsupported="I modified the project. SECRET_DRAFT_MARKER";
  const corrected="I recorded the next step. No project changes have been made.";
  const invoked:string[]=[];
  let step=0;
  const f=await fixture((body,res)=>{
    switch(++step){
      case 1:return respond(res,body,{name:discoveryName,id:"load",input:{group:"memory"}});
      case 2:return respond(res,body,{name:"team_save_handoff_memo",id:"memo",input:{}});
      case 3:return respond(res,body,unsupported);
      case 4:
        assert.equal(body.tools?.length??0,0);
        assert(!JSON.stringify(body).includes("MEMO_CONTENT"));
        return respond(res,body,JSON.stringify({effects:["changed"],files:["src/index.ts"]}));
      case 5:
        assert.equal(body.tools?.length??0,0);
        assert(!JSON.stringify(body).includes("SECRET_DRAFT_MARKER"));
        assert.match(JSON.stringify(body),/file_version/);
        return respond(res,body,corrected);
      default:
        assert.equal(body.tools?.length??0,0);
        return respond(res,body,JSON.stringify({effects:[],files:[]}));
    }
  });
  try{
    const result=await f.host.execute({...f.request,tools:scopedTools,hostDeliveryFacts:noDelivery,onTool:async name=>{
      invoked.push(name);return {value:"MEMO_CONTENT"};
    }});
    assert.deepEqual(f.failures,[]);
    assert.deepEqual(result,{status:"completed",text:corrected});
    assert.equal(step,6);
    assert.deepEqual(invoked,["team_save_handoff_memo"]);
    assert.equal(f.events.filter(e=>e.type==="host.claim_checked").length,2);
    assert.doesNotMatch(JSON.stringify(f.events),/SECRET_DRAFT_MARKER/);
    assert.doesNotMatch(String(f.db.prepare("SELECT turns FROM team_host_sessions").get()?.turns),/SECRET_DRAFT_MARKER|Correct your final answer/);
    assert.deepEqual(await f.host.reconcile(f.sessions[0],f.turns[0]),result);
    assert.deepEqual(f.gateway.state(),{routes:0,requests:0});
  }finally{await f.close()}
});

test("a concrete counterexample sends the solo Host back to the same work before it publishes an answer",async()=>{
  const request="Support empty inputs", file="src/reader.ts";
  const facts=()=>({...noDelivery(),files:[file],checks:1,delivered:true});
  const issue={path:file,requirement:"empty inputs",input:"[]",mismatch:"returns null instead of []"};
  let step=0,reads=0;
  const f=await fixture((body,res)=>{
    switch(++step){
      case 1:return respond(res,body,"I changed the reader. UNCHECKED_CONCLUSION");
      case 2:{
        assert.equal(body.tools?.length??0,0);
        const inspected=JSON.parse(body.messages.at(-1).content);
        assert.equal(inspected.changes.request,request);
        assert.equal(inspected.changes.files[0].path,file);
        return respond(res,body,JSON.stringify({effects:["changed"],files:[file],counterexample:issue}));
      }
      case 3:
        assert.deepEqual(JSON.parse(body.messages.at(-1).content).possibleCounterexample,issue);
        assert(!JSON.stringify(body).includes("UNCHECKED_CONCLUSION"));
        return respond(res,body,{name:"team_read_file",input:{path:file},id:"recheck"});
      case 4:return respond(res,body,"The reader was changed. The empty input case is unresolved.");
      default:
        assert.equal(JSON.parse(body.messages.at(-1).content).changes,undefined);
        return respond(res,body,JSON.stringify({effects:["changed"],files:[file]}));
    }
  });
  try {
    const answer=await f.host.execute({...f.request,hostOnly:true,hostDeliveryFacts:facts,
      hostChangeReview:()=>({request,files:[{path:file,excerpt:"return null"}]}),
      onTool:async(name)=>{assert.equal(name,"team_read_file");reads++;return {text:"return null"};}});
    assert.deepEqual(f.failures,[]);
    assert.equal(answer.status,"completed");
    assert.match(answer.text,/unresolved/);
    assert.equal(reads,1);
    assert.equal(f.events.filter(e=>e.type==="host.behavior_recheck").length,1);
    assert(!String(f.db.prepare("SELECT turns FROM team_host_sessions").get()?.turns).includes("UNCHECKED_CONCLUSION"));
  }finally{await f.close()}
});

test("ordinary answers stay one request, while an unchecked assertion cannot survive a second rejection",async()=>{
  let step=0;
  const f=await fixture((body,res)=>{
    if(++step===1)return respond(res,body,"The parser accepts UTF-8.");
    if(step===2||step===4)return respond(res,body,"已修改文件并通过测试。");
    return respond(res,body,JSON.stringify({effects:["changed","tested"],files:[]}));
  });
  try{
    const req={...f.request,hostDeliveryFacts:noDelivery};
    assert.equal((await f.host.execute(req)).status,"completed");
    assert.equal(f.requests.length,1);
    const rejected=await f.host.execute(req);
    assert.equal(rejected.status,"failed");
    assert.equal(rejected.text,"");
    assert.match(rejected.error!,/conflicts with the recorded results/);
    assert.equal(step,5);
    assert.deepEqual(f.failures,[]);
    assert(!JSON.stringify(f.events).includes("已修改文件"));
  }finally{await f.close()}
});

test("an independent review instruction vetoes self-check before a Work exists without authorizing any other action",async()=>{
  const request = "请另一个成员独立评审后交付。";
  const called:string[]=[];
  let step=0;
  const f=await fixture((body,res)=>{
    switch(++step){
      case 1:return respond(res,body,{name:"team_define_requirements",id:"def",input:{}});
      case 2:return respond(res,body,{name:"team_delegate",id:"wrong",input:{verification:"self-check"}});
      case 3:
        assert.equal(body.tools?.length??0,0);
        assert.equal(JSON.parse(body.messages.at(-1).content).review.request,request);
        return respond(res,body,JSON.stringify({source:"request",quote:"另一个成员独立评审"}));
      case 4:
        assert.match(lastTool(body).content,/requires a separate reviewer/);
        return respond(res,body,{name:"team_delegate",id:"repeat",input:{verification:"self-check"}});
      case 5:
        assert.match(lastTool(body).content,/requires a separate reviewer/);
        return respond(res,body,{name:"team_delegate",id:"proper",input:{verification:"independent"}});
      case 6:return respond(res,body,"Production queued with independent review.");
      default:return respond(res,body,JSON.stringify({effects:["assigned"],files:[]}));
    }
  });
  try{
    const reply=await f.host.execute({...f.request,tools:scopedTools,hostReviewSources:()=>({request,preferences:""}),
      hostDeliveryFacts:()=>({...noDelivery(),assigned:1,pending:1}),onTool:async (name,value)=>{
        if(name==="team_delegate")assert.equal((value as any).verification,"independent");
        called.push(name);return {status:name==="team_define_requirements"?"effective":"queued"};
      }});
    assert.deepEqual(f.failures,[]);
    assert.equal(reply.status,"completed");
    assert.deepEqual(called,["team_define_requirements","team_delegate"]);
    assert.equal(f.events.filter(e=>e.type==="host.review_constraint").length,1);
    assert.equal(step,7);
  }finally{await f.close()}
});

test("an explicit reviewer command cannot become judgment-only file acceptance",async()=>{
  const request="请另一名成员独立验收所有修改，必须实际运行测试。";
  let step=0;
  const assigned:unknown[]=[];
  const proposal=(proof:string)=>({verification:"independent",writePaths:["app.js"],
    acceptanceCriteria:[{key:"tests",evidenceType:proof}]});
  const f=await fixture((body,res)=>{
    switch(++step){
      case 1:return respond(res,body,{name:"team_define_requirements",id:"define",input:{}});
      case 2:return respond(res,body,{name:"team_delegate",id:"weaker",input:proposal("review_judgment")});
      case 3:
        assert.equal(body.tools?.length??0,0);
        return respond(res,body,JSON.stringify({source:"request",quote:"另一名成员独立验收",commandQuote:"必须实际运行测试"}));
      case 4:
        assert.match(lastTool(body).content,/native_check/);
        return respond(res,body,{name:"team_delegate",id:"bound",input:proposal("native_check")});
      default:return respond(res,body,"Waiting for review.");
    }
  });
  try{
    const result=await f.host.execute({...f.request,tools:scopedTools,hostReviewSources:()=>({request,preferences:""}),
      onTool:async(name,args)=>{if(name==="team_delegate")assigned.push(args);return {status:"ok"};}});
    assert.deepEqual(f.failures,[]);
    assert.equal(result.status,"completed");
    assert.deepEqual(assigned,[proposal("native_check")]);
    const facts=f.events.filter(e=>e.type==="host.review_constraint");
    assert.equal(facts.length,1);
    assert.equal(facts[0].data.commandRequired,true);
    assert.ok(!JSON.stringify(facts).includes("必须实际运行测试"));
  }finally{await f.close()}
});

test("a single verified delivery cannot silently turn into retained integration inputs or vice versa",async()=>{
  const request="另一位成员独立验收，实际运行测试。通过后将同一版本发布到项目。";
  const hold="只准备候选，不要发布。";
  const events: HarnessEvent[]=[];
  const decision={source:"request",quote:"另一位成员独立验收",commandQuote:"实际运行测试",
    publication:{source:"request",mode:"publish",quote:"通过后将同一版本发布到项目"}};
  let calls=0;
  const guard=(content:string, answer:unknown)=>new HostChecks({
    onEvent:event=>events.push(event),
    hostReviewSources:()=>({request:content,preferences:""})
  },"turn",async()=>{calls++;return JSON.stringify(answer)},()=>{});
  const direct=guard(request,decision);
  const bound={verification:"independent",writePaths:["config.js"],workspaceMode:"isolated",
    acceptanceCriteria:[{key:"tests",evidenceType:"native_check"}]};
  const retained={...bound,publicationMode:"integration"};
  await assert.rejects(direct.assertReviewPolicy("team_delegate",retained),/automatic/);
  await direct.assertReviewPolicy("team_delegate",bound);
  await direct.assertReviewPolicy("team_delegate",{...bound,publicationMode:"automatic"});
  assert.equal(calls,1);
  const privateOnly=guard(hold,{source:"none",quote:"",publication:{source:"request",mode:"hold",quote:"不要发布"}});
  await assert.rejects(privateOnly.assertReviewPolicy("team_delegate",bound),/unpublished/);
  await assert.rejects(privateOnly.assertReviewPolicy("team_host_inline_edit",{}),/unpublished/);
  await privateOnly.assertReviewPolicy("team_delegate",retained);
  await assert.rejects(guard(request,{...decision,publication:{source:"request",mode:"hold",quote:"DO NOT PUBLISH"}})
    .assertReviewPolicy("team_delegate",bound),/could not be checked/);
  assert.equal(events.filter(e=>e.type==="host.review_constraint").length,2);
  assert.ok(!JSON.stringify(events).includes("发布到项目"));
});

test("a fabricated user quote cannot establish a review requirement or authorize a file operation",async()=>{
  let step=0, writes=0;
  const f=await fixture((body,res)=>{
    if(++step===1)return respond(res,body,{name:"team_host_inline_edit",id:"edit",input:{}});
    return respond(res,body,JSON.stringify({source:"request",quote:"Independent review required"}));
  });
  try{
    const result=await f.host.execute({...f.request,tools:[...scopedTools,toolSpecs.find(t=>t.name==="team_host_inline_edit")!],
      hostReviewSources:()=>({request:"Explain the project policy.",preferences:""}),onTool:async()=>{writes++;}});
    assert.equal(result.status,"failed");
    assert.equal(writes,0);
    assert.equal(step,2);
    assert.deepEqual(f.gateway.state(),{routes:0,requests:0});
  }finally{await f.close()}
});

test("interrupt while checking an answer aborts the isolated call and never persists the draft",async()=>{
  let signal!:()=>void;
  const started=new Promise<void>(r=>signal=r);
  const f=await fixture((body,res)=>{
    if(body.tools?.length) return respond(res,body,"I changed the files. WITHHELD_UNTIL_VERIFIED");
    signal();
  });
  try{
    const running=f.host.execute({...f.request,hostDeliveryFacts:noDelivery});
    await started;
    await f.host.interrupt(f.sessions[0],f.turns[0]);
    const ended=await running;
    assert.equal(ended.status,"interrupted");
    assert.equal(ended.text,"");
    assert.doesNotMatch(JSON.stringify(f.events),/WITHHELD_UNTIL_VERIFIED/);
    assert.deepEqual(await f.host.reconcile(f.sessions[0],f.turns[0]),ended);
    assert.deepEqual(f.gateway.state(),{routes:0,requests:0});
  }finally{await f.close()}
});

test("publication, command evidence and independent acceptance are separate claims",()=>{
  const published={...noDelivery(),assigned:1,files:["src/config.ts"],delivered:true};
  assert.deepEqual(unsupportedClaims({effects:["assigned","changed","delivered"],files:["./src/config.ts"]},published),[]);
  assert.deepEqual(unsupportedClaims({effects:["tested","accepted"],files:["src/other.ts"]},published),["file_version","tested","accepted"]);
  assert.deepEqual(unsupportedClaims({effects:["delivered"],files:[]},{...noDelivery(),pending:1,assigned:1}),["delivered"]);
});

test("Native Host resumes its SQLite transcript, folds a verified prior read once, and rejects cross-branch replay", async () => {
  const raw = { path: "parser.ts", text: "const BIG_PARSED_FIXTURE = 42;\n".repeat(150) };
  const f = await fixture((body, res) => {
    if (!lastTool(body) && JSON.stringify(body.messages).includes("Explain the parser"))
      return respond(res, body, { name: "team_read_file", id: "call_initial_read", input: { path: "parser.ts" } });
    if (JSON.stringify(body.messages).includes("Continue the reasoning")) {
      assert.equal(lastTool(body).content, "Read: tool-result:receipt-1");
      assert(body.messages.some((m: any) => m.content === "It parses one record."));
      return respond(res, body, "It also rejects malformed records.");
    }
    if (JSON.stringify(body.messages).includes("New branch question")) {
      assert(!JSON.stringify(body.messages).includes("It parses one record"));
      return respond(res, body, "This branch is independent.");
    }
    assert.equal(lastTool(body).content, JSON.stringify(raw));
    respond(res, body, "It parses one record.");
  });
  let operation: string | undefined;
  try {
    const first = await f.host.execute({ ...f.request, async onTool(name, args, key) {
      assert.equal(name, "team_read_file");
      assert.deepEqual(args, { path: "parser.ts" });
      assert.deepEqual(f.stages, ["session", "turn", "dispatch"]);
      operation = key;
      return raw;
    } });
    assert.deepEqual(first, { status: "completed", text: "It parses one record." });
    assert.equal(f.requests.length, 2);
    assert.equal(f.events.some(e => e.type === "resource.acquired"), false);
    assert(f.events.some(e => e.type === "transcript.delta"));
    assert(f.events.some(e => e.type === "model.request" && e.data.status === "accepted"));
    assert(f.events.some(e => e.type === "transcript.item" && e.data.id === `${f.turns[0]}:tool:${operation}` && e.data.output === JSON.stringify(raw)));
    const oldSession = f.sessions[0], oldTurn = f.turns[0];
    const nextHost = new TeamHostHarness(f.gateway, f.db);
    try {
      const read = { id: "receipt-1", turnId: oldTurn, toolId: operation!, sha256: hash(JSON.stringify(raw)) };
      const next = await nextHost.execute({ ...f.request, sessionId: oldSession, input: "Continue the reasoning", priorToolReads: () => [read] });
      assert.equal(next.status, "completed");
      assert.equal(f.sessions[1], oldSession);
      const saved = f.db.prepare("SELECT turns FROM team_host_sessions WHERE id=?").get(oldSession);
      assert.match(String(saved?.turns), /Read: tool-result:receipt-1/);
      assert.doesNotMatch(String(saved?.turns), /BIG_PARSED_FIXTURE/);
      assert.deepEqual(await nextHost.reconcile(oldSession, oldTurn), first);
      const moved = await nextHost.execute({ ...f.request, sessionId: oldSession, onContextRebuild: () => "New branch question",
        hostSessionBinding: { ...f.request.hostSessionBinding!, branchId: "branch-2" } });
      assert.equal(moved.status, "completed");
      assert.notEqual(f.sessions.at(-1), oldSession);
      assert.deepEqual(f.failures, []);
    } finally { await nextHost.close(); }
  } finally { await f.close(); }
});

test("the probe uses a separate model and exposes only an actual scoped citation to the Host", async () => {
  const source = "export const probePrivateBody = 42;\n";
  const f = await fixture((body, res) => {
    if (body.model === "fixture-probe") {
      assert.deepEqual(body.tools.map((tool: any) => tool.function.name), ["probe_list", "probe_read"]);
      assert(!body.messages.some((message: any) => message.content === "Explain the parser."));
      if (!lastTool(body)) return respond(res, body, { name: "probe_read", id: "child_probe_read", input: { path: "parser.ts" } });
      assert.match(lastTool(body).content, /probePrivateBody/);
      return respond(res, body, "The parser is exported from the module.");
    }
    if (!lastTool(body)) return respond(res, body, { name: "host_read_probe", id: "native_probe", input: { question: "Locate the parser export" } });
    assert(!JSON.stringify(body.messages).includes("probePrivateBody"));
    assert.deepEqual(JSON.parse(lastTool(body).content), {
      finding: "The parser is exported from the module.", citations: [{ path: "parser.ts", sha256: hash(source), startLine: 1, endLine: 1 }],
    });
    respond(res, body, "The parser is exported on line 1.");
  });
  try {
    writeFileSync(path.join(f.root, "parser.ts"), source);
    const calls: string[] = [];
    const result = await f.host.execute({ ...f.request, hostProbeConfig: { ...f.config, model: "fixture-probe" },
      async onTool(name, args) {
        calls.push(name);
        assert.equal(name, "team_read_file");
        assert.deepEqual(args, { path: "parser.ts", offset: 0, limit: 3200 });
        return { exists: true, path: "parser.ts", offset: 0, sha256: hash(source), text: source, truncated: false };
      },
    });
    assert.equal(result.status, "completed");
    assert.deepEqual(calls, ["team_read_file"]);
    assert.equal(f.requests.length, 4);
    assert.deepEqual(f.failures, []);
    assert(!JSON.stringify(f.events).includes("probePrivateBody"));
    assert.deepEqual(f.gateway.state(), { routes: 0, requests: 0 });
  } finally { await f.close(); }
});

test("interrupting the bound turn aborts its in-flight stream, releases the lease, and is reconcilable", async () => {
  let arrived!: () => void;
  const started = new Promise<void>(resolve => { arrived = resolve; });
  const f = await fixture((_body, res) => {
    res.writeHead(200, headers);
    res.write(": idle until cancellation\n\n");
    arrived();
  });
  try {
    const running = f.host.execute(f.request);
    await started;
    const session = f.sessions[0], turn = f.turns[0];
    await f.host.interrupt(session, "other-turn");
    assert.equal(f.gateway.state().requests, 1);
    await f.host.interrupt(session, turn);
    const result = await running;
    assert.equal(result.status, "interrupted");
    assert.deepEqual(await f.host.reconcile(session, turn), result);
    assert.deepEqual(f.gateway.state(), { routes: 0, requests: 0 });
  } finally { await f.close(); }
});

test("Native Host streams Responses and Messages through their declared wire without a CLI", async () => {
  for (const protocol of ["responses", "anthropic-messages"] as const) {
    const answer = `Result on ${protocol}.`;
    const f = await fixture((body, res) => {
      assert.equal(body.stream, true);
      const emit = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      res.writeHead(200, headers);
      if (protocol === "responses") {
        const response = { id: "resp_fixture", object: "response", created_at: 1, model: body.model, status: "in_progress", output: [], error: null, incomplete_details: null };
        const item = { id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: answer, annotations: [] }] };
        emit("response.created", { response });
        emit("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
        emit("response.content_part.added", { output_index: 0, content_index: 0, item_id: item.id, part: { type: "output_text", text: "", annotations: [] } });
        emit("response.output_text.delta", { output_index: 0, content_index: 0, item_id: item.id, delta: answer });
        emit("response.output_item.done", { output_index: 0, item });
        emit("response.completed", { response: { ...response, status: "completed", output: [item], usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } } });
      } else {
        emit("message_start", { message: { id: "msg_fixture", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
        emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer } });
        emit("content_block_stop", { index: 0 });
        emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
        emit("message_stop", {});
      }
      res.end();
    }, protocol);
    try {
      const result = await f.host.execute(f.request);
      assert.deepEqual(f.failures, []);
      assert.deepEqual(result, { text: answer, status: "completed" });
      assert.equal(f.requests.length, 1);
      assert(f.events.some(e => e.type === "model.request" && e.data.protocol === protocol && e.data.status === "accepted"));
    } finally { await f.close(); }
  }
});

test("Native Host accepts only configured API or distinct ChatGPT direct account connections", () => {
  const base: ExecutionConfig = { harness: "claude-code", model: "fixture", access: "read-only", provider: null, baseUrl: null, credentialEnv: null, effort: null };
  assert.equal(teamHostDirect(base), false);
  assert.equal(teamHostDirect({ ...base, chatgptAccountId: "account", protocol: "responses" }), true);
  assert.equal(teamHostDirect({ ...base, chatgptAccountId: "account", protocol: "responses", credentialEnv: "OTHER" }), false);
  assert.equal(teamHostDirect({ ...base, baseUrl: "https://user:key@example.test", credentialEnv: "OTHER" }), false);
});

test("a no-change answer is checked against current file text and actual diagnostic output before delivery",async()=>{
  const path="docs/format.md",statement="Values always contain a timezone offset.",actual="2024-02-28T05:00:00";
  const request="Check that the documentation agrees with the observed formatting.";
  for(const verdict of ["contradicts","unverified","supports","invented"]){
    const invalid=verdict==="supports"||verdict==="invented";
    const issue={path,statement,actual,verdict:verdict==="invented"?"contradicts":verdict,finding:"The displayed value omits the required offset."};
    let step=0,inspections=0;
    const f=await fixture((body,res)=>{
      switch(++step){
        case 1:return respond(res,body,{name:"team_read_file",input:{path},id:"a"});
        case 2:return respond(res,body,{name:"team_host_check",input:{argv:["node","show.js"],reason:"Inspect format",purpose:"diagnostic"},id:"b"});
        case 3:return respond(res,body,"No mismatch. CANDIDATE_FORMAT");
        case 4:{
          inspections++;
          const payload=JSON.parse(body.messages.at(-1).content);
          assert.equal(body.tools?.length??0,0);
          assert.equal(payload.comparison?.request,request);
          assert.deepEqual(payload.comparison.files,[{path,excerpt:statement}]);
          assert.deepEqual(payload.comparison.outputs,[actual]);
          return respond(res,body,JSON.stringify({effects:[],files:[],evidence:[verdict==="invented"?{...issue,actual:"never printed"}:issue]}));
        }
        case 5:
          assert(!invalid);
          assert.deepEqual(JSON.parse(body.messages.at(-1).content).possibleConflict,issue);
          assert(!JSON.stringify(body).includes("CANDIDATE_FORMAT"));
          return respond(res,body,"The output has no timezone offset. There is a mismatch.");
        default:{
          inspections++;
          const data=JSON.parse(body.messages.at(-1).content);
          assert.equal(data.comparison,undefined);
          return respond(res,body,JSON.stringify({effects:[],files:[]}));
        }
      }
    });
    try{
      const out=await f.host.execute({...f.request,hostOnly:true,input:request,
        hostReviewSources:()=>({request,preferences:""}),
        hostDeliveryFacts:()=>({assigned:0,pending:0,files:[],accepted:0,checks:0,delivered:false}),
        tools:[permissions,{name:"team_host_check",description:"Inspect project output",inputSchema:{type:"object"}}],
        onTool:async(name)=>name==="team_read_file"?{path,exists:true,text:statement,sha256:"a".repeat(64)}:
          {exitCode:0,output:actual,evidenceEventId:"observed"}});
      assert.deepEqual(f.failures,[]);
      assert.equal(out.status,"completed");
      assert.equal(inspections,invalid?1:2);
      assert.equal(f.events.filter(e=>e.type==="host.behavior_recheck").length,invalid?0:1);
      if(!invalid){
        assert.match(out.text,/no timezone offset/);
        assert(!String(f.db.prepare("SELECT turns FROM team_host_sessions").get()?.turns).includes("CANDIDATE_FORMAT"));
      }
    }finally{await f.close()}
  }
});

test("report-only recovery carries verified file excerpts and exact output and corrects a false result without replay", async()=>{
  const path="docs/dates.txt",excerpt="Dates are serialized in UTC.",output="value=2022-03-02Z";
  const publication={request:"Check how the date is exported.",files:[{path,excerpt}],checks:[{command:"node format.js",exitCode:0,output}]};
  let step=0;
  const f=await fixture((body,res)=>{
    assert.equal(body.tools?.length??0,0);
    const payload=JSON.parse(body.messages.at(-1).content);
    assert.deepEqual(payload.publication,publication);
    switch(++step){
      case 1:
        return respond(res,body,"Updated dates. The output was 2000-01-01Z.");
      case 2:
        return respond(res,body,JSON.stringify({effects:["changed"],files:["dates"],resultConflict:{claim:"2000-01-01Z",record:"2022-03-02Z"}}));
      case 3:
        assert.deepEqual(payload.unsupported,["file_version","result_evidence"]);
        assert(!JSON.stringify(body).includes("2000-01-01Z"));
        return respond(res,body,"Updated docs/dates.txt. Observed 2022-03-02Z.");
      case 4:
        return respond(res,body,JSON.stringify({effects:["changed","tested"],files:[path]}));
      default:throw Error("A report must not re-enter generation.");
    }
  });
  try{
    const r=await f.host.execute({...f.request,tools:[],hostOnly:true,reportPublished:true,hostChangeReview:()=>publication,
      hostDeliveryFacts:()=>({...noDelivery(),checks:1,files:[path],delivered:true})});
    assert.deepEqual(f.failures,[]);assert.equal(r.status,"completed");assert.equal(step,4);
    assert.match(r.text,/2022-03-02Z/);
    assert.equal(f.events.filter(e=>e.type==="host.publication_resumed").length,1);
    assert(!String(f.db.prepare("SELECT turns FROM team_host_sessions").get()?.turns).includes("2000-01-01Z"));
  }finally{await f.close()}
});

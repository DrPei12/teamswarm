import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createApp } from "../../src/app.js";
import { memberConversation } from "../../src/product/member-conversation.js";
import { ProductStore } from "../../src/product/product.js";
import { hostExecution, projectHostExecutions } from "../../src/product/host-execution.js";
import type { Message } from "@team/contracts/product";
import { codexDisplayItem } from "../../src/runtime/harness/codex-items.js";
import { ChatGPTAccounts } from "../../src/runtime/models/model-auth.js";
import type { Attempt, ExecutionConfig, Harness, Run, Work } from "../../src/runtime/core/types.js";

const config: ExecutionConfig = { harness: "codex", model: "fixture", access: "read-only", baseUrl: null, provider: null, credentialEnv: null, effort: null };
const harness = (execute?: Harness["execute"]): Harness => ({
  id: "codex", capabilities: { dispatchTracking: true }, inspect: async () => ({ available: true }),
  execute: execute ?? (async () => ({ status: "completed", text: "fixture reply" })),
  reconcile: async () => ({ status: "unknown", text: "" }), interrupt: async () => {}, close: async () => {},
});
function scratch() {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-remediation-"));
  const dataDir = path.join(root,"data"), workspace = path.join(root,"workspace");
  mkdirSync(workspace);
  return { root, dataDir, workspace };
}
async function until(assertion: () => void) {
  const deadline = Date.now() + 10000;
  for (;;) {
    try { assertion(); return; } catch (error) { if (Date.now() >= deadline) throw error; }
    await delay(25);
  }
}

test("an inherited read-only Host background turn releases its authority without blocking new dialogue", async () => {
  const { root, dataDir, workspace } = scratch();
  let service = createApp({ dataDir, harnesses: [harness()] });
  try {
    const team = service.store.createTeam("Recovery fixture", "");
    const chat = service.runtime.history.mainConversation(team.id);
    let { store } = service.runtime;
    store.configure(team.id, { workspace, config, timeoutSeconds: 15 }, 0);
    const make = (body: string) => {
      const msg = service.store.recordMessage(team.id, chat, body, randomUUID())!.message;
      return store.enqueueHost(team.id, chat, msg.id, false, false);
    };
    const background = make("Previous dialogue");
    background.kind = "host-followup";
    store.save("works", background);
    const attempt = store.start(background, config);
    const run = store.get<Run>("runs", team.id, background.runId);
    service.runtime.history.bind(attempt, run);
    attempt.dispatch = { state: "dispatched" };
    attempt.sessionId = randomUUID();
    attempt.turnId = randomUUID();
    attempt.actual = { processScope: "shared" };
    store.save("attempts", attempt);
    const queued = make("New dialogue");
    await service.close();
    service = createApp({ dataDir, harnesses: [harness()] });
    store = service.runtime.store;
    await until(() => assert.equal(store.get<Work>("works", team.id, queued.id).status, "submitted"));
    assert.equal(store.get<Work>("works", team.id, background.id).status, "interrupted");
    const old = store.get<Attempt>("attempts", team.id, attempt.id);
    assert.equal(old.outcome?.source, "authority_revoked");
    assert.equal(old.actual?.nativeTerminationObserved, false);
    assert.throws(() => store.assertActive(team.id, background.id, attempt.id));
    assert.equal(store.db.prepare("SELECT count(*) n FROM activities WHERE team_id=? AND detail LIKE ?").get(team.id,"%Team Agent 尚未连接%")?.n, 0);
  } finally { await service.close(); rmSync(root,{recursive:true,force:true,maxRetries:3}); }
});

test("global removal prunes both forms of profiles/overrides and suppresses native rediscovery", async () => {
  const { root, dataDir } = scratch();
  let service = createApp({ dataDir, harnesses: [harness()] });
  try {
    const team = service.store.createTeam("Deletion fixture", "");
    const caps = service.runtime.catalog.capabilities;
    const original = caps.readGlobal();
    const c = { id:"connection-one",name:"Codex",kind:"subscription" as const,enabled:true,subscriptionHarness:"codex",endpoints:{},credentialEnv:null,models:["fixture"] };
    const summary = { roleHint: "keep only while the provider is available" };
    const prefs = { ...original.preferences, workerPolicy: "request" as const };
    const first = caps.saveGlobal({expectedVersion:original.version,enabledHarnesses:["codex"],connections:[c],preferences:prefs,modelProfiles:{"connection-one::fixture":summary}});
    service.runtime.store.db.prepare("INSERT INTO runtime_capability_overrides VALUES (?,?)").run(team.id,JSON.stringify({version:1,inheritsDefaults:false,enabledHarnesses:["codex"],preferences:prefs,enabled:{[c.id]:true},aliases:{[c.id]:"alias-one"},modelProfiles:{"connection-one::fixture":summary,"alias-one::fixture":summary}}));
    assert.throws(() => caps.saveGlobal({expectedVersion:first.version,enabledHarnesses:["codex"],connections:[c,{...c,id:"connection-two"}],preferences:prefs}), {code:"duplicate_connection"});
    const deleted = caps.saveGlobal({expectedVersion:first.version,enabledHarnesses:["codex"],connections:[],preferences:prefs});
    assert.equal(deleted.modelProfiles, undefined);
    await service.close();
    service = createApp({ dataDir, harnesses: [harness()] });
    const view = service.runtime.catalog.capabilities.read(team.id);
    assert.deepEqual(view.connections, []);
    assert.deepEqual(view.suppressedConnectionSources,["native:codex"]);
    const saved = JSON.parse(String(service.runtime.store.db.prepare("SELECT data FROM runtime_capability_overrides WHERE team_id=?").get(team.id)!.data));
    for (const field of ["aliases","enabled","modelProfiles"]) assert.deepEqual(saved[field],{});
  } finally { await service.close(); rmSync(root,{recursive:true,force:true,maxRetries:3}); }
});

test("invalid_grant expires an OAuth account durably without discarding the encrypted token", async () => {
  const { root } = scratch();
  const account = randomUUID();
  const raw = JSON.stringify({ access:"fixture",refresh:"fixture",identity:"fixture",expires:0,scopes:[] });
  const file = path.join(root,"chatgpt-accounts.json");
  writeFileSync(file,JSON.stringify({ hostId:"fixture",accounts:[{id:account,email:"fixture@example.invalid",clientId:"fixture",subject:"fixture",tokens:raw}]}));
  let fetches = 0;
  const services = { fetch: (async () => { fetches++; return Response.json({error:"invalid_grant"},{status:400}); }) as typeof fetch,
    protect: async (text:string) => text, verify: async () => ({}) };
  const accounts = new ChatGPTAccounts(root,services);
  const reopened = new ChatGPTAccounts(root,services);
  try {
    await assert.rejects(accounts.accessToken(account), /authorization expired/);
    assert.equal(reopened.list()[0].authStatus,"expired");
    assert.equal(reopened.list()[0].connected,false);
    await assert.rejects(reopened.accessToken(account), /authorization expired/);
    assert.equal(fetches,1);
    assert.equal(JSON.parse(readFileSync(file,"utf8")).accounts[0].tokens,raw);
  } finally { await accounts.close(); await reopened.close(); rmSync(root,{recursive:true,force:true,maxRetries:3}); }
});

test("expired OAuth is blocked while a provider cooldown moves the candidate below usable sources", async () => {
  const { root, dataDir, workspace } = scratch();
  const account = randomUUID();
  const credential = "TEAMSWARM_REMEDIATION_HEALTH_KEY";
  const previous = process.env[credential];
  process.env[credential] = "fixture-key";
  const service = createApp({ dataDir, harnesses: [harness()] });
  try {
    const team = service.store.createTeam("Provider health", "");
    const chat = service.runtime.history.mainConversation(team.id);
    const { store, catalog } = service.runtime;
    writeFileSync(path.join(dataDir,"chatgpt-accounts.json"),JSON.stringify({hostId:"fixture",accounts:[{id:account,tokens:"fixture",authorizationExpiredAt:new Date().toISOString()}]}));
    store.configure(team.id,{workspace,config,timeoutSeconds:15},0);
    const initial = catalog.capabilities.readGlobal();
    const api = (id:string, port:number) => ({id,name:id,kind:"api" as const,enabled:true,subscriptionHarness:null,endpoints:{responses:`http://127.0.0.1:${port}/v1`},credentialEnv:credential,models:["fixture"]});
    const a = api("Cooling", 27801), b = api("Usable", 27802);
    catalog.capabilities.saveGlobal({expectedVersion:initial.version,enabledHarnesses:["codex"],preferences:initial.preferences,connections:[a,b,{
      id:"oauth",name:"OAuth",kind:"subscription",enabled:true,subscriptionHarness:null,chatgptAccountId:account,endpoints:{},credentialEnv:null,models:["gpt-fixture"],
    }]});
    catalog.observeHarness("codex", {available:true, installed:true, authenticated:true});
    const failed = {...config,baseUrl:a.endpoints.responses,credentialEnv:credential,protocol:"responses" as const,provider:a.name};
    catalog.connectionHealth.observe(failed,"provider_rate_limit");
    const source = service.store.recordMessage(team.id,chat,"Evaluate allocation",randomUUID())!.message;
    const work = store.enqueueHost(team.id,chat,source.id,false,false);
    const run = store.get<Run>("runs",team.id,work.runId);
    const attempt = store.start(work,config);
    service.runtime.history.bind(attempt,run);
    const evaluate = () => service.runtime.tool(team.id,work.id,attempt.id,"team_allocation_candidates",{taskShape:"single_deep_serial",needsWrite:false},randomUUID()) as Promise<{
      candidates: { connectionId?: string; resourceId?: string; advisoryCodes: string[] }[]; blocked: { code: string }[];
    }>;
    const fault = await evaluate();
    assert(fault.blocked.some(candidate => candidate.code === "auth_expired"));
    assert.equal(catalog.capabilityView(catalog.capabilities.read(team.id)).connectionHealth.oauth.status,"auth_expired");
    assert.deepEqual(fault.candidates.map(c => c.connectionId), [b.id,a.id]);
    assert.deepEqual(fault.candidates.map(c => catalog.resource(team.id, c.resourceId!).config.baseUrl), [b.endpoints.responses,a.endpoints.responses]);
    assert(fault.candidates[1].advisoryCodes.includes("provider_cooldown"));
    catalog.connectionHealth.observe(failed,"provider_rate_limit", Date.now() - 61000);
    const recovered = await evaluate();
    assert(recovered.candidates.every(candidate => !candidate.advisoryCodes.includes("provider_cooldown")));
  } finally {
    await service.close();
    if (previous === undefined) delete process.env[credential]; else process.env[credential] = previous;
    rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});

test("Codex activity preserves tool identity and conversation presentation hides empty reasoning and discovery", async () => {
  const reasoning = codexDisplayItem({id:"one",type:"reasoning",summary:["  "]},true)!;
  const dynamic = codexDisplayItem({id:"two",type:"dynamicToolCall",callName:"Read"},true)!;
  const mcp = codexDisplayItem({id:"three",type:"mcpToolCall",server:"other",tool:"list_mcp_resources",result:{resources:[]}},true)!;
  const web = codexDisplayItem({id:"four",type:"webSearch",query:"fixture query"},true)!;
  assert.equal(dynamic.toolName,"Read");
  assert.equal(web.toolName,"webSearch");
  assert.equal(web.text,"fixture query");
  assert.equal(mcp.toolName,"list_mcp_resources");
  assert.equal(mcp.activityHidden,true);
  const { groupActivity } = await import("../../../renderer/src/features/conversation/activityPresentation.js");
  const rows = groupActivity([reasoning,mcp,dynamic,web,{...reasoning,id:"five",status:"running"},{...reasoning,id:"six",status:"running"}]);
  assert.deepEqual(rows.flatMap(group=>group.items.map(i=>i.id)),["two","four","five"]);
});

for (const sideEffect of [false, true]) test(  "provider failure preserves its attempt and " + (sideEffect ? "does not replay after a file change" : "retries each distinct source at most twice"), async () => {
    const { root, dataDir, workspace } = scratch();
    const credential = "TEAMSWARM_REMEDIATION_TEST_KEY";
    const prior = process.env[credential];
    process.env[credential] = "synthetic-key";
    const calls: string[] = [];
    const fake = harness(async request => {
      calls.push(request.config.baseUrl ?? "native");
      request.onSession(randomUUID(), { nativeSourceAccess: "read-only" });
      request.onTurn(randomUUID());
      request.onDispatch?.();
      if (sideEffect) request.onEvent({type:"transcript.item",data:{id:randomUUID(),kind:"file",status:"completed",text:"fixture"}});
      request.onEvent({type:"model.request",data:{id:randomUUID(),status:"rejected",source:"model_gateway",role:"primary",fault:"provider_unavailable",httpStatus:503}});
      return { status:"failed", text:"", error:"Synthetic provider unavailable" };
    });
    // Keep the provider routes synthetic; no network calls leave the mock executor.
    const s = createApp({ dataDir, harnesses: [fake] });
    try {
      const team = s.store.createTeam("Failover fixture", "");
      const chat = s.runtime.history.mainConversation(team.id);
      const { store } = s.runtime;
      const caps = s.runtime.catalog.capabilities;
      const values = [0,1,2,3].map(i => ({id:"api-"+i,name:"Provider "+i,kind:"api" as const,enabled:true,subscriptionHarness:null,
        endpoints:{responses: `http://127.0.0.1:${27000+i}/v1`},credentialEnv:credential,models:[i < 2 ? "fixture" : "alternate-fixture"]}));
      const chosen = {...config,baseUrl:values[0].endpoints.responses,protocol:"responses" as const,provider:"Provider 0",credentialEnv:credential};
      store.configure(team.id,{workspace,config:chosen,timeoutSeconds:15},0);
      const initial = caps.readGlobal();
      caps.saveGlobal({expectedVersion:initial.version,enabledHarnesses:["codex"],connections:values,preferences:{...initial.preferences,workerPolicy:"request"}});
      const message = s.store.recordMessage(team.id,chat,"Answer from the current branch",randomUUID())!.message;
      const work = s.runtime.enqueue(team.id,chat,message.id);
      await until(() => {
        assert.equal(store.get<Work>("works",team.id,work.id).status,"failed");
        assert.equal(calls.length,sideEffect ? 1 : 3);
      });
      const receipts = store.db.prepare("SELECT data FROM runtime_events WHERE work_id=? AND type='attempt.failover' ORDER BY sequence").all(work.id).map(r=>JSON.parse(String(r.data)));
      assert.deepEqual(receipts.map(r=>r.failoverCount),sideEffect ? [] : [1,2]);
      assert.deepEqual(receipts.map(r=>r.toConfig.model),sideEffect ? [] : ["fixture","alternate-fixture"]);
      const attempts = store.list<Attempt>("attempts",team.id).filter(a=>a.workId===work.id);
      assert.equal(attempts.length,sideEffect ? 1 : 3);
      assert(attempts.every(a=>a.status==="failed"&&a.modelRequest?.fault==="provider_unavailable"));
      assert.equal(new Set(attempts.map(a=>a.config.baseUrl)).size,attempts.length);
    } finally {
      await s.close();
      if (prior === undefined) delete process.env[credential]; else process.env[credential] = prior;
      rmSync(root,{recursive:true,force:true,maxRetries:3});
    }
});

test("an unlocked read-only Worker can switch Harness, then exposes a failed Host follow-up in the conversation", async () => {
  const {root,dataDir,workspace} = scratch();
  const credential = "TEAMSWARM_REMEDIATION_WORKER_KEY";
  const saved = process.env[credential];
  process.env[credential] = "fixture";
  const calls: { harness: string; model: string | null; access: string; url: string | null }[] = [];
  const execute: Harness["execute"] = async request => {
    const { harness: id, model, access, baseUrl } = request.config;
    calls.push({harness:id, model, access, url:baseUrl});
    request.onSession(randomUUID(), {nativeSourceAccess:"read-only"});
    request.onTurn(randomUUID()); request.onDispatch?.();
    if (model === "fixture") return {status:"failed",text:"",error:"Host could not process the Worker result"};
    request.onEvent({type:"model.request",data:{id:randomUUID(),status:"rejected",source:"model_gateway",role:"primary",fault:"provider_unavailable",httpStatus:503}});
    return {status:"failed",text:"",error:"Worker fixture provider failed"};
  };
  const primaryHarness = {...harness(execute), validateConfig: (candidate: ExecutionConfig) => {
    if (candidate.provider === "second") throw new Error("Fixture adapter has no route for this provider");
  }};
  const service = createApp({dataDir,harnesses:[primaryHarness,{...harness(execute),id:"pi"}]});
  try {
    const team = service.store.createTeam("Worker failover", "");
    const chat = service.runtime.history.mainConversation(team.id);
    const {store,catalog} = service.runtime;
    store.configure(team.id,{workspace,config,timeoutSeconds:15},0);
    const initial = catalog.capabilities.readGlobal();
    const make = (id: string, endpoints: Record<string,string>) => ({id,name:id,kind:"api" as const,enabled:true,subscriptionHarness:null,endpoints,credentialEnv:credential,models:["worker-fixture"]});
    const first = make("first",{responses:"http://127.0.0.1:27700/v1"});
    const second = make("second",{"chat-completions":"http://127.0.0.1:27701/v1"});
    catalog.capabilities.saveGlobal({expectedVersion:initial.version,enabledHarnesses:["codex","pi"],connections:[first,second],preferences:initial.preferences});
    const source = service.store.recordMessage(team.id,chat,"Organize a test assignment",randomUUID())!.message;
    const primary = store.enqueueHost(team.id,chat,source.id,false,false);
    const run = store.get<Run>("runs",team.id,primary.runId);
    run.state = "paused";
    store.save("runs",run);
    store.setStatus(primary,"submitted");
    const worker = store.createMember(team.id,"Fixture worker","Inspect the source",{...config,model:"worker-fixture",baseUrl:first.endpoints.responses,protocol:"responses",provider:"first",credentialEnv:credential},service.runtime.history.forRun(run).id);
    const work = store.createWork(run,worker.id,"Check provider recovery","Inspect the source",[],[],[]);
    service.runtime.resume(team.id,run.id);
    await until(() => {
      const followup = store.list<Work>("works",team.id).find(w => w.kind === "host-followup");
      assert(followup);
      assert.equal(followup.status,"failed");
      assert.equal(followup.coordination?.changes.filter(change => change.workId === work.id).length,1);
      const receipt = new ProductStore(service.runtime).messagePage(chat).messages.find(m => m.execution?.workId === followup.id)?.execution;
      assert.equal(receipt?.status,"failed");
      assert.equal(receipt?.actionable,true);
      assert.match(receipt?.error ?? "",/Host could not process/);
    });
    assert.deepEqual(calls.map(c => [c.harness,c.access,c.url]),[["codex","read-only",first.endpoints.responses],["pi","read-only",second.endpoints["chat-completions"]],["codex","read-only",null]]);
    assert.equal(store.get<Work>("works",team.id,work.id).status,"failed");
  } finally {
    await service.close();
    if (saved === undefined) delete process.env[credential]; else process.env[credential] = saved;
    rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});

test("a completed run keeps superseded coordination attempts in the work log and rejects stale retries",async()=>{
  const {root,dataDir,workspace}=scratch();
  const service=createApp({dataDir,harnesses:[harness()]});
  try{
    const rt=service.runtime, {store}=rt;
    const team=service.store.createTeam("Resumed review","");
    const chat=rt.history.mainConversation(team.id);
    store.configure(team.id,{ workspace,config,timeoutSeconds:15 },0);
    const message=service.store.recordMessage(team.id,chat,"Deliver the verified candidate.",randomUUID())!.message;
    const past=store.enqueueHost(team.id,chat,message.id,false,false);
    past.kind="host-followup";store.save("works",past);
    const run=store.get<Run>("runs",team.id,past.runId);
    const original=store.start(past,config);
    store.finishAttempt(team.id,original.id,{status:"failed",error:"Provider disconnected"},"native");
    store.setStatus(past,"failed","Provider disconnected");
    const failed=store.get<Work>("works",team.id,past.id);
    const attempt=store.get<Attempt>("attempts",team.id,original.id);
    assert.equal(hostExecution(rt,failed,run,attempt).actionable,true);
    const final=store.createWork(run,past.memberId,"Host follow-up","Report the verdict",[],[],[]);
    final.kind="host-followup";store.save("works",final);
    const reply=store.start(final,config);
    store.finishAttempt(team.id,reply.id,{status:"completed",text:"Delivered."},"native");
    store.setStatus(final,"submitted");
    run.state="completed";store.save("runs",run);
    const messages:Message[]=[{id:"final",text:"Delivered.",role:"host",createdAt:Date.now(),files:[],
      receiptId:"runtime:"+reply.id,execution:hostExecution(rt,final,run,reply)}];
    projectHostExecutions({runtime:rt,teamId:team.id,conversationId:chat,sourceMessageIds:new Set([message.id]),
      messages,works:store.list("works",team.id),runs:[run],members:store.list("members",team.id),attempts:store.list("attempts",team.id)});
    assert.equal(hostExecution(rt,failed,run,attempt).actionable,false);
    assert.equal(messages.length,1);
    assert.equal(messages[0].activity?.find(item=>item.id==="coordination:"+original.id)?.status,"failed");
    await assert.rejects(rt.retryAfterRecovery(team.id,past.id,failed.revision),{code:"run_completed"});
    assert.equal(store.get<Run>("runs",team.id,run.id).state,"completed");
    assert.equal(store.get<Work>("works",team.id,past.id).attemptId,original.id);
  } finally {
    await service.close();
    rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});

test("batch roster cleanup retires only idle branch members and keeps historical work", async () => {
  const {root,dataDir,workspace}=scratch();
  const service=createApp({dataDir,harnesses:[harness()]});
  try {
    const team=service.store.createTeam("Roster fixture", "");
    const chat=service.runtime.history.mainConversation(team.id);
    const {store}=service.runtime;
    store.configure(team.id,{workspace,config,timeoutSeconds:15},0);
    const msg=service.store.recordMessage(team.id,chat,"Reorganize the branch roster",randomUUID())!.message;
    const work=store.enqueueHost(team.id,chat,msg.id,false,false);
    const run=store.get<Run>("runs",team.id,work.runId);
    const branch=service.runtime.history.forRun(run);
    const idle = Array.from({length:10}, (_, index) => store.createMember(team.id,`Old reviewer ${index + 1}`,"Past review",config,branch.id));
    const busy=store.createMember(team.id,"Current worker","Current work",config,branch.id);
    const past=store.createWork(run,idle[0].id,"Past","Past assignment",[],[],[]);
    store.setStatus(past,"accepted");
    // Completed review and direct-conversation works end in `submitted` and must not block retirement.
    const completedReview=store.createWork(run,idle[1].id,"Review: Past","Verify past assignment",[],[],[]);
    completedReview.reviewOf=past.id;
    store.save("works",completedReview);
    store.setStatus(completedReview,"submitted");
    const completedChat=store.createWork(run,idle[1].id,"Member conversation","Answer question",[],[],[]);
    completedChat.interaction={messageIds:[randomUUID()]};
    store.save("works",completedChat);
    store.setStatus(completedChat,"submitted");
    const live=store.createWork(run,busy.id,"Open","Open assignment",[],[],[]);
    store.start(live,config);
    const attempt=store.start(work,config);
    service.runtime.history.bind(attempt,run);
    const result=await service.runtime.tool(team.id,work.id,attempt.id,"team_remove_member",{memberIds:[...idle.map(member => member.id), busy.id, work.memberId, idle[0].id],reason:"Retire obsolete members"},randomUUID()) as {removed:{id:string}[];skipped:{id:string;code:string;reason:string}[]};
    assert.deepEqual(result.removed.map(v=>v.id),idle.map(member => member.id));
    assert(idle.every(member => store.get("members", team.id, member.id).removedAt));
    assert.deepEqual(result.skipped.map(v=>v.code),["member_busy","host_member"]);
    assert(result.skipped[0].reason.includes(live.id));
    assert.equal(store.get<Work>("works",team.id,past.id).status,"accepted");
    assert.equal(store.get<Work>("works",team.id,live.id).status,"running");
  } finally { await service.close();rmSync(root,{recursive:true,force:true,maxRetries:3}); }
});

test("a dedicated same-branch recovery blocker prevents a paused run from silently resuming", async () => {
  const {root,dataDir,workspace}=scratch();
  const service=createApp({dataDir,harnesses:[harness()]});
  try {
    const team=service.store.createTeam("Blocked run", "");
    const chat=service.runtime.history.mainConversation(team.id);
    const {store}=service.runtime;
    store.configure(team.id,{workspace,config,timeoutSeconds:15},0);
    const enqueue=(text:string)=>store.enqueueHost(team.id,chat,service.store.recordMessage(team.id,chat,text,randomUUID())!.message.id,false,false);
    const blocker=enqueue("Old turn");
    blocker.kind="host-followup"; store.save("works",blocker);
    const a=store.start(blocker,config);
    a.dispatch={state:"dispatched"};a.actual={processScope:"attempt"};store.save("attempts",a);
    store.event(team.id,"resource.acquired",{id:"job-fixture",pid:1,ownership:"windows-attempt-job"},blocker,a.id);
    store.setStatus(blocker,"recovery_required");
    const next=enqueue("New turn");
    const run=store.get<Run>("runs",team.id,next.runId);run.state="paused";store.save("runs",run);
    assert.throws(()=>service.runtime.resume(team.id,run.id), (error: any)=>error.status===409 && error.code==="branch_recovery_required" && error.message.includes(blocker.id));
    assert.equal(store.get<Run>("runs",team.id,run.id).state,"paused");

    for (let index = 0; index < 51; index++) {
      service.store.recordMessage(team.id, chat, `Later message ${index}`, randomUUID());
    }
    const product = new ProductStore(service.runtime);
    const newest = product.messagePage(chat);
    assert.deepEqual(newest.olderRecovery?.map(execution => [execution.workId, execution.actionable]), [[blocker.id,true]]);
    assert(!newest.messages.some(message => message.execution?.workId === blocker.id));
    assert(newest.historyBefore);
    const older = product.messagePage(chat, newest.historyBefore);
    assert.equal(older.olderRecovery, undefined);
    assert.equal(older.messages.find(message => message.execution?.workId === blocker.id)?.execution?.actionable, false);
    store.setStatus(blocker, "interrupted");
    assert.equal(product.messagePage(chat).olderRecovery, undefined);
  } finally { await service.close();rmSync(root,{recursive:true,force:true,maxRetries:3}); }
});

test("native Host input advertises its executor instead of the persisted routing harness", async () => {
  const {root,dataDir,workspace}=scratch();
  const service=createApp({dataDir,harnesses:[harness()]});
  try {
    const team=service.store.createTeam("Native identity", "");
    const chat=service.runtime.history.mainConversation(team.id);
    const {store}=service.runtime;
    store.configure(team.id,{workspace,config,timeoutSeconds:15},0);
    const message=service.store.recordMessage(team.id,chat,"What executes this turn?",randomUUID())!.message;
    const work=store.enqueueHost(team.id,chat,message.id,false,false);
    const run=store.get<Run>("runs",team.id,work.runId);
    const a=store.start(work,config);a.executor="teamswarm-host";store.save("attempts",a);
    const project=service.runtime.history.bind(a,run);
    const input=service.runtime.hostContext.assemble(work,a,run,project,[]);
    assert.equal(input.member.harness,"teamswarm-host");
    assert.equal(input.execution.currentExecution.harness,"teamswarm-host");
    assert.equal(input.current.allocation.currentHostConnection.harness,"teamswarm-host");
    const projected = new ProductStore(service.runtime).teamSnapshot(team.id);
    assert.equal(projected.members.find(m => m.id === "host:"+team.id)?.harness, "Native Host");
    assert.equal(store.get<Attempt>("attempts",team.id,a.id).config.harness,"codex");
  } finally { await service.close();rmSync(root,{recursive:true,force:true,maxRetries:3}); }
});

test("writable Worker pre-first-response provider failure fails over across Harness, but refuses replay after an accepted model response", async () => {
  const { root, dataDir, workspace } = scratch();
  const credential = "TEAMSWARM_REMEDIATION_WRITABLE_KEY";
  const prior = process.env[credential];
  process.env[credential] = "synthetic-key";
  const account = randomUUID();
  const seen: { harness: string; model: string | null; access: string; provider: string | null }[] = [];
  let acceptFirst = false;
  let teamRef = "";
  let runtimeRef: ReturnType<typeof createApp>["runtime"] | null = null;
  const execute: Harness["execute"] = async (request) => {
    seen.push({ harness: request.config.harness, model: request.config.model, access: request.config.access, provider: request.config.provider });
    request.onSession(randomUUID(), { nativeSourceAccess: "workspace-write" });
    request.onTurn(randomUUID());
    request.onDispatch?.();
    if (request.config.harness === "claude-code") {
      if (acceptFirst) {
        request.onEvent({ type: "model.request", data: { id: randomUUID(), status: "accepted", source: "model_gateway", role: "primary", httpStatus: 200 } });
      }
      request.onEvent({ type: "model.request", data: { id: randomUUID(), status: "rejected", source: "model_gateway", role: "primary", fault: "provider_access", httpStatus: 401 } });
      return { status: "failed", text: "", error: "ChatGPT authorization expired. Reconnect this account." };
    }
    if (request.config.harness === "pi" && runtimeRef && teamRef) {
      const workId = JSON.parse(request.input).work.id as string;
      const attemptId = runtimeRef.store.get<Work>("works", teamRef, workId).attemptId!;
      await runtimeRef.tool(teamRef, workId, attemptId, "team_submit_result", { summary: "Completed after automatic failover", files: [], usedArtifactIds: [] }, randomUUID());
    }
    return { status: "completed", text: "Completed after automatic failover" };
  };
  const rejectDeepseek = (c: ExecutionConfig) => { if (c.provider === "Deepseek") throw new Error("Incompatible protocol"); };
  const codex = { ...harness(), validateConfig: rejectDeepseek };
  const claude = { ...harness(execute), id: "claude-code", validateConfig: rejectDeepseek };
  const pi = { ...harness(execute), id: "pi" };
  const service = createApp({ dataDir, harnesses: [codex, claude, pi] });
  runtimeRef = service.runtime;
  try {
    writeFileSync(path.join(dataDir, "chatgpt-accounts.json"), JSON.stringify({ hostId: "fixture", accounts: [{ id: account, tokens: "fixture", email: "worker@example.invalid" }] }));
    const team = service.store.createTeam("Writable failover", "");
    teamRef = team.id;
    const chat = service.runtime.history.mainConversation(team.id);
    const { store, catalog } = service.runtime;
    store.configure(team.id, { workspace, config, timeoutSeconds: 15 }, 0);
    const initial = catalog.capabilities.readGlobal();
    catalog.capabilities.saveGlobal({
      expectedVersion: initial.version,
      enabledHarnesses: ["codex", "claude-code", "pi"],
      preferences: initial.preferences,
      connections: [
        { id: "oauth-conn", name: "ChatGPT", kind: "subscription", enabled: true, subscriptionHarness: null, chatgptAccountId: account, endpoints: {}, credentialEnv: null, models: ["gpt-5.4"] },
        { id: "deepseek-conn", name: "Deepseek", kind: "api", enabled: true, subscriptionHarness: null, endpoints: { "chat-completions": "http://127.0.0.1:27911/v1" }, credentialEnv: credential, models: ["deepseek-v4-pro"] },
      ],
    });
    const source = service.store.recordMessage(team.id, chat, "Run writable worker", randomUUID())!.message;
    const hostWork = store.enqueueHost(team.id, chat, source.id, false, false);
    const run = store.get<Run>("runs", team.id, hostWork.runId);
    run.state = "paused";
    store.save("runs", run);
    store.setStatus(hostWork, "submitted");
    const branchId = service.runtime.history.forRun(run).id;
    const workerConfig: ExecutionConfig = { harness: "claude-code", model: "gpt-5.4", access: "workspace-write", baseUrl: null, provider: null, credentialEnv: null, chatgptAccountId: account, protocol: "responses", effort: null };
    const worker = store.createMember(team.id, "Writable worker", "Write code", workerConfig, branchId);
    const preResponseWork = store.createWork(run, worker.id, "Pre-first-response task", "Write output", [], [], []);
    service.runtime.resume(team.id, run.id);
    await until(() => assert.equal(store.get<Work>("works", team.id, preResponseWork.id).status, "submitted"));
    assert.deepEqual(seen, [
      { harness: "claude-code", model: "gpt-5.4", access: "workspace-write", provider: null },
      { harness: "pi", model: "deepseek-v4-pro", access: "workspace-write", provider: "Deepseek" },
    ]);
    assert.equal(store.list<Attempt>("attempts", team.id).filter(a => a.workId === preResponseWork.id).length, 2);

    // Once a model response has been accepted on a writable Worker, replay must be refused.
    seen.length = 0;
    acceptFirst = true;
    const postResponseWork = store.createWork(run, worker.id, "Post-first-response task", "Write more output", [], [], []);
    service.runtime.pump();
    await until(() => assert.equal(store.get<Work>("works", team.id, postResponseWork.id).status, "failed"));
    assert.equal(seen.length, 1);
    assert.equal(store.list<Attempt>("attempts", team.id).filter(a => a.workId === postResponseWork.id).length, 1);
    const convo = memberConversation(service.runtime, team.id, worker.id, { workId: postResponseWork.id });
    const failedEntry = convo.entries.find(e => e.retryWorkId === postResponseWork.id);
    assert.equal(failedEntry?.infrastructureFault, "provider_access");
  } finally {
    await service.close();
    if (prior === undefined) delete process.env[credential]; else process.env[credential] = prior;
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("review work fails over pre-first-response onto a native subscription with an old observation timestamp", async () => {
  const { root, dataDir, workspace } = scratch();
  const credential = "TEAMSWARM_REMEDIATION_REVIEW_KEY";
  const prior = process.env[credential];
  process.env[credential] = "synthetic-key";
  const calls: (string | null)[] = [];
  const fake = harness(async (request) => {
    calls.push(request.config.baseUrl ?? "native");
    request.onSession(randomUUID(), { nativeSourceAccess: "read-only" });
    request.onTurn(randomUUID());
    request.onDispatch?.();
    if (request.config.baseUrl) {
      request.onEvent({ type: "model.request", data: { id: randomUUID(), status: "rejected", source: "model_gateway", role: "primary", fault: "provider_unavailable", httpStatus: 503 } });
      return { status: "failed", text: "", error: "503 Service Unavailable" };
    }
    return { status: "completed", text: "Review completed on native subscription" };
  });
  const service = createApp({ dataDir, harnesses: [fake] });
  try {
    const team = service.store.createTeam("Review failover", "");
    const chat = service.runtime.history.mainConversation(team.id);
    const { store, catalog } = service.runtime;
    store.configure(team.id, { workspace, config, timeoutSeconds: 15 }, 0);
    const initial = catalog.capabilities.readGlobal();
    const apiConn = { id: "api-review", name: "Broken API", kind: "api" as const, enabled: true, subscriptionHarness: null, endpoints: { responses: "http://127.0.0.1:27922/v1" }, credentialEnv: credential, models: ["fixture"] };
    const nativeConn = { id: "native-codex", name: "Codex", kind: "subscription" as const, enabled: true, subscriptionHarness: "codex", endpoints: {}, credentialEnv: null, models: ["fixture"] };
    catalog.capabilities.saveGlobal({ expectedVersion: initial.version, enabledHarnesses: ["codex"], preferences: initial.preferences, connections: [apiConn, nativeConn] });
    // Simulate a native observation older than 5 minutes (20 minutes ago): must still be usable.
    catalog.observeHarness("codex", { available: true, installed: true, authenticated: true, models: [{ model: "fixture", name: "Fixture" }] });
    store.db.prepare("UPDATE runtime_harness_observations SET data=json_set(data,'$.checkedAt',?) WHERE id='codex'").run(new Date(Date.now() - 20 * 60_000).toISOString());

    const source = service.store.recordMessage(team.id, chat, "Review deliverable", randomUUID())!.message;
    const hostWork = store.enqueueHost(team.id, chat, source.id, false, false);
    const run = store.get<Run>("runs", team.id, hostWork.runId);
    run.state = "paused";
    store.save("runs", run);
    store.setStatus(hostWork, "submitted");
    const branchId = service.runtime.history.forRun(run).id;
    const reviewerConfig: ExecutionConfig = { ...config, baseUrl: apiConn.endpoints.responses, protocol: "responses", provider: apiConn.name, credentialEnv: credential, roleModels: { utility: { model: "fixture" } } };
    const producer = store.createMember(team.id, "Producer", "Produce work", config, branchId);
    const reviewer = store.createMember(team.id, "Reviewer", "Review work", reviewerConfig, branchId);
    const target = store.createWork(run, producer.id, "Deliverable", "Produce deliverable", [], [], []);
    const targetAttempt = store.start(target, config);
    service.runtime.history.bind(targetAttempt, run);
    await service.runtime.tool(team.id, target.id, targetAttempt.id, "team_submit_result", { summary: "Deliverable submitted", files: [], usedArtifactIds: [] }, randomUUID());
    targetAttempt.status = "completed";
    targetAttempt.finishedAt = new Date().toISOString();
    store.save("attempts", targetAttempt);
    store.setStatus(store.get<Work>("works", team.id, target.id), "submitted");
    const review = store.createWork(run, reviewer.id, "Review: Deliverable", "Verify deliverable", [], [], []);
    review.reviewOf = target.id;
    store.save("works", review);
    service.runtime.resume(team.id, run.id);
    await until(() => assert.equal(store.list<Attempt>("attempts", team.id).filter(a => a.workId === review.id).length, 2));
    await until(() => assert.equal(store.list<Attempt>("attempts", team.id).filter(a => a.workId === review.id)[1].status, "completed"));
    const reviewAttempts = store.list<Attempt>("attempts", team.id).filter(a => a.workId === review.id);
    assert.deepEqual(reviewAttempts.map(a => a.config.baseUrl ?? "native"), [apiConn.endpoints.responses, "native"]);
    assert.equal(calls[1], "native");
  } finally {
    await service.close();
    if (prior === undefined) delete process.env[credential]; else process.env[credential] = prior;
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("provider_access sets auth_expired, blocks failover, clears on PUT /global/capabilities, and resumeRun awaits in-flight background recovery", async () => {
  const { root, dataDir, workspace } = scratch();
  const credential = "TEAMSWARM_REMEDIATION_ROUTE_KEY";
  const prior = process.env[credential];
  process.env[credential] = "synthetic-key";
  let service = createApp({ dataDir, harnesses: [harness()] });
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  try {
    const team = service.store.createTeam("Routes fixture", "");
    const chat = service.runtime.history.mainConversation(team.id);
    const { store, catalog } = service.runtime;
    store.configure(team.id, { workspace, config, timeoutSeconds: 15 }, 0);
    const initial = catalog.capabilities.readGlobal();
    const apiConn = { id: "api-auth", name: "Auth API", kind: "api" as const, enabled: true, subscriptionHarness: null, endpoints: { responses: "http://127.0.0.1:27933/v1" }, credentialEnv: credential, models: ["fixture"] };
    const saved = catalog.capabilities.saveGlobal({ expectedVersion: initial.version, enabledHarnesses: ["codex"], preferences: initial.preferences, connections: [apiConn] });
    const apiConfig: ExecutionConfig = { ...config, baseUrl: apiConn.endpoints.responses, protocol: "responses", provider: apiConn.name, credentialEnv: credential };
    catalog.connectionHealth.observe(apiConfig, "provider_access");
    assert.equal(catalog.configHealth(apiConfig)?.status, "auth_expired");

    // Seed an inherited read-only host-followup in recovery_required and a paused next run before restart.
    const blockerMsg = service.store.recordMessage(team.id, chat, "Stale follow-up", randomUUID())!.message;
    const blocker = store.enqueueHost(team.id, chat, blockerMsg.id, false, false);
    blocker.kind = "host-followup";
    store.save("works", blocker);
    const blockerAttempt = store.start(blocker, config);
    const blockerRun = store.get<Run>("runs", team.id, blocker.runId);
    service.runtime.history.bind(blockerAttempt, blockerRun);
    blockerAttempt.dispatch = { state: "dispatched" };
    blockerAttempt.sessionId = randomUUID();
    blockerAttempt.turnId = randomUUID();
    blockerAttempt.actual = { processScope: "shared" };
    store.save("attempts", blockerAttempt);
    store.setStatus(blocker, "recovery_required", "Interrupted across restart.");
    const nextMsg = service.store.recordMessage(team.id, chat, "Resume after blocker", randomUUID())!.message;
    const nextWork = store.enqueueHost(team.id, chat, nextMsg.id, false, false);
    const nextRun = store.get<Run>("runs", team.id, nextWork.runId);
    nextRun.state = "paused";
    store.save("runs", nextRun);

    // Restart with a slow reconcile (180ms) to exercise the exact resumeRun vs startup recovery race.
    await service.close();
    const slowReconcileHarness: Harness = {
      ...harness(),
      reconcile: async () => { await delay(180); return { status: "unknown", text: "" }; },
    };
    service = createApp({ apiPort: port, dataDir, harnesses: [slowReconcileHarness] });
    server.on("request", service.app);
    const call = async (route: string, method = "GET", body?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${port}/api${route}`, {
        method,
        headers: { Authorization: `Bearer ${service.controlToken}`, "Content-Type": "application/json" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };

    // Call POST /resume immediately before slowReconcileHarness finishes: resumeRun must await recovery and return 200.
    const resumed = await call(`/teams/${team.id}/runs/${nextRun.id}/resume`, "POST", {});
    assert.equal(resumed.status, 200);
    assert.equal(service.runtime.store.get<Work>("works", team.id, blocker.id).status, "interrupted");
    await until(() => assert.equal(service.runtime.store.get<Work>("works", team.id, nextWork.id).status, "submitted"));

    // Re-saving the enabled API connection clears stale auth_expired health persisted across restart.
    assert.equal(service.runtime.catalog.configHealth(apiConfig)?.status, "auth_expired");
    const put = await call("/global/capabilities", "PUT", { expectedVersion: saved.version, enabledHarnesses: ["codex"], preferences: saved.preferences, connections: [apiConn] });
    assert.equal(put.status, 200);
    assert.equal(service.runtime.catalog.configHealth(apiConfig), undefined);
  } finally {
    const closed = once(server, "close");
    server.closeAllConnections();
    server.close();
    await closed;
    await service.close();
    if (prior === undefined) delete process.env[credential]; else process.env[credential] = prior;
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

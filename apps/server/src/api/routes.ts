import { harnessManifest } from "@team/contracts/harness-catalog";
import { applicationDataBase } from "../../../../scripts/dev/platform.cjs";
import { projectFileRoutes } from "../product/project-files.js";
import { Router, type RequestHandler } from "express";
import path from "node:path";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { memberPermissionChoices, memberPermissionPreset } from "../runtime/permissions/member-permissions.js";
import { badRequest, conflict, notFound } from "./errors.js";
import { globalSkillRoutes } from "./global-skill-routes.js";
import { TeamRuntime } from "../runtime/core/engine.js";
import { completeChecks, contractIssues } from "../runtime/harness/admission.js";
import { validateManifest } from "../runtime/harness/manifest.js";
import { HarnessManagement } from "../runtime/harness/management.js";
import { supportsSubscription, subscriptionAccounts } from "../runtime/harness/subscriptions.js";
import { antigravityAccounts } from "../runtime/harness/antigravity-account.js";
import { homedir } from "node:os";
import { resourceInput, directoryQuery, directoryDetail } from "../runtime/scheduling/catalog.js";
import { capabilitiesInput, capabilityOverridesInput } from "../runtime/scheduling/capabilities.js";
import { devicePolicyInput } from "../runtime/scheduling/resources.js";
import { allocationRequest, resourceSelection } from "../runtime/scheduling/allocation-contract.js";
import {
  attemptAllocation,
  createResource,
  deleteResource,
  exportAllocationPackage,
  importAllocationPackage,
  listResources,
  memberAllocation,
  previewAllocationImport,
  resourceCreateInput,
  setMemberAllocation,
  setHostAllocation,
  setWorkAllocation,
  setAllocationListVisibility,
  requireAllocationTask,
} from "../runtime/scheduling/allocation.js";
import { definitionInput, selectionInput } from "../runtime/history/project-history.js";
import { key, memberInput, parse, runtimeSettings, executionConfig, executionRequirements, mcpMountInput, memoryChangeInput } from "../runtime/core/validation.js";
import { semanticConflicts } from "../runtime/verification/semantic-conflicts.js";
import { candidateReview } from "../runtime/verification/candidate-review.js";
import type {
  ArtifactVersion,
  Attempt,
  Member,
  Run,
  Work,
  TeamExchange,
  HostDelivery,
} from "../runtime/core/types.js";
import {
  importConnection,
  modelConnection,
  resolveConnection,
  credentialReference,
} from "../runtime/models/connections.js";

export function runtimeRoutes(runtime: TeamRuntime): Router {
  const router = Router();
  const requireResourcePanel = () => {
    if (!runtime.catalog.manualResourceConfiguration)
      throw conflict("resource_configuration_paused", "手动资源配置已暂停。");
  };
  // Older installed renderers still know these URLs. Reject their writes before validation or side effects.
  const resourcePanelWrite: RequestHandler = (req, res, next) => {
    if (res.locals.productSession || req.body?.fromAllocationList === true) requireResourcePanel();
    next();
  };
  router.get("/teams/:teamId/approvals", (req, res) => {
    const teamId = param(req.params.teamId);
    res.json([...runtime.approvals.list(teamId, true), ...runtime.nativePermissions.approvals(teamId), ...runtime.nativeQuestions.approvals(teamId), ...runtime.memberPermissions.list(teamId)]);
  });
  router.post("/teams/:teamId/approvals/:approvalId", (req, res) => {
    const input = parse(z.object({ accepted: z.boolean(), language: z.enum(["en", "zh-CN"]).optional(),
      answers: z.array(z.array(z.string().trim().min(1).max(2000)).min(1).max(13)).min(1).max(8).optional() }).strict(), req.body);
    const teamId = param(req.params.teamId), id = param(req.params.approvalId);
    if (runtime.nativeQuestions.has(teamId, id)) {
      if (input.accepted && !input.answers) throw badRequest("invalid_answers", "Answer every question before sending.");
      return res.json(runtime.nativeQuestions.answerFromUI(teamId, id, input.accepted ? input.answers! : null));
    }
    res.json(runtime.memberPermissions.has(teamId,id)
      ? runtime.memberPermissions.answer(teamId,id,input.accepted,input.language)
      : runtime.nativePermissions.has(teamId, id)
      ? runtime.nativePermissions.answerFromUI(teamId, id, input.accepted)
      : runtime.approvals.answer(teamId, id, input.accepted));
  });
  router.use(projectFileRoutes(runtime));
  const store = runtime.store;
  router.get("/device-resources", async (_req,res) => { await runtime.resources.refresh(); res.json(runtime.resources.state()); });
  router.put("/device-resources/policy", (req,res) => res.json(runtime.resources.configure(parse(devicePolicyInput,req.body))));
  const modelAccountOperation=async<T>(operation:()=>Promise<T>):Promise<T>=>{
    try{return await operation();}catch(error){throw badRequest("chatgpt_connection_error",error instanceof Error ? error.message : "ChatGPT connection failed.");}
  };
  router.get("/model-accounts/chatgpt", (_req,res) => res.json({ accounts:runtime.models.accounts.list() }));
  router.post("/model-accounts/chatgpt/sign-in", async (req,res) => {
    const input = parse(z.object({accountId:z.string().uuid().optional(), language:z.enum(["en","zh-CN"]).optional(), theme:z.enum(["light","dark"]).optional(), client:z.enum(["web","desktop"]).optional(), returnPath:z.string().max(2000).optional()}).strict(),req.body);
    const origin = req.headers.origin ?? `http://127.0.0.1:${req.socket.localPort}`;
    const target = new URL(input.returnPath ?? "/", origin);
    if (target.origin !== origin || !target.pathname.startsWith("/")) throw badRequest("invalid_return_location", "Return to the current TeamSwarm window.");
    res.json(await modelAccountOperation(()=>runtime.models.accounts.start(input.accountId, { returnUrl:target.href, language:input.language, theme:input.theme, desktop:input.client === "desktop" })));
  });
  router.get("/model-accounts/chatgpt/sign-in/:id", (req,res) => res.json(runtime.models.accounts.status(param(req.params.id))));
  router.get("/model-accounts/chatgpt/sign-in/:id/events", (req,res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const unsubscribe = runtime.models.accounts.watch(param(req.params.id), event => {
      if (!res.destroyed && !res.writableEnded) {
        res.write(`event: sign-in\ndata: ${event}\n\n`);
        if (event === "close") res.end();
      }
    });
    const heartbeat = setInterval(() => { if (!res.writableNeedDrain) res.write(": keepalive\n\n"); }, 15000).unref();
    res.on("close", () => { unsubscribe(); clearInterval(heartbeat); });
  });
  router.delete("/model-accounts/chatgpt/sign-in/:id",(req,res)=>res.json(runtime.models.accounts.cancel(param(req.params.id))));
  router.get("/model-accounts/chatgpt/:id/models", async (req,res) => res.json({models:await modelAccountOperation(()=>runtime.models.accounts.models(parse(z.string().uuid(),req.params.id)))}));
  router.post("/model-accounts/chatgpt/:id/sign-out",async(req,res)=>res.json(await modelAccountOperation(()=>runtime.models.disconnect(parse(z.string().uuid(),req.params.id)))));
  router.get("/teams/:teamId/runtime-resources", (req,res) => {
    const teamId = param(req.params.teamId);
    if (!store.teams.getTeam(teamId)) throw notFound();
    res.json(runtime.resources.state(teamId));
  });
  router.get("/global/capabilities", (_req, res) => res.json(runtime.catalog.capabilityView(runtime.catalog.capabilities.readGlobal())));
  router.put("/global/capabilities", (req, res) => {
    const saved = runtime.catalog.capabilities.saveGlobal(parse(capabilitiesInput, req.body));
    for (const connection of saved.connections)
      if (connection.kind === "api" && connection.enabled)
        runtime.catalog.connectionHealth.clearConnection(connection);
    res.json(runtime.catalog.capabilityView(saved));
  });
  router.use(globalSkillRoutes(runtime.skillMounts.global));
  router.get("/global/mcp-services", (_req, res) => res.json(runtime.mcpMounts.list()));
  router.post("/global/mcp-services", async (req, res) => {
    const input = parse(z.object({ id: z.uuid().optional(), expectedRevision: z.number().int().nonnegative(),
      name: z.string().trim().min(1).max(120), url: z.string().trim().min(1).max(2048) }).strict(), req.body);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once("close", cancel);
    try { res.json(await runtime.mcpMounts.discover(input, controller.signal)); }
    finally { res.off("close", cancel); }
  });
  router.get("/teams/:teamId/mcp-services", (req, res) => res.json(runtime.mcpMounts.list(param(req.params.teamId))));
  router.put("/teams/:teamId/mcp-grants", (req, res) => {
    const input = parse(mcpMountInput.omit({ generation: true }).extend({ active: z.boolean(),
      expectedGeneration: z.number().int().nonnegative() }).strict(), req.body);
    res.json(runtime.mcpMounts.changeGrant(param(req.params.teamId), input));
  });
  router.put("/teams/:teamId/capability-overrides", (req, res) => res.json(runtime.catalog.capabilities.saveOverride(
    param(req.params.teamId), parse(capabilityOverridesInput, req.body),
  )));
  router.get("/service-policy", (_req, res) => res.json(runtime.services.policy()));
  router.put("/service-policy", async (req, res) => {
    const input = parse(z.object({ expectedVersion: z.number().int().nonnegative(), autoRelease: z.boolean() }).strict(), req.body);
    res.json(await runtime.services.configure(input.expectedVersion, input.autoRelease));
  });
  router.get("/teams/:teamId/services", (req, res) => {
    const teamId = param(req.params.teamId);
    if (!store.teams.getTeam(teamId)) throw notFound();
    res.json({ policy: runtime.services.policy(), services: runtime.services.list(teamId).map(service => ({ ...service, ...(["starting", "running", "switching", "stopping"].includes(service.status) ? runtime.resources.processMetrics(service.pid) : {}) })),
      suggestion: runtime.serviceAdviser.latest(teamId), ...(runtime.services.error ? { error: runtime.services.error } : {}) });
  });
  router.post("/teams/:teamId/services/:id/stop", async (req, res) => {
    const input = parse(z.object({ expectedVersion: z.number().int().positive() }).strict(), req.body);
    res.json(await runtime.services.stop(param(req.params.teamId), param(req.params.id), input.expectedVersion, "user", "Stopped by user."));
  });
  router.post("/teams/:teamId/services/:id/restart", async (req, res) => {
    const input = parse(z.object({ expectedVersion: z.number().int().positive() }).strict(), req.body);
    res.json(await runtime.services.restart(param(req.params.teamId), param(req.params.id), input.expectedVersion));
  });
  router.put("/teams/:teamId/services/:id/retention", async (req, res) => {
    const input = parse(z.object({ expectedVersion: z.number().int().positive(), retained: z.boolean() }).strict(), req.body);
    res.json(await runtime.services.retain(param(req.params.teamId), param(req.params.id), input.expectedVersion, input.retained));
  });
  router.post("/teams/:teamId/service-suggestions/:id/dismiss", (req, res) => {
    parse(z.object({}).strict(), req.body);
    runtime.serviceAdviser.dismiss(param(req.params.teamId), param(req.params.id)); res.json({ ok: true });
  });
  router.get("/teams/:teamId/capabilities", (req,res)=>res.json(runtime.catalog.capabilityView(runtime.catalog.capabilities.read(param(req.params.teamId)))));
  router.put("/teams/:teamId/capabilities", (req,res)=>res.json(runtime.catalog.capabilities.save(param(req.params.teamId),parse(capabilitiesInput,req.body))));
  router.get("/teams/:teamId/allocation-profiles", (req, res) => {
    const teamId = param(req.params.teamId);
    res.json({
      workbenches: runtime.catalog.effectiveWorkbenches(teamId, { includeDisabled: req.query.includeDisabled === "true" }),
      employees: runtime.catalog.effectiveEmployees(teamId),
    });
  });
  router.post("/teams/:teamId/model-catalog", async (req,res)=>{
    if(!store.teams.getTeam(param(req.params.teamId))) throw notFound();
    const input=parse(z.object({endpoints:modelConnection.shape.endpoints,credentialEnv:credentialReference}).strict(),req.body);
    const entry=Object.entries(input.endpoints)[0];
    const secret=process.env[input.credentialEnv];
    if(!secret) throw badRequest("missing_credentials","Add an API key before loading models.");
    let url=entry[1]!.replace(/\/$/,"");
    if(entry[0]==="anthropic-messages"&&!url.endsWith("/v1"))url+="/v1";
    try {
      const response=await fetch(url+"/models",{headers:entry[0]==="anthropic-messages"?{"x-api-key":secret,"anthropic-version":"2023-06-01"}:{authorization:`Bearer ${secret}`},redirect:"error",signal:AbortSignal.timeout(20000)});
      if(!response.ok) throw new Error("catalog unavailable");
      const reader=response.body!.getReader(); let body="",bytes=0;const decoder=new TextDecoder();
      for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>2_000_000){await reader.cancel();throw new Error("catalog too large");}body+=decoder.decode(part.value,{stream:true});}
      body+=decoder.decode();
      const data=JSON.parse(body);
      const rows=Array.isArray(data.data)?data.data:Array.isArray(data.models)?data.models:[];
      const models=[...new Set(rows.flatMap((m:any)=>typeof m.id==="string"&&m.id.length<=200?[m.id]:[]))].slice(0,1000);
      res.json({models});
    } catch {throw badRequest("model_catalog_unavailable","Could not load the model list. Check the address and API key, or enter a model ID.");}
  });
  const harnessManagement = new HarnessManagement(path.join(applicationDataBase(), "TeamSwarm", "installer"), () => store.teams.listTeams().flatMap(team => { const settings = store.settings(team.id); return settings ? [settings.workspace] : []; }));
  router.put("/teams/:teamId/resources/:resourceId", resourcePanelWrite, (req, res) => {
    const input = parse(resourceInput, req.body);
    if (!runtime.harnesses.has(input.config.harness))
      throw badRequest(
        "unsupported_harness",
        "No installed adapter for this resource.",
      );
    runtime.validateConfig(input.config);
    res.json(
      runtime.catalog.put(
        param(req.params.teamId),
        param(req.params.resourceId),
        input,
      ),
    );
  });

  const allocationDeps = () => ({
    store: runtime.store,
    catalog: runtime.catalog,
  });
  router.get("/teams/:teamId/resources", (req, res) => {
    const teamId = param(req.params.teamId);
    const resources = listResources(allocationDeps(),teamId);
    res.json({
      resources: req.query.enabled === "true" ? resources.filter(r=>runtime.catalog.capabilities.allowed(teamId,r.config)) : resources,
    });
  });
  router.get("/teams/:teamId/branches/:branchId/host-allocation", (req, res) => {
    const teamId = param(req.params.teamId), branchId = param(req.params.branchId);
    runtime.history.branch(teamId, branchId);
    const host = store.list<Member>("members", teamId).find(m => m.kind === "host");
    if (!host) throw notFound();
    res.json(runtime.catalog.memberExecution(teamId, branchId, host));
  });
  router.put("/teams/:teamId/branches/:branchId/host-allocation", resourcePanelWrite, (req, res) => {
    const teamId = param(req.params.teamId), branchId = param(req.params.branchId);
    const input = parse(z.object({expectedRevision: z.number().int().positive(), selection: resourceSelection.nullable()}).strict(), req.body);
    if (input.selection) runtime.validateConfig(runtime.catalog.resource(teamId, input.selection.resourceId).config);
    res.json(setHostAllocation(allocationDeps(), teamId, branchId, input.expectedRevision, input.selection,
      res.locals.productSession ? "resource-panel" : "runtime"));
  });
  router.post("/teams/:teamId/resources", resourcePanelWrite, (req, res) => {
    const input = parse(resourceCreateInput, req.body);
    if (!runtime.harnesses.has(input.config.harness))
      throw badRequest(
        "unsupported_harness",
        "No installed adapter for this resource.",
      );
    runtime.validateConfig(input.config);
    res
      .status(201)
      .json(createResource(allocationDeps(), param(req.params.teamId), input));
  });
  router.delete("/teams/:teamId/resources/:resourceId", resourcePanelWrite, (req, res) => {
    const input = parse(z.object({ expectedVersion: z.number().int().positive().optional() }).strict(), req.body ?? {});
    res.json(
      deleteResource(
        allocationDeps(),
        param(req.params.teamId),
        param(req.params.resourceId),
        input.expectedVersion,
      ),
    );
  });
  router.get("/teams/:teamId/members/:memberId/allocation", (req, res) => {
    res.json(
      memberAllocation(
        allocationDeps(),
        param(req.params.teamId),
        param(req.params.memberId),
      ),
    );
  });
  router.put("/teams/:teamId/members/:memberId/allocation", resourcePanelWrite, (req, res) => {
    const input = parse(allocationRequest, req.body);
    res.json(
      setMemberAllocation(
        allocationDeps(),
        param(req.params.teamId),
        param(req.params.memberId),
        input,
        res.locals.productSession ? "resource-panel" : "runtime",
      ),
    );
  });
  router.put("/teams/:teamId/works/:workId/allocation", resourcePanelWrite, (req, res) => {
    const input = parse(allocationRequest.extend({ fromAllocationList: z.literal(true).optional() }), req.body);
    if (input.fromAllocationList) requireAllocationTask(store, param(req.params.teamId), param(req.params.workId));
    res.json(
      setWorkAllocation(
        allocationDeps(),
        param(req.params.teamId),
        param(req.params.workId),
        input,
        res.locals.productSession || input.fromAllocationList ? "resource-panel" : "runtime",
      ),
    );
  });
  router.put("/teams/:teamId/works/:workId/allocation-list", (req, res) => {
    requireResourcePanel();
    const input = parse(z.object({ expectedRevision: z.number().int().positive(), hidden: z.boolean() }).strict(), req.body);
    res.json(setAllocationListVisibility(allocationDeps(), param(req.params.teamId), param(req.params.workId), input.expectedRevision, input.hidden));
  });
  const packageInput = z.object({ package: z.unknown() });
  router.get("/teams/:teamId/allocation-package", (req, res) => {
    res.json(
      exportAllocationPackage(allocationDeps(), param(req.params.teamId)),
    );
  });
  router.post("/teams/:teamId/allocation-package/preview", (req, res) => {
    const input = parse(packageInput, req.body);
    res.json(
      previewAllocationImport(
        allocationDeps(),
        param(req.params.teamId),
        input.package,
      ),
    );
  });
  router.post("/teams/:teamId/allocation-package/import", resourcePanelWrite, (req, res) => {
    const input = parse(packageInput, req.body);
    res.json(
      importAllocationPackage(
        allocationDeps(),
        param(req.params.teamId),
        input.package,
      ),
    );
  });
  router.get("/teams/:teamId/branches/:branchId/directory", (req, res) => {
    const input = parse(directoryQuery, {
      ...req.query,
      ...(req.query.offset !== undefined
        ? { offset: Number(req.query.offset) }
        : {}),
      ...(req.query.limit !== undefined
        ? { limit: Number(req.query.limit) }
        : {}),
    });
    res.json(
      runtime.catalog.list(
        param(req.params.teamId),
        param(req.params.branchId),
        input,
      ),
    );
  });
  router.get(
    "/teams/:teamId/branches/:branchId/directory/detail",
    (req, res) => {
      res.json(
        runtime.catalog.detail(
          param(req.params.teamId),
          param(req.params.branchId),
          parse(directoryDetail, req.query),
        ),
      );
    },
  );
  router.get("/teams/:teamId/host-context/:attemptId", (req, res) => {
    res.json(
      runtime.hostContext.frame(
        param(req.params.teamId),
        param(req.params.attemptId),
      ),
    );
  });
  router.get("/teams/:teamId/branches/:branchId/host-context", (req, res) => {
    const teamId = param(req.params.teamId),
      branchId = param(req.params.branchId);
    res.json({
      version: runtime.hostContext.epoch(teamId, branchId),
      notes: runtime.hostContext.notes(teamId, branchId),
    });
  });
  const memoryKind = z.enum(["note", "insight"]);
  router.get("/teams/:teamId/branches/:branchId/memory", (req, res) => {
    res.json(runtime.memory.entries(param(req.params.teamId), param(req.params.branchId)));
  });
  router.get("/teams/:teamId/branches/:branchId/semantic-conflicts", (req, res) => {
    const teamId = param(req.params.teamId), branchId = param(req.params.branchId);
    runtime.history.branch(teamId, branchId);
    res.json(semanticConflicts(store, teamId, branchId));
  });
  router.get("/teams/:teamId/branches/:branchId/outcome", (req, res) => {
    const teamId = param(req.params.teamId), branchId = param(req.params.branchId);
    runtime.history.branch(teamId, branchId);
    const input = parse(z.object({ requirementId: key.optional() }).strict(), req.query);
    const requirement = input.requirementId
      ? store.get<import("../runtime/core/types.js").Requirement>("requirements", teamId, input.requirementId)
      : store.currentOutcome(teamId, branchId);
    if (requirement && requirement.outcome?.branchId !== branchId) throw notFound();
    if (!requirement) { res.json(null); return; }
    const runs = store.list<Run>("runs", teamId)
      .filter(run => runtime.history.forRun(run).id === branchId &&
        store.get<import("../runtime/core/types.js").Requirement>("requirements", teamId, run.requirementId).outcomeRequirementId === requirement.id);
    const workflows = runs.flatMap(run => {
        const view = runtime.workflows.view(run);
        return view ? [{ ...view, sourceMessageId: run.sourceMessageId, conversationId: run.conversationId, runState: run.state }] : [];
      }).reverse();
    const runIds = new Set(runs.map(run => run.id));
    const conflicts = semanticConflicts(store, teamId, branchId).filter(issue => runIds.has(issue.runId));
    res.json({ ...requirement, workflows, ...(conflicts.length ? { semanticConflicts: conflicts } : {}) });
  });
  router.get("/teams/:teamId/runs/:runId/workflow", (req, res) => {
    const run = store.get<Run>("runs", param(req.params.teamId), param(req.params.runId));
    const { revision } = parse(z.object({ revision: z.coerce.number().int().positive().optional() }).strict(), req.query);
    const view = runtime.workflows.view(run, revision);
    if (revision !== undefined && !view) throw notFound();
    res.json(view);
  });
  router.get("/teams/:teamId/inline-edits/:editId", (req, res) => {
    res.json(runtime.inlineEdits.read(param(req.params.teamId), param(req.params.editId)));
  });
  router.post("/teams/:teamId/inline-edits/:editId/resume", (req, res) => {
    res.json(runtime.inlineEdits.resume(param(req.params.teamId), param(req.params.editId)));
  });
  router.get("/teams/:teamId/branches/:branchId/memory/revisions", (req, res) => {
    const input = parse(z.object({
      kind: memoryKind, key, before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    }).strict(), req.query);
    const pageSize = 20;
    const rows = runtime.memory.revisions(param(req.params.teamId), param(req.params.branchId), input.kind, input.key, input.before, pageSize + 1);
    const items = rows.slice(0, pageSize);
    res.json({ items, nextBefore: rows.length > pageSize ? items.at(-1)!.revision : null });
  });
  router.post("/teams/:teamId/branches/:branchId/memory", (req, res) => {
    const {clientRequestId, ...action} = parse(z.looseObject({ clientRequestId: z.string().uuid() }), req.body);
    const input = parse(memoryChangeInput, action);
    const teamId = param(req.params.teamId), branchId = param(req.params.branchId);
    res.json(store.once(`memory:${teamId}:${branchId}`, clientRequestId, { ...input, clientRequestId },
      () => runtime.memory.change(teamId, branchId, input)));
  });
  router.post(
    "/teams/:teamId/branches/:branchId/host-context/reset",
    (req, res) => {
      const input = parse(
        z.object({ expectedVersion: z.number().int().min(0) }).strict(),
        req.body,
      );
      res.json(
        runtime.hostContext.reset(
          param(req.params.teamId),
          param(req.params.branchId),
          input.expectedVersion,
        ),
      );
    },
  );
  router.get("/teams/:teamId/branches/:branchId/views", (req, res) => {
    const teamId = param(req.params.teamId),
      branchId = param(req.params.branchId);
    res.json(
      store.transaction(() => {
        const branch = runtime.history.branch(teamId, branchId);
        const runs = store
          .list<Run>("runs", teamId)
          .filter((r) => runtime.history.forRun(r).id === branchId);
        const runIds = new Set(runs.map((r) => r.id));
        const works = store
          .list<Work>("works", teamId)
          .filter((w) => runIds.has(w.runId));
        const nodes = store.db
          .prepare(
            "SELECT data FROM project_nodes WHERE team_id = ? AND json_extract(data, '$.branchId') = ? ORDER BY rowid",
          )
          .all(teamId, branchId)
          .map((row) => JSON.parse(String(row.data)));
        const exchanges = runtime.communication.exchanges(teamId, branchId);
        const cursor = Number(
          store.db
            .prepare(
              "SELECT max(sequence) AS sequence FROM runtime_events WHERE team_id = ?",
            )
            .get(teamId)?.sequence ?? 0,
        );
        const discussionSources = [
          ...new Set<string>(
            nodes.flatMap((n) => n.source.exchangeMessageIds ?? []),
          ),
        ].map((id) => {
          const message = store.get<any>("exchange_messages", teamId, id);
          return {
            messageId: id,
            exchangeId: message.exchangeId,
            sequence: message.sequence,
            workId: message.workId,
            contextNodeId: message.contextNodeId,
          };
        });
        return {
          cursor,
          branch,
          project: runtime.history.context(teamId, branchId),
          collaboration: {
            members: store
              .list<Member>("members", teamId)
              .filter(
                (m) =>
                  m.kind === "host" ||
                  (m.branchId ?? runtime.history.ensure(teamId).id) ===
                    branchId,
              ),
            works,
            exchanges: exchanges.map((e) => ({
              ...e,
              read: {
                initiator: runtime.communication.seen(e, e.initiatorId),
                recipient: runtime.communication.seen(e, e.recipientId),
              },
              latestMessage: runtime.communication.messages(e).at(-1),
            })),
          },
          history: {
            nodes,
            runs,
            discussionSources,
            workIds: works.map((w) => w.id),
            exchanges: exchanges.map((e) => ({
              id: e.id,
              originWorkId: e.originWorkId,
              topic: e.topic,
            })),
          },
          deliveries: store
            .list<HostDelivery>("deliveries", teamId)
            .filter((d) => d.branchId === branchId),
        };
      }),
    );
  });
  router.get("/teams/:teamId/exchanges/:exchangeId", (req, res) => {
    const exchange = store.get<TeamExchange>(
      "exchanges",
      param(req.params.teamId),
      param(req.params.exchangeId),
    );
    res.json({ exchange, messages: runtime.communication.messages(exchange) });
  });
  router.post("/teams/:teamId/deliveries/:deliveryId/release", (req, res) => {
    const body = parse(
      z.object({ clientRequestId: key, expectedContextVersion: key }).strict(),
      req.body,
    );
    const teamId = param(req.params.teamId),
      deliveryId = param(req.params.deliveryId);
    res.json(
      store.once(
        `delivery:${teamId}:${deliveryId}`,
        body.clientRequestId,
        body,
        () =>
          runtime.communication.deliver(
            teamId,
            deliveryId,
            body.expectedContextVersion,
          ),
      ),
    );
  });
  router.post("/connections/import", (req, res) => {
    const input = parse(
      z
        .object({
          format: z.enum([
            "codex",
            "claude-code",
            "pi",
            "deepseek-harness",
            "opencode",
          ]),
          content: z.string().min(1).max(200000),
          credentialEnv: credentialReference,
        })
        .strict(),
      req.body,
    );
    res.json(
      importConnection(input.format, input.content, input.credentialEnv),
    );
  });
  router.post("/connections/resolve", (req, res) => {
    const input = parse(
      z
        .object({
          connection: modelConnection,
          harness: z.string().min(1).max(64),
          model: z.string().min(1).max(200),
          access: z.enum(["read-only", "workspace-write"]),
        })
        .strict(),
      req.body,
    );
    res.json(
      resolveConnection(
        input.connection,
        input.harness,
        input.model,
        input.access,
      ),
    );
  });
  const param = (value: unknown) => parse(key, value);
  const cursor = (value: unknown) =>
    parse(
      z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      value ?? 0,
    );
  router.get("/teams/:teamId/branches", (req, res) =>
    res.json({ branches: runtime.history.branches(param(req.params.teamId)) }),
  );
  router.get(
    "/teams/:teamId/conversations/:conversationId/branch",
    (req, res) =>
      res.json(
        runtime.history.forConversation(
          param(req.params.teamId),
          param(req.params.conversationId),
        ),
      ),
  );
  router.get("/teams/:teamId/branches/:branchId/context", (req, res) =>
    res.json(
      runtime.history.context(
        param(req.params.teamId),
        param(req.params.branchId),
      ),
    ),
  );
  router.get("/teams/:teamId/branches/:branchId/document", (req, res) => {
    const context = runtime.history.context(
      param(req.params.teamId),
      param(req.params.branchId),
    );
    const document = context.documents.find(
      (d) => d.key === param(req.query.key),
    );
    if (!document) throw notFound();
    res.setHeader("X-Document-Revision", document.id);
    res.type("text/markdown").send(document.content);
  });
  router.get("/teams/:teamId/branches/:branchId/sync", (req, res) =>
    res.json({
      attempts: runtime.history.syncState(
        param(req.params.teamId),
        param(req.params.branchId),
      ),
    }),
  );
  router.get("/teams/:teamId/history", (req, res) =>
    res.json(
      runtime.history.timeline(
        param(req.params.teamId),
        cursor(req.query.after),
        parse(z.coerce.number().int().min(1).max(500), req.query.limit ?? 100),
      ),
    ),
  );
  router.get("/teams/:teamId/history/:nodeId", (req, res) =>
    res.json(
      runtime.history.detail(
        param(req.params.teamId),
        param(req.params.nodeId),
      ),
    ),
  );
  router.delete("/teams/:teamId/history/:nodeId", (req, res) =>
    res.json(runtime.history.deleteCheckpoint(param(req.params.teamId), param(req.params.nodeId))),
  );
  router.post("/teams/:teamId/branches/:branchId/definitions", (req, res) => {
    const teamId = param(req.params.teamId),
      branchId = param(req.params.branchId);
    const body = parse(
      z.object({ clientRequestId: key, definition: definitionInput }).strict(),
      req.body,
    );
    res.json(
      store.once(
        `definition:${teamId}:${branchId}`,
        body.clientRequestId,
        body,
        () =>
          runtime.history.publish(teamId, branchId, body.definition, {
            actor: "user",
          }),
      ),
    );
  });
  router.post("/teams/:teamId/branches/:branchId/checkpoints", (req, res) => {
    const teamId = param(req.params.teamId),
      branchId = param(req.params.branchId);
    const body = parse(
      z
        .object({
          clientRequestId: key,
          expectedHeadId: key,
          title: z.string().trim().min(1).max(160),
        })
        .strict(),
      req.body,
    );
    res.json(
      store.once(
        `checkpoint:${teamId}:${branchId}`,
        body.clientRequestId,
        body,
        () =>
          runtime.history.checkpoint(
            teamId,
            branchId,
            body.expectedHeadId,
            body.title,
          ),
      ),
    );
  });
  router.post("/teams/:teamId/branches/:branchId/selections", (req, res) => {
    const teamId = param(req.params.teamId),
      branchId = param(req.params.branchId);
    const body = parse(
      z
        .object({
          clientRequestId: key,
          expectedHeadId: key,
          title: z.string().trim().min(1).max(160),
          selections: z.array(selectionInput).min(1).max(30),
        })
        .strict(),
      req.body,
    );
    res.json(
      store.once(
        `selection:${teamId}:${branchId}`,
        body.clientRequestId,
        body,
        () =>
          runtime.history.select(
            teamId,
            branchId,
            body.expectedHeadId,
            body.selections,
            body.title,
          ),
      ),
    );
  });
  router.post("/teams/:teamId/branches", (req, res) => {
    const teamId = param(req.params.teamId);
    const body = parse(
      z
        .object({
          clientRequestId: key,
          fromNodeId: key,
          name: z.string().trim().min(1).max(160),
          selections: z.array(selectionInput).max(30).default([]),
        })
        .strict(),
      req.body,
    );
    res
      .status(201)
      .json(
        store.once(`fork:${teamId}`, body.clientRequestId, body, () =>
          runtime.history.fork(
            teamId,
            body.fromNodeId,
            body.name,
            body.selections,
          ),
        ),
      );
  });
  router.post("/harness-packages/preview", (req, res) => {
    const input = parse(z.object({ manifest: z.unknown() }).strict(), req.body);
    try {
      const manifest = validateManifest(input.manifest);
      const issues = contractIssues(manifest);
      res.json({
        id: manifest.id, name: manifest.name, packageVersion: manifest.packageVersion,
        status: issues.length ? "limited" : "unverified",
        issues, requiredChecks: completeChecks,
      });
    } catch (error) {
      throw badRequest("invalid_harness_manifest", error instanceof Error ? error.message : "Invalid Harness manifest.");
    }
  });
  router.get("/harnesses", (_req, res) =>
    res.json({
      harnesses: [...runtime.harnesses.values()].map((h) => {
        const manifest = harnessManifest(h.id);
        const missing = memberPermissionChoices(h).filter(option => !option.available).map(option => option.label);
        const issues = [
          ...(manifest?.models.nativeOnly ? ["Shared model connections are unavailable."] : []),
          ...missing,
        ];
        return {
          id: h.id, name: manifest?.name ?? h.id, manifest: manifest ?? null, capabilities: h.capabilities,
          admission: {
            status: h.capabilities.fullIntegrationVerified === true ? "complete" : issues.length ? "limited" : "unverified",
            issues,
          },
        };
      }),
    }),
  );
  router.post("/harnesses/:harnessId/check", async (req, res) => {
    const harness = runtime.harnesses.get(param(req.params.harnessId));
    if (!harness) throw notFound();
    res.json(
      runtime.catalog.observeHarness(harness.id, await harness.inspect()),
    );
  });
  router.get("/harnesses/:harnessId/installation", async (req, res) => {
    res.json(await harnessManagement.status(param(req.params.harnessId), req.query.updates !== "false", req.query.refresh === "true"));
  });
  router.post("/harnesses/:harnessId/install", async (req, res) => {
    parse(z.object({}).strict(), req.body);
    res.status(202).json(await harnessManagement.install(param(req.params.harnessId)));
  });
  // POST requires the local control token, including reads of temporary login
  // URLs/codes. These must never be cached or put in the public runtime catalog.
  router.post("/harnesses/:harnessId/subscription/:action", async (req, res) => {
    const id = param(req.params.harnessId);
    if (id === "antigravity") {
      res.setHeader("Cache-Control", "no-store");
      const action = param(req.params.action);
      if (action === "cancel") {
        const input = parse(z.object({ loginId: z.string().uuid() }).strict(), req.body);
        return res.json(await antigravityAccounts.cancel(input.loginId));
      }
      parse(z.object({}).strict(), req.body);
      if (action === "status") return res.json(await antigravityAccounts.status());
      if (action === "start") return res.json(await antigravityAccounts.start());
      if (action === "poll") return res.json(antigravityAccounts.poll());
      throw notFound();
    }
    if (!supportsSubscription(id)) throw notFound();
    res.setHeader("Cache-Control", "no-store");
    const action = param(req.params.action);
    if (action === "status" || action === "check-model") {
      const input = parse(z.object({ model: z.string().trim().min(1).max(200).nullable().default(null) }).strict(), req.body);
      return res.json(action === "status" ? await subscriptionAccounts.status(id, input.model) : await subscriptionAccounts.checkModel(id, input.model));
    }
    if (action === "start" || action === "poll") {
      parse(z.object({}).strict(), req.body);
      return res.json(action === "start" ? await subscriptionAccounts.start(id) : subscriptionAccounts.login(id));
    }
    if (action === "cancel") {
      const input = parse(z.object({ loginId: z.string().uuid() }).strict(), req.body);
      return res.json(await subscriptionAccounts.cancel(id, input.loginId));
    }
    if (action === "code") {
      const input = parse(z.object({ loginId: z.string().uuid(), code: z.string().min(1).max(4096) }).strict(), req.body);
      return res.json(subscriptionAccounts.submitCode(id, input.loginId, input.code));
    }
    throw notFound();
  });
  router.get("/teams/:teamId/runtime", (req, res) =>
    res.json(runtime.state(param(req.params.teamId))),
  );
  router.put("/teams/:teamId/runtime", (req, res) => {
    const input = parse(runtimeSettings, req.body);
    if (!path.isAbsolute(input.workspace))
      throw badRequest(
        "invalid_workspace",
        "Select an absolute workspace directory.",
      );
    runtime.validateConfig(input.config);
    const { expectedVersion, ...settings } = input;
    res.json(
      store.configure(param(req.params.teamId), settings, expectedVersion),
    );
  });
  router.post("/teams/:teamId/members", (req, res) => {
    const input = parse(memberInput.extend({ clientRequestId: key,
      permissionPreset: memberPermissionPreset.or(z.literal("team-default")).optional(),
      expectedPolicyVersion: z.number().int().min(0).optional() }), req.body);
    const teamId = param(req.params.teamId);
    res
      .status(201)
      .json(
        store.once(`member:${teamId}`, input.clientRequestId, input, () => {
          if (input.permissionPreset === "team-default" && input.expectedPolicyVersion !== undefined &&
              runtime.catalog.capabilities.read(teamId).version !== input.expectedPolicyVersion)
            throw conflict("version_conflict", "Team permission policy changed. Review the current default before creating a member.");
          const config = input.permissionPreset ? runtime.memberPermissions.configuration(teamId,input.config,input.permissionPreset) : input.config;
          runtime.validateConfig(config);
          return store.createMember(
            teamId,
            input.name,
            input.responsibility,
            config,
          );
        }),
      );
  });
  router.delete("/teams/:teamId/members/:memberId", (req, res) => {
    const member = runtime.removeMember(param(req.params.teamId), param(req.params.memberId));
    res.json({ id: member.id, removedAt: member.removedAt });
  });
  router.delete("/teams/:teamId/members/:memberId/entry", (req,res) => {
    const input = parse(z.object({ expectedRemovedAt: z.string().min(1).max(100) }).strict(), req.body);
    const member = store.purgeMemberEntry(param(req.params.teamId), param(req.params.memberId), input.expectedRemovedAt);
    runtime.memberPermissions.cancel(member.teamId, member.id);
    res.json({ id: member.id, purgedAt: member.purgedAt });
  });
  router.patch("/teams/:teamId/members/:memberId", (req, res) => {
    const teamId = param(req.params.teamId);
    const input = parse(memberInput, req.body);
    runtime.validateConfig(input.config);
    const member = store.activeMember(teamId, param(req.params.memberId));
    if (member.kind === "host")
      throw badRequest(
        "host_configuration",
        "Change Host configuration through Team runtime settings.",
      );
    if (
      store
        .list<Work>("works", teamId)
        .some(
          (w) =>
            w.memberId === member.id &&
            [
              "queued",
              "waiting",
              "running",
              "stopping",
              "recovery_required",
            ].includes(w.status),
        )
    )
      throw conflict(
        "member_busy",
        "Finish or stop this member’s current work before changing its configuration.",
      );
    store.transaction(() => {
      if (member.config.harness !== input.config.harness || member.config.access !== input.config.access || !isDeepStrictEqual(member.config.permissions,input.config.permissions))
        member.permissionVersion = (member.permissionVersion ?? 1) + 1;
      Object.assign(member, input);
      delete member.selection;
      delete member.selectionSource;
      member.allocationVersion = (member.allocationVersion ?? 1) + 1;
      store.save("members", member);
      store.event(teamId, "member.updated", { memberId: member.id });
    });
    res.json(member);
  });
  router.put("/teams/:teamId/members/:memberId/session-longevity", (req, res) => {
    const teamId = param(req.params.teamId), memberId = param(req.params.memberId);
    const input = parse(z.object({ expectedVersion: z.number().int().min(1), mode: z.enum(["standard", "high-efficiency"]).nullable() }).strict(), req.body);
    res.json(store.transaction(() => {
      const member = store.activeMember(teamId, memberId);
      if (member.kind === "host") throw badRequest("host_configuration", "Change the Host session policy through Team runtime settings.");
      const current = member.allocationVersion ?? 1;
      if (current !== input.expectedVersion) throw conflict("version_conflict", "Member settings changed. Read them before updating.");
      if ((member.sessionLongevityMode ?? null) !== input.mode) {
        if (input.mode === null) delete member.sessionLongevityMode;
        else member.sessionLongevityMode = input.mode;
        member.allocationVersion = current + 1;
        store.save("members", member);
        store.event(teamId, "member.updated", { memberId, sessionLongevityMode: input.mode });
      }
      return { memberId, configurationVersion: member.allocationVersion ?? current, mode: input.mode };
    }));
  });
  router.get("/teams/:teamId/branches/:branchId/works/:workId/candidate-review", (req, res) => {
    const selection = parse(z.union([
      z.object({ nodeId: key }).strict(),
      z.object({ candidateId: key }).strict(),
      z.object({ reviewWorkId: key }).strict(),
      z.object({ producerAttemptId: key }).strict(),
      z.object({}).strict(),
    ]), req.query);
    res.setHeader("Cache-Control", "no-store");
    res.json(candidateReview(runtime, parse(key, req.params.teamId), parse(key, req.params.branchId),
      parse(key, req.params.workId), selection));
  });
  router.get("/teams/:teamId/works/:workId", (req, res) => {
    const teamId = param(req.params.teamId),
      work = store.get<Work>("works", teamId, param(req.params.workId));
    res.json({
      work,
      attempts: store
        .list<Attempt>("attempts", teamId)
        .filter((a) => a.workId === work.id)
        .map((a) => ({ ...a, allocation: attemptAllocation(a) })),
      artifacts: store
        .currentArtifacts(work)
        .map(({ content: _content, ...rest }) => rest),
    });
  });
  router.post("/teams/:teamId/works/:workId/stop", async (req, res) =>
    res.json(
      await runtime.stop(param(req.params.teamId), param(req.params.workId)),
    ),
  );
  router.post("/teams/:teamId/works/:workId/reconcile", async (req, res) => {
    const teamId = param(req.params.teamId), workId = param(req.params.workId);
    if (req.body?.expectedRevision !== undefined) {
      const input = parse(z.object({ expectedRevision: z.number().int().positive() }).strict(), req.body);
      if (store.get<Work>("works", teamId, workId).revision !== input.expectedRevision)
        throw conflict("version_conflict", "Work changed; reload before recovering.");
    }
    res.json(await runtime.reconcile(teamId, workId));
  });
  router.post("/teams/:teamId/works/:workId/publication/recover", (req, res) => {
    const input = parse(z.object({ expectedRevision: z.number().int().positive() }).strict(), req.body);
    res.json(runtime.records.recoverPublication(param(req.params.teamId), param(req.params.workId), input.expectedRevision));
  });
  router.get("/teams/:teamId/works/:workId/publication/retention", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(runtime.records.previewPublicationRetention(param(req.params.teamId), param(req.params.workId)));
  });
  router.post("/teams/:teamId/works/:workId/publication/retention", (req, res) => {
    const input = parse(z.object({ expectedRevision: z.number().int().positive(),
      expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict(), req.body);
    const work = runtime.records.keepCurrentPublication(param(req.params.teamId), param(req.params.workId),
      input.expectedRevision, input.expectedFingerprint);
    res.json({ workId: work.id, revision: work.revision, state: work.publication?.state });
  });
  router.get("/teams/:teamId/works/:workId/subspaces/recovery", (req, res) => {
    res.json(runtime.subworkspaces.recovery(param(req.params.teamId), param(req.params.workId)));
  });
  router.post("/teams/:teamId/works/:workId/subspaces/:subspaceId/recover", (req, res) => {
    const body = req.body;
    const legacy = body === undefined || body && typeof body === "object" && !Array.isArray(body) && !Object.keys(body).length;
    const action = parse(z.discriminatedUnion("action", [
      z.object({ action: z.literal("resume") }).strict(),
      z.object({ action: z.literal("rollback"), expectedRevision: z.number().int().positive(),
        expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
    ]), legacy ? { action: "resume" } : body);
    const teamId = param(req.params.teamId), workId = param(req.params.workId), id = param(req.params.subspaceId);
    res.json(action.action === "rollback"
      ? runtime.subworkspaces.rollback(teamId, workId, id, action.expectedRevision, action.expectedFingerprint)
      : runtime.subworkspaces.resume(teamId, workId, id));
  });
  router.post("/teams/:teamId/works/:workId/retry", async (req, res) => {
    const input = parse(
      z.object({ expectedRevision: z.number().int().positive(), config: executionConfig.optional(), fromAllocationList: z.literal(true).optional() }).strict(),
      req.body,
    );
    if (input.fromAllocationList) {
      requireResourcePanel();
      requireAllocationTask(store, param(req.params.teamId), param(req.params.workId));
    }
    res.json(
      await runtime.retryAfterRecovery(
        param(req.params.teamId),
        param(req.params.workId),
        input.expectedRevision, input.config,
      ),
    );
  });
  router.post("/teams/:teamId/works/:workId/review", (req, res) => {
    const input = parse(z.object({
      clientRequestId: z.string().uuid(),
      expectedRevision: z.number().int().positive(),
      reviewerMemberId: key,
      instructions: z.string().trim().min(1).max(20000),
      executionRequirements: executionRequirements.optional(),
    }).strict(), req.body);
    res.json(runtime.requestReview(param(req.params.teamId), param(req.params.workId), input));
  });
  router.post("/teams/:teamId/runs/:runId/pause", async (req, res) => {
    const teamId = param(req.params.teamId),
      run = store.get<Run>("runs", teamId, param(req.params.runId));
    if (!["active", "paused"].includes(run.state))
      throw conflict("invalid_state", "Only active work can be paused.");
    if (run.state !== "paused")
      store.transaction(() => {
        run.pausedWorkIds = store
          .list<Work>("works", teamId)
          .filter(
            (w) =>
              w.runId === run.id &&
              ["queued", "waiting", "running"].includes(w.status) &&
              !(w.status === "waiting" && w.continuation?.interfaceConflict),
          )
          .map((w) => w.id);
        run.state = "paused";
        store.save("runs", run);
        store.event(teamId, "run.paused", {
          runId: run.id,
          workIds: run.pausedWorkIds,
        });
      });
    await Promise.all(
      (run.pausedWorkIds ?? []).map((id) =>
        runtime.stop(teamId, id, "Paused with the run."),
      ),
    );
    res.json(runtime.state(teamId));
  });
  router.post("/teams/:teamId/runs/:runId/resume", async (req, res) =>
    res.json(await runtime.resumeRun(param(req.params.teamId), param(req.params.runId))),
  );
  router.get("/teams/:teamId/artifact-versions/:artifactId", (req, res) =>
    res.json(
      store.get<ArtifactVersion>(
        "artifacts",
        param(req.params.teamId),
        param(req.params.artifactId),
      ),
    ),
  );
  router.get("/teams/:teamId/events", (req, res) => {
    const teamId = param(req.params.teamId),
      after = cursor(req.query.after);
    const limit = parse(
      z.coerce.number().int().min(1).max(500),
      req.query.limit ?? 200,
    );
    const events = store.events(teamId, after, limit);
    res.json({ events, nextCursor: events.at(-1)?.sequence ?? after });
  });
  router.get("/teams/:teamId/events/stream", (req, res) => {
    const teamId = param(req.params.teamId);
    let after = cursor(req.headers["last-event-id"] ?? req.query.after);
    store.events(teamId, after, 1);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    let writable = true, closed = false, scheduled = false;
    const schedule = () => {
      if (closed || scheduled) return;
      scheduled = true;
      setImmediate(() => { scheduled = false; if (!closed) send(); });
    };
    const send = () => {
      if (runtime.isClosing) {
        res.end();
        return;
      }
      if (!writable) return;
      const events = store.events(teamId, after, 100);
      for (const event of events) {
        writable = res.write(
          `id: ${event.sequence}\nevent: team\ndata: ${JSON.stringify(event)}\n\n`,
        );
        after = event.sequence;
        if (!writable) break;
      }
      if (writable && events.length === 100) schedule();
    };
    const unsubscribe = store.changes.subscribe(schedule);
    const tick = setInterval(send, 5000),
      heartbeat = setInterval(() => {
        if (writable) writable = res.write(": keepalive\n\n");
      }, 15000);
    tick.unref();
    heartbeat.unref();
    res.on("drain", () => {
      writable = true;
      send();
    });
    res.on("close", () => {
      closed = true;
      unsubscribe();
      clearInterval(tick);
      clearInterval(heartbeat);
    });
    send();
  });
  return router;
}

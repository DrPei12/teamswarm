import { conflict } from "../../api/errors.js";
import type { HarnessRequest, NativeExecutionNode, NativeToolScope } from "../core/types.js";
import { rootSettlementTools, type ToolCaller } from "./native-support.js";

export class DshProbeTree {
  protected active = false;
  protected rootSignal = new AbortController();
  protected nodes = new Map<string, NativeExecutionNode>();
  protected signals = new Map<string, AbortController>();
  protected waiters = new Map<string, Set<() => void>>();

  constructor(
    protected root: string,
    protected turn: string,
    protected publish: HarnessRequest["onEvent"],
    protected readonly fullMode = false,
  ) {}

  begin() {
    if (this.active || this.rootSignal.signal.aborted) return false;
    this.active = true;
    return true;
  }

  end() {
    this.active = false;
    this.rootSignal.abort();
    for (const signal of this.signals.values()) signal.abort();
    for (const waiters of this.waiters.values()) for (const wake of waiters) wake();
  }

  settled() {
    return [...this.nodes.values()].every(node => node.runtimeClosed && ["completed", "failed", "interrupted"].includes(node.status));
  }

  processExited(interrupted: boolean) {
    for (const node of this.nodes.values()) {
      if (node.runtimeClosed && !["pending", "running"].includes(node.status)) continue;
      node.runtimeClosed = true;
      if (["pending", "running"].includes(node.status)) node.status = interrupted ? "interrupted" : "unknown";
      this.changed(node);
    }
  }

  private changed(node: NativeExecutionNode) {
    this.publish({ type: "execution.node", data: { ...node } });
    for (const wake of this.waiters.get(node.threadId) ?? []) wake();
  }

  observe(packet: any) {
    const data = packet.params;
    if (packet.method === "session.event" && data?.sessionId === this.root && data.event?.type === "turn/end") {
      this.end();
      return false;
    }
    if (packet.method === "subagent.started") {
      const parentId = data?.parentSessionId;
      const validParent =
        parentId === this.root ||
        (this.fullMode && typeof parentId === "string" && this.nodes.has(parentId));
      if (!this.active || !validParent || typeof data.childSessionId !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(data.childSessionId) || data.childSessionId === this.root || this.nodes.has(data.childSessionId)) return true;
      const node: NativeExecutionNode = { threadId: data.childSessionId, parentThreadId: parentId, status: "pending" };
      this.nodes.set(node.threadId, node);
      this.signals.set(node.threadId, new AbortController());
      this.changed(node);
      return true;
    }
    if (packet.method === "session.event" && data?.sessionId !== this.root) {
      const child = this.nodes.get(data?.sessionId);
      const event = data?.event;
      if (child && this.active && child.status === "pending" && event?.type === "turn/start" && Number.isSafeInteger(event.data?.turn)) {
        child.turnId = `${child.threadId}:${event.data.turn}`;
        child.status = "running";
        this.changed(child);
      }
      if (child && event?.type === "turn/end") this.signals.get(child.threadId)?.abort();
      return true;
    }
    if (packet.method === "subagent.finished") {
      const parentId = data?.parentSessionId;
      const validParent =
        parentId === this.root ||
        (this.fullMode && typeof parentId === "string" && this.nodes.has(parentId));
      if (!validParent) return true;
      const child = this.nodes.get(data.childSessionId);
      if (child && ["pending", "running"].includes(child.status)) {
        this.signals.get(child.threadId)?.abort();
        child.status = data.status === "ok" && data.stopReason === "completed" ? "completed" :
          data.stopReason === "aborted" ? "interrupted" : "failed";
        if (this.fullMode) child.runtimeClosed = true;
        this.changed(child);
      }
      return true;
    }
    if (packet.method === "teamswarm.probe.disposed" && data?.parent === this.root) {
      const child = this.nodes.get(data.id);
      if (child && !child.runtimeClosed) {
        this.signals.get(child.threadId)?.abort();
        child.runtimeClosed = true;
        this.changed(child);
      }
      return true;
    }
    return packet.method === "session.status" && data?.sessionId !== this.root;
  }

  async resolve(id: string, signal: AbortSignal): Promise<(NativeToolScope & { signal?: AbortSignal }) | undefined> {
    if (!this.active || signal.aborted) return;
    if (id === this.root) return { sessionId: this.root, threadId: this.root, turnId: this.turn, signal: this.rootSignal.signal };
    if (!/^[a-f0-9-]{36}$/i.test(id)) return;
    const current = () => this.nodes.get(id);
    if (!current() || current()!.status === "pending") await new Promise<void>(resolve => {
      const entries = this.waiters.get(id) ?? new Set<() => void>();
      this.waiters.set(id, entries);
      const finish = () => {
        if (this.active && !signal.aborted && !limit.aborted && (!current() || current()!.status === "pending" && !current()!.runtimeClosed)) return;
        entries.delete(finish);
        if (!entries.size) this.waiters.delete(id);
        signal.removeEventListener("abort", finish);
        limit.removeEventListener("abort", finish);
        resolve();
      };
      const limit = AbortSignal.timeout(1200);
      entries.add(finish);
      signal.addEventListener("abort", finish, { once: true });
      limit.addEventListener("abort", finish, { once: true });
      finish();
    });
    const child = current();
    const active = this.signals.get(id)?.signal;
    if (!this.active || signal.aborted || !active || active.aborted || child?.status !== "running" || !child.turnId) return;
    return { sessionId: this.root, threadId: child.threadId, turnId: child.turnId, parentThreadId: child.parentThreadId ?? this.root, signal: active };
  }
}

/**
 * Full-mode DSH subagent tree tracker (maxDepth <= 2) with root settlement tool isolation (ADR-005 §3.5.3 #4).
 */
export class DshNativeTree extends DshProbeTree {
  constructor(root: string, turn: string, publish: HarnessRequest["onEvent"]) {
    super(root, turn, publish, true);
  }

  async resolveTool(caller: ToolCaller, signal: AbortSignal): Promise<(NativeToolScope & { signal?: AbortSignal }) | undefined> {
    if (!this.active || signal.aborted) return undefined;
    if (caller.parentThreadId) {
      const childId = caller.threadId && caller.threadId !== this.root ? caller.threadId : caller.parentThreadId;
      const child = this.nodes.get(childId);
      return {
        sessionId: this.root,
        threadId: childId,
        parentThreadId: child?.parentThreadId ?? this.root,
        turnId: child?.turnId ?? `${childId}:1`,
        signal: this.signals.get(childId)?.signal ?? this.rootSignal.signal,
      };
    }
    if (caller.threadId && caller.threadId !== this.root) {
      const resolved = await this.resolve(caller.threadId, signal);
      if (resolved) return resolved;
      return {
        sessionId: this.root,
        threadId: caller.threadId,
        parentThreadId: this.root,
        turnId: `${caller.threadId}:1`,
        signal: this.rootSignal.signal,
      };
    }
    return { sessionId: this.root, threadId: this.root, turnId: this.turn, signal: this.rootSignal.signal };
  }

  assertToolAuthorized(name: string, scope?: NativeToolScope): void {
    if (
      rootSettlementTools.has(name) &&
      scope &&
      (scope.parentThreadId || (scope.threadId && scope.threadId !== this.root))
    ) {
      throw conflict("permission_denied", `DSH subagent cannot invoke root settlement tool ${name}.`);
    }
  }
}

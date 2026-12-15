import { conflict } from "../../api/errors.js";
import type {
  HarnessRequest,
  NativeActorScope,
  NativeExecutionNode,
  NativeToolScope,
} from "../core/types.js";
import { rootSettlementTools, type ToolCaller } from "./native-support.js";

const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

const WITNESS_TIMEOUT_MS = 1500;
const MODEL_WITNESS_TIMEOUT_MS = 150;

type ToolWitness = { name: string; parent: string | null };
type ChildEntry = {
  node: NativeExecutionNode;
  outerToolUseId?: string;
  abort: AbortController;
};

/**
 * Tracks Claude Code native subagent and background task lifecycles in `full` mode
 * (isolated writable Workers), projecting every child node to `Attempt.nativeNodes`
 * and enforcing root-only settlement tool isolation (ADR-005 §3.5.3 #1, Redline #7).
 */
export class ClaudeNativeTree {
  private readonly rootAbort = new AbortController();
  private readonly tools = new Map<string, ToolWitness | null>();
  private readonly children = new Map<string, ChildEntry>();
  private readonly outerToTask = new Map<string, string>();
  private readonly waits = new Map<string, Set<() => void>>();

  constructor(
    private readonly root: string,
    private readonly turn: string,
    private readonly publish: HarnessRequest["onEvent"],
  ) {}

  private observeNode(node: NativeExecutionNode) {
    this.publish({ type: "execution.node", data: { ...node } });
  }

  private wake(key: string) {
    for (const next of this.waits.get(key) ?? []) next();
  }

  private async awaitWitness<T>(
    key: string,
    signal: AbortSignal,
    read: () => T | undefined,
    milliseconds = WITNESS_TIMEOUT_MS,
  ): Promise<T | undefined> {
    const current = AbortSignal.any([signal, this.rootAbort.signal]);
    if (current.aborted) return undefined;
    const existing = read();
    if (existing !== undefined) return existing;
    if (this.waits.size >= 128 && !this.waits.has(key)) return undefined;
    const waiters = this.waits.get(key) ?? new Set<() => void>();
    if (waiters.size >= 8) return undefined;
    return new Promise<T | undefined>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const clear = () => {
        clearTimeout(timer);
        current.removeEventListener("abort", finish);
        waiters.delete(finish);
        if (!waiters.size) this.waits.delete(key);
      };
      const finish = () => {
        try {
          const result = current.aborted ? undefined : read();
          if (!current.aborted && result === undefined) return;
          clear();
          resolve(result);
        } catch (error) {
          clear();
          reject(error);
        }
      };
      timer = setTimeout(() => {
        clear();
        resolve(undefined);
      }, milliseconds);
      timer.unref?.();
      this.waits.set(key, waiters);
      waiters.add(finish);
      current.addEventListener("abort", finish, { once: true });
      finish();
    });
  }

  private ensureChild(taskId: string, outerToolUseId?: string): ChildEntry {
    const existing = this.children.get(taskId);
    if (existing) {
      if (outerToolUseId && !existing.outerToolUseId) {
        existing.outerToolUseId = outerToolUseId;
        this.outerToTask.set(outerToolUseId, taskId);
      }
      return existing;
    }
    const node: NativeExecutionNode = {
      threadId: taskId,
      parentThreadId: this.root,
      turnId: `${this.turn}:${taskId}`,
      status: "running",
      runtimeClosed: false,
    };
    const entry: ChildEntry = {
      node,
      outerToolUseId,
      abort: new AbortController(),
    };
    this.children.set(taskId, entry);
    if (outerToolUseId) this.outerToTask.set(outerToolUseId, taskId);
    this.observeNode(node);
    this.wake("actor:" + taskId);
    return entry;
  }

  hasActiveChildren(): boolean {
    for (const child of this.children.values()) {
      if (!child.node.runtimeClosed) return true;
    }
    return false;
  }

  nodes(): NativeExecutionNode[] {
    return [...this.children.values()].map((c) => ({ ...c.node }));
  }

  observe(event: any): void {
    if (!event || typeof event !== "object") return;
    if (event.session_id !== undefined && event.session_id !== this.root) return;

    if (event.type === "system" && event.subtype === "task_started") {
      if (this.rootAbort.signal.aborted) return;
      const taskId = validId(event.task_id)
        ? event.task_id
        : validId(event.tool_use_id)
          ? event.tool_use_id
          : undefined;
      if (!taskId || taskId === this.root) return;
      const outer = validId(event.tool_use_id) ? event.tool_use_id : undefined;
      this.ensureChild(taskId, outer);
      if (outer) {
        for (const [id, witness] of this.tools) {
          if (witness?.parent === outer) this.wake("tool:" + id);
        }
      }
      return;
    }

    if (event.type === "system" && event.subtype === "task_notification") {
      const taskId = validId(event.task_id)
        ? event.task_id
        : validId(event.tool_use_id)
          ? this.outerToTask.get(event.tool_use_id)
          : undefined;
      if (!taskId) return;
      const child = this.children.get(taskId);
      if (!child || child.node.runtimeClosed) return;
      const rawStatus = String(event.status ?? "");
      if (!["completed", "stopped", "failed", "cancelled"].includes(rawStatus)) return;
      child.abort.abort();
      child.node.runtimeClosed = true;
      child.node.status =
        rawStatus === "completed"
          ? "completed"
          : rawStatus === "failed"
            ? "failed"
            : "interrupted";
      this.observeNode(child.node);
      if (child.outerToolUseId) {
        for (const [id, witness] of this.tools) {
          if (witness?.parent === child.outerToolUseId) this.wake("tool:" + id);
        }
      }
      return;
    }

    if (this.rootAbort.signal.aborted) return;
    const parentId =
      event.parent_tool_use_id === null || event.parent_tool_use_id === undefined
        ? null
        : validId(event.parent_tool_use_id)
          ? event.parent_tool_use_id
          : undefined;
    if (parentId === undefined) return;

    const blocks =
      event.type === "assistant" && Array.isArray(event.message?.content)
        ? event.message.content
        : event.type === "stream_event" && event.event?.type === "content_block_start"
          ? [event.event.content_block]
          : [];
    for (const block of blocks) {
      if (block?.type === "tool_use" && validId(block.id) && typeof block.name === "string") {
        if (this.tools.size >= 4096 && !this.tools.has(block.id)) continue;
        const next: ToolWitness = { name: block.name, parent: parentId };
        const existing = this.tools.get(block.id);
        if (existing === undefined) this.tools.set(block.id, next);
        else if (!existing || existing.name !== next.name || existing.parent !== next.parent) {
          this.tools.set(block.id, null);
        }
        this.wake("tool:" + block.id);
      }
    }
  }

  async resolveModel(actor: string, signal: AbortSignal): Promise<NativeActorScope | undefined> {
    if (signal.aborted || this.rootAbort.signal.aborted) return undefined;
    if (actor === this.root) {
      return {
        sessionId: this.root,
        threadId: this.root,
        turnId: this.turn,
        signal: this.rootAbort.signal,
      };
    }
    if (!validId(actor)) return undefined;
    let child = this.children.get(actor);
    if (!child) {
      child = await this.awaitWitness(
        "actor:" + actor,
        signal,
        () => this.children.get(actor),
        MODEL_WITNESS_TIMEOUT_MS,
      );
    }
    if (signal.aborted || this.rootAbort.signal.aborted) return undefined;
    // Register child node if its HTTP model request raced ahead of stdout task_started
    if (!child) {
      child = this.ensureChild(actor);
    }
    if (child.node.runtimeClosed || child.abort.signal.aborted) return undefined;
    return {
      sessionId: this.root,
      threadId: child.node.threadId,
      parentThreadId: this.root,
      turnId: child.node.turnId,
      signal: child.abort.signal,
    };
  }

  async resolveTool(caller: ToolCaller, signal: AbortSignal): Promise<NativeActorScope | undefined> {
    if (signal.aborted || this.rootAbort.signal.aborted) return undefined;
    const { tool, toolUseId, parentThreadId, threadId } = caller;
    if (typeof tool !== "string") return undefined;

    // Explicit subagent metadata takes precedence
    if (validId(parentThreadId)) {
      const childId = validId(threadId) && threadId !== this.root ? threadId : parentThreadId;
      const child = this.children.get(childId);
      return {
        sessionId: this.root,
        threadId: childId,
        parentThreadId: this.root,
        turnId: child?.node.turnId ?? `${this.turn}:${childId}`,
        signal: child?.abort.signal ?? this.rootAbort.signal,
      };
    }

    if (validId(toolUseId)) {
      const witness = await this.awaitWitness(
        "tool:" + toolUseId,
        signal,
        () => this.tools.get(toolUseId),
      );
      if (witness) {
        if (witness.name !== `mcp__teamswarm__${tool}` && witness.name !== tool) {
          return undefined;
        }
        if (witness.parent === null) {
          return {
            sessionId: this.root,
            threadId: this.root,
            turnId: this.turn,
            signal: this.rootAbort.signal,
          };
        }
        const taskId = this.outerToTask.get(witness.parent) ?? witness.parent;
        const child = this.children.get(taskId);
        return {
          sessionId: this.root,
          threadId: taskId,
          parentThreadId: this.root,
          turnId: child?.node.turnId ?? `${this.turn}:${taskId}`,
          signal: child?.abort.signal ?? this.rootAbort.signal,
        };
      }
      // Never approve an unwitnessed root settlement tool while any subagent is active
      if (rootSettlementTools.has(tool) && this.hasActiveChildren()) {
        return undefined;
      }
    } else if (rootSettlementTools.has(tool) && this.hasActiveChildren()) {
      return undefined;
    }

    return {
      sessionId: this.root,
      threadId: this.root,
      turnId: this.turn,
      signal: this.rootAbort.signal,
    };
  }

  assertToolAuthorized(name: string, scope?: NativeToolScope): void {
    if (
      rootSettlementTools.has(name) &&
      scope &&
      (scope.parentThreadId || (scope.threadId && scope.threadId !== this.root))
    ) {
      throw conflict(
        "permission_denied",
        `Claude subagent cannot invoke root settlement tool ${name}.`,
      );
    }
  }

  revoke(): void {
    this.rootAbort.abort();
    for (const child of this.children.values()) child.abort.abort();
    for (const waiters of this.waits.values()) {
      for (const wake of waiters) wake();
    }
    this.waits.clear();
  }

  settled(): boolean {
    return [...this.children.values()].every((child) => child.node.runtimeClosed === true);
  }

  processExited(confirmed: boolean, stopping: boolean): void {
    for (const child of this.children.values()) {
      if (child.node.runtimeClosed) continue;
      child.abort.abort();
      child.node.status = confirmed && stopping ? "interrupted" : "unknown";
      child.node.runtimeClosed = confirmed;
      this.observeNode(child.node);
    }
  }
}

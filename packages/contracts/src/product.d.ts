import type { ContextWindowPlan, ContextWindowPreset } from "./context-window";
import type {
  RuntimeSettings,
  ExecutionConfig,
  Work,
  Run,
  Attempt,
  ModelRequestReceipt,
  ProjectNode,
  ProjectBranch,
  ProjectDocument,
  TeamExchange,
  TeamExchangeMessage,
} from "./runtime";
export type { ProjectNode, ProjectBranch, ProjectDocument } from "./runtime";
import type { AllocationDecisionRecord, ResourceSelection } from "./allocation";
export type TeamExecution = {
  host?: { nextContextWindow?: ContextWindowPlan; config: ExecutionConfig; hostProbeConfig?: ExecutionConfig | null; configurationVersion: number; runningConfig?: ExecutionConfig; permissionVersion: number; memberId: string; branchId: string; selection?: ResourceSelection | null; selectionCurrent?: boolean };
  settings: RuntimeSettings | null;
  works: Work[];
  allocationTaskIds?: string[];
  runs: Run[];
  attempts: Attempt[];
  latestEvent: number;
};
export type Attachment = {
  id: string;
  name: string;
  size: number;
  type: string;
};
export type HostExecution = {
  workId: string;
  revision?: number;
  actionable?: boolean;
  adjusted?: boolean;
  attemptId?: string;
  sourceMessageId: string;
  status: Work["status"];
  executionStatus?: Attempt["status"];
  startedAt: string;
  finishedAt?: string;
  /** Primary stop/failure cause, not a model-authored reply. */
  error?: string;
  /** Subsequent observation, for example confirmed process-tree termination. */
  detail?: string;
  infrastructureFault?: ModelRequestReceipt["fault"];
};
export type Message = {
  id: string;
  text: string;
  files: Attachment[];
  createdAt: number;
  skill?: string;
  receiptId?: string;
  artifacts?: { id: string; name: string }[];
  recordId?: string;
  pending?: boolean;
  role?: "user" | "host";
  runtime?: RuntimeConfig;
  references?: ComposerReference[];
  activity?: TranscriptItem[];
  execution?: HostExecution;
};
export type Chat = {
  id: string;
  teamId: string;
  title: string;
  messages: Message[];
  /** Current blockers whose originating message is outside the newest page. */
  olderRecovery?: HostExecution[];
  /** Opaque record ID for fetching the next older message page. */
  historyBefore?: string;
  historyHead?: string | null;
  historyRevision?: string;
  hasRevisions?: boolean;
  createdAt: number;
  starred: boolean;
  archived?: boolean;
  branchId?: string;
  workspace?: string;
  kind?: "branch" | "side" | "independent";
  parent?: { chatId: string; messageId: string };
  inheritedDefinitions?: Definition[];
};
export type RuntimeConfig = { harness: string; model: string; effort: string; permissions?: ExecutionConfig["permissions"] };
export type DefinitionKind =
  "problem" | "requirement" | "goal" | "understanding";
export type Definition = {
  id: string;
  teamId: string;
  chatId: string;
  messageId: string;
  kind: DefinitionKind;
  title: string;
  text: string;
  createdAt: number;
  revision: number;
  author: "user" | "host";
};
export type Member = {
  resourceSelection?: ResourceSelection | null;
  id: string;
  removedAt?: string;
  purgedAt?: string;
  teamId: string;
  name: string;
  responsibility: string;
  task: string;
  status: "idle" | "working" | "waiting" | "paused" | "complete" | "error";
  harness: string;
  model: string;
  effort?: string;
  /** Configuration for the next execution, separate from the last attempt. */
  executionConfig?: ExecutionConfig;
  /** Frozen configuration of the current Attempt, if one is executing. */
  runningExecutionConfig?: ExecutionConfig;
  configurationVersion?: number;
  sessionLongevityMode?: SessionLongevityMode;
  sessionId?: string;
  x?: number;
  y?: number;
  workId?: string;
  error?: string | null;
  conversationStatus?: "paused" | "error";
};
export type Connection = {
  id: string;
  teamId: string;
  source: string;
  target: string;
  label: string;
  active: boolean;
  lastEvent?: string;
  exchanges?: Exchange[];
  activeDirections?: { source: string; target: string }[];
};
export type Exchange = {
  workId?: string;
  sourceWorkId?: string;
  targetWorkId?: string;
  participantWorkIds?: string[];
  exchangeId?: string;
  messageKind?: TeamExchangeMessage["kind"];
  exchangeStatus?: TeamExchange["status"];
  commitment?: TeamExchange["commitment"];
  readByRecipient?: boolean;
  late?: boolean;
  id: string;
  source: string;
  target: string;
  content: string;
  createdAt: number;
  status: "queued" | "processing" | "delivered" | "failed";
  kind: "assignment" | "message" | "result";
  active?: boolean;
  replyTo?: string;
};
export type TranscriptItem = {
  id: string;
  /** Archived Host operations attached to the later successful reply. */
  earlierAttemptId?: string;
  nativeThreadId?: string;
  parentThreadId?: string;
  toolName?: string;
  activityHidden?: boolean;
  kind: "message" | "reasoning" | "command" | "tool" | "file" | "status";
  text: string;
  title?: string;
  status: "running" | "completed" | "failed" | "interrupted" | "unknown";
  phase?: string;
  output?: string;
  changes?: { path: string; kind: string; diff?: string }[];
  exitCode?: number | null;
  truncated?: boolean;
};
export type SessionLongevityMode = "standard" | "high-efficiency";
export type SessionRotationSummary = {
  generation: number;
  reason: string;
  previousAttemptId: string;
  changedFileCount?: number;
  checkCount?: number;
  hotPaths?: string[];
};
export type ModelReceiptSummary = {
  role?: "primary" | "subagent" | "utility";
  targetModel?: string;
  status: ModelRequestReceipt["status"];
  compressedBytes?: number;
  prunedReasoningCount?: number;
  queueWaitMs?: number;
  fault?: ModelRequestReceipt["fault"];
  nativeThreadId?: string;
  parentThreadId?: string;
};
export type ConversationEntry = {
  id: string;
  createdAt: number;
  role: "incoming" | "outgoing" | "assistant";
  sender: string;
  recipient?: string;
  text: string;
  status?: string;
  error?: string;
  infrastructureFault?: ModelRequestReceipt["fault"];
  /** Original failed delivery; retry reuses its existing work instead of resending. */
  retryWorkId?: string;
  publication?: {
    workId: string;
    revision: number;
    state: "pending" | "published" | "conflict" | "recovery_required" | "kept_current";
    appliedPaths: string[];
    error?: string;
    keepCurrentAllowed?: boolean;
  };
  deliveryHistory?: { id: string; createdAt: number; status: "failed" | "delivered"; error?: string }[];
  items?: TranscriptItem[];
  elapsedMs?: number;
  exchangeId?: string;
  messageKind?: TeamExchangeMessage["kind"];
  exchangeStatus?: TeamExchange["status"];
  commitment?: TeamExchange["commitment"];
  readByRecipient?: boolean;
  late?: boolean;
  runtime?: RuntimeConfig;
  sessionRotation?: SessionRotationSummary;
  allocationDecision?: AllocationDecisionRecord;
  nativeNodes?: Attempt["nativeNodes"];
  modelReceipts?: ModelReceiptSummary[];
};
export type MemberConversation = {
  workId?: string;
  memberId: string;
  entries: ConversationEntry[];
  context?: ContextWindowUsage;
  canSend: boolean;
  before?: number;
  hasMore: boolean;
  hasNewer?: boolean;
};
export type InsightSource = {
  id: string;
  content: string;
  author: string;
  branchId: string;
  conversationId?: string;
  senderId?: string;
  memberId?: string;
  workId?: string;
  threadId?: string;
  exchangeId?: string;
};
export type Delivery = {
  id: string;
  teamId: string;
  chatId: string;
  messageId: string;
  title: string;
  summary: string;
  content: string;
  createdAt: number;
  read: boolean;
  version: number;
  files?: Attachment[];
  artifactIds?: { id: string; name: string }[];
  branchId?: string;
  hostDelivery?: {
    status: "pending" | "delivered";
    contextVersion: string;
    workId: string;
    attemptId: string;
    stale: boolean;
    superseded?: boolean;
  };
  outcome?: boolean;
};
export type Plugin = {
  id: string;
  name: string;
  command: string;
  description: string;
};
export type ContextWindowUsage = {
  used: number | null;
  limit: number | null;
  estimated?: boolean;
  limitSource?: "reported" | "configured" | "estimate";
  rawLimit?: number;
  nextLimit?: number;
  sessionGeneration?: number;
  sessionLongevityMode?: SessionLongevityMode;
  compactionCount?: number;
};
export type Team = {
  independent?: boolean;
  id: string;
  name: string;
  color: string;
  runtime?: RuntimeConfig;
  context?: ContextWindowUsage;
  configured?: boolean;
  /** Hidden from the working list; restorable from the workspace menu. */
  archived?: boolean;
  lastChatId?: string;
  mainChatId?: string;
  canvasViewports?: Record<string, { x: number; y: number; zoom: number }>;
  hostPosition?: { x: number; y: number };
  historyPositions?: Record<string, { x: number; y: number }>;
};
export type Skill = {
  id: string;
  teamId: string;
  name: string;
  instructions: string;
};
export type ComposerReference = { id: string; kind: string; label: string; revision?: number; generation?: number };
export type Draft = {
  hostOnly?: boolean;
  text: string;
  files: Attachment[];
  skillId?: string;
  references?: ComposerReference[];
};
export type Workspace = {
  outputs?: import("./runtime").ProjectOutput[];
  insights?: import("./runtime").ProjectInsight[];
  version: 1;
  name: string;
  theme: "light" | "dark" | "system";
  contextWindowPreset?: ContextWindowPreset;
  sendKey?: "enter" | "mod-enter";
  codeWrap?: boolean;
  language: "en" | "zh-CN";
  teams: Team[];
  chats: Chat[];
  skills: Skill[];
  drafts: Record<string, Draft>;
  definitions: Definition[];
  members: Member[];
  connections: Connection[];
  deliveries: Delivery[];
  updates?: Delivery[];
  plugins: Plugin[];
  eventIds?: string[];
  service?: { revision: number; migrated: boolean; version?: string; build?: { commit: string; sourceSha256: string }; manualResourceConfiguration?: boolean };
  executions?: Record<string, TeamExecution>;
  projectNodes?: ProjectNode[];
  projectBranches?: ProjectBranch[];
  projectDocuments?: ProjectDocument[];
};

export type OverviewSubagentStatus =
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "interrupted"
  | "unknown";

export type OverviewSubagent = {
  id: string;
  shortId: string;
  ownerId: string;
  ownerName: string;
  ownerKind: "host" | "member";
  title: string;
  latestHint: string;
  status: OverviewSubagentStatus;
  isFinished: boolean;
  stepCount: number;
  toneIndex: number;
};

export type OverviewMemberSubagents = {
  memberId: string;
  memberName: string;
  runningCount: number;
  finishedCount: number;
  items: OverviewSubagent[];
};

export type WorkspaceChangedFile = {
  path: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked";
  additions: number;
  deletions: number;
};

export type TeamWorkspaceChanges = {
  /** Status was unreadable, or file paths are known but line counts are incomplete. */
  inspection?: "unavailable" | "partial";
  isGitRepo: boolean;
  branch?: string;
  dirtyCount: number;
  additions: number;
  deletions: number;
  files: WorkspaceChangedFile[];
};

export type TeamOverview = {
  teamId: string;
  chatId?: string;
  generatedAt: string;
  changes: TeamWorkspaceChanges;
  deliveryCount: number;
  artifactCount: number;
  hostSubagents: OverviewSubagent[];
  memberGroups: OverviewMemberSubagents[];
};

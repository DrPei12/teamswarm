import { ReadingPositions } from "../features/conversation/readingPositions";
import { hostDirectConfig } from "../features/models/hostModelCatalog";
import { useSelectionTrack } from "../design-system/useSelectionTrack";
import {
  ButtonGlass,
  InterfaceEffects,
  SelectionLens,
  useReducedEffects,
} from "../design-system/Effects";
import { WorkspaceBackdrop } from "../design-system/WorkspaceBackdrop";
import {
  RunningServices,
  useRunningServices,
} from "../features/services/RunningServices";
import { WorkspaceSettings } from "../features/settings/WorkspaceSettings";
import { ApplicationMenu } from "./ApplicationMenu";
import { HostWorkspaceOverview } from "../features/host/HostWorkspaceOverview";
import { HostProjectFiles } from "../features/host/HostProjectFiles";
import { SideQuestion } from "../features/conversation/SideQuestion";
import {
  ConversationRevisionHistory,
  MessageEditor,
} from "../features/conversation/ConversationRevision";
import { useAppearance } from "../features/settings/appearance";
import { NewMemberDialog } from "../features/members/NewMemberDialog";
import { ApprovalRequests } from "../features/execution/ApprovalRequests";
import { Disclosure } from "../design-system/components/Disclosure";
import {
  HostBranches,
  collectHostBranches,
} from "../features/host/HostBranches";
import {
  AttachmentChip,
  isImageAttachment,
} from "../features/composer/AttachmentChip";
import { ViewBoundary } from "./ViewBoundary";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  Fragment,
  useRef,
  useState,
  lazy,
  Suspense,
  type FormEvent,
  type ReactNode,
  type CSSProperties,
} from "react";
import { LanguageProvider, useI18n } from "../i18n/i18n";
import { Dialog, Tooltip, Popover } from "radix-ui";
import {
  ChevronDown,
  Plus,
  Settings2,
  PanelLeft,
  ListTree,
  PanelRight,
  X,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  ArrowUpRight,
  ArrowDown,
  Hash,
  Search,
  AlertCircle,
  LoaderCircle,
  GitBranch,
  Users,
  UserRound,
  Check,
  MessageSquare,
  BookmarkPlus,
  Package,
  Archive,
  Trash2,
  Paperclip,
  Copy,
  Folder,
  Monitor,
  Moon,
  Sun,
  Settings,
} from "lucide-react";
import {
  ComposerInput,
  RuntimeControls,
} from "../features/composer/ComposerTools";
import { ContextIndicator } from "../features/composer/ContextIndicator";
import {
  ComposerChin,
  ComposerSurface,
} from "../design-system/ComposerSurface";
import { SwarmMark } from "../design-system/components/SwarmMark";
import { ProjectRecords } from "../features/history/ProjectRecords";
const FileWorkspace = lazy(() =>
  import("../features/files/FileWorkspace").then((module) => ({
    default: module.FileWorkspace,
  })),
);
const TeamCanvas = lazy(() =>
  import("../features/collaboration/TeamCanvas").then((module) => ({
    default: module.TeamCanvas,
  })),
);
import { definitionLabels } from "../features/history/history";
import { product, useProduct } from "../services/service";
import {
  Startup,
  ExecutionSettings,
  ExecutionActivity,
} from "../features/execution/ExecutionSettings";
import { MessageContent } from "../features/conversation/MessageContent";
import { ExecutionReceipt } from "../features/execution/ExecutionReceipt";
import { ConversationActivity } from "../features/conversation/ConversationActivity";
import { usePanelResize } from "../hooks/usePanelResize";
import {
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Modal,
  DetailPanel,
  Separator,
  ICON_SCALE,
} from "../shared/ui";
import {
  emptyDraft,
  type Workspace,
  type Draft,
  type Chat,
  type Attachment,
  type Message,
  type Team,
} from "../state/store";

type Screen =
  | "settings"
  | "skill"
  | "shortcuts"
  | "search"
  | "member"
  | "plugins"
  | "about"
  | "changelog"
  | null;
type Route = {
  teamId: string;
  chatId?: string;
  view?: "host" | "collaboration" | "history";
  messageId?: string;
  memberId?: string;
  workId?: string;
};
function parseRoute(): Route {
  const bits = location.hash.slice(1).split("/").filter(Boolean);
  const memberRoute = bits[2] === "collaboration" && bits[3] === "member";
  return {
    teamId: bits[0] === "team" ? bits[1] || "general" : "general",
    chatId: bits[2] === "chat" ? bits[3] : undefined,
    view:
      bits[2] === "collaboration" || bits[2] === "history" ? bits[2] : "host",
    messageId: memberRoute
      ? bits[5] === "message"
        ? bits[6]
        : undefined
      : bits[4] === "message"
        ? bits[5]
        : undefined,
    memberId: memberRoute ? bits[4] : undefined,
    workId: memberRoute && bits[7] === "work" ? bits[8] : undefined,
  };
}
export default function App() {
  const state = useProduct();
  const appearance = useAppearance();
  useEffect(() => {
    void product.start();
  }, []);
  return (
    <LanguageProvider language={state.workspace?.language || "en"}>
      <InterfaceEffects reduced={appearance.value.motion === "reduced"}>
        <ViewBoundary>
          {!state.workspace || !state.workspace.teams.length ? (
            <Startup state={state} />
          ) : (
            <WorkspaceView
              workspace={state.workspace}
              appearance={appearance}
            />
          )}
        </ViewBoundary>
      </InterfaceEffects>
    </LanguageProvider>
  );
}
const workspaceViews = [
  { id: "host", label: "Host", Icon: MessageSquare },
  { id: "collaboration", label: "Collaboration", Icon: Users },
  { id: "history", label: "History", Icon: GitBranch },
] as const;

function WorkspaceViews({
  active,
  onChange,
}: {
  active: NonNullable<Route["view"]>;
  onChange: (next: NonNullable<Route["view"]>) => void;
}) {
  const { t } = useI18n();
  const track = useSelectionTrack();
  return (
    <div
      {...track}
      className="topbar-view-switcher"
      data-glass-host
      role="tablist"
      aria-label={t("Workspace views")}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return;
        const tabs = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="tab"]',
          ),
        );
        const i = tabs.indexOf(event.target as HTMLButtonElement);
        if (i < 0) return;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : event.key === "ArrowLeft"
                ? (i + tabs.length - 1) % tabs.length
                : event.key === "ArrowRight"
                  ? (i + 1) % tabs.length
                  : -1;
        if (next < 0) return;
        event.preventDefault();
        tabs[next].focus();
        tabs[next].click();
      }}
    >
      <SelectionLens value={active} />
      {workspaceViews.map(({ id, label, Icon }) => (
        <button
          key={id}
          id={"workspace-tab-" + id}
          type="button"
          role="tab"
          aria-label={t(label)}
          title={t(label)}
          aria-selected={active === id}
          aria-controls={active === id ? "workspace-panel" : undefined}
          tabIndex={active === id ? 0 : -1}
          onClick={() => {
            if (active !== id) onChange(id);
          }}
        >
          {active === id && (
            <span
              className="topbar-view-thumb"
              data-glass-highlight
              aria-hidden="true"
            />
          )}
          <span className="topbar-view-label">
            <Icon size={14} aria-hidden="true" />
            <span>{t(label)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function WorkspaceView({
  workspace,
  appearance,
}: {
  workspace: Workspace;
  appearance: ReturnType<typeof useAppearance>;
}) {
  const { t: tr, locale } = useI18n();
  const [route, setRoute] = useState<Route>(() => {
    const initial = parseRoute();
    // Opening the launcher strips its capability fragment. If there is a
    // single independent chat, keep using that chat and its existing draft.
    if (location.hash) return initial;
    const active = workspace.teams.filter((t) => !t.archived);
    if (active.length !== 1 || !active[0].independent) return initial;
    const id = active[0].id;
    const chats = workspace.chats.filter(
      (c) => c.teamId === id && !c.archived && c.kind !== "side",
    );
    const unsent = workspace.drafts["new:" + id];
    if (
      chats.length !== 1 ||
      unsent?.text ||
      unsent?.files.length ||
      unsent?.references?.length ||
      unsent?.skillId
    )
      return initial;
    return { view: "host", teamId: id, chatId: chats[0].id };
  });
  useLayoutEffect(() => {
    if (!location.hash && route.chatId) {
      history.replaceState(
        null,
        "",
        "#/team/" + route.teamId + "/chat/" + route.chatId,
      );
    }
  }, [route]);
  const routeTo = (next: Route) => {
    setRoute(next);
    const target =
      next.view === "collaboration"
        ? `/collaboration${next.memberId ? `/member/${next.memberId}/message/${next.messageId ?? ""}${next.workId ? `/work/${next.workId}` : ""}` : ""}`
        : next.view === "history"
          ? "/history"
          : next.chatId
            ? `/chat/${next.chatId}${next.messageId ? `/message/${next.messageId}` : ""}`
            : "/agent";
    location.hash = `/team/${next.teamId}${target}`;
  };
  const [screen, setScreen] = useState<Screen>(null);
  const [settingsPage, setSettingsPage] = useState("general");
  const openSettings = (page = "general") => {
    setSettingsPage(page);
    setScreen("settings");
  };
  const reduceMotion = useReducedEffects();
  const [executionSettings, setExecutionSettings] = useState(false);
  const [settingsTeamId, setSettingsTeamId] = useState<string | null>(null);
  const [hostBranches, setHostBranches] = useState<Record<string, boolean>>({});
  const [executionTab, setExecutionTab] = useState<
    "harnesses" | "connections" | "runtime"
  >("harnesses");
  const serviceState = useProduct();
  const sendLock = useRef(false);
  const [sidebar, setSidebar] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [teamExpanded, setTeamExpanded] = useState<Record<string, boolean>>({});
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try {
      return localStorage.getItem("teamswarm.navigation-collapsed") === "true";
    } catch {
      return false;
    }
  });
  const toggleNavigation = () => {
    if (narrow) {
      setSidebar((open) => !open);
      return;
    }
    setNavCollapsed((value) => {
      try {
        localStorage.setItem("teamswarm.navigation-collapsed", String(!value));
      } catch {
        /* Optional preference. */
      }
      return !value;
    });
  };
  const [narrow, setNarrow] = useState(
    () => matchMedia("(max-width:760px)").matches,
  );
  const [notice, setNotice] = useState("");
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [pendingWork, setPendingWork] = useState<string[]>([]);
  const [servicesOpen, setServicesOpen] = useState(false);
  const servicesShown = useRef<string | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesMounted, setFilesMounted] = useState(false);
  const [fileRequest, setFileRequest] = useState<{
    teamId: string;
    branchId: string;
    path: string;
    line?: number;
  }>();
  const [deliveryId, setDeliveryId] = useState<string | null>(null);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [viewingDelivery, setViewingDelivery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyLoadError, setHistoryLoadError] = useState("");
  const [hostMenu, setHostMenu] = useState<string | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [overviewChoices, setOverviewChoices] = useState<
    Record<string, boolean>
  >({});
  const surfaceRef = useRef<HTMLElement>(null);
  const [overviewDocked, setOverviewDocked] = useState(false);
  const [compactHeader, setCompactHeader] = useState(false);
  const [overviewPopup, setOverviewPopup] = useState(false);
  useLayoutEffect(() => {
    const node = surfaceRef.current;
    if (!node) return;
    // Reserve enough reading room after the 304 px inspector and gutters.
    const measure = () => {
      setOverviewDocked(node.clientWidth >= 920);
      setCompactHeader(node.clientWidth < 480);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(
    () => setOverviewPopup(false),
    [route.chatId, route.view, route.teamId, overviewDocked],
  );
  const [sideInitial, setSideInitial] = useState<{ text: string } | null>(null);
  const [rewind, setRewind] = useState<{
    message: Message;
    head: string;
    request: string;
  } | null>(null);
  const [revisionHistory, setRevisionHistory] = useState(false);
  const [folderDialog, setFolderDialog] = useState(false);
  const [workspaceFolder, setWorkspaceFolder] = useState("");
  const [removeChat, setRemoveChat] = useState<Chat | null>(null);
  const [editing, setEditing] = useState<{
    message: Message;
    text: string;
    request: string;
    head: string;
  } | null>(null);
  const [rename, setRename] = useState<Chat | null>(null);
  const [teamMenu, setTeamMenu] = useState<string | null>(null);
  const [teamRename, setTeamRename] = useState<Team | null>(null);
  const [teamDelete, setTeamDelete] = useState<Team | null>(null);
  const [search, setSearch] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const editor = useRef<HTMLTextAreaElement>(null);
  const uploads = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const followHost = useRef(true);
  const [readingPositions] = useState(() => new ReadingPositions());
  useEffect(() => {
    const flush = () => readingPositions.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [readingPositions]);
  const inspectingHostActivity = useRef(false);
  const [hostAtBottom, setHostAtBottom] = useState(true);
  const navigationPanel = useRef<HTMLElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const returnToNavigation = useRef(false);
  const dismissNavigation = () => {
    returnToNavigation.current = true;
    setSidebar(false);
  };
  const navigationResize = usePanelResize(
    navigationPanel,
    !narrow && !navCollapsed,
    {
      side: "left",
      key: "teamswarm.navigation-width",
      min: 208,
      max: 420,
      reserve: 540,
    },
  );
  const restoringReading = useRef(false);
  const syncHostScroll = () => {
    const el = thread.current;
    if (!el || restoringReading.current) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    followHost.current = atBottom && !inspectingHostActivity.current;
    setHostAtBottom(atBottom);
    if (route.chatId) readingPositions.capture(route.chatId, el, atBottom);
  };
  const currentState = useRef(workspace);
  currentState.current = workspace;
  // Archived teams keep their records but leave the working list.
  const activeTeams = workspace.teams.filter((t) => !t.archived);
  const projectTeams = activeTeams.filter((t) => !t.independent);
  const independentTeams = new Set(
    activeTeams.filter((t) => t.independent).map((t) => t.id),
  );
  const independentChats = workspace.chats.filter(
    (c) => independentTeams.has(c.teamId) && !c.archived && c.kind !== "side",
  );
  const team =
    activeTeams.find((t) => t.id === route.teamId) ||
    projectTeams[0] ||
    activeTeams[0] ||
    workspace.teams[0];
  const view = route.view || "host";
  const runningServices = useRunningServices(team.id);
  useEffect(() => {
    if (runningServices.count > 0 && servicesShown.current !== team.id) {
      servicesShown.current = team.id;
      setServicesOpen(true);
      setSideOpen(false);
      setDeliveryId(null);
    }
  }, [runningServices.count, team.id]);
  useEffect(() => {
    if (deliveryId || recordsOpen || sideOpen) setServicesOpen(false);
  }, [deliveryId, recordsOpen, sideOpen]);
  const teamDeliveries = workspace.deliveries
    .filter((d) => d.teamId === team.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const teamUpdates = (workspace.updates ?? []).filter(
    (d) => d.teamId === team.id,
  );
  const openedDelivery = [...teamDeliveries, ...teamUpdates].find(
    (d) => d.id === deliveryId,
  );
  const chat = workspace.chats.find(
    (c) => c.id === route.chatId && c.teamId === team.id && !c.archived,
  );
  const closeSideQuestion = () => {
    setSideOpen(false);
    setSideInitial(null);
    requestAnimationFrame(() => editor.current?.focus());
  };
  // Delivery nodes and progress notes are projected separately. A final
  // result supersedes intermediate notes, but still needs an explicit view.
  const pendingUpdates = [...teamUpdates, ...teamDeliveries]
    .filter(
      (d) =>
        d.chatId === chat?.id &&
        d.hostDelivery?.status === "pending" &&
        !d.hostDelivery.stale &&
        !d.hostDelivery.superseded,
    )
    .sort((a, b) => a.createdAt - b.createdAt);
  const singleResult =
    pendingUpdates.length === 1 && pendingUpdates[0].outcome
      ? pendingUpdates[0]
      : null;
  const pendingLabel = tr(
    pendingUpdates.some((d) => d.outcome)
      ? "Results and updates"
      : "Updates to review",
  );
  useEffect(() => {
    if (
      !route.messageId ||
      historyLoadError === route.messageId ||
      !chat?.historyBefore ||
      loadingOlder ||
      chat.messages.some(
        (message) =>
          message.id === route.messageId ||
          message.recordId === route.messageId,
      )
    )
      return;
    setLoadingOlder(true);
    void product
      .loadOlder(chat.id)
      .catch((error) => {
        setNotice(error.message);
        setHistoryLoadError(route.messageId!);
      })
      .finally(() => setLoadingOlder(false));
  }, [route.messageId, chat, loadingOlder, historyLoadError]);
  const focusedHostMessageId = route.messageId
    ? chat?.messages.find(
        (message) =>
          message.id === route.messageId ||
          message.recordId === route.messageId,
      )?.id
    : undefined;
  const draftKey = chat?.id || `new:${team.id}`;
  const startView =
    !chat ||
    (!chat.messages.length &&
      !chat.parent &&
      !chat.historyBefore &&
      !chat.olderRecovery?.length &&
      (team.independent || chat.id === team.mainChatId));
  const overviewOpen =
    overviewChoices[draftKey] ?? (!startView && !team.independent);
  const setOverviewOpen = (open: boolean) =>
    setOverviewChoices((current) => ({ ...current, [draftKey]: open }));
  const draft = workspace.drafts[draftKey] || emptyDraft;
  const skills = workspace.skills.filter((s) => s.teamId === team.id);
  const selectedSkill = skills.find((s) => s.id === draft.skillId);
  const branchesByTeam = useMemo(
    () => collectHostBranches(workspace),
    [workspace],
  );
  const teamChats = workspace.chats
    .filter((c) => c.teamId === team.id && !c.archived && c.kind !== "side")
    .sort((a, b) => b.createdAt - a.createdAt);
  const newChat = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const created = await product.createIndependentChat(tr("New chat"));
      navigate({ teamId: created.teamId, chatId: created.id });
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const settings = workspace.executions?.[team.id]?.settings;
  const folder = team.independent
    ? undefined
    : (chat?.workspace ?? settings?.workspace);
  const supportsSolo =
    !!folder &&
    hostDirectConfig(
      workspace.executions?.[team.id]?.host?.config ?? settings?.config,
    );
  const folderName =
    folder
      ?.replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) || folder;
  const applyFolder = async (value: string) => {
    const id = chat?.id ?? team.mainChatId;
    if (!id || !settings || !value.trim() || busy) return;
    setBusy(true);
    try {
      await product.command(
        "/product/conversations/" + encodeURIComponent(id) + "/workspace",
        {
          teamId: team.id,
          expectedVersion: settings.version,
          workspace: value.trim(),
        },
        "PUT",
      );
      setFolderDialog(false);
      setWorkspaceFolder("");
      navigate({ teamId: team.id, chatId: id });
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const chooseFolder = async () => {
    if (window.teamswarmDesktop) {
      try {
        const chosen = await window.teamswarmDesktop.chooseDirectory();
        if (chosen) await applyFolder(chosen);
      } catch (error) {
        setNotice((error as Error).message);
      }
    } else {
      setWorkspaceFolder(folder ?? "");
      setFolderDialog(true);
    }
  };
  const forkChat = async (parent: Chat, message?: Message) => {
    if (busy || (message && !message.recordId)) return;
    setBusy(true);
    try {
      const created = await product.command<{ id: string; teamId: string }>(
        `/product/conversations/${encodeURIComponent(parent.id)}/fork`,
        {
          teamId: parent.teamId,
          kind: "branch",
          title: (message?.text.trim() || tr("New branch chat")).slice(0, 80),
          clientRequestId: crypto.randomUUID(),
          messageId: message?.recordId,
        },
      );
      setHostBranches((old) => ({ ...old, [parent.teamId]: true }));
      navigate({ teamId: created.teamId, chatId: created.id });
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const revise = async (
    parent: Chat,
    message: Message,
    mode: "edit" | "rewind",
    expectedHead: string,
    request: string,
    content?: string,
  ) => {
    if (busy || !message.recordId) return;
    setBusy(true);
    try {
      const result = await product.command<{ draft?: string }>(
        `/product/conversations/${encodeURIComponent(parent.id)}/revisions`,
        {
          teamId: parent.teamId,
          anchor: message.recordId,
          expectedHead,
          mode,
          clientRequestId: request,
          content,
        },
      );
      setEditing(null);
      setRewind(null);
      if (result.draft !== undefined && parseRoute().chatId === parent.id) {
        updateDraft(
          {
            text: result.draft,
            files: message.files,
            references: message.references,
          },
          parent.id,
        );
        requestAnimationFrame(() => editor.current?.focus());
      }
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const copyMessage = async (message: Message) => {
    try {
      await navigator.clipboard.writeText(message.text);
      setNotice(tr("Message copied"));
    } catch {
      setNotice(tr("Copy failed"));
    }
  };
  const navigate = (next: Route) => {
    // A branch opened by URL has not necessarily written its lastChatId yet.
    const destination =
      next.chatId ??
      (next.teamId === team.id && next.view && next.view !== "host"
        ? chat?.id
        : undefined);
    if (
      destination &&
      (team.id !== next.teamId || team.lastChatId !== destination) &&
      !update((old) => ({
        ...old,
        teams: old.teams.map((t) =>
          t.id === next.teamId
            ? {
                ...t,
                lastChatId: destination,
                context: t.lastChatId === destination ? t.context : undefined,
              }
            : t,
        ),
      }))
    )
      return;
    routeTo(next);
    setEditing(null);
    setRewind(null);
    setRevisionHistory(false);
    setSideOpen(false);
    setSideInitial(null);
    setSidebar(false);
    setScreen(null);
    setDeliveryId(null);
  };
  const update = (change: (old: Workspace) => Workspace) =>
    product.update(change);
  useEffect(() => product.watch(team.id), [team.id]);
  const updateDraft = (change: Partial<Draft>, key = draftKey) =>
    update((old) => ({
      ...old,
      drafts: {
        ...old.drafts,
        [key]: { ...(old.drafts[key] || emptyDraft), ...change },
      },
    }));
  useEffect(() => {
    const sync = () => {
      setRoute(parseRoute());
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => {
    const media = matchMedia("(max-width:760px)");
    const sync = () => setNarrow(media.matches);
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  useLayoutEffect(() => {
    if (sidebar && narrow)
      navigationPanel.current
        ?.querySelector<HTMLButtonElement>(".new-conversation:not(:disabled)")
        ?.focus();
    if (sidebar && !narrow) setSidebar(false);
    if (!sidebar && returnToNavigation.current) {
      returnToNavigation.current = false;
      // Restore only after the main area is interactive again, before paint.
      navigationTrigger.current?.focus({ preventScroll: true });
    }
  }, [sidebar, narrow]);
  useEffect(() => {
    if (screen === "search")
      document
        .querySelector(".search-result.selected")
        ?.scrollIntoView({ block: "nearest" });
  }, [searchIndex, screen]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme =
        workspace.theme === "system"
          ? media.matches
            ? "dark"
            : "light"
          : workspace.theme;
      window.teamswarmDesktop?.setTheme(
        document.documentElement.dataset.theme === "dark",
        getComputedStyle(document.documentElement)
          .getPropertyValue("--cds-surface-1")
          .trim(),
      );
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [workspace.theme, appearance.value.palette]);
  useEffect(() => {
    document.title = chat ? `${chat.title} · TeamSwarm` : "TeamSwarm";
  }, [chat]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [notice]);
  useLayoutEffect(() => {
    if (editor.current) {
      if (!CSS.supports("field-sizing", "content")) {
        editor.current.style.height = "0px";
        editor.current.style.height = `${Math.min(Math.max(editor.current.scrollHeight, 24), 260)}px`;
      }
    }
  }, [draft.text, chat?.id]);
  useLayoutEffect(() => {
    if (view !== "host") return;
    inspectingHostActivity.current = false;
    const savedReading = chat ? readingPositions.get(chat.id) : undefined;
    followHost.current = !route.messageId && (savedReading?.atBottom ?? true);
    setHostAtBottom(followHost.current);
    if (route.messageId) {
      const target = document.getElementById(`message-${focusedHostMessageId}`);
      target?.scrollIntoView({ block: "center" });
      target?.focus({ preventScroll: true });
    } else if (thread.current && chat) {
      const el = thread.current;
      const restore = () => readingPositions.restore(chat.id, el);
      restore();
      if (savedReading && !savedReading.atBottom) {
        // A restored conversation can initially render at full width before
        // the dock and local fonts settle. Do not record that transient scroll.
        restoringReading.current = true;
        let active = true;
        let frame = 0;
        const events = [
          "wheel",
          "pointerdown",
          "touchstart",
          "keydown",
        ] as const;
        const finish = () => {
          active = false;
          cancelAnimationFrame(frame);
          for (const event of events)
            el.removeEventListener(event, finish, true);
          restoringReading.current = false;
        };
        for (const event of events)
          el.addEventListener(event, finish, { capture: true, passive: true });
        frame = requestAnimationFrame(() => {
          if (!active) return;
          restore();
          void document.fonts.ready.then(() => {
            if (!active) return;
            frame = requestAnimationFrame(() => {
              if (!active) return;
              restore();
              finish();
              syncHostScroll();
            });
          });
        });
        return () => {
          finish();
          readingPositions.flush();
        };
      }
    }
    return () => readingPositions.flush();
  }, [chat?.id, route.messageId, view, focusedHostMessageId, readingPositions]);
  useEffect(() => {
    const el = thread.current;
    const content = el?.querySelector(".messages");
    if (!el || !content) return;
    // A growing editor changes the viewport, not the transcript. Only follow
    // new or reflowed messages; typing and draft saves keep the reading anchor.
    let height = content.getBoundingClientRect().height,
      width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      const next = content.getBoundingClientRect().height;
      if (next !== height && followHost.current) el.scrollTop = el.scrollHeight;
      else if (
        (width !== el.clientWidth || next !== height) &&
        chat &&
        !route.messageId &&
        !inspectingHostActivity.current
      )
        readingPositions.restore(chat.id, el);
      width = el.clientWidth;
      height = next;
      syncHostScroll();
    });
    observer.observe(content);
    observer.observe(el);
    return () => observer.disconnect();
  }, [chat?.id, view, route.messageId, readingPositions]);
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.altKey
      )
        return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearch("");
        setSearchIndex(0);
        setScreen("search");
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        newChat();
      }
      if (event.key === "Escape") {
        setDeliveryId(null);
        if (sidebar) {
          dismissNavigation();
        }
        setNotice("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const send = async (adjust?: {
    workId: string;
    expectedRevision: number;
  }) => {
    const sideCommand = /^\/btw(?:\s+([\s\S]*))?$/i.exec(draft.text.trim());
    if (sideCommand) {
      if (!chat) {
        setNotice(tr("Open a conversation before asking a side question."));
        return;
      }
      if (draft.files.length) {
        setNotice(tr("Side questions do not accept attachments."));
        return;
      }
      if (sideCommand[1] && sideCommand[1].length > 4000) {
        setNotice(tr("Keep side questions under 4,000 characters."));
        return;
      }
      setFilesOpen(false);
      setSideInitial({ text: sideCommand[1] ?? "" });
      setSideOpen(true);
      updateDraft({ text: "" });
      return;
    }
    if (sendLock.current || busy || (!draft.text.trim() && !draft.files.length))
      return;
    if (draft.hostOnly && !supportsSolo) {
      setNotice(tr("Choose a direct Host model or turn off Host only."));
      return;
    }
    sendLock.current = true;
    setBusy(true);
    const teamId = team.id,
      sourceChatId = chat?.id;
    try {
      const result = await product.send(
        teamId,
        sourceChatId,
        structuredClone(draft),
        adjust,
      );
      const currentRoute = parseRoute();
      if (
        (currentRoute.teamId === teamId || !location.hash) &&
        currentRoute.chatId === sourceChatId
      ) {
        inspectingHostActivity.current = false;
        followHost.current = true;
        routeTo({ teamId, chatId: result.chatId });
        requestAnimationFrame(() =>
          thread.current?.scrollTo({
            top: thread.current.scrollHeight,
            behavior: reduceMotion ? "instant" : "smooth",
          }),
        );
      }
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      sendLock.current = false;
      setBusy(false);
    }
  };
  const openDelivery = async (id: string, inConversation = false) => {
    if (viewingDelivery) return;
    const delivery = [...teamDeliveries, ...teamUpdates].find(
      (d) => d.id === id,
    );
    if (!delivery) return;
    setViewingDelivery(true);
    setNotice("");
    try {
      if (
        delivery.hostDelivery &&
        !delivery.hostDelivery.stale &&
        !delivery.hostDelivery.superseded
      )
        await product.viewDelivery(delivery);
      else if (
        !update((old) => ({
          ...old,
          deliveries: old.deliveries.map((d) =>
            d.id === id ? { ...d, read: true } : d,
          ),
        }))
      )
        return;
      if (
        (inConversation || teamUpdates.some((d) => d.id === id)) &&
        !delivery.hostDelivery?.stale &&
        !delivery.hostDelivery?.superseded
      ) {
        navigate({ teamId: delivery.teamId, chatId: delivery.chatId });
        followHost.current = true;
        requestAnimationFrame(() =>
          thread.current?.scrollTo({
            top: thread.current.scrollHeight,
            behavior: reduceMotion ? "instant" : "smooth",
          }),
        );
      } else setDeliveryId(id);
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setViewingDelivery(false);
    }
  };
  const openHost = (teamId = team.id) => {
    const target = workspace.teams.find((t) => t.id === teamId);
    navigate({ teamId, chatId: target?.mainChatId, view: "host" });
  };
  const teamCommand = async (run: () => Promise<unknown>, done?: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await run();
      if (done) setNotice(done);
      return true;
    } catch (error) {
      setNotice((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  /** Leave a team that is about to disappear from the working list. */
  const leaveTeam = (teamId: string) => {
    if (team.id !== teamId) return;
    const next = activeTeams.find((t) => t.id !== teamId);
    if (next) openHost(next.id);
  };
  const archiveTeam = async (target: Team, archived: boolean) => {
    if (
      await teamCommand(
        () => product.updateTeam(target.id, { archived }),
        archived ? "Team archived" : "Team restored",
      )
    ) {
      if (archived) leaveTeam(target.id);
      else openHost(target.id);
    }
  };
  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    const key = draftKey;
    setBusy(true);
    try {
      const saved: Attachment[] = [];
      for (const file of files) {
        if (file.size > 25 * 1024 * 1024) {
          setNotice(tr("{name}: maximum size is 25 MB", { name: file.name }));
          continue;
        }
        saved.push(await product.upload(file));
      }
      update((old) => ({
        ...old,
        drafts: {
          ...old.drafts,
          [key]: {
            ...(old.drafts[key] || emptyDraft),
            files: [...(old.drafts[key]?.files || []), ...saved],
          },
        },
      }));
    } catch {
      setNotice(tr("Couldn’t attach file. Try again."));
    } finally {
      setBusy(false);
      if (uploads.current) uploads.current.value = "";
    }
  };
  const fileButton = (file: Attachment, removable = false): ReactNode => (
    <AttachmentChip
      key={file.id}
      file={file}
      onError={setNotice}
      onRemove={
        removable
          ? () =>
              updateDraft({
                files: draft.files.filter((f) => f.id !== file.id),
              })
          : undefined
      }
    />
  );
  const searchResults = [
    ...activeTeams.map((t) => ({
      id: t.id,
      label: t.name,
      detail: tr("Team"),
      icon: <Hash size={15 * ICON_SCALE} />,
      run: () => navigate({ teamId: t.id }),
    })),
    ...workspace.chats
      .filter((c) => activeTeams.some((t) => t.id === c.teamId))
      .map((c) => ({
        id: c.id,
        label: c.title,
        detail: `${workspace.teams.find((t) => t.id === c.teamId)?.name || tr("Chat")}${c.archived ? ` · ${tr("Archived")}` : ""}`,
        icon: <Icon name="agent" />,
        run: () => navigate({ teamId: c.teamId, chatId: c.id }),
      })),
    {
      id: "cmd:new-chat",
      label: tr("New chat"),
      detail: `${tr("Command")} · Ctrl ⇧ O`,
      icon: <Plus size={15 * ICON_SCALE} />,
      run: () => {
        setScreen(null);
        newChat();
      },
    },
    {
      id: "cmd:toggle-theme",
      label: tr(
        workspace.theme === "dark"
          ? "Switch to Light mode"
          : "Switch to Dark mode",
      ),
      detail: tr("Command"),
      icon:
        workspace.theme === "dark" ? (
          <Sun size={15 * ICON_SCALE} />
        ) : (
          <Moon size={15 * ICON_SCALE} />
        ),
      run: () => {
        setScreen(null);
        update((old) => ({
          ...old,
          theme: old.theme === "dark" ? "light" : "dark",
        }));
      },
    },
    {
      id: "cmd:settings",
      label: tr("Open Settings"),
      detail: tr("Command"),
      icon: <Settings size={15 * ICON_SCALE} />,
      run: () => {
        setScreen(null);
        openSettings();
      },
    },
    {
      id: "cmd:archived",
      label: tr("View archived items"),
      detail: tr("Settings"),
      icon: <Archive size={15 * ICON_SCALE} />,
      run: () => {
        setScreen(null);
        openSettings("archived");
      },
    },
    ...(!team.independent
      ? [
          {
            id: "cmd:view-collaboration",
            label: tr("Switch to Collaboration view"),
            detail: tr("View"),
            icon: <Users size={15 * ICON_SCALE} />,
            run: () => {
              setScreen(null);
              navigate({ teamId: team.id, view: "collaboration" });
            },
          },
          {
            id: "cmd:view-history",
            label: tr("Switch to History view"),
            detail: tr("View"),
            icon: <GitBranch size={15 * ICON_SCALE} />,
            run: () => {
              setScreen(null);
              navigate({ teamId: team.id, view: "history" });
            },
          },
        ]
      : []),
  ].filter((r) =>
    `${r.label} ${r.detail}`.toLowerCase().includes(search.toLowerCase()),
  );
  const toggleServices = () => {
    setServicesOpen((value) => !value);
    setSideOpen(false);
    setDeliveryId(null);
    setRecordsOpen(false);
    void runningServices.refresh();
  };
  const toggleSideQuestion = () => {
    if (sideOpen) {
      closeSideQuestion();
      return;
    }
    setFilesOpen(false);
    setSideInitial(null);
    setSideOpen(true);
  };
  const toggleFiles = () => {
    setSideOpen(false);
    setFilesMounted(true);
    setFilesOpen((value) => !value);
  };
  const overflowActions = compactHeader && !!chat && view === "host";
  const overflowServices =
    overflowActions && !runningServices.count && !servicesOpen;
  const overviewPanel = chat && (
    <HostWorkspaceOverview
      workspace={workspace}
      team={team}
      chat={chat}
      folderName={folderName}
      deliveries={workspace.deliveries.filter(
        (d) => d.teamId === team.id && d.chatId === chat.id,
      )}
      onOpenFiles={() => {
        setOverviewPopup(false);
        setSideOpen(false);
        setFilesMounted(true);
        setFilesOpen(true);
      }}
      onOpenSideChat={() => {
        setOverviewPopup(false);
        setFilesOpen(false);
        setSideInitial(null);
        setSideOpen(true);
      }}
      onOpenCollaboration={() =>
        navigate({ teamId: team.id, view: "collaboration" })
      }
    />
  );
  return (
    <Tooltip.Provider delayDuration={380}>
      <a className="skip-link" href="#main">
        {tr("Skip to content")}
      </a>
      <div
        className="app-shell"
        data-scene={
          view === "host" ? (startView ? "start" : "reading") : "canvas"
        }
      >
        <WorkspaceBackdrop />
        <aside
          ref={navigationPanel}
          id="workspace-navigation"
          style={
            {
              ...(!narrow && navCollapsed ? {} : navigationResize.style),
              "--navigation-content-width": narrow
                ? "100%"
                : `${navigationResize.expandedWidth - 24}px`,
            } as CSSProperties
          }
          className={`sidebar ${sidebar ? "is-open" : ""} ${!narrow && navCollapsed ? "is-collapsed" : ""}`}
          inert={narrow ? !sidebar : navCollapsed}
          aria-label={tr("Workspace navigation")}
          onKeyDown={(event) => {
            if (
              !sidebar ||
              !narrow ||
              !event.currentTarget.contains(event.target as Node) ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              return;
            // The drawer owns keys only inside its DOM. Menus rendered into
            // portals handle their own dismissal and focus restoration.
            if (event.key === "Escape" && !event.defaultPrevented) {
              event.preventDefault();
              dismissNavigation();
              return;
            }
            if (event.key === "Tab") {
              const buttons = [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button:not(:disabled)",
                ),
              ].filter(
                (button) =>
                  !button.closest("[inert]") &&
                  button.getClientRects().length > 0,
              );
              const first = buttons[0],
                last = buttons.at(-1);
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }
          }}
        >
          <div className="workspace-bar">
            <div className="workspace-switch workspace-label">
              <span className="avatar">
                <SwarmMark />
              </span>
              <span>{workspace.name}</span>
            </div>
            {narrow && (
              <IconButton
                label={tr("Close sidebar")}
                className="drawer-dismiss"
                onClick={dismissNavigation}
              >
                <X size={17} />
              </IconButton>
            )}
          </div>
          <div className="sidebar-primary">
            <button
              className="sidebar-action new-conversation"
              data-glass-host
              type="button"
              disabled={busy}
              onClick={newChat}
            >
              <ButtonGlass />
              <Plus size={16} />
              <span>{tr("New chat")}</span>
            </button>
            <button
              className="sidebar-action"
              onClick={() => {
                setSearch("");
                setScreen("search");
              }}
            >
              <Icon name="search" />
              <span>{tr("Search workspace")}</span>
              <kbd>Ctrl K</kbd>
            </button>
          </div>
          <nav className="navigation" aria-label={tr("Workspace navigation")}>
            {workspace.chats.some((c) => c.starred) && (
              <section className="nav-group">
                <div className="group-heading">{tr("Favorites")}</div>
                {workspace.chats
                  .filter((c) => c.starred)
                  .map((c) => (
                    <button
                      className={`nav-row ${chat?.id === c.id ? "active" : ""}`}
                      key={c.id}
                      onClick={() =>
                        navigate({ teamId: c.teamId, chatId: c.id })
                      }
                    >
                      <Icon name="agent" />
                      <span>{c.title}</span>
                    </button>
                  ))}
              </section>
            )}
            {!!projectTeams.length && (
              <section className="nav-group">
                <div className="group-title">
                  <button
                    className="group-heading"
                    aria-expanded={!collapsed}
                    onClick={() => setCollapsed(!collapsed)}
                  >
                    {tr("Your teams")}
                    <ChevronDown
                      className={collapsed ? "rotate-left" : ""}
                      size={11 * ICON_SCALE}
                    />
                  </button>
                </div>
                <Disclosure open={!collapsed}>
                  {projectTeams.map((t) => (
                    <div
                      className={`team-block ${team.id === t.id ? "is-current-team" : ""}`}
                      key={t.id}
                    >
                      <div
                        className="team-heading"
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setTeamMenu(t.id);
                        }}
                      >
                        <button
                          className="nav-row"
                          title={t.name}
                          onClick={() => openHost(t.id)}
                        >
                          <span
                            className="team-mark team-dot-mark"
                            style={{ "--team-color": t.color } as CSSProperties}
                            aria-hidden="true"
                          />
                          <span>{t.name}</span>
                        </button>
                        <Menu
                          align="end"
                          label={tr("Team options")}
                          open={teamMenu === t.id}
                          onOpenChange={(open) =>
                            setTeamMenu(open ? t.id : null)
                          }
                          trigger={
                            <button
                              className="team-collapse team-more"
                              aria-label={tr("Team options for {name}", {
                                name: t.name,
                              })}
                            >
                              <MoreHorizontal size={14 * ICON_SCALE} />
                            </button>
                          }
                        >
                          <MenuItem
                            icon={<Settings2 size={14 * ICON_SCALE} />}
                            onSelect={() => {
                              setSettingsTeamId(t.id);
                              setExecutionTab("harnesses");
                              setExecutionSettings(true);
                            }}
                          >
                            {tr("Adjust team configuration")}
                          </MenuItem>
                          <MenuItem
                            icon={<Pencil size={14 * ICON_SCALE} />}
                            onSelect={() => setTeamRename(t)}
                          >
                            {tr("Rename")}
                          </MenuItem>
                          <MenuItem
                            icon={<Archive size={14 * ICON_SCALE} />}
                            disabled={activeTeams.length < 2}
                            onSelect={() => void archiveTeam(t, true)}
                          >
                            {tr("Archive team")}
                          </MenuItem>
                          <Separator />
                          <MenuItem
                            danger
                            icon={<Trash2 size={14 * ICON_SCALE} />}
                            disabled={activeTeams.length < 2}
                            onSelect={() => setTeamDelete(t)}
                          >
                            {tr("Delete team")}
                          </MenuItem>
                        </Menu>
                        <button
                          className="team-collapse"
                          aria-label={tr("Toggle {name}", { name: t.name })}
                          aria-expanded={teamExpanded[t.id] !== false}
                          onClick={() =>
                            setTeamExpanded({
                              ...teamExpanded,
                              [t.id]: teamExpanded[t.id] === false,
                            })
                          }
                        >
                          <ChevronDown
                            size={11 * ICON_SCALE}
                            className={
                              teamExpanded[t.id] === false ? "rotate-left" : ""
                            }
                          />
                        </button>
                      </div>
                      <Disclosure
                        open={teamExpanded[t.id] !== false}
                        className="team-views"
                      >
                        {(["host", "collaboration", "history"] as const).map(
                          (section) => (
                            <Fragment key={section}>
                              <div className="team-view-row">
                                <button
                                  onContextMenu={(event) => {
                                    if (section !== "host") return;
                                    event.preventDefault();
                                    setHostMenu(t.id);
                                  }}
                                  className={`nav-row team-home ${team.id === t.id && view === section && (section !== "host" || chat?.id === t.mainChatId) ? "active" : ""}`}
                                  aria-current={
                                    team.id === t.id &&
                                    view === section &&
                                    (section !== "host" ||
                                      chat?.id === t.mainChatId)
                                      ? "page"
                                      : undefined
                                  }
                                  onClick={() =>
                                    section === "host"
                                      ? openHost(t.id)
                                      : navigate({
                                          teamId: t.id,
                                          view: section,
                                        })
                                  }
                                >
                                  {section === "host" ? (
                                    <MessageSquare size={14 * ICON_SCALE} />
                                  ) : section === "collaboration" ? (
                                    <Users size={14 * ICON_SCALE} />
                                  ) : (
                                    <GitBranch size={14 * ICON_SCALE} />
                                  )}
                                  <span>
                                    {section === "host"
                                      ? "Host"
                                      : section === "collaboration"
                                        ? tr("Collaboration")
                                        : tr("History")}
                                  </span>
                                </button>
                                {section === "host" && (
                                  <Menu
                                    open={hostMenu === t.id}
                                    onOpenChange={(open) =>
                                      setHostMenu(open ? t.id : null)
                                    }
                                    trigger={
                                      <IconButton label={tr("Host options")}>
                                        <MoreHorizontal size={14} />
                                      </IconButton>
                                    }
                                  >
                                    <MenuItem
                                      onSelect={() => {
                                        const parent = workspace.chats.find(
                                          (c) => c.id === t.mainChatId,
                                        );
                                        if (parent) void forkChat(parent);
                                      }}
                                    >
                                      {tr("New branch chat")}
                                    </MenuItem>
                                  </Menu>
                                )}
                                {section === "host" &&
                                  branchesByTeam.has(t.id) && (
                                    <button
                                      type="button"
                                      className="team-collapse host-branches-toggle"
                                      aria-label={tr("Toggle Host branches")}
                                      aria-expanded={
                                        hostBranches[t.id] !== false
                                      }
                                      onClick={() =>
                                        setHostBranches((old) => ({
                                          ...old,
                                          [t.id]: old[t.id] === false,
                                        }))
                                      }
                                    >
                                      <ChevronDown
                                        size={12}
                                        className={
                                          hostBranches[t.id] === false
                                            ? "rotate-left"
                                            : ""
                                        }
                                      />
                                    </button>
                                  )}
                              </div>
                              {section === "host" && (
                                <Disclosure open={hostBranches[t.id] !== false}>
                                  <HostBranches
                                    branches={branchesByTeam.get(t.id) ?? []}
                                    activeChat={
                                      team.id === t.id && view === "host"
                                        ? chat?.id
                                        : undefined
                                    }
                                    onOpen={(id) =>
                                      navigate({
                                        teamId: t.id,
                                        chatId: id,
                                        view: "host",
                                      })
                                    }
                                    onRemove={(id) =>
                                      setRemoveChat(
                                        workspace.chats.find(
                                          (c) => c.id === id,
                                        ) ?? null,
                                      )
                                    }
                                  />
                                </Disclosure>
                              )}
                            </Fragment>
                          ),
                        )}
                      </Disclosure>
                    </div>
                  ))}
                </Disclosure>
              </section>
            )}
            {!!independentChats.length && (
              <section className="nav-group">
                <div className="group-heading">{tr("Independent chats")}</div>
                {independentChats.map((item) => (
                  <div className="host-branch-row" key={item.id}>
                    <button
                      className={`nav-row ${chat?.id === item.id ? "active" : ""}`}
                      aria-current={chat?.id === item.id ? "page" : undefined}
                      title={item.title}
                      onClick={() =>
                        navigate({ teamId: item.teamId, chatId: item.id })
                      }
                    >
                      <MessageSquare size={15} />
                      <span>{item.title}</span>
                    </button>
                    <Menu
                      trigger={
                        <IconButton label={tr("Chat options")}>
                          <MoreHorizontal size={14} />
                        </IconButton>
                      }
                    >
                      <MenuItem onSelect={() => setRemoveChat(item)}>
                        {tr("Delete chat")}
                      </MenuItem>
                    </Menu>
                  </div>
                ))}
              </section>
            )}
          </nav>
          <div className="sidebar-bottom">
            <ApplicationMenu
              language={workspace.language}
              settings={() => openSettings()}
              team={() => openSettings("team:harnesses")}
              changelog={() => setScreen("changelog")}
              about={() => setScreen("about")}
              shortcuts={() => setScreen("shortcuts")}
              onError={setNotice}
            />
          </div>
          {!narrow && !navCollapsed && (
            <div
              className="detail-resize-handle navigation-resize-handle"
              role="separator"
              tabIndex={0}
              aria-label={tr("Resize navigation")}
              aria-orientation="vertical"
              {...navigationResize.handle}
            />
          )}
        </aside>
        {sidebar && (
          <button
            className="sidebar-scrim"
            aria-label={tr("Close sidebar")}
            onClick={dismissNavigation}
          />
        )}
        <div className="work-area" inert={narrow && sidebar}>
          <div className="workspace-content">
            <main
              id="main"
              ref={surfaceRef}
              className={`surface ${startView && view === "host" ? "is-start" : chat ? "has-chat" : ""} ${view !== "host" ? "canvas-surface" : ""}`}
            >
              <h1 className="sr-only">
                {view === "host"
                  ? team.name
                  : view === "history"
                    ? tr("History")
                    : tr("Collaboration")}
              </h1>
              <header className="topbar">
                <div className="topbar-leading">
                  <IconButton
                    label={tr(
                      (narrow ? !sidebar : navCollapsed)
                        ? "Open sidebar"
                        : "Close sidebar",
                    )}
                    className="navigation-toggle"
                    ref={navigationTrigger}
                    aria-expanded={narrow ? sidebar : !navCollapsed}
                    aria-controls="workspace-navigation"
                    onClick={toggleNavigation}
                  >
                    <PanelLeft size={16 * ICON_SCALE} />
                  </IconButton>
                  {view === "host" ? (
                    <Menu
                      className="chat-menu"
                      trigger={
                        <button
                          className="chat-switch"
                          aria-label={tr("Switch chat")}
                        >
                          <SwarmMark className="host-heading-mark" />
                          <span>{team.name}</span>
                          <ChevronDown size={12 * ICON_SCALE} />
                        </button>
                      }
                    >
                      {teamChats.length > 0 && (
                        <>
                          <MenuItem
                            icon={<Plus size={15 * ICON_SCALE} />}
                            onSelect={newChat}
                            shortcut="Ctrl ⇧ O"
                          >
                            {tr("New chat")}
                          </MenuItem>
                          <Separator />
                        </>
                      )}
                      {teamChats.length ? (
                        teamChats.map((c) => (
                          <MenuItem
                            key={c.id}
                            icon={<Icon name="agent" />}
                            onSelect={() =>
                              navigate({ teamId: team.id, chatId: c.id })
                            }
                          >
                            {c.title}
                          </MenuItem>
                        ))
                      ) : (
                        <div className="menu-empty">{tr("No history")}</div>
                      )}
                    </Menu>
                  ) : (
                    <div className="canvas-title">
                      <span>{team.name}</span>
                      <span>/</span>
                      <strong>
                        {view === "history"
                          ? tr("History")
                          : tr("Collaboration")}
                      </strong>
                    </div>
                  )}
                  <button
                    type="button"
                    className="icon-button execution-settings-trigger"
                    onClick={() => {
                      setSettingsTeamId(team.id);
                      setExecutionTab("harnesses");
                      setExecutionSettings(true);
                    }}
                    aria-label={tr("Team capabilities")}
                  >
                    <Settings2 size={15 * ICON_SCALE} />
                  </button>
                </div>
                {!team.independent && (
                  <WorkspaceViews
                    active={view}
                    onChange={(next) => {
                      const previous = workspace.chats.find(
                        (c) =>
                          c.id === team.lastChatId &&
                          c.teamId === team.id &&
                          !c.archived,
                      );
                      navigate({
                        teamId: team.id,
                        view: next,
                        chatId:
                          next === "host"
                            ? (previous?.id ?? team.mainChatId)
                            : undefined,
                      });
                    }}
                  />
                )}
                <div className="topbar-trailing">
                  {view === "history" && !team.independent && (
                    <button
                      className="text-button"
                      onClick={() => setRecordsOpen(true)}
                    >
                      {tr("Project records")}
                    </button>
                  )}
                  {chat && view === "host" && (
                    <div className="topbar-actions">
                      <Menu
                        align="end"
                        trigger={
                          <IconButton label={tr("Chat options")}>
                            <MoreHorizontal size={17 * ICON_SCALE} />
                          </IconButton>
                        }
                      >
                        {overflowActions && (
                          <>
                            <MenuItem
                              icon={<MessageSquare size={15} />}
                              onSelect={toggleSideQuestion}
                            >
                              {tr("Side question")}
                            </MenuItem>
                            {!team.independent && (
                              <MenuItem
                                icon={<PanelRight size={15} />}
                                onSelect={toggleFiles}
                              >
                                {tr(
                                  filesOpen
                                    ? "Close file panel"
                                    : "Open file panel",
                                )}
                              </MenuItem>
                            )}
                            {!team.independent && overflowServices && (
                              <MenuItem
                                icon={<Monitor size={15} />}
                                onSelect={toggleServices}
                              >
                                {tr("Running services")}
                              </MenuItem>
                            )}
                            <Separator />
                          </>
                        )}
                        <MenuItem
                          icon={<Pencil size={14 * ICON_SCALE} />}
                          onSelect={() => setRename(chat)}
                        >
                          {tr("Rename")}
                        </MenuItem>
                        {chat.hasRevisions && (
                          <MenuItem onSelect={() => setRevisionHistory(true)}>
                            {tr("Earlier conversation versions")}
                          </MenuItem>
                        )}
                        <Separator />
                        <MenuItem
                          icon={<Archive size={14 * ICON_SCALE} />}
                          onSelect={() => {
                            if (
                              update((old) => ({
                                ...old,
                                chats: old.chats.map((c) =>
                                  c.id === chat.id
                                    ? { ...c, archived: !c.archived }
                                    : c,
                                ),
                              }))
                            )
                              setNotice(
                                chat.archived
                                  ? tr("Conversation restored")
                                  : tr("Conversation archived"),
                              );
                          }}
                        >
                          {chat.archived
                            ? tr("Restore chat")
                            : tr("Archive chat")}
                        </MenuItem>
                      </Menu>
                    </div>
                  )}
                  {chat &&
                    !team.independent &&
                    !overflowServices &&
                    view === "host" && (
                      <IconButton
                        className="running-services-trigger"
                        label={tr("Running services")}
                        aria-expanded={servicesOpen}
                        onClick={toggleServices}
                      >
                        <Monitor size={16 * ICON_SCALE} />
                        {runningServices.count > 0 && (
                          <span className="running-services-count">
                            {runningServices.count}
                          </span>
                        )}
                      </IconButton>
                    )}
                  {chat && view === "host" && !overflowActions && (
                    <IconButton
                      label={tr("Side question")}
                      aria-expanded={sideOpen}
                      onClick={toggleSideQuestion}
                    >
                      <MessageSquare size={16} />
                    </IconButton>
                  )}
                  {chat &&
                    view === "host" &&
                    (overviewDocked ? (
                      <IconButton
                        label={tr("Workspace overview")}
                        className={`overview-toggle ${overviewOpen && !sideOpen && !filesOpen ? "is-active" : ""}`}
                        aria-expanded={overviewOpen && !sideOpen && !filesOpen}
                        onClick={() => {
                          if (sideOpen || filesOpen) {
                            setSideOpen(false);
                            setFilesOpen(false);
                            setOverviewOpen(true);
                          } else setOverviewOpen(!overviewOpen);
                        }}
                      >
                        <ListTree size={16} />
                      </IconButton>
                    ) : (
                      <Popover.Root
                        open={overviewPopup}
                        onOpenChange={setOverviewPopup}
                      >
                        <Popover.Trigger asChild>
                          <IconButton
                            label={tr("Workspace overview")}
                            className={`overview-toggle ${overviewPopup ? "is-active" : ""}`}
                          >
                            <ListTree size={16} />
                          </IconButton>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            className="overview-popover"
                            sideOffset={10}
                            collisionPadding={12}
                            align="end"
                            aria-label={tr("Workspace overview")}
                          >
                            {overviewPanel}
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    ))}
                  {!team.independent && !overflowActions && (
                    <IconButton
                      label={tr(
                        filesOpen ? "Close file panel" : "Open file panel",
                      )}
                      className="files-toggle"
                      aria-expanded={filesOpen}
                      onClick={toggleFiles}
                    >
                      <PanelRight size={16} />
                    </IconButton>
                  )}
                </div>
              </header>
              {view !== "host" ? (
                <ViewBoundary
                  key={`${team.id}:${view}`}
                  onBack={() =>
                    navigate({
                      teamId: team.id,
                      chatId: team.lastChatId ?? team.mainChatId,
                    })
                  }
                >
                  <Suspense
                    fallback={
                      <div
                        className="view-feedback"
                        role="status"
                        aria-busy="true"
                      >
                        <LoaderCircle size={18} className="spinner" />
                        <span>{tr("Loading…")}</span>
                      </div>
                    }
                  >
                    <TeamCanvas
                      key={`${team.id}:${view}`}
                      workspace={workspace}
                      team={team}
                      mode={view}
                      filesOpen={filesOpen}
                      chatId={
                        route.chatId ?? team.lastChatId ?? team.mainChatId
                      }
                      memberAnchor={
                        route.memberId
                          ? {
                              memberId: route.memberId,
                              messageId: route.messageId,
                              workId: route.workId,
                            }
                          : undefined
                      }
                      onUpdate={update}
                      onNavigate={(id, messageId) =>
                        navigate({
                          teamId: team.id,
                          chatId: id || team.lastChatId,
                          messageId,
                        })
                      }
                      onAddMember={() => setScreen("member")}
                      onSettings={(tab = "harnesses") => {
                        setSettingsTeamId(team.id);
                        setExecutionTab(tab);
                        setExecutionSettings(true);
                      }}
                      onNavigateMember={(memberId, messageId, workId) =>
                        navigate({
                          teamId: team.id,
                          view: "collaboration",
                          memberId,
                          messageId,
                          workId,
                        })
                      }
                      onDelivery={openDelivery}
                    />
                  </Suspense>
                </ViewBoundary>
              ) : (
                <div
                  className="host-conversation"
                  {...(!team.independent && {
                    id: "workspace-panel",
                    role: "tabpanel",
                    "aria-labelledby": "workspace-tab-host",
                  })}
                >
                  {overviewDocked &&
                    overviewOpen &&
                    !sideOpen &&
                    !filesOpen &&
                    overviewPanel}
                  <div
                    className="conversation-area"
                    ref={thread}
                    onWheel={(event) => {
                      inspectingHostActivity.current = false;
                      if (event.deltaY < 0) followHost.current = false;
                      else syncHostScroll();
                    }}
                    onTouchStart={() => {
                      inspectingHostActivity.current = false;
                      followHost.current = false;
                    }}
                    onKeyDown={(event) => {
                      if (
                        [
                          "PageUp",
                          "PageDown",
                          "Home",
                          "End",
                          "ArrowUp",
                          "ArrowDown",
                        ].includes(event.key)
                      )
                        inspectingHostActivity.current = false;
                    }}
                    onClickCapture={(event) => {
                      if (
                        (event.target as Element).closest(
                          ".activity-summary, .activity-toggle",
                        )
                      ) {
                        inspectingHostActivity.current = true;
                        followHost.current = false;
                      }
                    }}
                    onScroll={syncHostScroll}
                    onPointerDownCapture={(event) => {
                      if (
                        !(event.target as Element).closest(
                          ".activity-summary, .activity-toggle",
                        )
                      )
                        inspectingHostActivity.current = false;
                    }}
                  >
                    {chat && (
                      <div
                        className="messages"
                        role="log"
                        aria-live="polite"
                        aria-relevant="additions text"
                        aria-label={tr("Conversation")}
                      >
                        {chat.historyBefore && (
                          <button
                            className="load-older-messages"
                            disabled={loadingOlder}
                            onClick={async () => {
                              const element = thread.current;
                              const height = element?.scrollHeight ?? 0;
                              const top = element?.scrollTop ?? 0;
                              followHost.current = false;
                              setLoadingOlder(true);
                              try {
                                await product.loadOlder(chat.id);
                                requestAnimationFrame(() => {
                                  if (element)
                                    element.scrollTop =
                                      top + element.scrollHeight - height;
                                });
                              } catch (error) {
                                setNotice((error as Error).message);
                              } finally {
                                setLoadingOlder(false);
                              }
                            }}
                          >
                            {tr(
                              loadingOlder
                                ? "Loading earlier messages…"
                                : "Load earlier messages",
                            )}
                          </button>
                        )}
                        {chat.parent && (
                          <div className="branch-context">
                            <GitBranch size={14 * ICON_SCALE} />
                            <span>{chat.title}</span>
                            <button
                              onClick={() =>
                                navigate({ teamId: team.id, view: "history" })
                              }
                            >
                              {tr("{count} retained", {
                                count: chat.inheritedDefinitions?.length || 0,
                              })}
                              <ArrowUpRight size={12 * ICON_SCALE} />
                            </button>
                          </div>
                        )}
                        {!!chat.inheritedDefinitions?.length && (
                          <details className="branch-definitions">
                            <summary>{tr("Context")}</summary>
                            {chat.inheritedDefinitions.map((d) => (
                              <div key={d.id}>
                                <span>{tr(definitionLabels[d.kind])}</span>
                                <strong>{d.title}</strong>
                                <p>{d.text}</p>
                              </div>
                            ))}
                          </details>
                        )}
                        {chat.messages.map((m) => {
                          const images =
                            m.role === "host"
                              ? []
                              : m.files.filter(isImageAttachment);
                          const attachments = images.length
                            ? m.files.filter((file) => !isImageAttachment(file))
                            : m.files;
                          return (
                            <article
                              className={`message message-${m.role ?? "user"} ${focusedHostMessageId === m.id ? "highlighted" : ""}`}
                              key={m.id}
                              id={`message-${m.id}`}
                              tabIndex={-1}
                            >
                              {m.role === "host" && (
                                <div className="message-heading">
                                  <span className="message-avatar">
                                    <SwarmMark
                                      size={24}
                                      animated
                                      active={Boolean(m.pending)}
                                    />
                                    Host
                                  </span>
                                </div>
                              )}
                              {m.execution &&
                                m.execution.status !== "submitted" &&
                                !(
                                  m.execution.status === "running" &&
                                  m.activity?.length
                                ) && (
                                  <ExecutionReceipt
                                    execution={m.execution}
                                    teamId={team.id}
                                  />
                                )}
                              {m.references
                                ?.filter((ref) => ref.kind === "global-skill")
                                .map((ref) => (
                                  <span className="skill-tag" key={ref.id}>
                                    <Icon name="skills" />
                                    {ref.label} · r{ref.revision}
                                  </span>
                                ))}
                              {m.skill && (
                                <span className="skill-tag">
                                  <Icon name="skills" />
                                  {m.skill}
                                </span>
                              )}
                              {!!m.activity?.length && (
                                <ConversationActivity
                                  items={m.activity}
                                  members={workspace.members.filter(
                                    (member) => member.teamId === team.id,
                                  )}
                                  running={m.pending}
                                />
                              )}
                              {images.length > 0 && (
                                <div className="files-row sent-images">
                                  {images.map((file) => fileButton(file))}
                                </div>
                              )}
                              {editing?.message.id !== m.id &&
                                (m.text.trim() ||
                                  m.pending ||
                                  (!m.files.length && !m.execution)) && (
                                  <MessageContent
                                    text={m.text}
                                    pending={m.pending}
                                    artifacts={(m.artifacts ?? []).map((a) => ({
                                      ...a,
                                      teamId: team.id,
                                    }))}
                                  />
                                )}
                              {m.role === "host" &&
                              !m.pending &&
                              m.activity?.length &&
                              chat.branchId &&
                              folder &&
                              editing?.message.id !== m.id ? (
                                <HostProjectFiles
                                  text={m.text}
                                  items={m.activity}
                                  onOpen={(file) => {
                                    setSideOpen(false);
                                    setOverviewPopup(false);
                                    setFilesMounted(true);
                                    setFileRequest({
                                      teamId: team.id,
                                      branchId: chat.branchId!,
                                      path: file.path,
                                      line: file.line,
                                    });
                                    setFilesOpen(true);
                                  }}
                                />
                              ) : null}
                              {workspace.definitions
                                .filter(
                                  (d) =>
                                    d.chatId === chat.id &&
                                    d.messageId === m.id,
                                )
                                .map((d) => (
                                  <button
                                    key={d.id}
                                    className="message-definition"
                                    onClick={() =>
                                      navigate({
                                        teamId: team.id,
                                        view: "history",
                                      })
                                    }
                                  >
                                    <BookmarkPlus size={12 * ICON_SCALE} />
                                    {d.title}
                                    <ArrowUpRight size={11 * ICON_SCALE} />
                                  </button>
                                ))}

                              {attachments.length > 0 && (
                                <div className="files-row">
                                  {attachments.map((f) => fileButton(f))}
                                </div>
                              )}
                              {editing?.message.id !== m.id && (
                                <footer className="host-message-actions">
                                  {m.role === "user" &&
                                    m.recordId &&
                                    chat.historyHead && (
                                      <>
                                        <IconButton
                                          label={tr("Branch to new chat")}
                                          onClick={() => void forkChat(chat, m)}
                                        >
                                          <GitBranch size={14} />
                                        </IconButton>
                                        <IconButton
                                          label={tr("Rewind conversation")}
                                          onClick={() =>
                                            setRewind({
                                              message: m,
                                              head: chat.historyHead!,
                                              request: crypto.randomUUID(),
                                            })
                                          }
                                        >
                                          <RotateCcw size={14} />
                                        </IconButton>
                                        <IconButton
                                          label={tr("Edit message")}
                                          onClick={() =>
                                            setEditing({
                                              message: m,
                                              text: m.text,
                                              head: chat.historyHead!,
                                              request: crypto.randomUUID(),
                                            })
                                          }
                                        >
                                          <Pencil size={14} />
                                        </IconButton>
                                      </>
                                    )}
                                  <IconButton
                                    label={tr("Copy message")}
                                    onClick={() => void copyMessage(m)}
                                  >
                                    <Copy size={14} />
                                  </IconButton>
                                  {m.role === "host" && (
                                    <Menu
                                      align="end"
                                      trigger={
                                        <IconButton
                                          label={tr("Message actions")}
                                          className="message-save"
                                        >
                                          <MoreHorizontal
                                            size={16 * ICON_SCALE}
                                          />
                                        </IconButton>
                                      }
                                    >
                                      <MenuItem
                                        icon={<GitBranch size={14} />}
                                        disabled={!m.recordId || !!m.pending}
                                        onSelect={() => void forkChat(chat, m)}
                                      >
                                        {tr("Branch to new chat")}
                                      </MenuItem>
                                    </Menu>
                                  )}
                                  <time
                                    dateTime={new Date(
                                      m.createdAt,
                                    ).toISOString()}
                                  >
                                    {new Date(m.createdAt).toLocaleTimeString(
                                      locale,
                                      { hour: "2-digit", minute: "2-digit" },
                                    )}
                                  </time>
                                </footer>
                              )}
                              {editing?.message.id === m.id && (
                                <MessageEditor
                                  value={editing.text}
                                  original={m.text}
                                  busy={busy}
                                  onChange={(text) =>
                                    setEditing({
                                      ...editing,
                                      text,
                                      request: crypto.randomUUID(),
                                    })
                                  }
                                  onCancel={() => setEditing(null)}
                                  onSave={() =>
                                    void revise(
                                      chat,
                                      m,
                                      "edit",
                                      editing.head,
                                      editing.request,
                                      editing.text.trim(),
                                    )
                                  }
                                />
                              )}
                            </article>
                          );
                        })}
                        {chat.olderRecovery?.map((execution) => (
                          <ExecutionReceipt
                            key={execution.workId}
                            execution={execution}
                            teamId={team.id}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="composer-position">
                    <ApprovalRequests
                      teamId={team.id}
                      workspace={workspace}
                      onPending={setPendingWork}
                    />
                    {startView && (
                      <div className="welcome">
                        <SwarmMark size={48} animated />
                        <h2>{tr("What shall we work on?")}</h2>
                      </div>
                    )}
                    {chat && !hostAtBottom && (
                      <button
                        type="button"
                        className="thread-bottom host-thread-bottom"
                        aria-label={tr("Scroll to latest")}
                        onClick={() => {
                          inspectingHostActivity.current = false;
                          followHost.current = true;
                          thread.current?.scrollTo({
                            top: thread.current.scrollHeight,
                            behavior: reduceMotion ? "instant" : "smooth",
                          });
                        }}
                      >
                        <ArrowDown size={15} />
                        {tr("Latest")}
                      </button>
                    )}
                    {singleResult && (
                      <button
                        type="button"
                        className="conversation-updates-trigger"
                        disabled={viewingDelivery}
                        onClick={() => void openDelivery(singleResult.id, true)}
                      >
                        <span>{tr("View result")}</span>
                        <span title={singleResult.title}>
                          {singleResult.title}
                        </span>
                        <ArrowDown size={14} aria-hidden="true" />
                      </button>
                    )}
                    {!singleResult && !!pendingUpdates.length && (
                      <Popover.Root
                        open={updatesOpen}
                        onOpenChange={setUpdatesOpen}
                      >
                        <Popover.Trigger asChild>
                          <button className="conversation-updates-trigger">
                            <span>
                              {pendingLabel} · {pendingUpdates.length}
                            </span>
                            <span>{pendingUpdates.at(-1)?.title}</span>
                            <ChevronDown size={14} />
                          </button>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            className="deliveries-popover"
                            side="top"
                            align="end"
                            sideOffset={8}
                            aria-label={pendingLabel}
                          >
                            <div className="popover-heading">
                              {pendingLabel}
                            </div>
                            {pendingUpdates.map((d) => (
                              <button
                                key={d.id}
                                className="delivery-row"
                                disabled={viewingDelivery}
                                onClick={() => {
                                  setUpdatesOpen(false);
                                  void openDelivery(d.id, true);
                                }}
                              >
                                <span>
                                  <strong>{d.title}</strong>
                                  <small>{d.summary}</small>
                                </span>
                                <ArrowDown size={14} />
                              </button>
                            ))}
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    )}
                    <ExecutionActivity
                      pendingWork={pendingWork}
                      onAdjust={
                        draft.hostOnly &&
                        draft.text.trim() &&
                        !busy &&
                        !draft.text.trim().startsWith("/btw")
                          ? (work) =>
                              void send({
                                workId: work.id,
                                expectedRevision: work.revision,
                              })
                          : undefined
                      }
                      workspace={workspace}
                      teamId={team.id}
                      chatId={chat?.id}
                      onSettings={() => {
                        setSettingsTeamId(team.id);
                        setExecutionTab("harnesses");
                        setExecutionSettings(true);
                      }}
                    />
                    <ComposerSurface
                      className="composer"
                      onSubmit={(e) => {
                        e.preventDefault();
                        send();
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.currentTarget.classList.add("drag-over");
                      }}
                      onDragLeave={(e) =>
                        e.currentTarget.classList.remove("drag-over")
                      }
                      onDrop={(e) => {
                        e.preventDefault();
                        e.currentTarget.classList.remove("drag-over");
                        void addFiles([...e.dataTransfer.files]);
                      }}
                    >
                      <div
                        className="composer-workspace composer-tray"
                        aria-label={tr("Workspace")}
                      >
                        <span className="composer-host-badge">
                          <Monitor size={13} aria-hidden="true" />
                          <span>{tr("This computer")}</span>
                        </span>
                        <span className="composer-tray-sep" aria-hidden="true">
                          /
                        </span>
                        <button
                          type="button"
                          className="composer-folder"
                          title={folder}
                          aria-label={tr(
                            folder ? "Change project folder" : "Choose project",
                          )}
                          disabled={busy || !settings}
                          onClick={() => void chooseFolder()}
                        >
                          <Folder size={13} aria-hidden="true" />
                          <span>{folderName ?? tr("Choose project")}</span>
                        </button>
                        {(supportsSolo || draft.hostOnly) && (
                          <Tooltip.Root>
                            <Tooltip.Trigger asChild>
                              <button
                                className="solo-host-switch"
                                type="button"
                                aria-pressed={!!draft.hostOnly}
                                disabled={busy}
                                onClick={() =>
                                  updateDraft({
                                    hostOnly: draft.hostOnly ? undefined : true,
                                  })
                                }
                              >
                                {draft.hostOnly ? (
                                  <Check size={13} aria-hidden />
                                ) : (
                                  <UserRound size={13} aria-hidden />
                                )}
                                {tr("Host only")}
                              </button>
                            </Tooltip.Trigger>
                            <Tooltip.Portal>
                              <Tooltip.Content
                                className="tooltip"
                                side="top"
                                sideOffset={7}
                              >
                                {tr(
                                  "Let the Host work directly in this chat without delegating.",
                                )}
                              </Tooltip.Content>
                            </Tooltip.Portal>
                          </Tooltip.Root>
                        )}
                        <ContextIndicator usage={team.context} />
                      </div>
                      {selectedSkill && (
                        <div className="selected-skill">
                          <Icon name="skills" />
                          {selectedSkill.name}
                          <button
                            type="button"
                            aria-label={tr("Remove skill")}
                            onClick={() => updateDraft({ skillId: undefined })}
                          >
                            <X size={12 * ICON_SCALE} />
                          </button>
                        </div>
                      )}
                      {!!draft.references?.length && (
                        <div className="files-row">
                          {draft.references.map((ref) => (
                            <span
                              className="selected-skill"
                              key={`${ref.kind}:${ref.id}`}
                            >
                              {ref.label}
                              {ref.kind === "global-skill" &&
                                ` · r${ref.revision}`}
                              <button
                                type="button"
                                aria-label={tr("Remove {name}", {
                                  name: ref.label,
                                })}
                                onClick={() =>
                                  updateDraft({
                                    references: draft.references?.filter(
                                      (r) =>
                                        r.id !== ref.id || r.kind !== ref.kind,
                                    ),
                                  })
                                }
                              >
                                <X size={14} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      {draft.files.length > 0 && (
                        <div className="files-row">
                          {draft.files.map((f) => fileButton(f, true))}
                        </div>
                      )}
                      <ComposerInput
                        ref={editor}
                        value={draft.text}
                        references={draft.references ?? []}
                        workspace={workspace}
                        team={team}
                        onChange={updateDraft}
                        onSend={send}
                        onFiles={(files) => void addFiles(files)}
                        onCreateSkill={() => setScreen("skill")}
                        onPlugins={() => setScreen("plugins")}
                      />
                      <ComposerChin className="composer-toolbar">
                        <input
                          ref={uploads}
                          type="file"
                          multiple
                          hidden
                          aria-label={tr("Choose attachments")}
                          onChange={(e) =>
                            void addFiles([...(e.target.files || [])])
                          }
                        />
                        <div className="composer-leading-controls">
                          <IconButton
                            label={tr("Attach images, files, or videos")}
                            onClick={() => uploads.current?.click()}
                            disabled={busy}
                          >
                            {busy ? (
                              <LoaderCircle
                                size={15 * ICON_SCALE}
                                className="spinner"
                              />
                            ) : (
                              <Icon name="attach" />
                            )}
                          </IconButton>
                          <RuntimeControls
                            showContext={false}
                            host
                            team={team}
                            executionConfig={
                              workspace.executions?.[team.id]?.host?.config ??
                              workspace.executions?.[team.id]?.settings?.config
                            }
                            runningConfig={
                              workspace.executions?.[team.id]?.host
                                ?.runningConfig
                            }
                            running={
                              !!workspace.executions?.[team.id]?.host
                                ?.runningConfig
                            }
                            onChange={(runtime, choice) =>
                              product.configure(team.id, runtime, choice)
                            }
                            onSettings={(tab = "harnesses") => {
                              setSettingsTeamId(team.id);
                              setExecutionTab(tab);
                              setExecutionSettings(true);
                            }}
                          />
                        </div>
                        <IconButton
                          label={tr("Send message")}
                          data-glass-host
                          className={`send-button ${draft.text.trim() || draft.files.length ? "ready" : ""}`}
                          type="submit"
                          disabled={
                            busy || (!draft.text.trim() && !draft.files.length)
                          }
                        >
                          {(draft.text.trim() || draft.files.length > 0) &&
                          !busy ? (
                            <ButtonGlass />
                          ) : null}
                          <Icon name="send" />
                        </IconButton>
                      </ComposerChin>
                    </ComposerSurface>
                    {!draft.text.trim() &&
                      runningServices.listing?.suggestion?.text && (
                        <div className="resource-suggestion">
                          <button
                            type="button"
                            onClick={() => {
                              updateDraft({
                                text: runningServices.listing!.suggestion!
                                  .text!,
                              });
                              editor.current?.focus();
                              void runningServices
                                .dismiss()
                                .catch((error) => setNotice(error.message));
                            }}
                          >
                            <ArrowUpRight size={13} />
                            <span>
                              {runningServices.listing.suggestion.text}
                            </span>
                          </button>
                        </div>
                      )}

                    {startView && (
                      <div className="welcome-actions">
                        {[
                          {
                            label: "Explore an idea",
                            hint: "Clarify goals, scope, and technical constraints",
                            text: "I have an idea I'd like to explore. Help me clarify the goal and constraints before we start.",
                            icon: <MessageSquare size={15} />,
                          },
                          {
                            label: "Plan a project",
                            hint: "Break work into milestones and assign members",
                            text: "Help me turn this goal into a practical plan with clear responsibilities and checkpoints.",
                            icon: <GitBranch size={15} />,
                          },
                          {
                            label: "Review progress",
                            hint: "Audit completed deliverables and next steps",
                            text: "Review our current progress, completed work, open questions, and the next useful step.",
                            icon: <Users size={15} />,
                          },
                        ].map((item) => (
                          <button
                            key={item.label}
                            type="button"
                            className="starter-action"
                            title={tr(item.hint)}
                            onClick={() => {
                              const input = editor.current;
                              const snippet = tr(item.text);
                              // Quick starts append to an existing draft. Selecting a hint
                              // never deletes the text the user has highlighted.
                              const from = draft.text.length;
                              const insert =
                                (from && !/\s$/.test(draft.text.slice(0, from))
                                  ? "\n"
                                  : "") + snippet;
                              updateDraft({
                                text: draft.text + insert,
                              });
                              input?.focus();
                              requestAnimationFrame(() =>
                                input?.setSelectionRange(
                                  from + insert.length,
                                  from + insert.length,
                                ),
                              );
                            }}
                          >
                            <span className="starter-icon" aria-hidden="true">
                              {item.icon}
                            </span>
                            <span>{tr(item.label)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
              {servicesOpen && view === "host" && (
                <RunningServices
                  key={team.id}
                  teamId={team.id}
                  workspace={workspace}
                  listing={runningServices.listing}
                  error={runningServices.error}
                  refresh={runningServices.refresh}
                  onClose={() => setServicesOpen(false)}
                />
              )}
              {openedDelivery && (
                <DetailPanel
                  className="delivery-detail"
                  label={tr("Delivery details")}
                  onClose={() => setDeliveryId(null)}
                  fallbackFocus={() =>
                    document.querySelector<HTMLButtonElement>(
                      ".delivery-trigger",
                    )
                  }
                >
                  <header>
                    <Package size={16 * ICON_SCALE} />
                    <strong>{openedDelivery.title}</strong>
                    {openedDelivery.version > 1 && (
                      <span>v{openedDelivery.version}</span>
                    )}
                    <IconButton
                      label={tr("Close delivery")}
                      onClick={() => setDeliveryId(null)}
                    >
                      <X size={16 * ICON_SCALE} />
                    </IconButton>
                  </header>
                  <div className="detail-scroll">
                    {(openedDelivery.hostDelivery?.superseded ||
                      openedDelivery.hostDelivery?.stale) && (
                      <span className="muted">
                        {tr(
                          openedDelivery.hostDelivery.superseded
                            ? "Later result available"
                            : "Earlier context",
                        )}
                      </span>
                    )}
                    <details className="delivery-host-note">
                      <summary>{tr("Host notes")}</summary>
                      <MessageContent
                        text={openedDelivery.summary}
                        artifacts={(openedDelivery.artifactIds ?? []).map(
                          (a) => ({ ...a, teamId: team.id }),
                        )}
                      />
                    </details>
                    <div className="delivery-content">
                      <MessageContent text={openedDelivery.content} />
                    </div>
                    {openedDelivery.files?.map((file) => fileButton(file))}
                    {openedDelivery.artifactIds?.map((file) => (
                      <a
                        className="file-chip"
                        key={file.id}
                        href={`/api/product/teams/${team.id}/artifacts/${file.id}/download`}
                        download
                      >
                        <Paperclip size={15 * ICON_SCALE} />
                        <span>{file.name}</span>
                      </a>
                    ))}
                    <button
                      className="detail-link"
                      onClick={() => {
                        const item = openedDelivery;
                        navigate({
                          teamId: team.id,
                          chatId: item.chatId,
                          messageId: item.messageId,
                        });
                      }}
                    >
                      {tr("View conversation")}
                      <ArrowUpRight size={13 * ICON_SCALE} />
                    </button>
                  </div>
                </DetailPanel>
              )}
            </main>
            {chat && view === "host" && (
              <SideQuestion
                key={chat.id}
                teamId={team.id}
                chatId={chat.id}
                initial={sideInitial}
                open={sideOpen}
                close={closeSideQuestion}
              />
            )}
            {filesMounted &&
              !team.independent &&
              (() => {
                const contextChat =
                  chat ??
                  workspace.chats.find(
                    (c) =>
                      c.teamId === team.id &&
                      c.id === (team.lastChatId ?? team.mainChatId),
                  );
                const contextWork = workspace.executions?.[team.id]?.works.find(
                  (work) => work.id === route.workId,
                );
                const contextRun = workspace.executions?.[team.id]?.runs.find(
                  (run) => run.id === contextWork?.runId,
                );
                const branchId =
                  contextRun?.branchId ??
                  contextChat?.branchId ??
                  workspace.projectBranches?.find(
                    (branch) => branch.teamId === team.id,
                  )?.id;
                return branchId ? (
                  <Suspense fallback={null}>
                    <FileWorkspace
                      key={`${team.id}:${branchId}`}
                      teamId={team.id}
                      branchId={branchId}
                      projectName={team.name}
                      open={filesOpen}
                      requestedFile={
                        fileRequest?.teamId === team.id &&
                        fileRequest.branchId === branchId
                          ? fileRequest
                          : undefined
                      }
                      onRequested={() => setFileRequest(undefined)}
                      onClose={() => {
                        setFilesOpen(false);
                        setFileRequest(undefined);
                      }}
                    />
                  </Suspense>
                ) : null;
              })()}
          </div>
        </div>
      </div>
      {chat && revisionHistory && (
        <ConversationRevisionHistory
          key={chat.id}
          chat={chat}
          close={() => setRevisionHistory(false)}
        />
      )}
      {chat && rewind && (
        <Modal
          open
          onOpenChange={(open) => {
            if (!open && !busy) setRewind(null);
          }}
          title={tr("Rewind conversation")}
        >
          <div className="form-body">
            <p>
              {tr(
                "Keep the conversation before this message and return the selected message to the composer. Project files and completed work stay unchanged.",
              )}
            </p>
          </div>
          <div className="form-footer">
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => setRewind(null)}
            >
              {tr("Cancel")}
            </button>
            {(draft.text.trim() || draft.files.length > 0) && (
              <p role="status">
                {tr("Keep or clear your current draft before rewinding.")}
              </p>
            )}
            <button
              className="primary-button"
              disabled={busy || !!draft.text.trim() || draft.files.length > 0}
              onClick={() =>
                void revise(
                  chat,
                  rewind.message,
                  "rewind",
                  rewind.head,
                  rewind.request,
                )
              }
            >
              {tr("Rewind conversation")}
            </button>
          </div>
        </Modal>
      )}
      {recordsOpen && (
        <ProjectRecords
          workspace={workspace}
          teamId={team.id}
          chat={chat ?? workspace.chats.find((c) => c.id === team.lastChatId)}
          onClose={() => setRecordsOpen(false)}
          onDelivery={(id) => {
            setRecordsOpen(false);
            void openDelivery(id);
          }}
          onNavigate={(chatId, messageId) => {
            setRecordsOpen(false);
            navigate({ teamId: team.id, chatId, messageId });
          }}
          onNavigateMember={(memberId, messageId, workId) => {
            setRecordsOpen(false);
            navigate({
              teamId: team.id,
              view: "collaboration",
              memberId,
              messageId,
              workId,
            });
          }}
        />
      )}
      <ExecutionSettings
        open={executionSettings}
        initialTab={executionTab}
        onClose={() => {
          setExecutionSettings(false);
          setSettingsTeamId(null);
        }}
        teamId={settingsTeamId ?? team.id}
        scope={settingsTeamId ? "team" : "global"}
        workspace={workspace}
      />
      {serviceState.error && (
        <div className="service-error" role="alert">
          <AlertCircle size={17} />
          <span>{tr(serviceState.error)}</span>
          <button
            onClick={() =>
              void product
                .flush()
                .then(() => product.refresh())
                .catch(() => {})
            }
          >
            {tr("Try again")}
          </button>
        </div>
      )}
      {screen === "member" && (
        <NewMemberDialog
          team={team}
          workspace={workspace}
          onClose={() => setScreen(null)}
          onSettings={(tab = "harnesses") => {
            setSettingsTeamId(team.id);
            setExecutionTab(tab);
            setExecutionSettings(true);
          }}
        />
      )}
      <Modal
        open={screen === "plugins"}
        onOpenChange={(open) => !open && setScreen(null)}
        title={tr("Plugins")}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const name = String(data.get("name")).trim();
            const command = String(data.get("command"))
              .trim()
              .replace(/^\//, "");
            if (!name || !command) return;
            if (
              update((old) => ({
                ...old,
                plugins: [
                  ...old.plugins,
                  {
                    id: crypto.randomUUID(),
                    name,
                    command,
                    description: String(data.get("description")).trim(),
                  },
                ],
              }))
            )
              setScreen(null);
          }}
        >
          <div className="form-body">
            {workspace.plugins.map((p) => (
              <div className="plugin-config" key={p.id}>
                <span>{p.name}</span>
                <code>/{p.command}</code>
                <button
                  type="button"
                  aria-label={tr("Remove {name}", { name: p.name })}
                  onClick={() =>
                    update((old) => ({
                      ...old,
                      plugins: old.plugins.filter((item) => item.id !== p.id),
                    }))
                  }
                >
                  <X size={13 * ICON_SCALE} />
                </button>
              </div>
            ))}
            <label>
              {tr("Name")}
              <input name="name" required maxLength={60} />
            </label>
            <label>
              {tr("Command")}
              <input
                name="command"
                placeholder={tr("command")}
                pattern="/?[a-zA-Z0-9_-]+"
                required
              />
            </label>
            <label>
              {tr("Description")}
              <input name="description" maxLength={160} />
            </label>
          </div>
          <div className="form-footer">
            <button
              type="button"
              className="secondary-button"
              onClick={() => setScreen(null)}
            >
              {tr("Cancel")}
            </button>
            <button className="primary-button">{tr("Add command")}</button>
          </div>
        </form>
      </Modal>
      {(screen === "about" || screen === "changelog") && (
        <Modal
          open
          onOpenChange={(open) => {
            if (!open) setScreen(null);
          }}
          title={tr(screen === "about" ? "About TeamSwarm" : "View changelogs")}
        >
          <div className="form-body">
            <p>
              TeamSwarm
              {workspace.service?.version
                ? ` ${workspace.service.version}`
                : ""}
            </p>
            {workspace.service?.build && (
              <dl>
                <dt>{tr("Build")}</dt>
                <dd>
                  <code>{workspace.service.build.commit.slice(0, 12)}</code>
                </dd>
              </dl>
            )}
            <a
              href="https://github.com/DrPei12/teamswarm/releases"
              target="_blank"
              rel="noreferrer"
            >
              {tr("Published release notes")}
            </a>
          </div>
        </Modal>
      )}
      {screen === "settings" && (
        <WorkspaceSettings
          initialPage={settingsPage}
          teamId={team.id}
          workspace={workspace}
          nextWindow={workspace.executions?.[team.id]?.host?.nextContextWindow}
          appearance={appearance}
          busy={busy}
          close={() => setScreen(null)}
          update={update}
          onRestoreTeam={(target) => archiveTeam(target, false)}
          onDeleteTeam={(target) => {
            setScreen(null);
            setTeamDelete(target);
          }}
          onRestoreChat={(target) => {
            if (
              update((old) => ({
                ...old,
                chats: old.chats.map((c) =>
                  c.id === target.id ? { ...c, archived: false } : c,
                ),
              }))
            ) {
              setNotice(tr("Conversation restored"));
            }
          }}
          onOpenArchivedChat={(target) => {
            update((old) => ({
              ...old,
              chats: old.chats.map((c) =>
                c.id === target.id ? { ...c, archived: false } : c,
              ),
            }));
            setScreen(null);
            navigate({
              teamId: target.teamId,
              chatId: target.id,
              view: "host",
            });
          }}
          onDeleteChat={(target) => {
            setScreen(null);
            setRemoveChat(target);
          }}
        />
      )}
      <Modal
        open={!!removeChat}
        onOpenChange={(open) => !open && !busy && setRemoveChat(null)}
        title={tr("Delete chat")}
      >
        <div className="form-body">{removeChat?.title}</div>
        <div className="form-footer">
          <button
            type="button"
            className="secondary-button"
            onClick={() => setRemoveChat(null)}
          >
            {tr("Cancel")}
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy}
            onClick={async () => {
              if (!removeChat || busy) return;
              setBusy(true);
              try {
                await product.command(
                  "/product/conversations/" + encodeURIComponent(removeChat.id),
                  undefined,
                  "DELETE",
                );
                if (chat?.id === removeChat.id) {
                  const remaining = workspace.chats.find(
                    (c) => c.id === removeChat.parent?.chatId && !c.archived,
                  );
                  if (remaining)
                    navigate({
                      teamId: remaining.teamId,
                      chatId: remaining.id,
                    });
                  else if (projectTeams.length) openHost(projectTeams[0].id);
                  else {
                    const next = independentChats.find(
                      (item) => item.id !== removeChat.id,
                    );
                    if (next)
                      navigate({ teamId: next.teamId, chatId: next.id });
                    else navigate({ teamId: team.id });
                  }
                }
                setRemoveChat(null);
              } catch (error) {
                setNotice((error as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {tr("Delete chat")}
          </button>
        </div>
      </Modal>
      <Modal
        open={folderDialog}
        onOpenChange={(open) => !open && !busy && setFolderDialog(false)}
        title={tr("Project folder")}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void applyFolder(workspaceFolder);
          }}
        >
          <div className="form-body">
            <label>
              {tr("Project folder")}
              <input
                autoFocus
                required
                value={workspaceFolder}
                onChange={(event) => setWorkspaceFolder(event.target.value)}
              />
            </label>
          </div>
          <div className="form-footer">
            <button
              type="button"
              className="secondary-button"
              onClick={() => setFolderDialog(false)}
            >
              {tr("Cancel")}
            </button>
            <button type="submit" className="primary-button" disabled={busy}>
              {tr("Save")}
            </button>
          </div>
        </form>
      </Modal>
      <Modal
        open={screen === "skill"}
        onOpenChange={(open) => !open && setScreen(null)}
        title={tr("Create skill")}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const name = String(data.get("name")).trim(),
              instructions = String(data.get("instructions")).trim();
            if (!name || !instructions) return;
            const id = crypto.randomUUID();
            if (
              update((old) => ({
                ...old,
                skills: [
                  ...old.skills,
                  { id, teamId: team.id, name, instructions },
                ],
              }))
            ) {
              updateDraft({ skillId: id });
              setScreen(null);
              editor.current?.focus();
            }
          }}
        >
          <div className="form-body">
            <label>
              {tr("Name")}
              <input
                name="name"
                placeholder={tr("Skill name")}
                required
                maxLength={80}
              />
            </label>
            <label>
              {tr("Instructions")}
              <textarea
                name="instructions"
                placeholder={tr("What should this skill do?")}
                rows={7}
                required
              />
            </label>
          </div>
          <div className="form-footer">
            <button
              className="secondary-button"
              type="button"
              onClick={() => setScreen(null)}
            >
              {tr("Cancel")}
            </button>
            <button className="primary-button">{tr("Create skill")}</button>
          </div>
        </form>
      </Modal>
      <Modal
        open={screen === "shortcuts"}
        onOpenChange={(open) => !open && setScreen(null)}
        title={tr("Keyboard shortcuts")}
      >
        <div className="shortcuts">
          {[
            [tr("Search workspace"), "Ctrl / ⌘ K"],
            [tr("New chat"), "Ctrl / ⌘ Shift O"],
            [tr("Send message"), "Enter"],
            [tr("New line"), "Shift Enter"],
            [tr("Close menu"), "Esc"],
          ].map(([label, key]) => (
            <div key={label}>
              <span>{label}</span>
              <kbd>{key}</kbd>
            </div>
          ))}
        </div>
      </Modal>
      <Modal
        open={!!teamRename}
        onOpenChange={(open) => !open && !busy && setTeamRename(null)}
        title={tr("Rename team")}
      >
        <form
          key={teamRename?.id}
          onSubmit={async (e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const name = String(
              new FormData(e.currentTarget).get("name"),
            ).trim();
            const target = teamRename;
            if (!name || !target) return;
            if (
              name === target.name ||
              (await teamCommand(() => product.updateTeam(target.id, { name })))
            )
              setTeamRename(null);
          }}
        >
          <div className="form-body">
            <label>
              {tr("Team name")}
              <input
                name="name"
                required
                maxLength={60}
                autoComplete="off"
                defaultValue={teamRename?.name}
              />
            </label>
          </div>
          <div className="form-footer">
            <button
              className="secondary-button"
              type="button"
              disabled={busy}
              onClick={() => setTeamRename(null)}
            >
              {tr("Cancel")}
            </button>
            <button className="primary-button" disabled={busy}>
              {tr("Save")}
            </button>
          </div>
        </form>
      </Modal>
      <Modal
        open={!!teamDelete}
        onOpenChange={(open) => !open && !busy && setTeamDelete(null)}
        title={tr("Delete team")}
        className="checkpoint-delete-modal"
      >
        <div className="form-body">
          <p>{tr("Delete “{title}”?", { title: teamDelete?.name ?? "" })}</p>
          <p>
            {tr(
              "The team, its conversations and its history leave TeamSwarm and cannot be restored from the app. Files in the project folder are kept. Archive the team instead to keep it available.",
            )}
          </p>
        </div>
        <div className="form-footer">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => setTeamDelete(null)}
          >
            {tr("Cancel")}
          </button>
          <button
            className="primary-button danger-button"
            disabled={busy}
            onClick={async () => {
              const target = teamDelete;
              if (!target) return;
              if (
                await teamCommand(
                  () => product.deleteTeam(target.id),
                  "Team deleted",
                )
              ) {
                setTeamDelete(null);
                leaveTeam(target.id);
              }
            }}
          >
            {tr("Delete team")}
          </button>
        </div>
      </Modal>
      <Modal
        open={!!rename}
        onOpenChange={(open) => !open && setRename(null)}
        title={tr("Rename chat")}
      >
        <form
          key={rename?.id}
          onSubmit={(e) => {
            e.preventDefault();
            const title = String(
              new FormData(e.currentTarget).get("title"),
            ).trim();
            if (
              title &&
              update((old) => ({
                ...old,
                chats: old.chats.map((c) =>
                  c.id === rename?.id ? { ...c, title } : c,
                ),
              }))
            )
              setRename(null);
          }}
        >
          <div className="form-body">
            <label>
              {tr("Name")}
              <input
                name="title"
                required
                maxLength={100}
                defaultValue={rename?.title}
              />
            </label>
          </div>
          <div className="form-footer">
            <button
              className="secondary-button"
              type="button"
              onClick={() => setRename(null)}
            >
              {tr("Cancel")}
            </button>
            <button className="primary-button">{tr("Save")}</button>
          </div>
        </form>
      </Modal>
      <Dialog.Root
        open={screen === "search"}
        onOpenChange={(open) => !open && setScreen(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="overlay" />
          <Dialog.Content
            className="search-dialog"
            aria-describedby={undefined}
          >
            <Dialog.Title className="sr-only">
              {tr("Search workspace")}
            </Dialog.Title>
            <div className="search-field">
              <Search size={19 * ICON_SCALE} />
              <input
                role="combobox"
                aria-label={tr("Search workspace")}
                aria-expanded="true"
                aria-controls="search-results"
                aria-activedescendant={
                  searchResults[searchIndex]
                    ? `result-${searchResults[searchIndex].id}`
                    : undefined
                }
                placeholder={tr("Search workspace…")}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setSearchIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSearchIndex((i) =>
                      Math.min(i + 1, searchResults.length - 1),
                    );
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSearchIndex((i) => Math.max(i - 1, 0));
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    searchResults[searchIndex]?.run();
                  }
                }}
              />
              <Dialog.Close className="escape-key">Esc</Dialog.Close>
            </div>
            <div
              className="search-results"
              id="search-results"
              role="listbox"
              aria-label={tr("Results")}
            >
              {searchResults.length ? (
                searchResults.map((r, i) => (
                  <button
                    id={`result-${r.id}`}
                    role="option"
                    aria-selected={i === searchIndex}
                    className={`search-result ${i === searchIndex ? "selected" : ""}`}
                    key={r.id}
                    onMouseMove={() => setSearchIndex(i)}
                    onClick={r.run}
                  >
                    {r.icon}
                    <span>{r.label}</span>
                    <small>{r.detail}</small>
                  </button>
                ))
              ) : (
                <div className="search-empty">
                  {tr("No results for “{query}”", { query: search })}
                </div>
              )}
            </div>
            <div className="search-footer">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd>
                {tr("to navigate")}
              </span>
              <span>
                <kbd>↵</kbd>
                {tr("to open")}
              </span>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {notice && (
        <div className="toast" role="status">
          <AlertCircle size={16 * ICON_SCALE} />
          <span>{tr(notice)}</span>
          <button
            aria-label={tr("Dismiss notification")}
            onClick={() => setNotice("")}
          >
            <X size={14 * ICON_SCALE} />
          </button>
        </div>
      )}
    </Tooltip.Provider>
  );
}

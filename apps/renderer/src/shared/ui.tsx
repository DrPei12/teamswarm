import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  useImperativeHandle,
  useLayoutEffect,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { Dialog, DropdownMenu, Tooltip } from "radix-ui";
import {
  X,
  Search,
  SquarePen,
  Layers,
  History,
  CircleHelp,
  House,
  MessageSquare,
  Paperclip,
  ArrowUp,
} from "lucide-react";
import { useI18n } from "../i18n/i18n";
import { usePanelResize } from "../hooks/usePanelResize";
export const ICON_SCALE = 1;
const icons = {
  search: Search,
  compose: SquarePen,
  skills: Layers,
  history: History,
  help: CircleHelp,
  home: House,
  agent: MessageSquare,
  attach: Paperclip,
  send: ArrowUp,
};

export function useTooltipContainer() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | undefined>();
  useEffect(() => {
    setContainer(
      trigger.current?.closest<HTMLElement>(
        '[role="dialog"], main, aside[aria-label], footer, section[aria-label]',
      ) || undefined,
    );
  }, []);
  return { trigger, container };
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

// Radix manages aria-hidden for dialogs in body portals. Keep the panel's
// native inert flags separate, and leave any existing application locks intact.
function isolatePanelBackground(panel: HTMLElement, root: HTMLElement) {
  const owned = new Set<HTMLElement>();
  const block = (element: HTMLElement) => {
    if (element.inert) return;
    // React uses the empty attribute for its own inert state. Release only
    // the nodes that still carry our value when the panel closes.
    element.setAttribute("inert", "inert");
    owned.add(element);
  };
  // Sidebar breakpoints may remove their own lock while the panel is open.
  const changes = new MutationObserver((records) => {
    for (const { target } of records)
      if (target instanceof HTMLElement) block(target);
  });
  let branch = panel;
  while (branch !== root && branch.parentElement) {
    for (const sibling of branch.parentElement.children) {
      if (sibling === branch || !(sibling instanceof HTMLElement)) continue;
      block(sibling);
      changes.observe(sibling, {
        attributes: true,
        attributeFilter: ["inert"],
      });
    }
    branch = branch.parentElement;
  }
  return () => {
    changes.disconnect();
    for (const element of owned)
      if (element.getAttribute("inert") === "inert")
        element.removeAttribute("inert");
  };
}

export function DetailPanel({
  label,
  className,
  children,
  onClose,
  fallbackFocus,
  resizable = true,
}: {
  label: string;
  className: string;
  children: ReactNode;
  onClose: () => void;
  fallbackFocus: () => HTMLElement | null;
  resizable?: boolean;
}) {
  const { t } = useI18n();
  const overlay = useMediaQuery("(max-width: 1000px)");
  const origin = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const resize = usePanelResize(content, resizable && !overlay);
  // Switching Radix between modal and non-modal content remounts all descendants,
  // including open verdicts and unfinished forms. Keep a single focus scope.
  // Inert the surrounding application only, leaving nested portals interactive.
  useLayoutEffect(() => {
    const panel = content.current;
    const root = panel?.closest<HTMLElement>("#root");
    if (!overlay || !panel || !root) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      root.contains(active) &&
      !panel.contains(active)
    ) {
      origin.current ??= active;
      panel.focus({ preventScroll: true });
    }
    return isolatePanelBackground(panel, root);
  }, [overlay]);
  return (
    <Dialog.Root open modal={false} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content
        ref={content}
        className={className}
        style={resize.style}
        aria-modal={overlay || undefined}
        aria-describedby={undefined}
        onKeyDownCapture={(event) => {
          if (
            event.key === "Escape" &&
            (event.target as HTMLElement).closest('[role="dialog"]') ===
              event.currentTarget
          ) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          origin.current ??=
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          content.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target =
            origin.current?.isConnected && origin.current !== document.body
              ? origin.current
              : fallbackFocus();
          target?.focus({ preventScroll: true });
        }}
      >
        <Dialog.Title className="sr-only">{label}</Dialog.Title>
        {resizable && !overlay && (
          <div
            className="detail-resize-handle"
            role="separator"
            tabIndex={0}
            aria-label={t("Resize sidebar")}
            aria-orientation="vertical"
            {...resize.handle}
          />
        )}
        <aside className="detail-content" aria-label={label}>
          {children}
        </aside>
      </Dialog.Content>
    </Dialog.Root>
  );
}

export function Icon({
  name,
  className = "",
}: {
  name: keyof typeof icons;
  className?: string;
}) {
  const Glyph = icons[name];
  return (
    <span className={`source-icon ${className}`} aria-hidden="true">
      <Glyph />
    </span>
  );
}
export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    label: string;
    children: ReactNode;
  }
>(function IconButton({ label, children, className = "", ...props }, ref) {
  const { trigger, container } = useTooltipContainer();
  useImperativeHandle(ref, () => trigger.current!);
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          className={`icon-button ${className}`}
          aria-label={label}
          {...props}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal container={container}>
        <Tooltip.Content className="tooltip" role="tooltip" sideOffset={7}>
          {label}
          <Tooltip.Arrow className="tooltip-arrow" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
});
export function Menu({
  trigger,
  children,
  align = "start",
  side = "bottom",
  className = "",
  label,
  open,
  onOpenChange,
}: {
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
  label?: string;
  /** Controlled state, for menus that also open from a context click. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t: tr } = useI18n();
  return (
    <DropdownMenu.Root
      modal={false}
      {...(open === undefined ? {} : { open })}
      onOpenChange={onOpenChange}
    >
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <section aria-label={label || tr("Actions")}>
          <DropdownMenu.Content
            aria-label={label}
            className={`menu ${className}`}
            align={align}
            side={side}
            sideOffset={6}
            collisionPadding={8}
          >
            {children}
          </DropdownMenu.Content>
        </section>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export function MenuItem({
  children,
  onSelect,
  shortcut,
  icon,
  danger = false,
  disabled = false,
}: {
  children: ReactNode;
  onSelect?: () => void;
  shortcut?: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <DropdownMenu.Item
      className={`menu-item ${danger ? "danger" : ""}`}
      onSelect={onSelect}
      disabled={disabled}
    >
      {icon && <span className="menu-icon">{icon}</span>}
      <span className="item-label">{children}</span>
      {shortcut && <kbd>{shortcut}</kbd>}
    </DropdownMenu.Item>
  );
}
export const Separator = () => <DropdownMenu.Separator className="separator" />;
export function Modal({
  open,
  onOpenChange,
  title,
  children,
  className = "",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const { t: tr } = useI18n();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          className={`modal ${className}`}
          onOpenAutoFocus={(event) => {
            if (!(event.target instanceof HTMLElement)) return;
            const field = event.target.querySelector<HTMLElement>(
              "input:not([disabled]), textarea:not([disabled])",
            );
            if (field) {
              event.preventDefault();
              field.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            const dialogs = [
              ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
            ].filter(
              (el) =>
                el !== event.currentTarget && el.dataset.state !== "closed",
            );
            const top = dialogs[dialogs.length - 1];
            if (top) {
              event.preventDefault();
              queueMicrotask(() => top.focus({ preventScroll: true }));
            }
          }}
        >
          <header className="modal-header">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                className="icon-button"
                aria-label={tr("Close")}
              >
                <X size={16 * ICON_SCALE} />
              </button>
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

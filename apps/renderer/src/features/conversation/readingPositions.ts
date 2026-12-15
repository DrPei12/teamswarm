// Session-scoped reading places. Persist coordinates and identifiers only,
// never a fragment of the user's conversation or draft.
type ReadingPlace = {
  top: number;
  atBottom: boolean;
  anchor?: string;
  offset?: number;
};
const key = (id: string) => "teamswarm.reading." + id;

function visibleMessage(container: HTMLElement, top: number) {
  const messages = container.getElementsByClassName("message");
  let lo = 0,
    hi = messages.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (messages[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return messages.item(lo);
}
export class ReadingPositions {
  private entries = new Map<string, ReadingPlace>();
  private dirty = new Set<string>();

  get(id: string) {
    if (this.entries.has(id)) return this.entries.get(id);
    try {
      const saved = JSON.parse(sessionStorage.getItem(key(id)) ?? "null");
      if (
        saved &&
        typeof saved.atBottom === "boolean" &&
        Number.isFinite(saved.top) &&
        saved.top >= 0 &&
        (!saved.anchor ||
          (typeof saved.anchor === "string" &&
            saved.anchor.startsWith("message-") &&
            Number.isFinite(saved.offset)))
      ) {
        this.entries.set(id, saved);
        return saved as ReadingPlace;
      }
    } catch {
      /* Session storage may be unavailable in a private window. */
    }
  }

  capture(id: string, container: HTMLElement, atBottom: boolean) {
    const place: ReadingPlace = { top: container.scrollTop, atBottom };
    if (!atBottom) {
      const top = container.getBoundingClientRect().top;
      const first = visibleMessage(container, top);
      if (first?.id) {
        place.anchor = first.id;
        place.offset = first.getBoundingClientRect().top - top;
      }
    }
    this.entries.set(id, place);
    this.dirty.add(id);
  }

  restore(id: string, container: HTMLElement) {
    const place = this.get(id);
    if (!place || place.atBottom) {
      container.scrollTop = container.scrollHeight;
      return;
    }
    const anchor = place.anchor ? document.getElementById(place.anchor) : null;
    if (anchor && container.contains(anchor)) {
      const delta =
        anchor.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        (place.offset ?? 0);
      if (Math.abs(delta) >= 1) container.scrollTop += delta;
    } else container.scrollTop = place.top;
  }

  flush() {
    for (const id of this.dirty) {
      try {
        const item = this.entries.get(id);
        if (item && !item.atBottom)
          sessionStorage.setItem(key(id), JSON.stringify(item));
        else sessionStorage.removeItem(key(id));
      } catch {
        /* In-memory restoration still works. */
      }
    }
    this.dirty.clear();
  }
}

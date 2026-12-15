import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { MotionConfig } from "motion/react";

const loadGlass = async () => {
  const [{ GlassLens }, { GlassLayer }] = await Promise.all([
    import("./liquid-glass/glass-lens"),
    import("./liquid-glass/glass-layer"),
  ]);
  const { prepareGlassEngine } = await import("./liquid-glass/engine");
  return (await prepareGlassEngine()) ? { GlassLens, GlassLayer } : null;
};
type Glass = Awaited<ReturnType<typeof loadGlass>>;
const GlassContext = createContext<Glass | null>(null);
const MotionContext = createContext(false);
export const useReducedEffects = () => useContext(MotionContext);

function usePreference(query: string) {
  const [matches, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatch(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Interaction and system preference are independent reasons to use the
 * static controls. Their labelled native elements are always mounted. */
export function InterfaceEffects({
  reduced,
  children,
}: {
  reduced: boolean;
  children: ReactNode;
}) {
  const system = usePreference("(prefers-reduced-motion: reduce)");
  const plain = usePreference(
    "(forced-colors: active), (prefers-reduced-transparency: reduce), (prefers-contrast: more)",
  );
  const quiet = system || reduced;
  const enable = !quiet && !plain;
  const [glass, setGlass] = useState<Glass | null>(null);
  useEffect(() => {
    if (!enable || glass || !window.WebGL2RenderingContext) return;
    let cancelled = false;
    const start = () =>
      void loadGlass()
        .then((value) => {
          if (!cancelled) setGlass(value);
        })
        .catch(() => {
          // An offline or updated bundle must not block the CSS controls.
          if (!cancelled)
            console.warn(
              "TeamSwarm could not load the optional glass renderer.",
            );
        });
    const id = window.requestIdleCallback
      ? window.requestIdleCallback(start, { timeout: 1600 })
      : window.setTimeout(start, 350);
    return () => {
      cancelled = true;
      if (window.cancelIdleCallback) window.cancelIdleCallback(id);
      else window.clearTimeout(id);
    };
  }, [enable, glass]);
  return (
    <MotionContext.Provider value={quiet}>
      <MotionConfig reducedMotion={quiet ? "always" : "never"}>
        <GlassContext.Provider value={enable ? glass : null}>
          {children}
        </GlassContext.Provider>
      </MotionConfig>
    </MotionContext.Provider>
  );
}

export function SelectionLens({ value }: { value: string }) {
  const renderer = useContext(GlassContext);
  return renderer ? <renderer.GlassLens value={value} /> : null;
}

export function ButtonGlass() {
  const renderer = useContext(GlassContext);
  return renderer ? (
    <renderer.GlassLayer material="tinted" pull={false} />
  ) : null;
}

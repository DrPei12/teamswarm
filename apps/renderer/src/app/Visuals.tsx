import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
} from "@xyflow/react";

/** Choose facing ports from current positions, including during a node drag. */
export function connectionPorts(edge: Edge, nodes: Node[]) {
  const source = nodes.find((node) => node.id === edge.source);
  const target = nodes.find((node) => node.id === edge.target);
  if (!source || !target) return {};
  const dx = target.position.x - source.position.x;
  const dy = target.position.y - source.position.y;
  return Math.abs(dx) < 220 && Math.abs(dy) > 120
    ? {
        sourceHandle: dy > 0 ? "bottom" : "top",
        targetHandle: dy > 0 ? "top" : "bottom",
      }
    : {
        sourceHandle: dx >= 0 ? "right" : "left",
        targetHandle: dx >= 0 ? "left" : "right",
      };
}

export type SignalEdge = Edge<{
  active?: boolean;
  emphasized?: boolean;
  muted?: boolean;
  label?: string;
  lastEvent?: unknown;
  directions?: number[];
}>;

/** Dynamic multi-layer communication edge with gradient fiber track, active photon pulse, concentric ports, and frosted label pill. */
export const CollaborationEdge = memo(function CollaborationEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
  markerEnd,
}: EdgeProps<SignalEdge>) {
  const { zoom } = useViewport();
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    curvature: 0.42,
  });
  const active = Boolean(data?.active);
  const emphasized = Boolean(selected || data?.emphasized);
  const lit = active || emphasized;
  const directions = data?.directions?.length ? data.directions : [1];
  const gradientId = `edge-grad-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  return (
    <g
      className={`swarm-connection ${active ? "is-active" : ""} ${emphasized ? "is-emphasized" : ""} ${data?.muted ? "is-muted" : ""}`}
    >
      <defs>
        <linearGradient
          id={gradientId}
          gradientUnits="userSpaceOnUse"
          x1={sourceX}
          y1={sourceY}
          x2={targetX}
          y2={targetY}
        >
          <stop
            offset="0%"
            stopColor={lit ? "var(--accent)" : "var(--graph-line)"}
            stopOpacity={lit ? 0.95 : 0.55}
          />
          <stop
            offset="50%"
            stopColor={lit ? "var(--accent-ink)" : "var(--graph-line)"}
            stopOpacity={lit ? 1 : 0.85}
          />
          <stop
            offset="100%"
            stopColor={lit ? "var(--accent)" : "var(--graph-line)"}
            stopOpacity={lit ? 0.95 : 0.55}
          />
        </linearGradient>
      </defs>
      {lit && (
        <path
          d={path}
          className="connection-glow"
          fill="none"
          aria-hidden="true"
        />
      )}
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        interactionWidth={40 / zoom}
        className="connection-track"
        style={{ stroke: `url(#${gradientId})` }}
      />
      {!data?.muted && (
        <path
          d={path}
          pathLength={100}
          className="connection-ambient-flow"
          fill="none"
          aria-hidden="true"
        />
      )}
      {active &&
        directions.map((direction) => (
          <path
            key={direction}
            d={path}
            pathLength={100}
            className="connection-signal"
            fill="none"
            aria-hidden="true"
            style={{ animationDirection: direction < 0 ? "reverse" : "normal" }}
          />
        ))}
      <circle
        cx={sourceX}
        cy={sourceY}
        r={5}
        className="connection-port-halo"
      />
      <circle cx={sourceX} cy={sourceY} r={2.5} className="connection-port" />
      <circle
        cx={targetX}
        cy={targetY}
        r={5}
        className="connection-port-halo"
      />
      <circle cx={targetX} cy={targetY} r={2.5} className="connection-port" />
      {data?.label && !data?.muted && (
        <EdgeLabelRenderer>
          <div
            className={`connection-pill-label nodrag nopan ${lit ? "is-lit" : ""}`}
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            {active && (
              <span className="connection-pill-dot" aria-hidden="true" />
            )}
            <span>{data.label}</span>
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
});

export const collaborationEdgeTypes = { signal: CollaborationEdge };

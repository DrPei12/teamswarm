import {
  Boxes,
  Code2,
  Compass,
  Database,
  Feather,
  FlaskConical,
  Layers,
  Orbit,
  Palette,
  Radar,
  Shield,
  Sparkles,
  Telescope,
  Terminal,
  Workflow,
  Zap,
  type LucideIcon,
} from "lucide-react";

export interface MemberVisual {
  icon: LucideIcon;
  tone: string;
}

export const MEMBER_ICON_POOL: readonly LucideIcon[] = [
  Compass,
  Orbit,
  Terminal,
  Sparkles,
  Layers,
  Radar,
  Code2,
  FlaskConical,
  Palette,
  Database,
  Workflow,
  Zap,
  Telescope,
  Shield,
  Feather,
  Boxes,
];

export const MEMBER_TONE_POOL = [
  "indigo",
  "teal",
  "amber",
  "rose",
  "violet",
  "sky",
  "emerald",
  "coral",
] as const;

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministically assigns a varied icon and subtle color tone to each non-host
 * team member while avoiding duplicates among siblings in the same team.
 */
export function assignMemberVisuals(
  memberIds: readonly string[],
): Map<string, MemberVisual> {
  const result = new Map<string, MemberVisual>();
  const usedIcons = new Set<number>();
  const usedTones = new Set<number>();

  for (const id of memberIds) {
    const base = hashString(id);
    let iconIdx = base % MEMBER_ICON_POOL.length;
    if (usedIcons.size < MEMBER_ICON_POOL.length) {
      while (usedIcons.has(iconIdx)) {
        iconIdx = (iconIdx + 1) % MEMBER_ICON_POOL.length;
      }
    }
    usedIcons.add(iconIdx);

    let toneIdx = (base >>> 8) % MEMBER_TONE_POOL.length;
    if (usedTones.size < MEMBER_TONE_POOL.length) {
      while (usedTones.has(toneIdx)) {
        toneIdx = (toneIdx + 1) % MEMBER_TONE_POOL.length;
      }
    }
    usedTones.add(toneIdx);

    result.set(id, {
      icon: MEMBER_ICON_POOL[iconIdx],
      tone: MEMBER_TONE_POOL[toneIdx],
    });
  }

  return result;
}

import { disclosureMotion } from "../motion";
import type { ReactNode } from "react";
import { motion } from "motion/react";
import { useReducedEffects } from "../Effects";

export function Disclosure({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  const reduced = useReducedEffects();
  return (
    <motion.div
      className="activity-disclosure"
      initial={false}
      animate={{ height: open ? "auto" : 0, opacity: open ? 1 : 0 }}
      transition={{
        ...disclosureMotion,
        duration: reduced ? 0 : disclosureMotion.duration,
      }}
      inert={!open}
      aria-hidden={!open}
    >
      <div className={className}>{children}</div>
    </motion.div>
  );
}

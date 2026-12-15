import { memo, useId } from "react";

/** A single non-interactive layer behind the panes. No page capture or
 * animation is needed for the workspace background. */
export const WorkspaceBackdrop = memo(function WorkspaceBackdrop() {
  const uid = useId().replace(/:/g, "");
  const fill = (id: string) => "url(#" + uid + "-" + id + ")";
  return (
    <svg
      className="workspace-backdrop"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 1440 900"
      preserveAspectRatio="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={uid + "-haze"} x1="0%" y1="35%" x2="96%" y2="65%">
          <stop stopColor="var(--scenic-cool)" stopOpacity=".84" />
          <stop offset=".47" stopColor="var(--scenic-mid)" stopOpacity=".12" />
          <stop offset="1" stopColor="var(--scenic-warm)" stopOpacity=".94" />
        </linearGradient>
        <linearGradient id={uid + "-light"} x1="70%" x2="42%" y1="0%" y2="100%">
          <stop stopColor="var(--scenic-shine)" stopOpacity=".92" />
          <stop
            offset=".35"
            stopColor="var(--scenic-shine)"
            stopOpacity=".28"
          />
          <stop offset=".9" stopColor="var(--scenic-shine)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={uid + "-silk"} x1="25%" x2="88%" y1="100%" y2="10%">
          <stop stopColor="var(--scenic-mid)" stopOpacity=".7" />
          <stop offset=".58" stopColor="var(--scenic-shine)" stopOpacity=".2" />
          <stop offset=".9" stopColor="var(--scenic-cool)" stopOpacity=".46" />
        </linearGradient>
        <radialGradient id={uid + "-dawn"} cx=".98" cy=".62" r=".52">
          <stop stopColor="var(--scenic-warm)" />
          <stop offset="1" stopColor="var(--scenic-warm)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={uid + "-sky"} cx=".11" cy=".25" r=".55">
          <stop stopColor="var(--scenic-cool)" stopOpacity=".83" />
          <stop offset="1" stopColor="var(--scenic-cool)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill={fill("sky")} d="M0 0H1440V900H0Z" />
      <path fill={fill("dawn")} d="M0 0H1440V900H0Z" />
      <path
        fill={fill("haze")}
        d="M-50 343 C229 329 375 823 878 701 S1319 329 1500 277 V960 H-50Z"
      />
      <path
        fill={fill("light")}
        d="M-50 342 C229 329 375 823 878 701 S1319 329 1500 277 V905 C1193 829 949 976 553 773 S90 400 -50 511Z"
      />
      <path
        fill={fill("silk")}
        d="M-30 524 C350 429 467 790 913 776 S1277 506 1497 470 V920 H-30Z"
      />
      <path
        fill={fill("light")}
        d="M-30 524 C350 429 467 790 913 776 S1277 506 1497 470 V960 H-30Z"
      />
    </svg>
  );
});

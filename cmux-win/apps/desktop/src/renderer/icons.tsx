import type { ReactElement } from "react";

/* Compact 16px line icons (currentColor, no icon dependency). Decorative:
   every button that uses one carries its own aria-label/title. */

function Svg({ children, size = 14 }: { children: ReactElement | ReactElement[]; size?: number }): ReactElement {
  return (
    <svg className="ui-icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      {children}
    </svg>
  );
}

export const FolderPlusIcon = (): ReactElement => (
  <Svg><path d="M1.8 4.4a1 1 0 0 1 1-1h3.1l1.3 1.5h6a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V4.4Z" /><path d="M8 7.4v3.2M6.4 9h3.2" /></Svg>
);
export const FolderIcon = (): ReactElement => (
  <Svg><path d="M1.8 4.4a1 1 0 0 1 1-1h3.1l1.3 1.5h6a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V4.4Z" /></Svg>
);
export const AgentPlusIcon = (): ReactElement => (
  <Svg><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="m4.6 6 2 2-2 2M8.6 10.2h2.8" /></Svg>
);
export const SplitRightIcon = (): ReactElement => (
  <Svg><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M8 2.5v11" /></Svg>
);
export const SplitDownIcon = (): ReactElement => (
  <Svg><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M1.5 8h13" /></Svg>
);
export const GridIcon = (): ReactElement => (
  <Svg><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M8 2.5v11M1.5 8h13" /></Svg>
);
export const ActivityIcon = (): ReactElement => (
  <Svg><path d="M1.5 8h2.6l1.7-4.6 3 9 1.8-4.4h3.9" /></Svg>
);
export const SettingsIcon = (): ReactElement => (
  <Svg><circle cx="8" cy="8" r="2.1" /><path d="M8 1.6v1.7M8 12.7v1.7M1.6 8h1.7M12.7 8h1.7M3.5 3.5l1.2 1.2M11.3 11.3l1.2 1.2M12.5 3.5l-1.2 1.2M4.7 11.3l-1.2 1.2" /></Svg>
);
export const RefreshIcon = (): ReactElement => (
  <Svg><path d="M13.4 8a5.4 5.4 0 1 1-1.6-3.8" /><path d="M13.6 2.2v3h-3" /></Svg>
);
export const UserPlusIcon = (): ReactElement => (
  <Svg><circle cx="6.2" cy="5.4" r="2.4" /><path d="M1.8 13c.4-2.2 2.1-3.4 4.4-3.4s4 1.2 4.4 3.4M12.4 4.6v3.2M10.8 6.2h3.2" /></Svg>
);
export const MaximizeIcon = (): ReactElement => (
  <Svg><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></Svg>
);
export const RestoreIcon = (): ReactElement => (
  <Svg><path d="M6 2.5v3.5H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" /></Svg>
);
export const CloseIcon = (): ReactElement => (
  <Svg><path d="m3.8 3.8 8.4 8.4M12.2 3.8l-8.4 8.4" /></Svg>
);
export const InterruptIcon = (): ReactElement => (
  <Svg><rect x="3.5" y="3.5" width="9" height="9" rx="1.6" /></Svg>
);
export const PlayIcon = (): ReactElement => (
  <Svg><path d="M5 3.2v9.6L13 8 5 3.2Z" /></Svg>
);
export const ReturnShellIcon = (): ReactElement => (
  <Svg><path d="M13 3.5v4.2a1.5 1.5 0 0 1-1.5 1.5H3.5M6 6.7 3.2 9.2 6 11.8" /></Svg>
);
export const SearchIcon = (): ReactElement => (
  <Svg><circle cx="7" cy="7" r="4.2" /><path d="m10.2 10.2 3.3 3.3" /></Svg>
);
export const BranchIcon = (): ReactElement => (
  <Svg size={12}><circle cx="4.5" cy="3.5" r="1.4" /><circle cx="4.5" cy="12.5" r="1.4" /><circle cx="11.5" cy="5.5" r="1.4" /><path d="M4.5 4.9v6.2M11.5 6.9c0 2.4-3 2.4-7 3.4" /></Svg>
);
export const CheckIcon = (): ReactElement => (
  <Svg><path d="m3.2 8.4 3 3 6.6-6.8" /></Svg>
);
export const ChevronIcon = ({ size = 12 }: { size?: number }): ReactElement => (
  <Svg size={size}><path d="m6 3.5 4.5 4.5L6 12.5" /></Svg>
);

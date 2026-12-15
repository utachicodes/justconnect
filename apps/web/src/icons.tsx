import type { ReactNode } from "react";

export type IconName =
  | "menu" | "plus" | "send" | "stop" | "paperclip" | "chevron" | "settings"
  | "terminal" | "refresh" | "check" | "x" | "search" | "star" | "bolt"
  | "tool" | "info" | "copy" | "trash" | "brain" | "user" | "bot" | "link" | "log" | "mic" | "inbox";

const paths: Record<IconName, ReactNode> = {
  menu: <><path d="M4 7h16M4 12h11M4 17h16" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  send: <><path d="M4 12l16-8-6 16-3-6-7-2z" /></>,
  stop: <><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" /></>,
  paperclip: <><path d="M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L14 6" /></>,
  chevron: <><path d="M9 6l6 6-6 6" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 00.3 1.9l.1.1-2 2-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.5V21h-3v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.9.3l-.1.1-2-2 .1-.1a1.7 1.7 0 00.3-1.9 1.7 1.7 0 00-1.5-1H3v-3h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.9l-.1-.1 2-2 .1.1a1.7 1.7 0 001.9.3H9a1.7 1.7 0 001-1.5V3h3v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.9-.3l.1-.1 2 2-.1.1a1.7 1.7 0 00-.3 1.9V9a1.7 1.7 0 001.5 1H21v3h-.1a1.7 1.7 0 00-1.5 1z" /></>,
  terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9l3 3-3 3M13 15h4" /></>,
  refresh: <><path d="M20 11a8 8 0 10-2.3 5.7M20 5v6h-6" /></>,
  check: <><path d="M5 12l4 4L19 6" /></>,
  x: <><path d="M6 6l12 12M18 6L6 18" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></>,
  star: <><path d="M12 3l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.4l6-.9L12 3z" /></>,
  bolt: <><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" /></>,
  tool: <><path d="M14 6a4 4 0 00-5 5l-5 5 3 3 5-5a4 4 0 005-5l-3 3-3-3 3-3z" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></>,
  brain: <><path d="M9 5a3 3 0 00-3 3 3 3 0 00-1 5.8V15a3 3 0 003 3h1V5H9zM15 5a3 3 0 013 3 3 3 0 011 5.8V15a3 3 0 01-3 3h-1V5h1z" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" /></>,
  bot: <><rect x="4" y="7" width="16" height="13" rx="3" /><path d="M12 3v4M9 13h.01M15 13h.01M9 17h6" /></>,
  link: <><path d="M10 13a5 5 0 007 .3l2-2a5 5 0 00-7-7l-1 1M14 11a5 5 0 00-7-.3l-2 2a5 5 0 007 7l1-1" /></>,
  log: <><path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5" /></>,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></>,
  inbox: <><path d="M22 12h-5l-2 3h-6l-2-3H2" /><path d="M5.5 5.1 2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.5-6.9A2 2 0 0016.7 4H7.3a2 2 0 00-1.8 1.1z" /></>,
};

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

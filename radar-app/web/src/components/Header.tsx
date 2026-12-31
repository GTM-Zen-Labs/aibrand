import type { PillState } from "../types";

interface HeaderProps {
  title: string;
  systemStatus: PillState & { detail: string };
  onRecheck: () => void;
}

function pillClass(tone: PillState["tone"]): string {
  return tone === "neutral" ? "pill" : `pill ${tone}`;
}

export function Header({ title, systemStatus, onRecheck }: HeaderProps) {
  return (
    <header>
      <h1>{title}</h1>
      <div className="ext-bar">
        <button
          type="button"
          className={pillClass(systemStatus.tone)}
          title={systemStatus.detail}
          onClick={onRecheck}
        >
          {systemStatus.text}
        </button>
      </div>
    </header>
  );
}

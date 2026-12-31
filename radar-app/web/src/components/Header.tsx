import type { PillState } from "../types";

interface HeaderProps {
  extId: string;
  extStatus: PillState;
  dbStatus: PillState;
  onExtIdChange: (value: string) => void;
  onPing: () => void;
}

function pillClass(tone: PillState["tone"]): string {
  return tone === "neutral" ? "pill" : `pill ${tone}`;
}

export function Header({
  extId,
  extStatus,
  dbStatus,
  onExtIdChange,
  onPing
}: HeaderProps) {
  return (
    <header>
      <h1>Radar App</h1>
      <div className="ext-bar">
        <input
          type="text"
          value={extId}
          onChange={(e) => onExtIdChange(e.target.value)}
          placeholder="Chrome Extension ID"
          style={{ width: 270 }}
        />
        <button type="button" onClick={onPing}>
          Connect / Ping
        </button>
        <span className={pillClass(extStatus.tone)}>{extStatus.text}</span>
        <span className={pillClass(dbStatus.tone)}>{dbStatus.text}</span>
      </div>
    </header>
  );
}

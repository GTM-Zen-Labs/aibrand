import { useLocale } from "../locales";
import type { PillState } from "../types";

interface HeaderProps {
  title: string;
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
  title,
  extId,
  extStatus,
  dbStatus,
  onExtIdChange,
  onPing
}: HeaderProps) {
  const { t } = useLocale();
  return (
    <header>
      <h1>{title}</h1>
      <div className="ext-bar">
        <input
          type="text"
          value={extId}
          onChange={(e) => onExtIdChange(e.target.value)}
          placeholder={t.header.extIdPlaceholder}
          style={{ width: 270 }}
        />
        <button type="button" onClick={onPing}>
          {t.header.connectPing}
        </button>
        <span className={pillClass(extStatus.tone)}>{extStatus.text}</span>
        <span className={pillClass(dbStatus.tone)}>{dbStatus.text}</span>
      </div>
    </header>
  );
}

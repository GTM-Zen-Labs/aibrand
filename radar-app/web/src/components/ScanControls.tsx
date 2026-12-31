import { useLocale } from "../locales";
import type { PillState } from "../types";

interface ScanControlsProps {
  detected: PillState;
  durationMin: string;
  autoEngage: boolean;
  isActive: boolean;
  onDetect: () => void;
  onDurationChange: (value: string) => void;
  onAutoEngageChange: (checked: boolean) => void;
  onStart: () => void;
  onStop: () => void;
}

function pillClass(tone: PillState["tone"]): string {
  return tone === "neutral" ? "pill" : `pill ${tone}`;
}

export function ScanControls({
  detected,
  durationMin,
  autoEngage,
  isActive,
  onDetect,
  onDurationChange,
  onAutoEngageChange,
  onStart,
  onStop
}: ScanControlsProps) {
  const { t } = useLocale();
  return (
    <section className="card controls">
      <div className="field-stack">
        <span className="field-label">{t.scan.detectedLabel}</span>
        <div className="row-inline">
          <span className={pillClass(detected.tone)}>{detected.text}</span>
          <button type="button" className="btn-compact" onClick={onDetect}>
            {t.scan.detectBtn}
          </button>
        </div>
      </div>
      <label>
        {t.scan.durationMin}
        <input
          type="number"
          min={0.5}
          max={180}
          step={0.5}
          value={durationMin}
          onChange={(e) => onDurationChange(e.target.value)}
          style={{ width: 92 }}
        />
      </label>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={autoEngage}
          onChange={(e) => onAutoEngageChange(e.target.checked)}
        />
        {t.scan.autoEngage}
      </label>
      <div className="actions">
        <button className="btn-primary" type="button" onClick={onStart}>
          {t.scan.startScan}
        </button>
        <button
          className="btn-danger"
          type="button"
          disabled={!isActive}
          onClick={onStop}
        >
          {t.scan.stop}
        </button>
      </div>
    </section>
  );
}

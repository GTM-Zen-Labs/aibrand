import { useLocale } from "../locales";

interface CheckpointBannerProps {
  message: string;
  onFocusTab: () => void;
  onResume: () => void;
}

export function CheckpointBanner({
  message,
  onFocusTab,
  onResume
}: CheckpointBannerProps) {
  const { t } = useLocale();
  return (
    <section className="banner">
      <div>
        <strong>{t.checkpoint.actionRequired}</strong> <span>{message}</span>
      </div>
      <div className="row-inline">
        <button className="btn-warn" type="button" onClick={onFocusTab}>
          {t.checkpoint.focusTab}
        </button>
        <button className="btn-primary" type="button" onClick={onResume}>
          {t.checkpoint.resumeScan}
        </button>
      </div>
    </section>
  );
}

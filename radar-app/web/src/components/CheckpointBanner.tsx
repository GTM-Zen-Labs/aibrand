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
  return (
    <section className="banner">
      <div>
        <strong>Action required:</strong> <span>{message}</span>
      </div>
      <div className="row-inline">
        <button className="btn-warn" type="button" onClick={onFocusTab}>
          Focus Tab
        </button>
        <button className="btn-primary" type="button" onClick={onResume}>
          Resume Scan
        </button>
      </div>
    </section>
  );
}

import { auth } from "./firebase";

const DEDUPE_MS = 5000;
const recentErrors = new Map<string, number>();
let installed = false;
let sending = 0;

interface ReportOptions {
  level?: "error" | "warn" | "info";
  stack?: string;
  context?: Record<string, unknown>;
}

function formatArg(arg: unknown): string {
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export function reportClientError(
  message: string,
  opts: ReportOptions = {}
): void {
  const cleanMsg = String(message || "").trim().slice(0, 2000);
  if (!cleanMsg || cleanMsg.includes("/api/client-logs") || sending > 0) {
    return;
  }

  const now = Date.now();
  const key = cleanMsg.slice(0, 200);
  const last = recentErrors.get(key);
  if (last && now - last < DEDUPE_MS) return;
  recentErrors.set(key, now);
  if (recentErrors.size > 100) recentErrors.clear();

  sending += 1;
  void (async () => {
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json"
      };
      try {
        const tok = await auth.currentUser?.getIdToken();
        if (tok) headers.Authorization = `Bearer ${tok}`;
      } catch {
        // send anonymously if token fetch fails
      }
      await fetch("/api/client-logs", {
        method: "POST",
        headers,
        keepalive: true,
        body: JSON.stringify({
          source: "web",
          level: opts.level ?? "error",
          message: cleanMsg,
          stack: String(opts.stack || "").slice(0, 4000),
          url: window.location.href.slice(0, 500),
          context: opts.context ?? {}
        })
      });
    } catch {
      // never throw from error reporter
    } finally {
      sending -= 1;
    }
  })();
}

export function installBugForwarder(): void {
  if (installed) return;
  installed = true;

  window.addEventListener("error", (event) => {
    const err = event.error instanceof Error ? event.error : null;
    const loc = event.filename
      ? `${event.filename}:${event.lineno}:${event.colno}`
      : "";
    reportClientError(event.message || err?.message || "Uncaught error", {
      stack: err?.stack || loc,
      context: loc ? { location: loc } : undefined
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg =
      reason instanceof Error ? reason.message : formatArg(reason || "Unhandled rejection");
    reportClientError(msg, {
      stack: reason instanceof Error ? reason.stack : ""
    });
  });

  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    origError(...args);
    const msg = args.map(formatArg).join(" ");
    const errObj = args.find((a): a is Error => a instanceof Error);
    reportClientError(msg, { stack: errObj?.stack });
  };
}

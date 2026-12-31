import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installBugForwarder, reportClientError } from "./lib/bugForwarder";
import { LocaleProvider } from "./locales";
import "./styles.css";

interface BoundaryState {
  hasError: boolean;
  message: string;
}

class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { hasError: true, message: error.message || "Unexpected error" };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    reportClientError(error.message || "React render error", {
      stack: error.stack,
      context: { componentStack: info.componentStack || "" }
    });
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="auth-screen">
          <div className="auth-card">
            <h1>Radar App</h1>
            <div className="auth-error">{this.state.message}</div>
            <button
              type="button"
              className="btn-primary"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

installBugForwarder();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <LocaleProvider>
        <App />
      </LocaleProvider>
    </ErrorBoundary>
  </StrictMode>
);

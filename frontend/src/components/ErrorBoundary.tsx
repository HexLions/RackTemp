import { Component, ReactNode } from "react";

// React unmounts everything when a component throws while rendering, leaving
// a blank page. This shows a way out instead. Plain links and no router
// hooks, because the crash may have come from anything below it.
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="center-screen">
        <div className="empty-state" role="alert">
          <h3>Something went wrong</h3>
          <p>This page stopped working. The server keeps collecting readings and sending alerts.</p>
          <p style={{ marginTop: 16 }}>
            <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
              Reload the page
            </button>
          </p>
          <p style={{ marginTop: 12 }}>
            <a href="/">Go to the dashboard</a>
          </p>
        </div>
      </div>
    );
  }
}

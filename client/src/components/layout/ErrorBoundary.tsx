import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Changing this (e.g. the route) clears a previous error. */
  resetKey?: string;
}
interface State {
  error: Error | null;
}

/**
 * Catches a crash while drawing one screen so the app shows what happened and a way back,
 * instead of a blank white window.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Screen crashed:', error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="max-w-2xl mx-auto mt-10 rounded-xl border border-red-200 bg-red-50 p-6 text-red-950">
        <h2 className="text-xl font-bold m-0">Something went wrong on this screen</h2>
        <p className="mt-2 text-[15px]">Your schedule is safe; nothing was lost. Reload to try again, or go back to the schedule.</p>
        <pre className="mt-3 max-h-40 overflow-auto rounded bg-white/70 p-3 text-[12px] text-red-900 whitespace-pre-wrap">{this.state.error.message}</pre>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => window.location.reload()} className="min-h-[44px] px-4 rounded-lg bg-red-700 text-white font-semibold hover:bg-red-800">Reload</button>
          <a href="/" className="inline-flex items-center min-h-[44px] px-4 rounded-lg border border-red-300 bg-white font-semibold text-red-900 hover:bg-red-100">Back to schedule</a>
        </div>
      </div>
    );
  }
}

import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected application error.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh w-full flex items-center justify-center p-4 sm:p-6 bg-slate-100 dark:bg-slate-950">
          <div className="glass-bubble-panel rounded-[28px] max-w-md w-full p-6 text-center space-y-4">
            <div className="h-12 w-12 rounded-2xl bg-rose-100 dark:bg-rose-950/70 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">
              Something went wrong
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-11 px-6 rounded-full btn-3d-primary text-xs font-bold inline-flex items-center gap-2"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Reload Terminal</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

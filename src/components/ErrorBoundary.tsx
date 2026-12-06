import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'An unexpected error occurred.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center bg-[#0B0D10] p-6 text-center text-[#E6E9EF]">
          <div className="max-w-md rounded-lg border border-[#252B36] bg-[#12151B] p-6">
            <h1 className="text-lg font-semibold text-white">FrameForge Studio encountered an error</h1>
            <p className="mt-2 text-sm text-[#94A3B8]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-md bg-amber-500 px-4 py-2 text-sm font-semibold text-[#0B0D10] hover:bg-amber-400"
            >
              Reload Workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

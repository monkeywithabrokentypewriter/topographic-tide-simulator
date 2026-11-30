import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      errorStack: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
      errorStack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[ErrorBoundary] Uncaught application error:', error, info.componentStack);
  }

  handleReload = (): void => {
    this.setState({ hasError: false, errorMessage: '', errorStack: '' });
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          id="app-error-boundary"
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            padding: '24px',
            backgroundColor: '#0a1016',
            color: '#e7eef4',
            fontFamily: "'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif",
          }}
        >
          <div
            style={{
              maxWidth: '580px',
              width: '100%',
              background: '#0f1720',
              border: '1px solid rgba(224, 108, 92, 0.45)',
              borderRadius: '8px',
              padding: '20px 22px',
            }}
          >
            <p
              style={{
                margin: '0 0 6px',
                fontFamily: "'IBM Plex Mono', monospace",
                fontSize: '11px',
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                color: '#e06c5c',
              }}
            >
              Simulator Runtime Error
            </p>
            <h1 style={{ margin: '0 0 10px', fontSize: '18px', fontWeight: 600 }}>
              The simulator encountered a rendering error
            </h1>
            <p
              style={{
                margin: '0 0 14px',
                padding: '10px 12px',
                borderRadius: '5px',
                background: '#0a1016',
                border: '1px solid rgba(148, 175, 198, 0.16)',
                fontFamily: "'IBM Plex Mono', monospace",
                fontSize: '12px',
                color: '#f2a498',
                wordBreak: 'break-word',
              }}
            >
              {this.state.errorMessage}
            </p>
            {this.state.errorStack && (
              <details style={{ marginBottom: '14px', fontSize: '11px', color: '#98adbf' }}>
                <summary style={{ cursor: 'pointer', marginBottom: '6px' }}>Stack trace</summary>
                <pre
                  style={{
                    margin: 0,
                    padding: '10px',
                    maxHeight: '180px',
                    overflow: 'auto',
                    background: '#0a1016',
                    borderRadius: '4px',
                    fontFamily: "'IBM Plex Mono', monospace",
                    fontSize: '10.5px',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {this.state.errorStack}
                </pre>
              </details>
            )}
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={this.handleReload}
                style={{
                  padding: '7px 14px',
                  borderRadius: '5px',
                  border: 'none',
                  background: '#2bb6a8',
                  color: '#061414',
                  fontWeight: 600,
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                Retry Render
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                style={{
                  padding: '7px 14px',
                  borderRadius: '5px',
                  border: '1px solid rgba(148, 175, 198, 0.25)',
                  background: '#141f2a',
                  color: '#e7eef4',
                  fontWeight: 500,
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

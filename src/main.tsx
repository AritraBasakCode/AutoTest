import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles.css'
import './live.css'
import './ai.css'
import './analysis.css'
import './theme.css'
import './ux.css'

class AppCrashBoundary extends React.Component<React.PropsWithChildren, { error: string | null }> {
  state = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error: error.message || 'An unexpected display error occurred.' }
  }

  componentDidCatch(error: Error, details: React.ErrorInfo) {
    console.error('AutoTest AI could not render the workspace.', error, details.componentStack)
  }

  render() {
    if (this.state.error) {
      return <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: '#f5f5f7', color: '#202124', fontFamily: 'system-ui, sans-serif' }}>
        <section style={{ width: 'min(560px, 100%)', padding: 28, border: '1px solid #ddd', borderRadius: 16, background: '#fff' }}>
          <h1 style={{ marginTop: 0 }}>AutoTest AI hit a display problem</h1>
          <p>The testing workspace could not finish loading. Your saved projects and results have not been changed.</p>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: 12, borderRadius: 8, background: '#f5f5f7' }}>{this.state.error}</pre>
          <button type="button" onClick={() => window.location.reload()} style={{ padding: '10px 16px', border: 0, borderRadius: 8, background: '#202124', color: '#fff', cursor: 'pointer' }}>Reload AutoTest AI</button>
        </section>
      </main>
    }
    return this.props.children
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppCrashBoundary><App /></AppCrashBoundary>
  </React.StrictMode>,
)

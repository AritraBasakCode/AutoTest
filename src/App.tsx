import { lazy, Suspense, useState } from 'react'
import SmartCheck from './smartcheck/SmartCheck'

const LegacyApp = lazy(() => import('./LegacyApp'))

// Smart Check is the home screen everywhere. The legacy tools need the desktop
// app's local integrations, so they are offered only inside Electron.
export default function App() {
  const [advanced, setAdvanced] = useState(false)
  if (advanced) {
    return (
      <Suspense fallback={null}>
        <button type="button" onClick={() => setAdvanced(false)}
          style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 1000, padding: '8px 14px', borderRadius: 8, border: 0, background: '#4f46e5', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>
          ← Back to Smart Check
        </button>
        <LegacyApp />
      </Suspense>
    )
  }
  return <SmartCheck onOpenAdvanced={window.autotest ? () => setAdvanced(true) : undefined} />
}

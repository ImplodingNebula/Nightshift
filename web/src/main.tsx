import '@fontsource-variable/schibsted-grotesk'
import '@fontsource-variable/martian-mono'
import { createRoot } from 'react-dom/client'
import App from './App'
import './app.css'

// No StrictMode: its double mount makes the scene's HTML labels unmount mid-render in development.
createRoot(document.getElementById('root')!).render(<App />)

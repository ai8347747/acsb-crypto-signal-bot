import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    if ('caches' in window) {
      caches
        .keys()
        .then((keys) => {
          keys
            .filter((key) => key !== 'acsb-pwa-cache-v4')
            .forEach((key) => caches.delete(key));
        })
        .catch(() => undefined);
    }

    // Register SW cleanly without forcing a jarring mid-load window.location.reload()
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => undefined))
      .catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(<App />);

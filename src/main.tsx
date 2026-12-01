import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {AppErrorBoundary} from './components/AppErrorBoundary.tsx';
import {
  initAppStorage,
  registerAppStorageLifecycleHooks,
} from './game/appStorage.ts';
import {reloadCustomRostersFromStorage} from './game/roster.ts';
import './index.css';

async function bootstrapApp() {
  const rootEl = document.getElementById('root')!;
  const root = createRoot(rootEl);

  let slowLoaderTimer: number | null = window.setTimeout(() => {
    slowLoaderTimer = null;
    root.render(
      <div className="min-h-screen w-full bg-[#070B14] text-slate-300 font-mono text-xs flex items-center justify-center">
        <div className="px-4 py-3 bg-[#121824] border-2 border-[#2C3B59] shadow-[4px_4px_0px_#070B14] tracking-wider">
          LOADING LOCAL STORAGE…
        </div>
      </div>
    );
  }, 150);

  try {
    registerAppStorageLifecycleHooks();
    await initAppStorage();
    reloadCustomRostersFromStorage();
  } finally {
    if (slowLoaderTimer !== null) {
      window.clearTimeout(slowLoaderTimer);
      slowLoaderTimer = null;
    }
  }

  root.render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  );
}

void bootstrapApp();

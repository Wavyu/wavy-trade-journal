import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { AppearanceProvider } from './lib/appearance';
import { PrivacyProvider } from './lib/privacy';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppearanceProvider>
      <PrivacyProvider>
        <App />
      </PrivacyProvider>
    </AppearanceProvider>
  </StrictMode>
);

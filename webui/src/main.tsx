// Copyright (c) ModelScope Contributors. All rights reserved.

import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/sonner';
import { router } from '@/router/routes';
import { SettingsProvider } from '@/settings/SettingsContext';
import { LocaleProvider } from '@/i18n';
import { TokenIntroDialog } from '@/components/TokenIntroDialog';
import { TourDialog } from '@/components/TourDialog';
import './index.css';

/* Server-side mirror of chat history: fetched once at boot (fills gaps) + write-through afterwards (debounced push) */

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* delayDuration is 400ms. shadcn defaults to 0, so sweeping the mouse across the toolbar pops several bubbles in a row, and this UI's icon buttons are dense. Placed at the outermost level because tooltips span routes; wrapping each page in its own Provider would give each a separate delay. */}
    <TooltipProvider delayDuration={400}>
      {/* Preferences wrap the router: the tips bar lives in the shell while its toggle is in settings, both must read it. Language preference is same-source (i18n's LocaleProvider reads Settings, wrapped inside it). SettingsProvider boots the launch mode (demo/local) itself and doesn't render the shell until it is known. */}
      <SettingsProvider>
        <LocaleProvider>
          {/* First-visit onboarding splits by mode: local mode gets a four-step tour (skippable); demo mode has no tour and shows a token intro when the token is empty (skippable). */}
          <TourDialog />
          <TokenIntroDialog />
          <RouterProvider router={router} />
        </LocaleProvider>
      </SettingsProvider>
    </TooltipProvider>
    <Toaster position="bottom-center" />
  </React.StrictMode>,
);

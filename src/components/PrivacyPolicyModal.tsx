/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect } from 'react';
import { ExternalLink, Shield, X } from 'lucide-react';
import { soundManager } from '../game/audio.ts';

export interface PrivacyPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PRIVACY_POLICY_LAST_UPDATED = 'November 29, 2026';

export const PRIVACY_POLICY_SECTIONS: ReadonlyArray<{
  title: string;
  body: string[];
}> = [
  {
    title: '1. Overview',
    body: [
      'Chasse Patate is a browser-based cycling simulation and smart trainer companion. Privacy is built around local-first storage: your race settings, telemetry, and ride backups stay on your device unless you explicitly choose to connect an external service.',
    ],
  },
  {
    title: '2. Data Stored Locally on Your Device',
    body: [
      'Chasse Patate saves your rider power profile (Critical Power/FTP, W\', Max Sprint, gearing), custom GPX routes, saved tours and single rides, race history, and a rolling local backup of your 5 most recent generated .FIT files using browser storage (localStorage and IndexedDB).',
      'This data never leaves your browser unless you manually export a file or initiate a cloud sync or activity upload.',
    ],
  },
  {
    title: '3. Bluetooth Smart Trainer & Heart Rate Data',
    body: [
      'When you pair a Bluetooth smart trainer, power meter, or heart rate monitor via Web Bluetooth, live power, cadence, speed, gradient control, and heart rate data are processed locally in your browser to run the simulation and record your .FIT activity file.',
      'Chasse Patate does not passively stream or transmit your live Bluetooth telemetry to any remote server.',
    ],
  },
  {
    title: '4. Intervals.icu Integration (Optional)',
    body: [
      'If you choose to connect your Intervals.icu account via OAuth 2.0, Chasse Patate requests read/write access (ACTIVITY:WRITE and SETTINGS:READ) solely to: (a) pull performance-derived power curve estimates (eFTP, estimated W\', and estimated Pmax) when you request a sync, and (b) upload completed .FIT ride files when you click Upload.',
      'Your Intervals.icu OAuth access token is kept strictly on the application server in an encrypted, HttpOnly session and is never stored in browser localStorage or shared with third parties. Clicking Disconnect immediately clears your session, and you may revoke access at any time in your Intervals.icu settings.',
    ],
  },
  {
    title: '5. Google Drive Cloud Sync (Optional)',
    body: [
      'If you choose to enable Google Drive Cloud Sync, Chasse Patate stores your saved tours, custom routes, power profile, and race history in your personal Google Drive appDataFolder so you can sync across devices.',
      'Chasse Patate cannot see or access any other files in your Google Drive. You can delete your cloud backup or sign out at any time from the Drive Sync dialog.',
    ],
  },
  {
    title: '6. No Advertising, Selling, or Third-Party Tracking',
    body: [
      'Chasse Patate does not sell, rent, or trade your personal or fitness data, does not display third-party advertising, and does not embed third-party behavioral analytics trackers.',
    ],
  },
  {
    title: '7. Your Controls & Data Deletion',
    body: [
      'You can edit or clear your physiology settings, delete individual .FIT backups or race history records directly inside the app, disconnect Intervals.icu or Google Drive at any time, or clear browser site data to remove all locally stored information.',
    ],
  },
  {
    title: '8. Contact',
    body: [
      'If you have any questions about this Privacy Policy or how your data is handled, please contact ryansyates@gmail.com.',
    ],
  },
];

export const PrivacyPolicyModal: React.FC<PrivacyPolicyModalProps> = ({
  isOpen,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        soundManager.playClick();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const showStandaloneLink =
    typeof window !== 'undefined' && window.location.protocol !== 'file:';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-policy-title"
      data-testid="privacy-policy-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          soundManager.playClick();
          onClose();
        }
      }}
      className="fixed inset-0 z-[70] bg-[#070B14]/88 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
    >
      <div className="pixel-box-navy max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden text-slate-100 shadow-2xl my-auto">
        <div className="racing-stripe-bar flex-shrink-0" />

        {/* Header */}
        <div className="px-5 py-4 border-b-2 border-[#2C3B59] flex items-center justify-between gap-3 flex-shrink-0 bg-[#121824]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#00E5FF] shrink-0" aria-hidden="true" />
              <h2
                id="privacy-policy-title"
                className="font-pixel text-base sm:text-lg text-[#FFD700] tracking-wide"
              >
                PRIVACY POLICY
              </h2>
            </div>
            <p className="font-mono text-xs text-slate-400 mt-0.5">
              Chasse Patate: World Tour Racing · Last updated {PRIVACY_POLICY_LAST_UPDATED}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {showStandaloneLink && (
              <a
                href="/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#2C3B59] hover:border-[#00E5FF] text-cyan-300 font-mono text-xs whitespace-nowrap transition-colors"
              >
                <span>Standalone Page</span>
                <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              data-testid="close-privacy-policy-btn"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              aria-label="Close Privacy Policy"
              className="p-1.5 bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border border-[#3A4D73] cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 overflow-y-auto flex-1 space-y-5 bg-[#0B0F1A]">
          {PRIVACY_POLICY_SECTIONS.map((section) => (
            <section
              key={section.title}
              className="space-y-1.5 pb-4 border-b border-[#2C3B59]/60 last:border-b-0 last:pb-0"
            >
              <h3 className="font-pixel text-xs sm:text-[13px] text-[#00E5FF] tracking-wide">
                {section.title}
              </h3>
              {section.body.map((paragraph, idx) => (
                <p
                  key={idx}
                  className="font-outfit text-sm text-slate-200 leading-relaxed"
                >
                  {paragraph}
                </p>
              ))}
            </section>
          ))}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t-2 border-[#2C3B59] bg-[#121824] flex items-center justify-between gap-2 flex-shrink-0">
          <span className="font-mono text-xs text-slate-400">
            Local-first cycling telemetry · Optional OAuth sync only
          </span>
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel text-xs font-bold px-4 py-1.5 cursor-pointer whitespace-nowrap"
          >
            CLOSE
          </button>
        </div>
      </div>
    </div>
  );
};

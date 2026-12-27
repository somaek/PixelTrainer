/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  Database,
  Download,
  Pencil,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getEffectiveCda, type Division } from '../career/careerProgression.ts';
import {
  parseCustomRiderProfilesImport,
  serializeCustomRiderProfilesExport,
  type CustomRiderProfile,
} from '../career/customRiderVault.ts';
import { getCountryFlag } from '../game/roster.ts';
import { soundManager } from '../game/audio.ts';

interface CustomRiderVaultModalProps {
  isOpen: boolean;
  profiles: ReadonlyArray<CustomRiderProfile>;
  activeProfileId?: string | null;
  onRenameProfile: (profileId: string, nextName: string) => void;
  onDeleteProfile: (profileId: string) => void;
  onImportProfiles: (incoming: ReadonlyArray<CustomRiderProfile>) => {
    importedCount: number;
    updatedCount: number;
    skippedCount: number;
  };
  onClose: () => void;
}

type DivisionFilter = 'all' | Division;

function formatShortDate(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return 'Unknown';
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return 'Saved';
  }
}

function triggerJsonDownload(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const CustomRiderVaultModal: React.FC<CustomRiderVaultModalProps> = ({
  isOpen,
  profiles,
  activeProfileId = null,
  onRenameProfile,
  onDeleteProfile,
  onImportProfiles,
  onClose,
}) => {
  const [search, setSearch] = useState<string>('');
  const [divisionFilter, setDivisionFilter] = useState<DivisionFilter>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string>('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'ok' | 'error';
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filteredProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return profiles.filter((p) => {
      if (divisionFilter !== 'all' && p.division !== divisionFilter) return false;
      if (q) {
        const hay = `${p.name} ${p.nationality} ${p.lastTeam} ${p.phenotype}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [profiles, search, divisionFilter]);

  if (!isOpen) return null;

  const handleStartRename = (profile: CustomRiderProfile) => {
    soundManager.playClick();
    setConfirmDeleteId(null);
    setEditingId(profile.id);
    setDraftName(profile.name);
    setFeedback(null);
  };

  const handleCommitRename = (profileId: string) => {
    const cleaned = draftName.trim();
    if (!cleaned) {
      setFeedback({ tone: 'error', message: 'Rider name cannot be empty.' });
      return;
    }
    soundManager.playClick();
    onRenameProfile(profileId, cleaned);
    setEditingId(null);
    setDraftName('');
    setFeedback({ tone: 'ok', message: `Renamed backup to "${cleaned}".` });
  };

  const handleExportSingle = (profile: CustomRiderProfile) => {
    soundManager.playClick();
    const slug = profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rider';
    triggerJsonDownload(
      `custom-rider-${slug}.json`,
      serializeCustomRiderProfilesExport([profile])
    );
    setFeedback({ tone: 'ok', message: `Exported ${profile.name} as JSON.` });
  };

  const handleExportAll = () => {
    if (profiles.length === 0) return;
    soundManager.playClick();
    triggerJsonDownload(
      'custom-rider-vault-backup.json',
      serializeCustomRiderProfilesExport(profiles)
    );
    setFeedback({
      tone: 'ok',
      message: `Exported ${profiles.length} saved rider${profiles.length === 1 ? '' : 's'}.`,
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const parsed = parseCustomRiderProfilesImport(text);
      if (!parsed.ok) {
        setFeedback({ tone: 'error', message: parsed.error });
        return;
      }
      const res = onImportProfiles(parsed.riders);
      const parts: string[] = [];
      if (res.importedCount > 0) parts.push(`${res.importedCount} added`);
      if (res.updatedCount > 0) parts.push(`${res.updatedCount} updated`);
      if (res.skippedCount > 0) parts.push(`${res.skippedCount} unchanged`);
      setFeedback({
        tone: 'ok',
        message: `Import complete: ${parts.join(', ') || '0 changes'}.`,
      });
    };
    reader.onerror = () => {
      setFeedback({ tone: 'error', message: 'Failed to read the selected file.' });
    };
    reader.readAsText(file);
  };

  const handleConfirmDelete = (profile: CustomRiderProfile) => {
    soundManager.playClick();
    onDeleteProfile(profile.id);
    setConfirmDeleteId(null);
    setFeedback({
      tone: 'ok',
      message: `Deleted backup for "${profile.name}". Existing career save slots are unchanged.`,
    });
  };

  return (
    <div
      data-testid="custom-rider-vault-modal"
      className="fixed inset-0 z-[60] bg-[#070B14]/92 flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-4xl w-full bg-[#121824] border-3 border-[#A855F7] shadow-[6px_6px_0px_#070B14] my-auto overflow-hidden flex flex-col max-h-[90vh]">
        <div className="racing-stripe-bar" />

        {/* Header */}
        <div className="px-4 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-mono text-[#D8B4FE]">
              Saved backups · Kept safe if career slots are deleted · Syncs with Cloud Save
            </div>
            <h2 className="font-pixel text-base sm:text-lg text-[#FFD700] flex items-center gap-2 truncate">
              <Database className="w-4 h-4 text-[#D8B4FE] shrink-0" />
              CUSTOM RIDER VAULT
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="p-2 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] text-slate-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Close Custom Rider Vault"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="px-4 py-3 bg-[#0F1521] border-b border-[#2C3B59] flex flex-col sm:flex-row sm:items-center gap-2.5 font-mono">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, team, country..."
              className="w-full pl-9 pr-3 py-1.5 bg-[#1A2234] border border-[#2C3B59] focus:border-[#00E5FF] text-white text-xs outline-none"
            />
          </div>

          <div className="flex items-center gap-1 bg-[#1A2234] p-0.5 border border-[#2C3B59] shrink-0">
            {([
              ['all', 'All'],
              ['men', "Men's"],
              ['women', "Women's"],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  setDivisionFilter(val);
                }}
                className={`px-2.5 py-1 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  divisionFilter === val
                    ? 'bg-[#00E5FF] text-[#121824]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              data-testid="vault-import-btn"
              onClick={() => {
                soundManager.playClick();
                fileInputRef.current?.click();
              }}
              className="px-3 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#00E5FF]/60 text-[#00E5FF] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Import JSON
            </button>
            <button
              type="button"
              data-testid="vault-export-all-btn"
              disabled={profiles.length === 0}
              onClick={handleExportAll}
              className={`px-3 py-1.5 border text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                profiles.length === 0
                  ? 'bg-[#1A2234] border-[#2C3B59] text-slate-500 cursor-not-allowed'
                  : 'bg-[#1A2234] hover:bg-[#222D44] border-[#FFD700]/60 text-[#FFD700] cursor-pointer'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              Export All
            </button>
          </div>
        </div>

        {/* Inline Feedback */}
        {feedback && (
          <div
            className={`px-4 py-2 border-b text-xs font-mono flex items-center justify-between gap-2 ${
              feedback.tone === 'ok'
                ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
            }`}
          >
            <span>{feedback.message}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-current opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="Dismiss message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* List Body */}
        <div className="p-4 overflow-y-auto cp-scrollbar flex-1 font-mono">
          {profiles.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-3">
              <p className="text-sm text-slate-200 font-bold">
                No custom riders backed up yet
              </p>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                Every custom rider you create in Career Mode is automatically stored here and kept
                up to date whenever you upgrade stats. You can also import a previously exported
                JSON backup.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 bg-[#00E5FF] text-[#121824] font-pixel text-xs cursor-pointer hover:bg-[#5ceeff]"
                >
                  Import Backup JSON
                </button>
              </div>
            </div>
          ) : filteredProfiles.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              No saved riders match your current search or division filter.
            </div>
          ) : (
            <div className="divide-y divide-[#2C3B59] border border-[#2C3B59] bg-[#0F1521]">
              {filteredProfiles.map((profile) => {
                const isActive = activeProfileId === profile.id;
                const isEditing = editingId === profile.id;
                const isConfirmingDelete = confirmDeleteId === profile.id;
                const effCda = getEffectiveCda(profile.playerStats);

                return (
                  <div
                    key={profile.id}
                    data-testid={`vault-rider-row-${profile.id}`}
                    className={`px-4 py-3 transition-colors ${
                      isActive ? 'bg-[#A855F7]/10' : 'hover:bg-[#1A2234]/70'
                    }`}
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          className="w-4 h-4 mt-0.5 rounded-full border border-white/40 shrink-0"
                          style={{ backgroundColor: profile.skinTone || '#d6a47e' }}
                          title="Rider skin tone"
                        />
                        <div className="min-w-0 flex-1">
                          {isEditing ? (
                            <div className="flex items-center gap-2 flex-wrap">
                              <input
                                type="text"
                                value={draftName}
                                maxLength={48}
                                autoFocus
                                onChange={(e) => setDraftName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleCommitRename(profile.id);
                                  if (e.key === 'Escape') {
                                    setEditingId(null);
                                    setDraftName('');
                                  }
                                }}
                                className="px-2.5 py-1 bg-[#121824] border border-[#00E5FF] text-white text-sm outline-none w-56 max-w-full"
                              />
                              <button
                                type="button"
                                onClick={() => handleCommitRename(profile.id)}
                                className="px-2.5 py-1 bg-[#00E5FF] text-[#121824] text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <Check className="w-3.5 h-3.5" />
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(null);
                                  setDraftName('');
                                }}
                                className="px-2.5 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-300 hover:text-white text-xs cursor-pointer whitespace-nowrap shrink-0"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-baseline gap-2 flex-wrap">
                              <span className="text-sm font-bold text-white truncate">
                                {getCountryFlag(profile.nationality)} {profile.name}
                              </span>
                              <span className="text-xs font-bold text-[#FFD700] tabular-nums">
                                {profile.rating.toFixed(1)} ★
                              </span>
                              {isActive && (
                                <span className="text-[11px] text-[#D8B4FE] font-bold">
                                  Active career
                                </span>
                              )}
                            </div>
                          )}

                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                            <span>{profile.division === 'women' ? "Women's" : "Men's"}</span>
                            <span aria-hidden="true">·</span>
                            <span>Age {profile.age}</span>
                            <span aria-hidden="true">·</span>
                            <span>{profile.phenotype}</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-300">
                              {profile.lastTeam} ({profile.lastSeasonYear})
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>Updated {formatShortDate(profile.updatedAt)}</span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300 tabular-nums">
                            <span>
                              CP <b className="text-[#FFD700]">{profile.playerStats.criticalPower}W</b>
                            </span>
                            <span>
                              W&apos;{' '}
                              <b className="text-[#00E5FF]">
                                {(profile.playerStats.wPrimeJoules / 1000).toFixed(2)}kJ
                              </b>
                            </span>
                            <span>
                              Sprint <b className="text-orange-300">{profile.playerStats.maxSprintPower}W</b>
                            </span>
                            <span>
                              Weight <b>{profile.playerStats.weightKg.toFixed(1)}kg</b>
                            </span>
                            <span>
                              CdA <b className="text-emerald-300">{effCda.toFixed(3)}</b>
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 self-end md:self-center">
                        <button
                          type="button"
                          onClick={() => handleStartRename(profile)}
                          className="px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#2C3B59] text-slate-200 hover:text-white text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                          title="Rename saved rider backup"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Rename
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportSingle(profile)}
                          className="px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#2C3B59] text-slate-200 hover:text-[#FFD700] text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                          title="Export rider as JSON"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Export
                        </button>
                        <button
                          type="button"
                          data-testid={`vault-delete-btn-${profile.id}`}
                          onClick={() => {
                            soundManager.playClick();
                            setEditingId(null);
                            setConfirmDeleteId(isConfirmingDelete ? null : profile.id);
                          }}
                          className="px-2.5 py-1.5 bg-[#1A2234] hover:bg-rose-950/70 border border-[#2C3B59] hover:border-rose-500/70 text-slate-300 hover:text-rose-200 text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                          title="Delete backup"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      </div>
                    </div>

                    {isConfirmingDelete && (
                      <div className="mt-3 pt-2.5 border-t border-rose-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <span className="text-rose-200">
                          Remove this backup from the vault? Your active career save slots will not
                          be deleted.
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-3 py-1 bg-[#1A2234] border border-[#2C3B59] text-slate-200 hover:text-white cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            data-testid={`vault-confirm-delete-btn-${profile.id}`}
                            onClick={() => handleConfirmDelete(profile)}
                            className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Confirm Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 bg-[#1A2234] border-t border-[#2C3B59] flex items-center justify-between gap-3 text-[11px] font-mono text-slate-400">
          <span className="tabular-nums">
            {profiles.length} saved rider{profiles.length === 1 ? '' : 's'} in vault
          </span>
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="px-3 py-1 bg-[#121824] hover:bg-[#222D44] border border-[#2C3B59] text-slate-200 font-bold cursor-pointer whitespace-nowrap shrink-0"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

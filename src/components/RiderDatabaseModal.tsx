/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useRef, useState } from "react";
import { TourDivision } from "../game/types.ts";
import {
  calculateRiderRating,
  calculateSprintPower,
  generateDeterministicTeamPalette,
  getCountryFlag,
  getCustomTeamPalettesForDivision,
  getDefaultTeamPalettesForDivision,
  getRosterForDivision,
  getTeamPalette,
  isCustomRosterActiveForDivision,
  resetDivisionRosterToDefault,
  setCustomRosterForDivision,
  setCustomTeamPaletteForDivision,
  TeamKitPalette,
} from "../game/roster.ts";
import {
  buildRiderCsvFilename,
  PHENOTYPE_GUIDE_ENTRIES,
  RiderDatabaseVerificationReport,
  serializeDivisionRosterToCsv,
  triggerCsvFileDownload,
  verifyAndParseRiderCsv,
} from "../game/riderCsvDatabase.ts";

export interface RiderDatabaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialDivision: TourDivision;
  onDatabaseUpdated: (division: TourDivision) => void;
}

type ModalTab = "csv" | "teams" | "guide";

export const RiderDatabaseModal: React.FC<RiderDatabaseModalProps> = ({
  isOpen,
  onClose,
  initialDivision,
  onDatabaseUpdated,
}) => {
  const [activeDivision, setActiveDivision] = useState<TourDivision>(initialDivision);
  const [activeTab, setActiveTab] = useState<ModalTab>("csv");
  const [stagedReport, setStagedReport] = useState<RiderDatabaseVerificationReport | null>(null);
  const [stagedFilename, setStagedFilename] = useState<string>("");
  const [statusToast, setStatusToast] = useState<{
    type: "success" | "info" | "error";
    text: string;
  } | null>(null);
  const [teamFilterMode, setTeamFilterMode] = useState<"all" | "new">("all");
  const [teamSearchQuery, setTeamSearchQuery] = useState<string>("");
  const [previewSearchQuery, setPreviewSearchQuery] = useState<string>("");
  const [refreshTick, setRefreshTick] = useState<number>(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync initialDivision when modal opens
  React.useEffect(() => {
    if (isOpen) {
      setActiveDivision(initialDivision);
    }
  }, [isOpen, initialDivision]);

  const activeRoster = useMemo(() => {
    void refreshTick;
    return getRosterForDivision(activeDivision);
  }, [activeDivision, refreshTick]);

  const isCustomActive = useMemo(() => {
    void refreshTick;
    return (
      isCustomRosterActiveForDivision(activeDivision) ||
      Object.keys(getCustomTeamPalettesForDivision(activeDivision)).length > 0
    );
  }, [activeDivision, refreshTick]);

  const activeRosterStats = useMemo(() => {
    void refreshTick;
    const teamCounts = new Map<string, number>();
    let ratingSum = 0;
    let maxRating = 0;

    for (const r of activeRoster) {
      teamCounts.set(r.team, (teamCounts.get(r.team) || 0) + 1);
      const rt = calculateRiderRating(r).rating;
      ratingSum += rt;
      if (rt > maxRating) maxRating = rt;
    }

    const defaultPalettes = getDefaultTeamPalettesForDivision(activeDivision);
    const customPalettes = getCustomTeamPalettesForDivision(activeDivision);

    const teams = Array.from(teamCounts.entries())
      .map(([teamName, riderCount]) => ({
        teamName,
        riderCount,
        isNewTeam: !Boolean(defaultPalettes[teamName]) || Boolean(customPalettes[teamName]),
        palette: getTeamPalette(teamName, activeDivision),
      }))
      .sort((a, b) => {
        if (b.riderCount !== a.riderCount) return b.riderCount - a.riderCount;
        return a.teamName.localeCompare(b.teamName);
      });

    const fullTeamsCount = teams.filter((t) => t.riderCount >= 5).length;
    const avgRating =
      activeRoster.length > 0 ? Math.round((ratingSum / activeRoster.length) * 10) / 10 : 0;

    return {
      riderCount: activeRoster.length,
      teamCount: teams.length,
      fullTeamsCount,
      avgRating,
      maxRating: Math.round(maxRating * 10) / 10,
      teams,
    };
  }, [activeRoster, activeDivision, refreshTick]);

  if (!isOpen) return null;

  const divisionTitle =
    activeDivision === "womens" ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR";

  const handleSwitchDivision = (nextDiv: TourDivision) => {
    setActiveDivision(nextDiv);
    setStagedReport(null);
    setStagedFilename("");
    setStatusToast(null);
  };

  const handleExportActiveCsv = () => {
    const csvText = serializeDivisionRosterToCsv(activeDivision);
    const filename = buildRiderCsvFilename(activeDivision);
    triggerCsvFileDownload(csvText, filename);
    setStatusToast({
      type: "info",
      text: `Exported ${activeRoster.length} riders (${divisionTitle}) to ${filename}.`,
    });
  };

  const handleExportStagedCsv = () => {
    if (!stagedReport) return;
    const csvText = serializeDivisionRosterToCsv(
      activeDivision,
      stagedReport.riders,
      stagedReport.customPalettes
    );
    const filename = stagedFilename || buildRiderCsvFilename(activeDivision);
    triggerCsvFileDownload(csvText, filename);
    setStatusToast({
      type: "info",
      text: `Exported staged database (${stagedReport.riders.length} riders) with updated team colors to ${filename}.`,
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const report = verifyAndParseRiderCsv(text, activeDivision);
      setStagedReport(report);
      setStagedFilename(file.name);
      if (!report.isValid) {
        setStatusToast({
          type: "error",
          text: `Verification found ${report.errors.length} blocking error(s) in ${file.name}. Review report below.`,
        });
      } else if (report.warnings.length > 0) {
        setStatusToast({
          type: "info",
          text: `Verified ${report.riders.length} riders from ${file.name} with ${report.warnings.length} warning(s). Ready to apply!`,
        });
      } else {
        setStatusToast({
          type: "success",
          text: `Verified ${report.riders.length} riders and ${report.teams.length} teams from ${file.name} with 0 errors!`,
        });
      }
    } catch {
      setStatusToast({
        type: "error",
        text: "Failed to read the selected CSV file.",
      });
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleApplyStagedDatabase = () => {
    if (!stagedReport || !stagedReport.isValid) return;
    setCustomRosterForDivision(
      activeDivision,
      stagedReport.riders,
      stagedReport.customPalettes
    );
    setRefreshTick((t) => t + 1);
    onDatabaseUpdated(activeDivision);
    setStatusToast({
      type: "success",
      text: `Applied ${stagedReport.riders.length} riders & ${stagedReport.teams.length} teams to ${divisionTitle}!`,
    });
    setStagedReport(null);
    setStagedFilename("");
  };

  const handleResetToDefault = () => {
    resetDivisionRosterToDefault(activeDivision);
    setStagedReport(null);
    setStagedFilename("");
    setRefreshTick((t) => t + 1);
    onDatabaseUpdated(activeDivision);
    setStatusToast({
      type: "info",
      text: `Reset ${divisionTitle} roster and team kit colors to official default database.`,
    });
  };

  const handleTeamColorChange = (
    teamName: string,
    field: keyof TeamKitPalette,
    hexValue: string
  ) => {
    if (stagedReport) {
      const existing =
        stagedReport.customPalettes[teamName] ||
        getTeamPalette(teamName, activeDivision);
      const updatedPalette: TeamKitPalette = {
        ...existing,
        [field]: hexValue,
      };
      const nextPalettes = {
        ...stagedReport.customPalettes,
        [teamName]: updatedPalette,
      };
      const nextTeams = stagedReport.teams.map((t) =>
        t.teamName === teamName ? { ...t, palette: updatedPalette } : t
      );
      setStagedReport({
        ...stagedReport,
        customPalettes: nextPalettes,
        teams: nextTeams,
      });
    }
    const liveCurrent = getTeamPalette(teamName, activeDivision);
    setCustomTeamPaletteForDivision(activeDivision, teamName, {
      ...liveCurrent,
      [field]: hexValue,
    });
    setRefreshTick((t) => t + 1);
    onDatabaseUpdated(activeDivision);
  };

  const handleRandomizeTeamPalette = (teamName: string) => {
    const randomSalt = `${teamName}-${Math.floor(Math.random() * 10000)}`;
    const nextPalette = generateDeterministicTeamPalette(randomSalt);
    if (stagedReport) {
      const nextPalettes = {
        ...stagedReport.customPalettes,
        [teamName]: nextPalette,
      };
      const nextTeams = stagedReport.teams.map((t) =>
        t.teamName === teamName ? { ...t, palette: nextPalette } : t
      );
      setStagedReport({
        ...stagedReport,
        customPalettes: nextPalettes,
        teams: nextTeams,
      });
    }
    setCustomTeamPaletteForDivision(activeDivision, teamName, nextPalette);
    setRefreshTick((t) => t + 1);
    onDatabaseUpdated(activeDivision);
  };

  const teamsForTab = stagedReport ? stagedReport.teams : activeRosterStats.teams;
  const filteredTeamsForTab = teamsForTab.filter((t) => {
    if (teamFilterMode === "new" && !t.isNewTeam) return false;
    if (
      teamSearchQuery.trim().length > 0 &&
      !t.teamName.toLowerCase().includes(teamSearchQuery.trim().toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const filteredStagedRiders = useMemo(() => {
    if (!stagedReport) return [];
    const q = previewSearchQuery.trim().toLowerCase();
    if (!q) return stagedReport.riders;
    return stagedReport.riders.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.team.toLowerCase().includes(q) ||
        r.phenotype.toLowerCase().includes(q) ||
        r.nationality.toLowerCase().includes(q)
    );
  }, [stagedReport, previewSearchQuery]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 sm:p-4 backdrop-blur-xs"
      data-testid="rider-database-modal"
    >
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col border-2 border-[#2C3B59] bg-[#0B0E17] text-[#F8FAFC] shadow-[6px_6px_0px_#000]">
        {/* Top Title & Division Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#2C3B59] bg-[#121824] px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="border-2 border-[#FFD700]/60 bg-[#FFD700]/15 px-2 py-1 font-pixel text-[11px] text-[#FFD700]">
              🗄️ DB
            </span>
            <div>
              <h2 className="font-pixel text-xs sm:text-sm tracking-wide text-[#F8FAFC]">
                RIDER DATABASE &amp; PHENOTYPE STUDIO
              </h2>
              <p className="text-[11px] text-[#94A3B8]">
                Import/Export Tour CSVs, verify custom rosters, customize new team kit colors &amp; inspect phenotype rules
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Division Toggle */}
            <div className="inline-flex border-2 border-[#2C3B59] bg-[#0B0E17] p-0.5">
              <button
                type="button"
                data-testid="rider-db-div-mens"
                onClick={() => handleSwitchDivision("mens")}
                className={`px-2.5 py-1 font-pixel text-[10px] transition-colors cursor-pointer ${
                  activeDivision === "mens"
                    ? "bg-[#00E5FF] text-[#0B0E17] font-bold"
                    : "text-[#94A3B8] hover:text-white"
                }`}
              >
                🚴‍♂️ MEN&apos;S TOUR
              </button>
              <button
                type="button"
                data-testid="rider-db-div-womens"
                onClick={() => handleSwitchDivision("womens")}
                className={`px-2.5 py-1 font-pixel text-[10px] transition-colors cursor-pointer ${
                  activeDivision === "womens"
                    ? "bg-[#FFD700] text-[#0B0E17] font-bold"
                    : "text-[#94A3B8] hover:text-white"
                }`}
              >
                🚴‍♀️ WOMEN&apos;S TOUR
              </button>
            </div>

            {/* Active DB Status Badge */}
            <span
              className={`border px-2 py-1 font-mono text-[10px] font-bold uppercase ${
                isCustomActive
                  ? "border-amber-400/70 bg-amber-500/15 text-amber-300"
                  : "border-emerald-500/50 bg-emerald-500/10 text-emerald-300"
              }`}
            >
              {isCustomActive ? "★ CUSTOM DB ACTIVE" : "✓ OFFICIAL DEFAULT"}
            </span>

            <button
              type="button"
              onClick={onClose}
              data-testid="rider-db-close-btn"
              className="border-2 border-[#2C3B59] bg-[#1E293B] px-2.5 py-1 font-pixel text-[10px] text-[#F8FAFC] hover:border-rose-400 hover:bg-rose-950/50 cursor-pointer"
            >
              ✕ CLOSE
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#2C3B59] bg-[#0F1522] px-4 py-2">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              data-testid="rider-db-tab-csv"
              onClick={() => setActiveTab("csv")}
              className={`border-2 px-3 py-1.5 font-pixel text-[10px] transition-all cursor-pointer ${
                activeTab === "csv"
                  ? "border-[#00E5FF] bg-[#00E5FF]/15 text-[#00E5FF] shadow-[2px_2px_0px_#000]"
                  : "border-[#2C3B59] bg-[#121824] text-[#94A3B8] hover:text-white"
              }`}
            >
              1. CSV IMPORT / EXPORT &amp; VERIFY
            </button>
            <button
              type="button"
              data-testid="rider-db-tab-teams"
              onClick={() => setActiveTab("teams")}
              className={`border-2 px-3 py-1.5 font-pixel text-[10px] transition-all cursor-pointer ${
                activeTab === "teams"
                  ? "border-[#FFD700] bg-[#FFD700]/15 text-[#FFD700] shadow-[2px_2px_0px_#000]"
                  : "border-[#2C3B59] bg-[#121824] text-[#94A3B8] hover:text-white"
              }`}
            >
              2. TEAMS &amp; KIT COLORS ({teamsForTab.length})
              {stagedReport && stagedReport.newTeamsCount > 0 && (
                <span className="ml-1.5 bg-amber-400 px-1 py-0.5 text-[9px] font-bold text-black">
                  +{stagedReport.newTeamsCount} NEW
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="rider-db-tab-guide"
              onClick={() => setActiveTab("guide")}
              className={`border-2 px-3 py-1.5 font-pixel text-[10px] transition-all cursor-pointer ${
                activeTab === "guide"
                  ? "border-emerald-400 bg-emerald-500/15 text-emerald-300 shadow-[2px_2px_0px_#000]"
                  : "border-[#2C3B59] bg-[#121824] text-[#94A3B8] hover:text-white"
              }`}
            >
              3. PHENOTYPE &amp; RATING GUIDE (14 TAGS)
            </button>
          </div>

          <div className="font-mono text-[11px] text-[#94A3B8] tabular-nums">
            {divisionTitle}: <strong className="text-white">{activeRosterStats.riderCount}</strong> Riders ·{" "}
            <strong className="text-white">{activeRosterStats.teamCount}</strong> Teams (
            <strong className="text-emerald-400">{activeRosterStats.fullTeamsCount}</strong> with 5+ Squad)
          </div>
        </div>

        {/* Status Toast Banner */}
        {statusToast && (
          <div
            className={`flex items-center justify-between border-b-2 px-4 py-2 text-xs font-mono ${
              statusToast.type === "error"
                ? "border-rose-500/60 bg-rose-950/60 text-rose-200"
                : statusToast.type === "success"
                ? "border-emerald-500/60 bg-emerald-950/60 text-emerald-200"
                : "border-cyan-500/60 bg-cyan-950/50 text-cyan-200"
            }`}
          >
            <span>{statusToast.text}</span>
            <button
              type="button"
              onClick={() => setStatusToast(null)}
              className="ml-3 text-[11px] underline opacity-80 hover:opacity-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Hidden CSV File Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          onChange={handleFileChange}
          className="hidden"
          data-testid="rider-db-file-input"
        />

        {/* Scrollable Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* TAB 1: CSV IMPORT / EXPORT & VERIFY */}
          {activeTab === "csv" && (
            <>
              {/* Active Division Summary & Primary Actions */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 border-2 border-[#2C3B59] bg-[#121824] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-pixel text-[11px] text-[#00E5FF]">
                        ACTIVE {divisionTitle} ROSTER
                      </div>
                      <p className="text-xs text-[#94A3B8]">
                        Export the current database to edit in Excel / Google Sheets, or upload a modified `.csv` to verify and replace the active division roster.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono tabular-nums">
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">TOTAL RIDERS</div>
                      <div className="text-base font-bold text-white">
                        {activeRosterStats.riderCount}
                      </div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">TOTAL TEAMS</div>
                      <div className="text-base font-bold text-white">
                        {activeRosterStats.teamCount}
                      </div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">5+ SQUAD TEAMS</div>
                      <div className="text-base font-bold text-emerald-400">
                        {activeRosterStats.fullTeamsCount}
                      </div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">AVG / PEAK ★</div>
                      <div className="text-base font-bold text-[#FFD700]">
                        {activeRosterStats.avgRating} / {activeRosterStats.maxRating}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="rider-db-export-csv-btn"
                      onClick={handleExportActiveCsv}
                      className="border-2 border-[#00E5FF] bg-[#00E5FF]/15 px-3.5 py-2 font-pixel text-[10px] text-[#00E5FF] shadow-[2px_2px_0px_#000] hover:bg-[#00E5FF]/25 cursor-pointer"
                    >
                      ↓ EXPORT ACTIVE .CSV
                    </button>

                    <button
                      type="button"
                      data-testid="rider-db-upload-csv-btn"
                      onClick={() => fileInputRef.current?.click()}
                      className="border-2 border-[#FFD700] bg-[#FFD700]/20 px-3.5 py-2 font-pixel text-[10px] text-[#FFD700] shadow-[2px_2px_0px_#000] hover:bg-[#FFD700]/30 cursor-pointer"
                    >
                      ↑ UPLOAD .CSV TO VERIFY
                    </button>

                    {isCustomActive && (
                      <button
                        type="button"
                        data-testid="rider-db-reset-default-btn"
                        onClick={handleResetToDefault}
                        className="border-2 border-rose-400/70 bg-rose-950/40 px-3 py-2 font-pixel text-[10px] text-rose-300 hover:bg-rose-900/50 cursor-pointer"
                      >
                        ↺ RESET TO OFFICIAL DEFAULT
                      </button>
                    )}
                  </div>
                </div>

                {/* Quick Phenotype & CSV Rules Callout Card */}
                <div className="lg:col-span-5 border-2 border-[#2C3B59] bg-[#121824] p-4 flex flex-col justify-between space-y-2.5">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-pixel text-[10px] text-[#FFD700]">
                        📋 IMPORTANT CSV &amp; PHENOTYPE NOTES
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveTab("guide")}
                        className="text-[11px] font-mono text-[#00E5FF] underline hover:text-white cursor-pointer"
                      >
                        Open Full Guide →
                      </button>
                    </div>
                    <ul className="text-[11px] text-[#CBD5E1] space-y-1 leading-relaxed">
                      <li>
                        • <strong className="text-white">Required Columns:</strong>{" "}
                        <code className="text-[#00E5FF]">name, team, phenotype, critical_power, weight_kg</code>{" "}
                        (plus optional <code className="text-[#94A3B8]">id, nationality, dob, age</code>).
                      </li>
                      <li>
                        • <strong className="text-white">Valid Phenotypes (stackable with &ldquo;/&rdquo;):</strong>{" "}
                        <span className="text-emerald-300">
                          GC, Climber, Puncheur, Sprinter, Rouleur, Time Trialist, Classics, Breakaway, Lead-out, Track, MTB, Cross, Gravel, Domestique
                        </span>.
                      </li>
                      <li>
                        • <strong className="text-white">Diminishing Multi-Tag Weights:</strong>{" "}
                        Tag order matters! 1st tag = <strong>100%</strong>, 2nd = <strong>75%</strong>, 3rd = <strong>50%</strong>, 4th = <strong>25%</strong>.
                      </li>
                      <li>
                        • <strong className="text-white">New Teams &amp; Squad Size:</strong>{" "}
                        Add <code className="text-[#FFD700]">team_jersey_hex, team_accent_hex, team_helmet_hex</code> or customize new teams in Tab 2. Teams need <strong>5+ riders</strong> for Team/Stage Race squad selection.
                      </li>
                    </ul>
                  </div>

                  <div className="flex items-center justify-between border-t border-[#2C3B59] pt-2">
                    <span className="text-[10px] font-mono text-[#94A3B8]">
                       Ratings &amp; W&prime; auto-calculate from CP, Weight &amp; Phenotype
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTab("teams")}
                      className="text-[11px] font-mono text-[#FFD700] underline hover:text-white cursor-pointer"
                    >
                      Edit Team Colors →
                    </button>
                  </div>
                </div>
              </div>

              {/* Staged CSV Verification Report */}
              {stagedReport && (
                <div
                  className="border-2 border-[#00E5FF] bg-[#121824] p-4 space-y-4 shadow-[4px_4px_0px_#000]"
                  data-testid="rider-db-verification-report"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2C3B59] pb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`border px-2 py-0.5 font-pixel text-[10px] ${
                            !stagedReport.isValid
                              ? "border-rose-400 bg-rose-950/70 text-rose-300"
                              : stagedReport.warnings.length > 0
                              ? "border-amber-400 bg-amber-950/70 text-amber-300"
                              : "border-emerald-400 bg-emerald-950/70 text-emerald-300"
                          }`}
                        >
                          {!stagedReport.isValid
                            ? "❌ VALIDATION ERRORS"
                            : stagedReport.warnings.length > 0
                            ? "⚠️ VERIFIED WITH WARNINGS"
                            : "✅ VERIFIED CLEAN"}
                        </span>
                        <h3 className="font-pixel text-xs text-white">
                          DATABASE VERIFICATION REPORT: {stagedFilename || "Uploaded CSV"}
                        </h3>
                      </div>
                      <p className="mt-1 text-xs text-[#94A3B8]">
                        Target Division: <strong className="text-white">{divisionTitle}</strong> · Review parsed riders, new team colors, and any warnings below before replacing the roster.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {stagedReport.newTeamsCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setTeamFilterMode("new");
                            setActiveTab("teams");
                          }}
                          className="border-2 border-[#FFD700] bg-[#FFD700]/15 px-3 py-1.5 font-pixel text-[10px] text-[#FFD700] hover:bg-[#FFD700]/25 cursor-pointer"
                        >
                          🎨 CUSTOMIZE {stagedReport.newTeamsCount} NEW TEAM{stagedReport.newTeamsCount === 1 ? "" : "S"}
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid="rider-db-apply-btn"
                        disabled={!stagedReport.isValid}
                        onClick={handleApplyStagedDatabase}
                        className={`border-2 px-4 py-1.5 font-pixel text-[10px] shadow-[2px_2px_0px_#000] ${
                          stagedReport.isValid
                            ? "border-emerald-400 bg-emerald-500 text-black font-bold hover:bg-emerald-400 cursor-pointer"
                            : "border-slate-700 bg-slate-800 text-slate-500 cursor-not-allowed"
                        }`}
                      >
                        ✓ APPLY DATABASE TO {divisionTitle}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setStagedReport(null);
                          setStagedFilename("");
                        }}
                        className="border border-[#2C3B59] bg-[#0B0E17] px-2.5 py-1.5 font-mono text-xs text-[#94A3B8] hover:text-white cursor-pointer"
                      >
                        Discard
                      </button>
                    </div>
                  </div>

                  {/* Verification Metrics Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 font-mono tabular-nums">
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">PARSED RIDERS</div>
                      <div className="text-sm font-bold text-white">{stagedReport.riders.length}</div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">TOTAL TEAMS</div>
                      <div className="text-sm font-bold text-white">{stagedReport.teams.length}</div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">NEW TEAMS</div>
                      <div className="text-sm font-bold text-[#FFD700]">{stagedReport.newTeamsCount}</div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">5+ SQUAD TEAMS</div>
                      <div className="text-sm font-bold text-emerald-400">{stagedReport.fullTeamsCount}</div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">&lt;5 RIDER TEAMS</div>
                      <div className="text-sm font-bold text-amber-300">{stagedReport.smallTeamsCount}</div>
                    </div>
                    <div className="border border-[#2C3B59] bg-[#0B0E17] p-2">
                      <div className="text-[10px] text-[#94A3B8]">AVG / PEAK ★</div>
                      <div className="text-sm font-bold text-[#00E5FF]">
                        {stagedReport.avgRating} / {stagedReport.maxRating}
                      </div>
                    </div>
                  </div>

                  {/* Blocking Errors Box */}
                  {stagedReport.errors.length > 0 && (
                    <div className="border-2 border-rose-500/70 bg-rose-950/40 p-3 space-y-1.5">
                      <div className="font-pixel text-[10px] text-rose-300">
                        ❌ BLOCKING ERRORS ({stagedReport.errors.length}) — MUST FIX IN CSV
                      </div>
                      <ul className="max-h-36 overflow-y-auto space-y-1 font-mono text-xs text-rose-200">
                        {stagedReport.errors.map((err, idx) => (
                          <li key={idx}>• {err}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Warnings Box */}
                  {stagedReport.warnings.length > 0 && (
                    <div className="border-2 border-amber-500/60 bg-amber-950/30 p-3 space-y-1.5">
                      <div className="font-pixel text-[10px] text-amber-300">
                        ⚠️ VERIFICATION WARNINGS ({stagedReport.warnings.length}) — NON-BLOCKING
                      </div>
                      <ul className="max-h-36 overflow-y-auto space-y-1 font-mono text-xs text-amber-200/90">
                        {stagedReport.warnings.map((warn, idx) => (
                          <li key={idx}>• {warn}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Parsed Riders Preview Table */}
                  {stagedReport.riders.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-pixel text-[10px] text-[#94A3B8]">
                          PARSED RIDER PREVIEW ({filteredStagedRiders.length} OF {stagedReport.riders.length})
                        </div>
                        <input
                          type="text"
                          value={previewSearchQuery}
                          onChange={(e) => setPreviewSearchQuery(e.target.value)}
                          placeholder="Filter preview by rider, team, or phenotype..."
                          className="w-64 border border-[#2C3B59] bg-[#0B0E17] px-2.5 py-1 font-mono text-xs text-white placeholder-[#64748B]"
                        />
                      </div>

                      <div className="max-h-64 overflow-y-auto border border-[#2C3B59] bg-[#0B0E17]">
                        <table className="w-full text-left font-mono text-xs tabular-nums">
                          <thead className="sticky top-0 bg-[#161F30] text-[10px] text-[#94A3B8] uppercase">
                            <tr>
                              <th className="px-2.5 py-1.5">Kit</th>
                              <th className="px-2.5 py-1.5">Rider</th>
                              <th className="px-2.5 py-1.5">Team</th>
                              <th className="px-2.5 py-1.5">Nat</th>
                              <th className="px-2.5 py-1.5">Phenotype</th>
                              <th className="px-2.5 py-1.5 text-right">CP (W)</th>
                              <th className="px-2.5 py-1.5 text-right">Kg</th>
                              <th className="px-2.5 py-1.5 text-right">5m W</th>
                              <th className="px-2.5 py-1.5 text-right">Sprint W</th>
                              <th className="px-2.5 py-1.5 text-right">★ Rating</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1E293B]">
                            {filteredStagedRiders.slice(0, 100).map((rider) => {
                              const palette =
                                stagedReport.customPalettes[rider.team] ||
                                getTeamPalette(rider.team, activeDivision);
                              const ratingInfo = calculateRiderRating(rider);
                              const sprintW = calculateSprintPower(
                                rider.criticalPower,
                                rider.phenotype
                              );
                              const isNewTeam = stagedReport.teams.find(
                                (t) => t.teamName === rider.team
                              )?.isNewTeam;

                              return (
                                <tr key={rider.id} className="hover:bg-[#161F30]/60">
                                  <td className="px-2.5 py-1.5">
                                    <span className="inline-flex items-center border border-white/20">
                                      <span
                                        className="h-3.5 w-2.5"
                                        style={{ backgroundColor: palette.jersey }}
                                        title={`Jersey: ${palette.jersey}`}
                                      />
                                      <span
                                        className="h-3.5 w-1.5"
                                        style={{ backgroundColor: palette.accent }}
                                        title={`Accent: ${palette.accent}`}
                                      />
                                      <span
                                        className="h-3.5 w-1.5"
                                        style={{ backgroundColor: palette.helmet }}
                                        title={`Helmet: ${palette.helmet}`}
                                      />
                                    </span>
                                  </td>
                                  <td className="px-2.5 py-1.5 font-bold text-white">
                                    {rider.name}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-[#CBD5E1]">
                                    {rider.team}
                                    {isNewTeam && (
                                      <span className="ml-1.5 bg-amber-400/20 border border-amber-400/50 px-1 py-0.2 text-[9px] text-amber-300">
                                        NEW
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-2.5 py-1.5">
                                    {getCountryFlag(rider.nationality)} {rider.nationality}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-[#00E5FF]">
                                    {rider.phenotype}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right text-white">
                                    {rider.criticalPower}W
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right text-[#94A3B8]">
                                    {rider.weightKg}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right text-[#CBD5E1]">
                                    {ratingInfo.fiveMinutePower.toFixed(0)}W
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right text-emerald-300">
                                    {sprintW}W
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right font-bold text-[#FFD700]">
                                    ★ {ratingInfo.rating.toFixed(1)}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* TAB 2: TEAMS & KIT COLORS */}
          {activeTab === "teams" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-2 border-[#2C3B59] bg-[#121824] p-3.5">
                <div>
                  <div className="font-pixel text-[11px] text-[#FFD700]">
                    🎨 TEAM KIT COLOR EDITOR ({stagedReport ? "STAGED CSV + LIVE" : `ACTIVE ${divisionTitle}`})
                  </div>
                  <p className="text-xs text-[#94A3B8]">
                    Customize Jersey, Accent, and Helmet hex colors for newly added user teams or official WorldTour squads. Changes save immediately and export directly into your CSV.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex border border-[#2C3B59] bg-[#0B0E17] p-0.5 font-mono text-xs">
                    <button
                      type="button"
                      onClick={() => setTeamFilterMode("all")}
                      className={`px-2.5 py-1 cursor-pointer ${
                        teamFilterMode === "all"
                          ? "bg-[#2C3B59] text-white font-bold"
                          : "text-[#94A3B8] hover:text-white"
                      }`}
                    >
                      All Teams ({teamsForTab.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setTeamFilterMode("new")}
                      className={`px-2.5 py-1 cursor-pointer ${
                        teamFilterMode === "new"
                          ? "bg-amber-500/30 text-amber-300 font-bold"
                          : "text-[#94A3B8] hover:text-white"
                      }`}
                    >
                      New / Custom ({teamsForTab.filter((t) => t.isNewTeam).length})
                    </button>
                  </div>

                  <input
                    type="text"
                    value={teamSearchQuery}
                    onChange={(e) => setTeamSearchQuery(e.target.value)}
                    placeholder="Search team name..."
                    className="border border-[#2C3B59] bg-[#0B0E17] px-2.5 py-1 font-mono text-xs text-white placeholder-[#64748B]"
                  />

                  <button
                    type="button"
                    onClick={stagedReport ? handleExportStagedCsv : handleExportActiveCsv}
                    className="border-2 border-[#00E5FF] bg-[#00E5FF]/15 px-3 py-1.5 font-pixel text-[10px] text-[#00E5FF] hover:bg-[#00E5FF]/25 cursor-pointer"
                  >
                    ↓ EXPORT .CSV WITH KIT COLORS
                  </button>
                </div>
              </div>

              {filteredTeamsForTab.length === 0 ? (
                <div className="border-2 border-[#2C3B59] bg-[#121824] p-6 text-center font-mono text-xs text-[#94A3B8]">
                  No teams match the current filter. Switch to &ldquo;All Teams&rdquo; or upload a CSV containing new team names.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {filteredTeamsForTab.map((team) => {
                    const palette = team.palette;
                    return (
                      <div
                        key={team.teamName}
                        className="border-2 border-[#2C3B59] bg-[#121824] p-3 flex flex-col justify-between space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            {/* Pixel Rider Kit Mini Preview */}
                            <div className="flex h-10 w-10 flex-col overflow-hidden border-2 border-white/30 shadow-[2px_2px_0px_#000]">
                              <div
                                className="h-2.5 w-full"
                                style={{ backgroundColor: palette.helmet }}
                                title="Helmet"
                              />
                              <div
                                className="h-5 w-full flex items-center justify-center"
                                style={{ backgroundColor: palette.jersey }}
                                title="Jersey"
                              >
                                <div
                                  className="h-2 w-full"
                                  style={{ backgroundColor: palette.accent }}
                                  title="Accent stripe"
                                />
                              </div>
                              <div className="h-2.5 w-full bg-[#111827]" />
                            </div>
                            <div>
                              <div className="font-bold text-xs text-white leading-tight">
                                {team.teamName}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                                <span
                                  className={`px-1.5 py-0.5 ${
                                    team.riderCount >= 5
                                      ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/40"
                                      : "bg-amber-500/15 text-amber-300 border border-amber-500/40"
                                  }`}
                                >
                                  {team.riderCount} Rider{team.riderCount === 1 ? "" : "s"}{" "}
                                  {team.riderCount >= 5 ? "(5+ Squad)" : "(<5 Solo)"}
                                </span>
                                {team.isNewTeam && (
                                  <span className="border border-amber-400/60 bg-amber-400/20 px-1.5 py-0.5 text-amber-300 font-bold">
                                    CUSTOM
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleRandomizeTeamPalette(team.teamName)}
                            title="Generate another color combination"
                            className="border border-[#2C3B59] bg-[#0B0E17] px-2 py-1 font-mono text-[10px] text-[#94A3B8] hover:text-white cursor-pointer"
                          >
                            🎲 Swatch
                          </button>
                        </div>

                        {/* 3 Color Pickers: Jersey, Accent, Helmet */}
                        <div className="grid grid-cols-3 gap-2 pt-1 font-mono text-[10px]">
                          {(
                            [
                              { key: "jersey", label: "JERSEY" },
                              { key: "accent", label: "ACCENT" },
                              { key: "helmet", label: "HELMET" },
                            ] as const
                          ).map(({ key, label }) => (
                            <label
                              key={key}
                              className="flex flex-col border border-[#2C3B59] bg-[#0B0E17] p-1.5 cursor-pointer"
                            >
                              <span className="text-[9px] text-[#94A3B8]">{label}</span>
                              <div className="mt-1 flex items-center gap-1.5">
                                <input
                                  type="color"
                                  value={palette[key]}
                                  onChange={(e) =>
                                    handleTeamColorChange(team.teamName, key, e.target.value)
                                  }
                                  className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                                />
                                <span className="text-[10px] text-white uppercase">
                                  {palette[key]}
                                </span>
                              </div>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: PHENOTYPE & RATING GUIDE */}
          {activeTab === "guide" && (
            <div className="space-y-4">
              {/* Physiological & Rating Formula Overview */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border-2 border-[#2C3B59] bg-[#121824] p-4 space-y-2">
                  <div className="font-pixel text-[11px] text-[#FFD700]">
                    ★ HOW RIDER RATING IS CALCULATED
                  </div>
                  <p className="text-xs text-[#CBD5E1] leading-relaxed">
                    Every rider&apos;s ★ Rating is computed automatically from their{" "}
                    <strong className="text-white">Critical Power (CP)</strong>,{" "}
                    <strong className="text-white">Weight (kg)</strong>, and{" "}
                    <strong className="text-white">Phenotype bonuses</strong> using the 5-Minute Compound Score formula:
                  </p>
                  <div className="border border-[#2C3B59] bg-[#0B0E17] p-2.5 font-mono text-xs text-[#00E5FF] space-y-1">
                    <div>1. W&prime; (Joules) = 20,000 × (1 + Phenotype W&prime; Bonus)</div>
                    <div>2. 5m Power (W) = CP + (W&prime; / 300)</div>
                    <div>3. Compound Score = (5m Power)² / Weight_kg</div>
                    <div>4. Final ★ Rating = (Compound Score / 45) + Aero Rating Bonus</div>
                  </div>
                </div>

                <div className="border-2 border-[#2C3B59] bg-[#121824] p-4 space-y-2">
                  <div className="font-pixel text-[11px] text-[#00E5FF]">
                    ⚡ MULTI-TAG PHENOTYPE STACKING &amp; CAPS
                  </div>
                  <p className="text-xs text-[#CBD5E1] leading-relaxed">
                    Riders can combine multiple phenotypes separated by <code className="text-white">/</code> (e.g.,{" "}
                    <code className="text-emerald-300">GC/Climber</code>,{" "}
                    <code className="text-emerald-300">Sprinter/Lead-out</code>,{" "}
                    <code className="text-emerald-300">Classics/Puncheur/Time Trialist</code>).
                  </p>
                  <div className="border border-[#2C3B59] bg-[#0B0E17] p-2.5 font-mono text-xs text-[#CBD5E1] space-y-1">
                    <div>
                      • <strong className="text-[#FFD700]">Diminishing Returns by Tag Order:</strong>
                    </div>
                    <div className="pl-3 text-emerald-300">
                      1st Tag = 100% · 2nd Tag = 75% · 3rd Tag = 50% · 4th+ Tag = 25%
                    </div>
                    <div>
                      • <strong className="text-white">Base Sprint Power:</strong> 2.0× CP (caps at{" "}
                      <strong className="text-[#00E5FF]">4.0× CP</strong> with +100% Sprint Bonus)
                    </div>
                    <div>
                      • <strong className="text-white">Aero Drag Reduction:</strong> Caps at{" "}
                      <strong className="text-[#00E5FF]">-3.0% CdA</strong> (+7.5 max ★ Rating bonus)
                    </div>
                  </div>
                </div>
              </div>

              {/* 14 Phenotypes Table */}
              <div className="border-2 border-[#2C3B59] bg-[#121824] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-pixel text-[11px] text-emerald-300">
                    📖 OFFICIAL 14 PHENOTYPE TAGS &amp; PHYSIOLOGICAL BONUSES (AT 100% PRIMARY WEIGHT)
                  </div>
                  <span className="font-mono text-[11px] text-[#94A3B8]">
                    Case-insensitive in CSV (e.g. &ldquo;Time Trialist&rdquo; or &ldquo;GC/Puncheur&rdquo;)
                  </span>
                </div>

                <div className="overflow-x-auto border border-[#2C3B59] bg-[#0B0E17]">
                  <table className="w-full text-left font-mono text-xs tabular-nums">
                    <thead className="bg-[#161F30] text-[10px] text-[#94A3B8] uppercase">
                      <tr>
                        <th className="px-3 py-2">Phenotype Tag</th>
                        <th className="px-3 py-2 text-right">W&prime; Tank Bonus</th>
                        <th className="px-3 py-2 text-right">Sprint Bonus</th>
                        <th className="px-3 py-2 text-right">1st-Tag Sprint</th>
                        <th className="px-3 py-2 text-right">Glycogen Tank</th>
                        <th className="px-3 py-2 text-right">Aero CdA</th>
                        <th className="px-3 py-2 text-right">★ Rating Bonus</th>
                        <th className="px-3 py-2">AI Tactical Tendency &amp; Specialty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E293B]">
                      {PHENOTYPE_GUIDE_ENTRIES.map((entry) => (
                        <tr key={entry.key} className="hover:bg-[#161F30]/60">
                          <td className="px-3 py-2 font-bold text-[#00E5FF]">
                            {entry.label}
                          </td>
                          <td
                            className={`px-3 py-2 text-right ${
                              entry.wPrimeBonusPct > 0
                                ? "text-emerald-300"
                                : entry.wPrimeBonusPct < 0
                                ? "text-rose-300"
                                : "text-[#64748B]"
                            }`}
                          >
                            {entry.wPrimeBonusPct > 0
                              ? `+${entry.wPrimeBonusPct}%`
                              : entry.wPrimeBonusPct < 0
                              ? `${entry.wPrimeBonusPct}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2 text-right text-amber-300">
                            {entry.sprintBonusPct > 0 ? `+${entry.sprintBonusPct}%` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right text-white">
                            {entry.maxSprintMultiplier.toFixed(1)}× CP
                          </td>
                          <td
                            className={`px-3 py-2 text-right ${
                              entry.glycogenBonusPct > 0
                                ? "text-cyan-300"
                                : entry.glycogenBonusPct < 0
                                ? "text-rose-300"
                                : "text-[#64748B]"
                            }`}
                          >
                            {entry.glycogenBonusPct > 0
                              ? `+${entry.glycogenBonusPct}%`
                              : entry.glycogenBonusPct < 0
                              ? `${entry.glycogenBonusPct}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2 text-right text-purple-300">
                            {entry.cdaReductionPct > 0 ? `-${entry.cdaReductionPct.toFixed(2)}%` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-bold text-[#FFD700]">
                            {entry.ratingBonus > 0 ? `+${entry.ratingBonus.toFixed(1)}` : "—"}
                          </td>
                          <td className="px-3 py-2 text-[#CBD5E1]">{entry.tendency}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

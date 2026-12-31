/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { FpsCounter } from './components/FpsCounter.tsx';
import { PerfProfiler3DOverlay } from './components/PerfProfiler3DOverlay.tsx';
import { RacingLineDebugOverlay } from './components/RacingLineDebugOverlay.tsx';
import type { RacingLineDebugMode } from './game/render3d/racingLineDebugOverlay3d.ts';
import type { PackSolverVersion } from './game/render3d/packPositioningTypes.ts';
import {
  BannerCrossingRecord,
  BluetoothTelemetryState,
  BreakawayCoopChoice,
  CourseRoute,
  DifficultyLevel,
  GroupRideSelection,
  IntervalsCurveWindow,
  NeutralPaceCarState,
  PelotonGroup,
  PlayerLaneSide,
  RaceCommentary,
  RaceFinisher,
  RiderArchetype,
  RiderState,
  SeasonEventResultLog,
  SeasonSaveData,
  SeasonSaveSlots,
  SeasonSlotIndex,
  SprintTrainCoordinatorState,
  StageJob,
  StageRaceDefinition,
  StageRaceSaveData,
  StageRaceSaveSlots,
  StageRaceSlotIndex,
  StageRaceTeamSelection,
  TeamOrder,
  TourDivision,
  TourStageResult,
  TrainerHistoryReceipt,
  TrainerRaceMakeup,
  TrainingStyle,
  ChaingangIntensity,
  GroupChaingangState,
  TrainerRaceRecord,
  UserPowerProfile,
} from './game/types.ts';
import type { RaceFormationHudSummary } from './game/pacelineCoordinator.ts';
import {
  CHAINGANG_DEFAULT_INTENSITY,
  CHAINGANG_MIN_RIDERS,
  enterChaingangRegroup,
  getChaingangIntensityForShortcut,
  getChaingangIntensityMeta,
  initChaingangState,
  initTrainingPacelineState,
  isChaingangField,
  isChaingangRegroupMode,
  isTrainingPacelineState,
  launchChaingangRoll,
  stepChaingangGroup,
  switchConveyorToPaceline,
  triggerConveyorRotateOff,
} from './game/chaingang.ts';
import { ChaingangHudBanner } from './components/ChaingangHudBanner.tsx';
import {
  applyPreRaceSprintTrainSelectionToSquad,
  commandPlayerDisbandSprintTrain,
  commandPlayerFormSprintTrain,
  commandPlayerFullGasSprintTrain,
  createSprintTrainCoordinatorState,
  getPlayerSprintTrainHudStatus,
  isSoloRaceMode,
  updateSprintTrains,
} from './game/sprintTrain.ts';
import { alignRouteElevationWithDem } from './game/routeDemElevation.ts';
import {
  ThreeSceneRenderer,
  type CameraMode3D,
  type GraphicsPresetTier,
  type WeatherMode3D,
} from './game/render3d/sceneManager.ts';
import {
  GRAPHICS_PRESETS,
  loadEnhancedSceneryV1Preference,
  loadEnhancedSceneryV2Preference,
  loadGraphicsPresetPreference,
  saveEnhancedSceneryV1Preference,
  saveEnhancedSceneryV2Preference,
  saveGraphicsPresetPreference,
} from './game/render3d/graphicsPresets.ts';
import {
  type FitBackupRideMode,
  type FitBackupSummaryRecord,
  buildIntervalsActivityMetadata,
  deleteFitBackup,
  getFitBackupById,
  listFitBackups,
  saveFitBackupToVault,
  subscribeFitBackups,
  updateFitBackupStravaUploadState,
  updateFitBackupUploadState,
} from './game/fitBackupVault.ts';
import {
  type IntervalsStatus,
  connectIntervalsOAuth,
  disconnectIntervals,
  fetchIntervalsEstimates,
  fetchIntervalsStatus,
  uploadFitToIntervals,
} from './game/intervalsClient.ts';
import {
  type StravaStatus,
  type StravaUploadStage,
  connectStravaOAuth,
  consumeStravaRedirectStatus,
  disconnectStrava,
  fetchStravaStatus,
  uploadFitToStrava,
} from './game/stravaService.ts';
import {
  createInactiveNeutralPaceCar,
  createNeutralPaceCar,
  enforceNeutralPaceCarCeiling,
  stepNeutralPaceCar,
} from './game/paceCar.ts';
import {
  createManualBrakeState,
  mergeManualAndCornerBrake,
  resetManualBrakeState,
  stepManualFeatheredBrake,
  type ManualBrakeState,
} from './game/manualBraking.ts';
import {
  beginStartCountdownFromReady,
  createIdleStartCountdownState,
  createReadyStartCountdownState,
  isStartCountdownBlocking,
  stageRidersForStandingStart,
  stepStartCountdown,
  type StartCountdownMode,
  type StartCountdownState,
} from './game/startCountdown.ts';
import {
  GROUP_RIDE_DEFAULT_ORDER,
  GROUP_RIDE_PULL_DURATION_SEC,
  clampGroupRidePullDuration,
  formatGroupRidePullDuration,
  getGroupRideOrderForShortcut,
  getGroupRideOrderMeta,
  isGroupRideField,
  isGroupRideRider,
} from './game/groupRide.ts';
import {
  applyAiDecisionEmoji,
  createInitialRiders,
  updateAiRiderDecisions,
  evaluateGroupAttackPasses,
  isMarkedRivalForJob,
  isTopTenRatedInField,
  stepAiPowerRamp,
  tickRiderEmojiCooldowns,
  tryApplyDirectStatusEmoji,
  tryConsumeAiGel,
  updateGroup1LeaderTracking,
} from './game/ai.ts';
import {
  stepPhysics,
  mpsToKph,
  getCrrForRoadType,
  getRoadSurfaceLabel,
  calculateRequiredPowerForSpeed,
  computePackAirBrakeModulation,
  computeLaneArcScale,
} from './game/physics.ts';
import { CorneringPhysicsSolver } from './game/corneringPhysics.ts';
import {
  updateWPrimeBalance,
  updateMetabolism,
  estimateHeartRate,
  getDifficultyAiDrainMultiplier,
  isBotErgAiPacer,
  resolveBotErgAiPacerWPrime,
} from './game/physiology.ts';
import {
  updateAllRidersDraft,
  getPelotonGroupLookup,
  updatePelotonGroupChaseStates,
  updateGroupPacelines,
  updateTacticalLanes,
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
  updatePelotonAccordionTax,
  clearRotateOffState,
  computeRotateOffSpeedPlan,
  findRotateOffSlotTargetRider,
  triggerYellToPull,
  YELL_TO_PULL_COOLDOWN_SECONDS,
} from './game/drafting.ts';
import {
  computeRacePhaseTension,
  findDistanceToNextChokeM,
} from './game/pelotonPositioningConfig.ts';
import {
  applyPlayerLaneSideDirectionStep,
  setPlayerLaneSideExplicit,
  stepPlayerLaneSideTimer,
} from './game/playerLaneSide.ts';
import { resetRaceCommentCooldowns, setRaceCommentTime } from './game/commentCooldown.ts';
import {
  ActiveRadioAnnouncement,
  PlayerAttackAnnounceTracker,
  createPlayerAttackAnnounceTracker,
  enqueueRadioAnnouncement,
  stepPlayerAttackAnnounceGate,
  tickRadioAnnouncements,
} from './game/radioAnnouncements.ts';
import {
  PelotonChaseRadioState,
  createPelotonChaseRadioState,
  evaluatePelotonChaseRadioUpdate,
} from './game/chaseRadio.ts';
import {
  RaceTimingState,
  createRaceTimingState,
  seedRaceTimingFromRiders,
  recordLeaderTimingMats,
  updateRidersLiveTimeGaps,
  clusterGroupsWithHysteresis,
  interpolateFinishTime,
  isDesignatedFlatSprintStage,
  computeOfficialUciGCTimes,
} from './game/raceTiming.ts';
import {
  getElevationAtDistance,
  getGradientAtDistance,
  getSectorAtDistance,
  TRACK_TOTAL_DISTANCE_METERS,
  getActiveRoute,
  setActiveRoute,
  isValidCourseRoute,
  CLASSIC_ROUTE,
  computeRaceCameraDistance,
} from './game/track.ts';
import { DEFAULT_GPX_ROUTES } from './game/defaultGpxRoutes.ts';
import { getRiderLastName } from './game/riderNames.ts';
import {
  computeSimulationStepPlan,
  createInitialPostFinishAutoSpeedState,
  markPostFinishAutoSpeedOverridden,
  MAX_SIM_WALL_BUDGET_MS,
  POST_FINISH_AUTO_FAST_FORWARD_SPEED,
  PostFinishAutoSpeedState,
  SIM_SPEED_OPTIONS,
  SimSpeedMultiplier,
  stepPostFinishAutoSpeed,
} from './game/simulationMode.ts';
import { soundManager } from './game/audio.ts';
import {
  TeamTacticsContextState,
  createTeamTacticsContextState,
  extractTeamTacticsHudSnapshot,
  migrateSnapshotTeamOrder,
  resetTeamTacticsContextState,
  stepTeamTacticsContext,
  syncTeamTacticsClimbContextImmediate,
} from './game/teamTactics.ts';
import { InteractiveElevationMap } from './components/InteractiveElevationMap.tsx';
import { SatelliteMiniMap } from './components/SatelliteMiniMap.tsx';
import { TrainingSetupModal } from './components/TrainingSetupModal.tsx';
import { HudGroupGapsPanel, RaceHudOverlays } from './components/RaceHudOverlays.tsx';
import { TargetWattageMeterHud } from './components/TargetWattageMeterHud.tsx';
import { ChassePatateMeterHud } from './components/ChassePatateMeterHud.tsx';
import {
  ChassePatateSessionState,
  createInitialChassePatateSession,
  stepChassePatateSession,
} from './game/chassePatate.ts';
import { BaroudeurMeterHud } from './components/BaroudeurMeterHud.tsx';
import {
  BaroudeurSessionState,
  createInitialBaroudeurSession,
  stepBaroudeurSession,
} from './game/baroudeur.ts';
import { BreakawayCoopBanner } from './components/BreakawayCoopBanner.tsx';
import {
  BreakawayCoopSessionState,
  applyPlayerBreakawayCoopChoice,
  createInitialBreakawayCoopSession,
  dismissBreakawayCoopBanner,
  stepBreakawayCoopSession,
} from './game/breakawayCoop.ts';
import {
  TargetMeterSmootherState,
  createTargetMeterSmootherState,
  evaluatePlayerPullAndMeterState,
  evaluateSmoothedPlayerPullAndMeterState,
  resetTargetMeterSmootherState,
  stepPlayerPullInZoneStats,
  triggerPlayerRotateOff,
} from './game/playerPullRotation.ts';
import { RiderDrawer } from './components/RiderDrawer.tsx';
import { PauseModal, VictoryModal } from './components/Modals.tsx';
import {
  CooldownBottomDock,
  CooldownTopEndRideBar,
  PostFinishCooldownModal,
} from './components/CooldownOverlays.tsx';
import {
  buildReversedCourseRoute,
  clampCooldownErgWatts,
  createIdleCooldownState,
  cycleTeamBusCameraPreset,
  estimateStationaryRollerSpeedMps,
  repositionRidersForWorkoutTurnaround,
  resolveDefaultTeamBusErgWatts,
  shouldAutoReverseUnfinishedWorkout,
  type CooldownFinishSummary,
  type CooldownOrigin,
  type CooldownSessionState,
} from './game/cooldownMode.ts';
import { RouteEditorModal } from './components/RouteEditorModal.tsx';
import { RiderSelectModal } from './components/RiderSelectModal.tsx';
import { TitleHomeScreen } from './components/TitleHomeScreen.tsx';
import { PlayerGuideModal } from './components/PlayerGuideModal.tsx';
import { PrivacyPolicyModal } from './components/PrivacyPolicyModal.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import {
  SMALL_SCREEN_PROFILE_HEIGHT_PX,
  computePlayerHudPowerMetrics,
  formatHumanTrainerSessionStats,
  isPlayerActivelyBraking,
  loadAutoBrakeFeatheringPref,
  loadMiniMapOrientationPref,
  loadMiniMapVisiblePref,
  loadMiniMapZoomPref,
  loadShowFpsPref,
  loadSmallScreenHudPref,
  loadSoundMutedPref,
  saveAutoBrakeFeatheringPref,
  saveMiniMapOrientationPref,
  saveMiniMapVisiblePref,
  saveMiniMapZoomPref,
  saveShowFpsPref,
  saveSmallScreenHudPref,
  saveSoundMutedPref,
  type MiniMapOrientationMode,
  type MiniMapZoomMode,
} from './game/hudDisplayPrefs.ts';
import {
  CloudSyncModal,
  CloudSyncStatusState,
  GoogleAccountProfile,
} from './components/CloudSyncModal.tsx';
import {
  applyCloudSaveBundleToLocalStorage,
  CloudSaveBundle,
  collectLocalCloudSaveBundle,
  deleteCloudSaveFromDrive,
  fetchCloudSaveFromDrive,
  getAccessToken,
  googleSignIn,
  initAuth,
  isOfflineFileProtocol,
  loadCloudSyncLocalMeta,
  logout as googleSignOut,
  mergeCloudSaveBundles,
  preloadGoogleIdentityServices,
  reconnectDriveWithGis,
  saveCloudSyncLocalMeta,
  summarizeCloudSaveBundle,
  uploadCloudSaveToDrive,
} from './game/cloudSync.ts';
import {
  computeThreeWayCloudReconciliationPlan,
  createSingleFlightAsyncRunner,
  loadAutoBackupEnabled,
  saveAutoBackupEnabled,
  type SingleFlightAsyncRunner,
} from './game/cloudAutoBackup.ts';
import { RouteSelectStepModal } from './components/RouteSelectStepModal.tsx';
import { RaceConditionsModal } from './components/RaceConditionsModal.tsx';
import { StageRaceEditorModal } from './components/StageRaceEditorModal.tsx';
import { getTourBadgeEmoji } from './game/tourBadges.ts';
import {
  deleteSavedStageRace,
  isOfficialStageRacePresetId,
  loadSavedStageRaces,
  upsertSavedStageRace,
} from './game/savedStageRaces.ts';
import { StageRaceTeamSelectModal } from './components/StageRaceTeamSelectModal.tsx';
import { TourResultsModal } from './components/TourResultsModal.tsx';
import { TeamControlSidebar } from './components/TeamControlSidebar.tsx';
import { TeamBriefingModal } from './components/TeamBriefingModal.tsx';
import { TrainerSetupModal } from './components/TrainerSetupModal.tsx';
import { StartLinePairingModal } from './components/StartLinePairingModal.tsx';
import { SavedRidesModal } from './components/SavedRidesModal.tsx';
import { StageRaceSlotPickerModal } from './components/StageRaceSlotPickerModal.tsx';
import { RiderDatabaseModal } from './components/RiderDatabaseModal.tsx';
import { TrainerRaceHistoryModal } from './components/TrainerRaceHistoryModal.tsx';
import { SeasonSetupModal } from './components/SeasonSetupModal.tsx';
import { SeasonHubModal } from './components/SeasonHubModal.tsx';
import { CareerSetupModal } from './components/CareerSetupModal.tsx';
import {
  CareerHubModal,
  type CareerTrainingLaunchRequest,
} from './components/CareerHubModal.tsx';
import { CustomRiderVaultModal } from './components/CustomRiderVaultModal.tsx';
import {
  backfillCustomRiderVaultFromCareerSlots,
  deleteCustomRiderProfile,
  importCustomRiderProfiles,
  loadCustomRiderProfiles,
  renameCustomRiderProfile,
  type CustomRiderProfile,
} from './career/customRiderVault.ts';
import { CareerTrainingHud } from './components/CareerTrainingHud.tsx';
import { CareerDsHud, type CareerDsHudSnapshot } from './components/CareerDsHud.tsx';
import {
  TeamShootoutHud,
  type TeamShootoutHudSnapshot,
} from './components/TeamShootoutHud.tsx';
import {
  buildShootoutDebriefRows,
  buildShootoutRiderStates,
  calculateShootoutReward,
  evaluateShootoutPredictions,
  type ActiveTeamShootoutSession,
} from './career/teamShootout.ts';
import type {
  CareerRaceDebriefData,
  CareerTrainingDebriefData,
} from './components/CareerDebriefCard.tsx';
import {
  applyCareerXpPayout,
  getTrainingTargetStat,
  toTourDivision,
  type TrainingSessionType,
} from './career/careerProgression.ts';
import {
  materializeWorldRoster,
  type CareerActiveMidRaceState,
  type CareerSaveState,
  type CareerScheduleItem,
  type CareerSeasonSummary,
} from './career/careerState.ts';
import {
  deleteCareerSlot,
  getCareerSlotSummary,
  loadCareerSlots,
  saveCareerSlot,
  type CareerSaveSlots,
  type CareerSlotIndex,
} from './career/careerStorage.ts';
import {
  buildCareerSeasonSchedule,
  refreshWorldsEligibility,
  settleCareerBlockSiblings,
} from './career/careerCalendarAndFastSim.ts';
import {
  resolveDomestiqueReleasePoint,
  resolveRealisticLeaderGoal,
  type ObjectiveRiderInput,
} from './career/careerDsObjectives.ts';
import {
  SHIPPED_COURSE_ROUTES,
  SHIPPED_STAGE_RACE_PRESETS,
} from './game/shippedCourses.ts';
import {
  createTrainingTrackerState,
  finalizeTrainingSession,
  getTrainingHudSnapshot,
  getTrainingZoneBand,
  resolveDynamicTrainingTarget,
  resolveReferenceCpWatts,
  resolveTrainingSampleWatts,
  stepTrainingTracker,
  TRAINING_WARMUP_SECONDS,
  type TrainingHudSnapshot,
  type TrainingTrackerState,
} from './career/trainingDisciplineTracker.ts';
import {
  DEFAULT_STANDALONE_TRAINING_CONFIG,
  formatStandaloneTrainingSummary,
  getDefaultTrainingStyleForType,
  type StandaloneTrainingConfig,
} from './career/trainingOptions.ts';
import {
  createWorkoutEscortState,
  stepWorkoutEscort,
  type EscortFormationMode,
  type WorkoutEscortState,
  type WorkoutEscortTeammateTarget,
} from './career/workoutEscortController.ts';
import {
  MANUAL_ERG_DEFAULT_WATTS,
  adjustBotErgTargetWatts,
  clampBotErgTargetWatts,
  clampManualErgWatts,
  createBotErgState,
  cycleTrainingControlMode,
  BOT_ERG_TARGET_STEP_WATTS,
  getAllowedTrainingControlModes,
  getBotErgHudSnapshot,
  getDefaultBotErgTargetWatts,
  MANUAL_ERG_STEP_WATTS,
  setBotErgEnabled,
  setBotErgTargetWatts,
  stepBotErgController,
  type BotErgHudSnapshot,
  type BotErgState,
  type TrainingControlMode,
} from './career/botErgController.ts';
import {
  resolveReconRaceSquadRiderIds,
  sampleReconSweetSpotAtTime,
  type ReconStepSample,
} from './career/reconWorkout.ts';
import {
  MAX_INTENSITY_BIAS_PCT,
  MIN_INTENSITY_BIAS_PCT,
  sampleStructuredWorkoutAtTime,
  type ParsedStructuredWorkout,
  type StructuredWorkoutSample,
} from './career/intervalsWorkoutParser.ts';
import {
  applyWorkoutWattOffsetToSample,
  buildFallbackIntervalWorkout,
  clampWorkoutTargetOffsetWatts,
  computeIntervalSeekOffsetSec,
  resolveControllerShiftErgAction,
  WORKOUT_TARGET_STEP_WATTS,
} from './career/workoutHudControls.ts';
import { IntervalWorkoutBottomHud } from './components/IntervalWorkoutBottomHud.tsx';
import {
  computeExpectedRank,
  createDsExecutionTracker,
  gradeRaceExecution,
  PROTECT_GAIN_MAX_GAP_METERS,
  PROTECT_STEADY_MAX_GAP_METERS,
  sanitizeDsExecutionTrackerState,
  stepDsExecutionTracker,
  type DsExecutionTrackerState,
} from './career/dsExecutionGrader.ts';
import {
  abandonCareerStageRace,
  applyCareerStagePhysiologyToRider,
  createCareerActiveStageRace,
  settleCareerStageResult,
  syncCareerStageRaceSaveWithCareer,
} from './career/careerStageRace.ts';
import { runOffSeasonWorldTick } from './career/worldEvolution.ts';
import { generateOffSeasonOffers } from './career/contractEngine.ts';
import {
  clearEphemeralRosterOverrides,
  getDefaultRosterForDivision,
  setEphemeralRosterOverride,
} from './game/roster.ts';
import {
  buildDefaultSeasonCalendar,
  computeEffectivePhysiologyForFatigue,
  createNewSeasonSaveData,
} from './game/season.ts';
import { SeasonSquadSelectModal } from './components/SeasonSquadSelectModal.tsx';
import {
  applySeasonFatigueToLockedRoster,
  applySeasonFatigueToRiders,
  buildDefaultSeasonEventSquadSelection,
  clearSeasonSlot,
  computeSeasonAiTeamRoleProfiles,
  computeSeasonCompetitionMultiplier,
  computeSeasonCourseFitRating,
  buildSeasonSelectionContext,
  countActiveSeasonSlots,
  getRiderSeasonFatigueState,
  getSeasonPelotonSize,
  loadSeasonSlots,
  resolveSeasonMidRaceResume,
  saveSeasonToSlot,
  SEASON_TEAM_COUNT,
  settleSeasonClassicResult,
  settleSeasonStageRaceStageResult,
} from './game/season.ts';
import { classifyCourseArchetype } from './game/courseArchetype.ts';
import { resolveUciRaceCategory } from './game/uciCategories.ts';
import {
  computeStageLeadershipScore,
  resolveTeamStagePlan,
} from './game/teamStagePlanner.ts';
import {
  getSingleRaceNextStepAfterConditions,
  PendingRideLaunch,
  resolvePendingLaunchSummary,
  shouldOpenStartLinePairing,
} from './game/preRideFlow.ts';
import { bluetoothCyclingManager, formatBikeGearLabel } from './game/bluetooth.ts';
import {
  computeSmoothedPower,
  loadUserPowerProfile,
  PowerSample,
  sanitizeUserPowerProfile,
  saveUserPowerProfile,
  scaleRealWattsToPro,
} from './game/powerScaling.ts';
import { buildDrivetrainScalingSummary } from './game/drivetrain.ts';
import {
  buildDefaultGroupRideSelection,
  buildDefaultStageRaceTeamSelection,
  buildDefaultWorldChampionshipsTeamSelection,
  clampTeamRaceCount,
  clampWorldChampionshipsPelotonSize,
  classifyDivisionTeamTiers,
  createCustomTeamPeloton,
  createConfiguredPeloton,
  createWorldChampionshipsPeloton,
  findProRiderById,
  getCountryFlag,
  getDefaultPlayerRiderId,
  getDefaultTeamSizeForDivision,
  getEffectiveSquadSizeForSelection,
  getResolvedPlayerRiderIdInSelection,
  getRosterForDivision,
  inferDivisionFromRiderId,
  isCustomRosterActiveForDivision,
  PelotonMakeup,
  resizeStageRaceTeamSelection,
} from './game/roster.ts';
import { getNationalTeamDisplayName } from './game/nationalTeams.ts';
import {
  analyzeStageProfile,
  applyStageJobsToPeloton,
  assignHiddenAiJobsToPeloton,
} from './game/stageTactics.ts';
import {
  AutonomousDsControllerState,
  createInitialAutonomousDsState,
  evaluatePlayerDomestiqueDsOrder,
  stepAutonomousDomestiqueDsOrder,
} from './game/domestiqueOrders.ts';
import {
  DomestiquePilotRuntimeState,
  buildDomestiquePilotHudStatus,
  createInitialDomestiquePilotState,
  toggleDomestiquePilot,
  updateDomestiquePilotState,
} from './game/domestiquePilot.ts';
import {
  buildProtectedLeaderProximity,
  computeRideTelemetryReadout,
} from './game/hudTelemetry.ts';
import {
  MANUAL_WATTS_KEYBOARD_NUDGE,
  PLAYER_MOVING_UP_CP_RATIO,
  SimPowerControlMode,
  canIssueTeamOrders,
  clampManualSimWatts,
  consumePlayerGel,
  hasPlayerOpenedAttackGapOffFront,
  isPlayerDomestiqueMode,
  resolveManualSimPower,
} from './game/simManualControl.ts';
import {
  KOM_CATEGORY_LABELS,
  buildMidStageSnapshot,
  clearStageRaceSlot,
  countActiveStageRaceSlots,
  createTourLockedRosterFromTeamSelection,
  evaluateBannerCrossings,
  finalizeStageForTour,
  findAutoTargetStageRaceSlot,
  findSlotIndexForStageRaceSave,
  getDefaultTourPresetForDivision,
  getNextMilestoneInfo,
  inferTourDivision,
  instantiateStagePelotonFromRoster,
  isValidStageRaceSlotIndex,
  KOM_POINTS_BY_CATEGORY,
  loadStageRaceSlots,
  resolveActiveStageRaceJerseys,
  resolveRouteBanners,
  resolveStageFinishPoints,
  restoreMidStageRiders,
  saveStageRaceToSlot,
  SPRINT_BANNER_POINTS,
  syncStageRaceSaveWithTeamSelection,
} from './game/stageRace.ts';
import {
  loadSavedRoutes,
  upsertSavedRoute,
  deleteSavedRoute,
  invalidateSavedRoutesCache,
  compactRouteForStorage,
  ACTIVE_ROUTE_STORAGE_KEY,
} from './game/savedRoutes.ts';
import {
  appHeavyStorage,
  flushAppStorageWrites,
  subscribeAppStorageWrites,
} from './game/appStorage.ts';
import {
  resolveCourseFeedStations,
  checkRiderFeedStationPickup,
  analyzeRouteNutrition,
  formatDurationMinutes,
  stepGelAbsorption,
  projectUnfinishedRiderEndOfStageGlycogen,
} from './game/nutrition.ts';
import {
  FitRecorder,
  FitSummaryStats,
  buildFitFilename,
  clearFitBackupFromStorage,
  encodeFitSessionToBytes,
  loadFitBackupFromStorage,
  saveFitBackupToStorage,
  triggerFitFileDownload,
  computeSummaryFromRecords,
} from './game/fitRecorder.ts';
import { resolveRouteGpxTrackPoints, getActiveLapNumber } from './game/gpxParser.ts';
import {
  buildLockedRosterFromRiders,
  deleteSavedSingleRide,
  loadSavedSingleRides,
  restoreSavedRideRiders,
  SavedSingleRideData,
  saveSingleRideEvent,
} from './game/savedEvents.ts';
import {
  appendTrainerRaceRecord,
  buildSingleRaceHistoryRecord,
  buildTourOverallHistoryRecord,
  buildTourStageHistoryRecord,
  computeCareerPalmares,
  deleteTrainerRaceRecord,
  importTrainerHistoryJson,
  loadTrainerRaceHistory,
  shouldLogTrainerRace,
  updateTrainerRaceNote,
} from './game/trainerRaceHistory.ts';

type GameState = 'title' | 'playing' | 'paused' | 'gameover';
type WizardFlow = 'none' | 'single-race' | 'stage-race' | 'training-ride';
type WizardStep =
  | 'none'
  | 'training-type'
  | 'rider'
  | 'route'
  | 'conditions'
  | 'stage-race-stages'
  | 'stage-race-team';
type BriefingContext =
  | {
      mode: 'single-team';
      route: CourseRoute;
      difficulty: DifficultyLevel;
      source: 'wizard' | 'restart' | 'season';
    }
  | {
      mode: 'world-championships';
      route: CourseRoute;
      difficulty: DifficultyLevel;
      pelotonSize: number;
      source: 'wizard' | 'restart';
    }
  | {
      mode: 'group-ride';
      route: CourseRoute;
      difficulty: DifficultyLevel;
      source: 'wizard' | 'restart';
    }
  | {
      mode: 'stage-race';
      saveData: StageRaceSaveData;
      route: CourseRoute;
      source: 'new-tour' | 'next-stage' | 'resume-between' | 'restart-stage';
    }
  | {
      mode: 'career-single-day';
      slotIndex: CareerSlotIndex;
      scheduleItem: CareerScheduleItem;
      playerRiderId: string;
      route: CourseRoute;
      pelotonSize: number;
      makeup: 'team' | 'national-championships' | 'world-championships';
      difficulty: DifficultyLevel;
      division: TourDivision;
      teamSelection: StageRaceTeamSelection;
      initialJobs: Record<string, StageJob>;
      competitionMultiplier: 1 | 1.5 | 2 | 4;
      preRaceRatingRank: number;
      fieldSize: number;
      expectedRank: number;
      protectedLeaderId?: string;
      referenceCpWatts: number;
      referenceMaxSprintWatts: number;
      reconBuffActive: boolean;
      eventKind: 'season' | 'nationals' | 'worlds';
    };

const TOUR_DIVISION_STORAGE_KEY = 'velopixel_tour_division_v1';
const PROFILE_HEIGHT_STORAGE_KEY = 'cp_profile_height_px_v1';
const PROFILE_HEIGHT_DEFAULT_PX = 124;
const PROFILE_HEIGHT_MIN_PX = 76;
const HUD_SYNC_INTERVAL_SEC = 0.09; // ~11.1 Hz (90 ms) React HUD snapshot cadence
const HUD_SYNC_FAST_FWD_INTERVAL_SEC = 0.12; // ~8.3 Hz (120 ms) at 4x–8x sim speed
const HUD_SYNC_HIDDEN_INTERVAL_SEC = 0.4; // ~2.5 Hz while HUD is hidden via [H]
const CAREER_HUD_SYNC_INTERVAL_SEC = 0.22; // ~4.5 Hz (220 ms) Career HUD snapshot cadence

function clampProfileHeightPx(rawPx: number): number {
  const maxPx =
    typeof window !== 'undefined'
      ? Math.max(PROFILE_HEIGHT_MIN_PX, Math.min(340, Math.floor(window.innerHeight * 0.42)))
      : 340;
  const safe = Number.isFinite(rawPx) ? rawPx : PROFILE_HEIGHT_DEFAULT_PX;
  return Math.round(Math.max(PROFILE_HEIGHT_MIN_PX, Math.min(maxPx, safe)));
}
const PLAYER_RIDER_KEYS: Record<TourDivision, string> = {
  mens: 'velopixel_player_rider',
  womens: 'velopixel_womens_player_rider',
};
const STAGE_TEAM_KEYS: Record<TourDivision, string> = {
  mens: 'velopixel_stage_team_v1',
  womens: 'velopixel_womens_stage_team_v1',
};
const GROUP_RIDE_KEYS: Record<TourDivision, string> = {
  mens: 'velopixel_group_ride_v1',
  womens: 'velopixel_womens_group_ride_v1',
};

function loadSavedPlayerRiderForDivision(division: TourDivision): string {
  const roster = getRosterForDivision(division);
  try {
    const saved = localStorage.getItem(PLAYER_RIDER_KEYS[division]);
    if (saved && roster.some((r) => r.id === saved)) return saved;
  } catch {}
  return getDefaultPlayerRiderId(division);
}

function loadSavedTeamSelectionForDivision(
  division: TourDivision,
  fallbackRiderId: string
): StageRaceTeamSelection {
  const roster = getRosterForDivision(division);
  const rosterIds = new Set(roster.map((r) => r.id));
  try {
    const savedTeam = localStorage.getItem(STAGE_TEAM_KEYS[division]);
    if (savedTeam) {
      const parsed = JSON.parse(savedTeam) as StageRaceTeamSelection;
      const expectedSquadSize = getEffectiveSquadSizeForSelection(parsed, division);
      if (
        parsed &&
        parsed.teamName &&
        Array.isArray(parsed.riderIds) &&
        parsed.riderIds.length === expectedSquadSize &&
        parsed.riderIds.every((id) => rosterIds.has(id))
      ) {
        return {
          ...parsed,
          division,
          ridersPerTeam: expectedSquadSize,
          teamCount: clampTeamRaceCount(parsed.teamCount, division, expectedSquadSize),
        };
      }
    }
  } catch {}
  return buildDefaultStageRaceTeamSelection(fallbackRiderId, division);
}

function loadSavedGroupRideSelectionForDivision(
  division: TourDivision,
  fallbackRiderId: string
): GroupRideSelection {
  const roster = getRosterForDivision(division);
  const rosterById = new Map(roster.map((r) => [r.id, r]));
  try {
    const saved = localStorage.getItem(GROUP_RIDE_KEYS[division]);
    if (saved) {
      const parsed = JSON.parse(saved) as GroupRideSelection;
      if (
        parsed &&
        parsed.teamName &&
        Array.isArray(parsed.riderIds) &&
        parsed.riderIds.length >= 1 &&
        parsed.riderIds.every((id) => {
          const r = rosterById.get(id);
          return Boolean(r && r.team === parsed.teamName);
        })
      ) {
        const playerId = parsed.riderIds.includes(parsed.playerRiderId)
          ? parsed.playerRiderId
          : parsed.riderIds[0];
        return {
          division,
          teamName: parsed.teamName,
          playerRiderId: playerId,
          riderIds: parsed.riderIds,
        };
      }
    }
  } catch {}
  return buildDefaultGroupRideSelection(fallbackRiderId, division);
}

function buildCareerDsHudSnapshot(ds: DsExecutionTrackerState): CareerDsHudSnapshot {
  const orderGraceSeconds =
    ds.orderGraceRemainingSeconds > 0.05
      ? Math.max(1, Math.ceil(ds.orderGraceRemainingSeconds))
      : 0;
  return {
    role: ds.role,
    stageJob: ds.stageJob,
    compliancePct: Math.round(ds.domestiqueScore),
    freeRoleUnlocked: ds.freeRoleUnlocked,
    protectedLeaderLabel: ds.protectedLeaderLabel,
    ratePerMin: ds.lastMeterRatePerMin,
    rateTrend: ds.lastMeterTrend,
    rateReason: ds.lastMeterReason,
    orderGraceSeconds,
    orderGracePenaltyBlocked: orderGraceSeconds > 0 && ds.orderGracePenaltyBlocked,
    releaseDistanceKm: ds.releaseDistanceKm,
    releaseRemainingKm:
      ds.releaseDistanceKm !== null
        ? Math.max(0, ds.releaseDistanceKm - ds.lastDistanceCompletedKm)
        : null,
    releaseLandmarkLabel: ds.releaseLandmarkLabel,
    releaseShortLabel: ds.releaseShortLabel,
    dutyReleased: ds.dutyReleased,
    lockedScorePct:
      ds.lockedDomestiqueScore !== null ? Math.round(ds.lockedDomestiqueScore) : null,
    overtimeBonusFlexXp: ds.overtimeBonusFlexXp,
    overtimeTrustBonus: ds.overtimeTrustBonus,
    overtimeCurrentlyEarning: ds.overtimeCurrentlyEarning,
    protectedLeaderTargetRank: ds.protectedLeaderTargetRank,
  };
}

function toObjectiveRiderInput(rider: RiderState): ObjectiveRiderInput {
  return {
    id: rider.id,
    criticalPower: rider.baseCriticalPower ?? rider.criticalPower,
    wPrimeMax: rider.baseWPrimeMax ?? rider.wPrimeMax,
    weightKg: rider.weightKg,
    maxSprintPower: rider.baseMaxSprintPower ?? rider.maxSprintPower,
    cdaBase: rider.cdaBase,
    phenotype: rider.phenotype,
    archetype: rider.archetype,
    isProtectedSprinter: rider.isProtectedSprinter,
  };
}

function computeCareerRaceObjectivesForPeloton(params: {
  route: CourseRoute;
  riders: RiderState[];
  player: RiderState | undefined;
  protectedLeader: RiderState | undefined;
  role: DsExecutionTrackerState['role'];
  stageJob: StageJob;
  division: TourDivision;
  isSoloEntry?: boolean;
}): {
  protectedLeaderTargetRank: number;
  protectedLeaderGoalLabel: string;
  releaseDistanceKm: number | null;
  releaseLandmarkLabel: string;
  releaseShortLabel: string;
} {
  const field = params.riders.map(toObjectiveRiderInput);
  const leaderForGoal = params.protectedLeader ?? params.player;
  const leaderGoal =
    leaderForGoal && field.length > 0
      ? resolveRealisticLeaderGoal({
          route: params.route,
          leader: toObjectiveRiderInput(leaderForGoal),
          field,
          division: params.division,
          teamStageGoal:
            leaderForGoal.teamStageGoal ??
            (leaderForGoal.teamTarget === 'sprint' ? 'sprint-stage' : undefined),
        })
      : null;

  const releasePlan =
    params.role === 'domestique' &&
    !params.isSoloEntry &&
    params.player &&
    field.length > 0
      ? resolveDomestiqueReleasePoint({
          route: params.route,
          domestique: toObjectiveRiderInput(params.player),
          leader: params.protectedLeader
            ? toObjectiveRiderInput(params.protectedLeader)
            : undefined,
          field,
          stageJob: params.stageJob,
          division: params.division,
        })
      : null;

  return {
    protectedLeaderTargetRank: leaderGoal?.targetRank ?? 10,
    protectedLeaderGoalLabel: leaderGoal?.rationaleLabel ?? 'Top 10',
    releaseDistanceKm: releasePlan?.releaseDistanceKm ?? null,
    releaseLandmarkLabel: releasePlan?.landmarkLabel ?? '',
    releaseShortLabel: releasePlan?.shortLabel ?? '',
  };
}

function resolveProtectedLeaderRider(
  riders: RiderState[],
  teamName: string | undefined,
  protectedLeaderId: string | null | undefined,
  protectedLeaderRole: DsExecutionTrackerState['protectedLeaderRole']
): RiderState | undefined {
  if (protectedLeaderId) {
    const exact = riders.find(
      (r) =>
        (r.id === protectedLeaderId || r.id.endsWith(`-${protectedLeaderId}`)) &&
        !r.isPlayer
    );
    if (exact) return exact;
  }
  if (!teamName) return undefined;
  const byRole = riders.find(
    (r) => r.team === teamName && !r.isPlayer && r.teamRole === protectedLeaderRole
  );
  if (byRole) return byRole;
  const roleOrder: Array<RiderState['teamRole']> = ['leader', 'secondary-leader', 'third-leader'];
  for (const role of roleOrder) {
    const candidate = riders.find((r) => r.team === teamName && !r.isPlayer && r.teamRole === role);
    if (candidate) return candidate;
  }
  return undefined;
}

function resolveProtectedLeaderFinishRank(
  finishers: RaceFinisher[],
  riders: RiderState[],
  teamName: string | undefined,
  protectedLeaderId: string | null | undefined,
  protectedLeaderRole: DsExecutionTrackerState['protectedLeaderRole']
): number | undefined {
  if (protectedLeaderId) {
    const exact = finishers.find(
      (f) =>
        (f.riderId === protectedLeaderId || f.riderId.endsWith(`-${protectedLeaderId}`)) &&
        !f.isPlayer
    );
    if (exact) return exact.rank;
  }
  if (!teamName) return undefined;
  const resolvedRider = resolveProtectedLeaderRider(
    riders,
    teamName,
    protectedLeaderId,
    protectedLeaderRole
  );
  if (resolvedRider) {
    const fin = finishers.find((f) => f.riderId === resolvedRider.id && !f.isPlayer);
    if (fin) return fin.rank;
  }
  const roleOrder: Array<RiderState['teamRole']> = ['leader', 'secondary-leader', 'third-leader'];
  for (const role of roleOrder) {
    const rider = riders.find((r) => r.team === teamName && !r.isPlayer && r.teamRole === role);
    if (rider) {
      const fin = finishers.find((f) => f.riderId === rider.id && !f.isPlayer);
      if (fin) return fin.rank;
    }
  }
  return finishers.find((f) => f.team === teamName && !f.isPlayer)?.rank;
}

function computePlayerBannerPointsCollected(
  bannerCrossings: BannerCrossingRecord[],
  playerRiderId: string | undefined
): number {
  if (!playerRiderId || bannerCrossings.length === 0) return 0;
  let total = 0;
  for (const crossing of bannerCrossings) {
    const idx = crossing.riderOrderIds.indexOf(playerRiderId);
    if (idx < 0) continue;
    if (crossing.bannerType === 'kom') {
      const scale = KOM_POINTS_BY_CATEGORY[crossing.category ?? 'cat3'] ?? KOM_POINTS_BY_CATEGORY.cat3;
      total += scale[idx] ?? 0;
    } else if (crossing.bannerType === 'sprint') {
      total += SPRINT_BANNER_POINTS[idx] ?? 0;
    }
  }
  return total;
}

function isBunchSprintFinishFromFinishers(finishers: RaceFinisher[]): boolean {
  return finishers.filter((f) => Math.abs(f.deltaSeconds ?? 999) <= 3).length >= 8;
}

function isCareerStructuredWorkoutSession(
  type: TrainingSessionType,
  structuredWorkout?: ParsedStructuredWorkout
): boolean {
  return Boolean(
    structuredWorkout ||
      type === 'intervals_threshold' ||
      type === 'intervals_vo2' ||
      type === 'intervals_sprint'
  );
}

export default function App() {
  const [gameState, setGameState] = useState<GameState>('title');
  const [tourDivision, setTourDivision] = useState<TourDivision>(() => {
    try {
      return localStorage.getItem(TOUR_DIVISION_STORAGE_KEY) === 'womens' ? 'womens' : 'mens';
    } catch {
      return 'mens';
    }
  });
  const [wizardFlow, setWizardFlow] = useState<WizardFlow>('none');
  const [wizardStep, setWizardStep] = useState<WizardStep>('none');
  const [standaloneTrainingConfig, setStandaloneTrainingConfig] =
    useState<StandaloneTrainingConfig>(() => ({ ...DEFAULT_STANDALONE_TRAINING_CONFIG }));
  const [graphicsPreset, setGraphicsPreset] = useState<GraphicsPresetTier>(() =>
    loadGraphicsPresetPreference()
  );
  const graphicsPresetRef = useRef<GraphicsPresetTier>(graphicsPreset);
  const render3DAntialiasEnabled = GRAPHICS_PRESETS[graphicsPreset].antialias;
  const handleChangeGraphicsPreset = useCallback(
    (nextPreset: GraphicsPresetTier) => {
      const prevPreset = graphicsPresetRef.current;
      graphicsPresetRef.current = nextPreset;
      setGraphicsPreset(nextPreset);
      saveGraphicsPresetPreference(nextPreset);
      const prevAa = GRAPHICS_PRESETS[prevPreset].antialias;
      const nextAa = GRAPHICS_PRESETS[nextPreset].antialias;
      if (prevAa !== nextAa) {
        // Antialiasing is a WebGL context attribute: cleanly dispose & recreate renderer on new canvas key
        threeRendererRef.current?.dispose();
        threeRendererRef.current = null;
        setIs3DRendererReady(false);
      } else {
        threeRendererRef.current?.setGraphicsPreset(nextPreset);
      }
      const cfg = GRAPHICS_PRESETS[nextPreset];
      if (hudToastTimerRef.current !== null) {
        window.clearTimeout(hudToastTimerRef.current);
      }
      setHudToast(`Graphics: ${cfg.label}`);
      hudToastTimerRef.current = window.setTimeout(() => {
        setHudToast(null);
        hudToastTimerRef.current = null;
      }, 2200);
    },
    []
  );
  const [enhancedSceneryV1, setEnhancedSceneryV1] = useState<boolean>(() =>
    loadEnhancedSceneryV1Preference()
  );
  const enhancedSceneryV1Ref = useRef<boolean>(enhancedSceneryV1);
  const handleToggleEnhancedSceneryV1 = useCallback((next: boolean) => {
    enhancedSceneryV1Ref.current = next;
    setEnhancedSceneryV1(next);
    saveEnhancedSceneryV1Preference(next);
    threeRendererRef.current?.setEnhancedSceneryV1(next);
    if (hudToastTimerRef.current !== null) {
      window.clearTimeout(hudToastTimerRef.current);
    }
    setHudToast(next ? 'Enhanced Scenery V1: ON' : 'Enhanced Scenery V1: OFF (Legacy)');
    hudToastTimerRef.current = window.setTimeout(() => {
      setHudToast(null);
      hudToastTimerRef.current = null;
    }, 2200);
  }, []);
  const [enhancedSceneryV2, setEnhancedSceneryV2] = useState<boolean>(() =>
    loadEnhancedSceneryV2Preference()
  );
  const enhancedSceneryV2Ref = useRef<boolean>(enhancedSceneryV2);
  const handleToggleEnhancedSceneryV2 = useCallback((next: boolean) => {
    enhancedSceneryV2Ref.current = next;
    setEnhancedSceneryV2(next);
    saveEnhancedSceneryV2Preference(next);
    threeRendererRef.current?.setEnhancedSceneryV2(next);
    if (hudToastTimerRef.current !== null) {
      window.clearTimeout(hudToastTimerRef.current);
    }
    setHudToast(next ? 'Enhanced Scenery V2: ON' : 'Enhanced Scenery V2: OFF (Legacy)');
    hudToastTimerRef.current = window.setTimeout(() => {
      setHudToast(null);
      hudToastTimerRef.current = null;
    }, 2200);
  }, []);
  const use3DSatelliteTerrainRef = useRef<boolean>(true);
  const weather3DModeRef = useRef<WeatherMode3D>('live');
  const show3DNameTagsRef = useRef<boolean>(true);
  const camera3DModeRef = useRef<CameraMode3D>('chase');
  const finishLineLookBackActiveRef = useRef<boolean>(false);
  const show3DDraftConeRef = useRef<boolean>(false);
  const [pacelineDebugEnabled, setPacelineDebugEnabled] = useState<boolean>(false);
  const pacelineDebugEnabledRef = useRef<boolean>(false);
  const corneringSolverRef = useRef<CorneringPhysicsSolver | null>(null);
  const manualBrakeStateRef = useRef<ManualBrakeState>(createManualBrakeState());
  const [is3DRendererReady, setIs3DRendererReady] = useState<boolean>(false);
  const [hudToast, setHudToast] = useState<string | null>(null);
  const hudToastTimerRef = useRef<number | null>(null);
  const [pendingRideLaunch, setPendingRideLaunch] = useState<PendingRideLaunch | null>(null);
  const pendingBriefingSnapshotRef = useRef<BriefingContext | null>(null);
  const [routeDemSyncState, setRouteDemSyncState] = useState<{
    courseName: string;
    progressPct: number;
  } | null>(null);
  const routeDemSyncAbortRef = useRef<AbortController | null>(null);
  const routeDemSyncSeqRef = useRef<number>(0);
  const [isSavedRidesModalOpen, setIsSavedRidesModalOpen] = useState<boolean>(false);
  const [isRaceHistoryOpen, setIsRaceHistoryOpen] = useState<boolean>(false);
  const [isPlayerGuideOpen, setIsPlayerGuideOpen] = useState<boolean>(false);
  const [isPrivacyPolicyOpen, setIsPrivacyPolicyOpen] = useState<boolean>(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState<boolean>(false);
  const [smallScreenHud, setSmallScreenHud] = useState<boolean>(() => loadSmallScreenHudPref());
  const [isTopLeftHudCollapsed, setIsTopLeftHudCollapsed] = useState<boolean>(() =>
    loadSmallScreenHudPref()
  );
  const [autoBrakeFeathering, setAutoBrakeFeathering] = useState<boolean>(() =>
    loadAutoBrakeFeatheringPref()
  );
  const autoBrakeFeatheringRef = useRef<boolean>(autoBrakeFeathering);
  autoBrakeFeatheringRef.current = autoBrakeFeathering;
  const [isCloudSyncModalOpen, setIsCloudSyncModalOpen] = useState<boolean>(false);
  const [cloudUser, setCloudUser] = useState<GoogleAccountProfile | null>(null);
  const cloudUserRef = useRef<GoogleAccountProfile | null>(null);
  cloudUserRef.current = cloudUser;
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatusState>(() =>
    isOfflineFileProtocol() ? 'offline-file' : 'signed-out'
  );
  const cloudSyncStatusRef = useRef<CloudSyncStatusState>(cloudSyncStatus);
  cloudSyncStatusRef.current = cloudSyncStatus;
  const [cloudStatusMessage, setCloudStatusMessage] = useState<string | null>(null);
  const [remoteCloudBundle, setRemoteCloudBundle] = useState<CloudSaveBundle | null>(null);
  const [remoteCloudFileId, setRemoteCloudFileId] = useState<string | null>(() => {
    const meta = loadCloudSyncLocalMeta();
    return meta?.driveFileId ?? null;
  });
  const remoteCloudFileIdRef = useRef<string | null>(remoteCloudFileId);
  remoteCloudFileIdRef.current = remoteCloudFileId;
  const [lastCloudSyncedAt, setLastCloudSyncedAt] = useState<number | null>(() => {
    const meta = loadCloudSyncLocalMeta();
    return meta?.lastSyncedAt ?? null;
  });
  const [isCloudBusy, setIsCloudBusy] = useState<boolean>(false);
  const [autoBackupEnabled, setAutoBackupEnabled] = useState<boolean>(() =>
    loadAutoBackupEnabled()
  );
  const autoBackupEnabledRef = useRef<boolean>(autoBackupEnabled);
  autoBackupEnabledRef.current = autoBackupEnabled;
  const [isReconnectBannerDismissed, setIsReconnectBannerDismissed] =
    useState<boolean>(false);
  const [storageWriteSeq, setStorageWriteSeq] = useState<number>(0);
  const cloudIsPlayingRef = useRef<boolean>(false);
  cloudIsPlayingRef.current = gameState === 'playing';
  const isHydratingFromCloudRef = useRef<boolean>(false);
  const keepaliveOnUnloadRef = useRef<boolean>(false);
  const syncRunnerRef = useRef<SingleFlightAsyncRunner | null>(null);
  const lastSyncedHashRef = useRef<string | null>(
    loadCloudSyncLocalMeta()?.lastSyncedHash ?? null
  );
  const [raceHistoryInitialRecordId, setRaceHistoryInitialRecordId] = useState<string | null>(null);
  const [trainerRaceHistory, setTrainerRaceHistory] = useState<TrainerRaceRecord[]>(() =>
    loadTrainerRaceHistory()
  );
  const [latestHistoryReceipt, setLatestHistoryReceipt] = useState<TrainerHistoryReceipt | null>(
    null
  );
  const raceSessionIdRef = useRef<string>(`race-${Date.now()}`);
  const trainerUsedInSessionRef = useRef<boolean>(false);
  const historyLoggedSessionIdsRef = useRef<Set<string>>(new Set());
  const [isTrainingCourseOverrideOpen, setIsTrainingCourseOverrideOpen] = useState<boolean>(false);
  const [briefingContext, setBriefingContext] = useState<BriefingContext | null>(null);
  const singleTeamSelectionRef = useRef<StageRaceTeamSelection | null>(null);
  const singleTeamJobsRef = useRef<Record<string, StageJob>>({});
  const worldChampSelectionRef = useRef<StageRaceTeamSelection | null>(null);
  const worldChampJobsRef = useRef<Record<string, StageJob>>({});
  const groupRideSelectionRef = useRef<GroupRideSelection | null>(null);
  const [isStandaloneRosterOpen, setIsStandaloneRosterOpen] = useState<boolean>(false);
  const [isStandaloneRouteSelectOpen, setIsStandaloneRouteSelectOpen] = useState<boolean>(false);
  const [isRiderDatabaseModalOpen, setIsRiderDatabaseModalOpen] = useState<boolean>(false);
  const [rosterVersion, setRosterVersion] = useState<number>(0);
  const [pelotonSize, setPelotonSize] = useState<number>(25);
  const [competitorMakeup, setCompetitorMakeup] = useState<PelotonMakeup>('team');
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('normal');
  const [playerTeamOrder, setPlayerTeamOrder] = useState<TeamOrder>('sit-in');
  const playerTeamOrderRef = useRef<TeamOrder>('sit-in');
  const hasExplicitPlayerTeamOrderRef = useRef<boolean>(false);
  const teamTacticsContextRef = useRef<TeamTacticsContextState>(
    createTeamTacticsContextState()
  );
  const autonomousDsStateRef = useRef<AutonomousDsControllerState>(
    createInitialAutonomousDsState('sit-in')
  );
  const domestiquePilotStateRef = useRef<DomestiquePilotRuntimeState>(
    createInitialDomestiquePilotState()
  );
  const [groupRidePullDurationSec, setGroupRidePullDurationSec] = useState<number>(
    GROUP_RIDE_PULL_DURATION_SEC
  );
  const groupRidePullDurationRef = useRef<number>(GROUP_RIDE_PULL_DURATION_SEC);
  const handleChangeGroupRidePullDuration = useCallback((nextSec: number) => {
    soundManager.playClick();
    const clamped = clampGroupRidePullDuration(nextSec);
    setGroupRidePullDurationSec(clamped);
    groupRidePullDurationRef.current = clamped;
    if (simRef.current.chaingangState && isTrainingPacelineState(simRef.current.chaingangState)) {
      const updated = {
        ...simRef.current.chaingangState,
        pullDurationSec: clamped,
      };
      simRef.current.chaingangState = updated;
      for (const g of simRef.current.groups) {
        g.chaingangState = updated;
      }
      setChaingangHudState({ ...updated });
    }
    if (isGroupRideField(simRef.current.riders)) {
      const pullLabel = formatGroupRidePullDuration(clamped);
      const player = simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
      pushSimCommentary(
        {
          id: `gr-pull-dur-${Date.now()}`,
          timestampSec: simRef.current.elapsedSeconds,
          distanceKm: (player?.distance ?? 0) / 1000,
          message: `⏱️ Paceline Pull Duration -> ${pullLabel} per turn`,
          importance: 'normal',
        },
        true
      );
    }
    syncHudSnapshotRef.current?.();
  }, []);
  const throttledUiTimerRef = useRef<number>(0);
  const syncHudSnapshotRef = useRef<(() => void) | null>(null);
  const handleSetTeamOrder = useCallback((order: TeamOrder) => {
    if (activeCareerSessionRef.current?.kind === 'team_shootout') {
      return;
    }
    const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
    if (activePlayer && !canIssueTeamOrders(activePlayer)) {
      return;
    }
    soundManager.playClick();
    setPlayerTeamOrder(order);
    playerTeamOrderRef.current = order;
    hasExplicitPlayerTeamOrderRef.current = true;
    const isGroupRide = isGroupRideField(simRef.current.riders);
    if (!isGroupRide && order === 'sit-in' && activePlayer?.team) {
      const existingTrain = simRef.current.sprintTrainState.activeTrains[activePlayer.team];
      if (existingTrain) {
        commandPlayerDisbandSprintTrain(
          simRef.current.sprintTrainState,
          simRef.current.riders
        );
      }
    }
    if (isGroupRide) {
      if (simRef.current.chaingangState && isTrainingPacelineState(simRef.current.chaingangState)) {
        const updated = {
          ...simRef.current.chaingangState,
          pacelineOrder: order,
        };
        simRef.current.chaingangState = updated;
        for (const g of simRef.current.groups) {
          g.chaingangState = updated;
        }
        setChaingangHudState({ ...updated });
      }
      const meta = getGroupRideOrderMeta(order);
      const pullLabel = formatGroupRidePullDuration(groupRidePullDurationRef.current);
      const player = simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
      const paceSummary = meta.matchPlayerSpeed
        ? `${meta.label} (group matches your speed)`
        : `${meta.label} (${Math.round(meta.pullMultiplier * 100)}% CP on ${pullLabel} pulls)`;
      pushSimCommentary(
        {
          id: `gr-order-${Date.now()}`,
          timestampSec: simRef.current.elapsedSeconds,
          distanceKm: (player?.distance ?? 0) / 1000,
          message: `🚴 Paceline Pace -> ${paceSummary}`,
          importance: 'normal',
        },
        true
      );
    }
    syncHudSnapshotRef.current?.();
  }, []);

  const [chaingangIntensity, setChaingangIntensity] = useState<ChaingangIntensity>(
    CHAINGANG_DEFAULT_INTENSITY
  );
  const chaingangIntensityRef = useRef<ChaingangIntensity>(CHAINGANG_DEFAULT_INTENSITY);
  const [chaingangHudState, setChaingangHudState] = useState<GroupChaingangState | null>(null);
  const [raceFormationHudState, setRaceFormationHudState] = useState<RaceFormationHudSummary | null>(
    null
  );
  const raceFormationHudTimerRef = useRef<number>(0);
  const handleChangeChaingangIntensity = useCallback((nextIntensity: ChaingangIntensity) => {
    soundManager.playClick();
    setChaingangIntensity(nextIntensity);
    chaingangIntensityRef.current = nextIntensity;
    if (groupRideSelectionRef.current) {
      const updatedSel = {
        ...groupRideSelectionRef.current,
        chaingangIntensity: nextIntensity,
      };
      groupRideSelectionRef.current = updatedSel;
      setGroupRideSelection(updatedSel);
    }
    if (simRef.current.chaingangState) {
      simRef.current.chaingangState = {
        ...simRef.current.chaingangState,
        intensity: nextIntensity,
      };
      for (const g of simRef.current.groups) {
        g.chaingangState = simRef.current.chaingangState;
      }
      const meta = getChaingangIntensityMeta(nextIntensity);
      const player = simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
      const inRegroup = isChaingangRegroupMode(simRef.current.chaingangState);
      pushSimCommentary(
        {
          id: `cg-intensity-${Date.now()}`,
          timestampSec: simRef.current.elapsedSeconds,
          distanceKm: (player?.distance ?? 0) / 1000,
          message: inRegroup
            ? `🔄 Chaingang Roll Tempo -> ${meta.label} (${meta.detailText}) — Hit [6] Roll when ready`
            : `🔄 Chaingang Pace -> ${meta.label} (${meta.detailText})`,
          importance: 'normal',
        },
        true
      );
    }
    syncHudSnapshotRef.current?.();
  }, []);

  const handleChaingangRegroup = useCallback(() => {
    const riders = simRef.current.riders;
    if (
      !isGroupRideField(riders) ||
      !isChaingangField(riders) ||
      isTrainingPacelineState(simRef.current.chaingangState)
    ) {
      return;
    }
    soundManager.playClick();
    const nextState = enterChaingangRegroup({
      riders,
      groups: simRef.current.groups,
      intensity: chaingangIntensityRef.current,
      prevState: simRef.current.chaingangState,
    });
    simRef.current.chaingangState = nextState;
    setChaingangHudState({ ...nextState });
    updateTacticalLanes(riders, simRef.current.groups);
    const player = riders.find((r) => r.isPlayer) || riders[0];
    pushSimCommentary(
      {
        id: `cg-regroup-cmd-${Date.now()}`,
        timestampSec: simRef.current.elapsedSeconds,
        distanceKm: (player?.distance ?? 0) / 1000,
        message: '🔄 Chaingang Regroup [5] — Lining up single file in place (front rider 60% CP). Press [6] Roll to start.',
        importance: 'normal',
      },
      true
    );
    syncHudSnapshotRef.current?.();
  }, []);

  const handleChaingangRoll = useCallback(() => {
    const riders = simRef.current.riders;
    if (
      !isGroupRideField(riders) ||
      !isChaingangField(riders) ||
      isTrainingPacelineState(simRef.current.chaingangState)
    ) {
      return;
    }
    if (!isChaingangRegroupMode(simRef.current.chaingangState)) {
      return;
    }
    soundManager.playClick();
    const nextIntensity = chaingangIntensityRef.current;
    const nextState = launchChaingangRoll({
      riders,
      groups: simRef.current.groups,
      intensity: nextIntensity,
      prevState: simRef.current.chaingangState,
    });
    simRef.current.chaingangState = nextState;
    setChaingangHudState({ ...nextState });
    updateTacticalLanes(riders, simRef.current.groups);
    const meta = getChaingangIntensityMeta(nextIntensity);
    const player = riders.find((r) => r.isPlayer) || riders[0];
    pushSimCommentary(
      {
        id: `cg-roll-cmd-${Date.now()}`,
        timestampSec: simRef.current.elapsedSeconds,
        distanceKm: (player?.distance ?? 0) / 1000,
        message: `⚡ Chaingang Roll [6] — Starting ${meta.label} rotation (${meta.detailText})`,
        importance: 'attack',
      },
      true
    );
    syncHudSnapshotRef.current?.();
  }, []);

  const handleSwitchTrainingStyle = useCallback((nextStyle: TrainingStyle) => {
    const riders = simRef.current.riders;
    if (!isGroupRideField(riders)) {
      return;
    }
    const currentlyChaingang =
      isChaingangField(riders) && !isTrainingPacelineState(simRef.current.chaingangState);
    const player = riders.find((r) => r.isPlayer) || riders[0];

    if (nextStyle === 'chaingang') {
      if (currentlyChaingang) return;
      const activeCount = riders.filter((r) => !r.hasFinished).length;
      if (activeCount < CHAINGANG_MIN_RIDERS) {
        pushSimCommentary(
          {
            id: `cg-min-riders-${Date.now()}`,
            timestampSec: simRef.current.elapsedSeconds,
            distanceKm: (player?.distance ?? 0) / 1000,
            message: `Chaingang requires at least ${CHAINGANG_MIN_RIDERS} active riders.`,
            importance: 'normal',
          },
          true
        );
        return;
      }
      soundManager.playClick();
      const nextIntensity = chaingangIntensityRef.current || CHAINGANG_DEFAULT_INTENSITY;
      const nextState = enterChaingangRegroup({
        riders,
        groups: simRef.current.groups,
        intensity: nextIntensity,
        prevState: simRef.current.chaingangState,
      });
      simRef.current.chaingangState = nextState;
      setChaingangHudState({ ...nextState });
      if (groupRideSelectionRef.current) {
        const updatedSel = {
          ...groupRideSelectionRef.current,
          trainingStyle: 'chaingang' as TrainingStyle,
          chaingangIntensity: nextIntensity,
        };
        groupRideSelectionRef.current = updatedSel;
        setGroupRideSelection(updatedSel);
      }
      updateTacticalLanes(riders, simRef.current.groups);
      pushSimCommentary(
        {
          id: `cg-switch-in-${Date.now()}`,
          timestampSec: simRef.current.elapsedSeconds,
          distanceKm: (player?.distance ?? 0) / 1000,
          message: '🔄 Switched to Chaingang — Regroup single file in place (front rider 60% CP). Hit [6] Roll when ready.',
          importance: 'normal',
        },
        true
      );
      syncHudSnapshotRef.current?.();
      return;
    }

    // Switching Chaingang -> Training Paceline (stays on the smooth conveyor engine, enters Warmup pace with adjustable pull timer)
    if (!currentlyChaingang) return;
    soundManager.playClick();
    setPlayerTeamOrder('warmup');
    playerTeamOrderRef.current = 'warmup';
    hasExplicitPlayerTeamOrderRef.current = true;
    const nextPacelineState = switchConveyorToPaceline({
      riders,
      groups: simRef.current.groups,
      order: 'warmup',
      pullDurationSec: groupRidePullDurationRef.current,
      prevState: simRef.current.chaingangState,
    });
    simRef.current.chaingangState = nextPacelineState;
    setChaingangHudState({ ...nextPacelineState });
    if (groupRideSelectionRef.current) {
      const updatedSel = {
        ...groupRideSelectionRef.current,
        trainingStyle: 'paceline' as TrainingStyle,
      };
      groupRideSelectionRef.current = updatedSel;
      setGroupRideSelection(updatedSel);
    }
    updateTacticalLanes(riders, simRef.current.groups);
    pushSimCommentary(
      {
        id: `cg-switch-out-${Date.now()}`,
        timestampSec: simRef.current.elapsedSeconds,
        distanceKm: (player?.distance ?? 0) / 1000,
        message: '🚴 Switched to Paceline — Warmup pace active with timed pulls.',
        importance: 'normal',
      },
      true
    );
    syncHudSnapshotRef.current?.();
  }, []);

  const [isMuted, setIsMuted] = useState<boolean>(() => loadSoundMutedPref());
  useEffect(() => {
    soundManager.setMuted(isMuted);
  }, [isMuted]);
  const handleToggleMute = useCallback(() => {
    const muted = soundManager.toggleMute();
    setIsMuted(muted);
    saveSoundMutedPref(muted);
  }, []);
  const handleToggleSmallScreenHud = useCallback((next: boolean) => {
    setSmallScreenHud(next);
    setIsTopLeftHudCollapsed(next);
    saveSmallScreenHudPref(next);
  }, []);
  const handleToggleAutoBrakeFeathering = useCallback((next: boolean) => {
    autoBrakeFeatheringRef.current = next;
    setAutoBrakeFeathering(next);
    saveAutoBrakeFeatheringPref(next);
  }, []);
  const [selectedRiderId, setSelectedRiderId] = useState<string>('player');
  const [isLeaderboardOpen, setIsLeaderboardOpen] = useState<boolean>(false);
  const [selectedArchetype] = useState<RiderArchetype>('all-rounder');

  // Selected Player Pro Rider from Active Division Roster
  const [selectedPlayerRiderId, setSelectedPlayerRiderId] = useState<string>(() =>
    loadSavedPlayerRiderForDivision(tourDivision)
  );

  const selectedPlayerRider = React.useMemo(() => {
    void rosterVersion;
    return (
      findProRiderById(selectedPlayerRiderId, tourDivision) ||
      getRosterForDivision(tourDivision)[0]
    );
  }, [selectedPlayerRiderId, tourDivision, rosterVersion]);

  // Smart Trainer & Bluetooth HRM State + Refs for 60Hz simulation loop
  const [userPowerProfile, setUserPowerProfile] = useState<UserPowerProfile>(() =>
    loadUserPowerProfile()
  );
  const userPowerProfileRef = useRef<UserPowerProfile>(userPowerProfile);
  const handleUpdateUserPowerProfile = useCallback((next: UserPowerProfile) => {
    const saved = saveUserPowerProfile(next);
    userPowerProfileRef.current = saved;
    fitRecorderRef.current.setFtpWatts(saved.userCpWatts);
    setUserPowerProfile(saved);
  }, []);

  const [bleState, setBleState] = useState<BluetoothTelemetryState>(() =>
    bluetoothCyclingManager.getState()
  );
  const bleStateRef = useRef<BluetoothTelemetryState>(bleState);

  const [simSpeed, setSimSpeed] = useState<SimSpeedMultiplier>(1);
  const simSpeedRef = useRef<SimSpeedMultiplier>(1);
  const postFinishAutoSpeedRef = useRef<PostFinishAutoSpeedState>(
    createInitialPostFinishAutoSpeedState()
  );
  const [postFinishAutoFastForwardActive, setPostFinishAutoFastForwardActive] =
    useState<boolean>(false);
  const postFinishAutoFastForwardActiveRef = useRef<boolean>(false);
  const handleSetSimSpeed = useCallback((speed: SimSpeedMultiplier) => {
    if (bleStateRef.current.trainerStatus === 'connected') return;
    soundManager.playClick();
    if (postFinishAutoSpeedRef.current.autoFastForwardEngaged) {
      postFinishAutoSpeedRef.current = markPostFinishAutoSpeedOverridden(
        postFinishAutoSpeedRef.current
      );
      if (postFinishAutoFastForwardActiveRef.current) {
        postFinishAutoFastForwardActiveRef.current = false;
        setPostFinishAutoFastForwardActive(false);
      }
    }
    simSpeedRef.current = speed;
    setSimSpeed(speed);
  }, []);

  const [simPowerMode, setSimPowerMode] = useState<SimPowerControlMode>('ai-auto');
  const simPowerModeRef = useRef<SimPowerControlMode>('ai-auto');
  const [simTargetWatts, setSimTargetWatts] = useState<number>(250);
  const simTargetWattsRef = useRef<number>(250);
  const lastManualBonkWarnSecRef = useRef<number>(-999);

  const handleSetSimPowerMode = useCallback((mode: SimPowerControlMode) => {
    if (bleStateRef.current.trainerStatus === 'connected') return;
    soundManager.playClick();
    simPowerModeRef.current = mode;
    setSimPowerMode(mode);
    const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
    if (activePlayer) {
      if (mode === 'manual') {
        activePlayer.controlMode = 'manual';
        const seededWatts = clampManualSimWatts(
          Math.round(activePlayer.power || activePlayer.criticalPower * 0.75),
          activePlayer.maxSprintPower
        );
        simTargetWattsRef.current = seededWatts;
        setSimTargetWatts(seededWatts);
      } else {
        activePlayer.controlMode = 'tactical';
      }
    }
  }, []);

  const handleSetSimTargetWatts = useCallback((watts: number) => {
    if (bleStateRef.current.trainerStatus === 'connected') return;
    const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
    const maxSprint = activePlayer?.maxSprintPower ?? 1200;
    const clamped = clampManualSimWatts(watts, maxSprint);
    simTargetWattsRef.current = clamped;
    setSimTargetWatts(clamped);
    if (simPowerModeRef.current !== 'manual') {
      simPowerModeRef.current = 'manual';
      setSimPowerMode('manual');
    }
    if (activePlayer) {
      activePlayer.controlMode = 'manual';
    }
  }, []);

  const handleNudgeSimWatts = useCallback(
    (deltaWatts: number) => {
      if (bleStateRef.current.trainerStatus === 'connected') return;
      const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
      if (!activePlayer || activePlayer.hasFinished) return;
      const baseWatts =
        simPowerModeRef.current === 'manual'
          ? simTargetWattsRef.current
          : Math.round(activePlayer.power || 0);
      handleSetSimTargetWatts(baseWatts + deltaWatts);
    },
    [handleSetSimTargetWatts]
  );

  const handlePlayerTakeGel = useCallback(() => {
    const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
    if (!activePlayer) return;
    const res = consumePlayerGel(activePlayer);
    if (!res.consumed) return;
    soundManager.playClick();
    throttledUiTimerRef.current = 0;
    setPlayerState({ ...activePlayer });
    pushSimCommentary(
      {
        id: `player-gel-${Date.now()}`,
        timestampSec: simRef.current.elapsedSeconds,
        distanceKm: activePlayer.distance / 1000,
        message: `🍌 Took an energy gel (+${res.queuedPercent}% absorbing over 15m · ${res.gels}/2 gels left)`,
        importance: 'normal',
      },
      true
    );
  }, []);

  useEffect(() => {
    return bluetoothCyclingManager.subscribe((nextBle) => {
      bleStateRef.current = nextBle;
      setBleState(nextBle);
      if (nextBle.trainerStatus === 'connected') {
        simSpeedRef.current = 1;
        setSimSpeed(1);
        simPowerModeRef.current = 'ai-auto';
        setSimPowerMode('ai-auto');
      }
    });
  }, []);

  const [virtualTrainerWatts, setVirtualTrainerWatts] = useState<number>(() =>
    Math.round(loadUserPowerProfile().userCpWatts * 0.75)
  );
  const handleChangeVirtualTrainerWatts = useCallback((watts: number) => {
    const clamped = Math.max(0, Math.min(2500, Math.round(watts)));
    setVirtualTrainerWatts(clamped);
  }, []);

  const powerSamplesRef = useRef<PowerSample[]>([]);
  const targetMeterSmootherRef = useRef<TargetMeterSmootherState>(
    createTargetMeterSmootherState()
  );
  const [isTrainerSetupOpen, setIsTrainerSetupOpen] = useState<boolean>(false);

  // 1Hz Garmin FIT Activity Recorder + localStorage Backup Recovery + Rolling 5-FIT Vault
  const fitRecorderRef = useRef<FitRecorder>(new FitRecorder());
  const lastFitBackupFlushSecRef = useRef<number>(0);
  const [fitSummary, setFitSummary] = useState<FitSummaryStats>(() =>
    fitRecorderRef.current.getSummary()
  );
  const [savedFitBackup, setSavedFitBackup] = useState(() => loadFitBackupFromStorage());
  const [fitBackups, setFitBackups] = useState<FitBackupSummaryRecord[]>([]);
  const [activeFitBackupId, setActiveFitBackupId] = useState<string | null>(null);
  const [uploadingBackupId, setUploadingBackupId] = useState<string | null>(null);

  // Intervals.icu OAuth & Performance Sync State
  const [intervalsStatus, setIntervalsStatus] = useState<IntervalsStatus>({
    available: false,
    configured: false,
    connected: false,
    athlete: null,
    callbackUrl: null,
  });
  const [isSyncingIntervals, setIsSyncingIntervals] = useState<boolean>(false);
  const [intervalsFeedback, setIntervalsFeedback] = useState<{
    error?: string | null;
    warnings?: string[];
  }>({});

  // Strava VirtualRide OAuth & Upload State
  const [stravaStatus, setStravaStatus] = useState<StravaStatus>({
    available: false,
    configured: false,
    connected: false,
    athlete: null,
  });
  const [stravaFeedback, setStravaFeedback] = useState<{ error?: string | null }>({});
  const [uploadingStravaBackupId, setUploadingStravaBackupId] = useState<string | null>(null);
  const [stravaUploadPhase, setStravaUploadPhase] = useState<StravaUploadStage | null>(null);

  const refreshFitBackups = useCallback(async () => {
    try {
      const items = await listFitBackups();
      setFitBackups(items);
    } catch {
      // Ignore vault read failures
    }
  }, []);

  useEffect(() => {
    void refreshFitBackups();
    const unsubscribe = subscribeFitBackups(() => {
      void refreshFitBackups();
    });
    return unsubscribe;
  }, [refreshFitBackups]);

  const refreshIntervalsStatus = useCallback(async () => {
    const status = await fetchIntervalsStatus();
    setIntervalsStatus(status);
    return status;
  }, []);

  const refreshStravaStatus = useCallback(async () => {
    const status = await fetchStravaStatus();
    setStravaStatus(status);
    return status;
  }, []);

  useEffect(() => {
    if (!isTrainerSetupOpen) return;
    void refreshIntervalsStatus();
    void refreshStravaStatus();
  }, [isTrainerSetupOpen, refreshIntervalsStatus, refreshStravaStatus]);

  useEffect(() => {
    void refreshIntervalsStatus();
    void (async () => {
      const redirectResult = consumeStravaRedirectStatus();
      if (redirectResult.handled) {
        if (redirectResult.error) {
          setStravaFeedback({ error: redirectResult.error });
        } else {
          setStravaFeedback({});
        }
      }
      await refreshStravaStatus();
    })();
  }, [refreshIntervalsStatus, refreshStravaStatus]);

  const startFitRecordingForRide = useCallback(
    (
      route: CourseRoute,
      riderName: string,
      options?: {
        workoutTitle?: string;
        initialDistanceMeters?: number;
        initialElapsedSimSeconds?: number;
      }
    ) => {
      const resolvedWorkoutTitle =
        options?.workoutTitle ??
        (activeCareerSessionRef.current?.kind === 'training'
          ? activeCareerSessionRef.current.structuredWorkout?.name
          : undefined);
      const initialDistanceMeters = Math.max(0, options?.initialDistanceMeters ?? 0);
      const initialElapsedSimSeconds = Math.max(0, options?.initialElapsedSimSeconds ?? 0);
      fitRecorderRef.current.start({
        routeId: route.id,
        routeName: route.name,
        routeTotalDistanceMeters: route.totalDistanceKm * 1000,
        initialDistanceMeters,
        initialElapsedSimSeconds,
        trackPoints: route.gpxTrackPoints,
        ftpWatts: userPowerProfileRef.current.userCpWatts,
        riderName,
        bleState: bleStateRef.current,
        ...(resolvedWorkoutTitle ? { workoutTitle: resolvedWorkoutTitle } : {}),
      });
      lastFitBackupFlushSecRef.current = initialElapsedSimSeconds;
      setActiveFitBackupId(null);
      setFitSummary(fitRecorderRef.current.getSummary());
      void resolveRouteGpxTrackPoints(route).then((pts) => {
        if (pts && pts.length >= 2) {
          fitRecorderRef.current.setTrackPoints(pts);
        }
      });
    },
    []
  );

  const flushFitBackupToStorage = useCallback(() => {
    const session = fitRecorderRef.current.getSession();
    if (session && session.records.length > 0) {
      if (saveFitBackupToStorage(session)) {
        setSavedFitBackup(session);
      }
    }
  }, []);

  useEffect(() => {
    const onBeforeUnload = () => {
      const session = fitRecorderRef.current.getSession();
      if (session && session.records.length > 0) {
        saveFitBackupToStorage(session);
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Active Course Route State (persisted in IndexedDB via appHeavyStorage, defaulting to shipped courses in src/courses)
  const [activeRoute, setActiveRouteState] = useState<CourseRoute>(() => {
    try {
      const saved = appHeavyStorage.getItem(ACTIVE_ROUTE_STORAGE_KEY);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (
          isValidCourseRoute(parsed) &&
          (parsed.isCustom || DEFAULT_GPX_ROUTES.some((r) => r.id === parsed.id))
        ) {
          setActiveRoute(parsed);
          return parsed;
        }
        appHeavyStorage.removeItem?.(ACTIVE_ROUTE_STORAGE_KEY);
      }
    } catch {
      try {
        appHeavyStorage.removeItem?.(ACTIVE_ROUTE_STORAGE_KEY);
      } catch {}
    }
    const defaultRoute = DEFAULT_GPX_ROUTES[0] || getActiveRoute();
    setActiveRoute(defaultRoute);
    return defaultRoute;
  });
  const [savedRoutes, setSavedRoutes] = useState<CourseRoute[]>(() => loadSavedRoutes());
  const [isRouteEditorOpen, setIsRouteEditorOpen] = useState<boolean>(false);
  const [routeToEditInBuilder, setRouteToEditInBuilder] = useState<CourseRoute | null>(null);
  const [careerZ2CourseOverride, setCareerZ2CourseOverride] = useState<{
    eventId: string;
    route: CourseRoute;
  } | null>(null);
  const [careerZ2CoursePickerTarget, setCareerZ2CoursePickerTarget] = useState<{
    eventId: string;
    route: CourseRoute;
  } | null>(null);
  const [careerShootoutCourseOverride, setCareerShootoutCourseOverride] =
    useState<CourseRoute | null>(null);
  const [careerShootoutCoursePickerTarget, setCareerShootoutCoursePickerTarget] = useState<{
    route: CourseRoute;
  } | null>(null);
  const [teamShootoutHudSnapshot, setTeamShootoutHudSnapshot] =
    useState<TeamShootoutHudSnapshot | null>(null);

  // Stage Race (Tour) State & Persistence — 3 Shared Save Slots across Men's & Women's Tours
  const [savedTourSlots, setSavedTourSlots] = useState<StageRaceSaveSlots>(() =>
    loadStageRaceSlots()
  );
  const [pendingSlotReplacement, setPendingSlotReplacement] = useState<{
    mode: 'new-tour' | 'save-exit';
    saveData: StageRaceSaveData;
  } | null>(null);
  const [activeTourSave, setActiveTourSave] = useState<StageRaceSaveData | null>(null);
  const activeTourSaveRef = useRef<StageRaceSaveData | null>(null);
  const [savedSingleRides, setSavedSingleRides] = useState<SavedSingleRideData[]>(() =>
    loadSavedSingleRides()
  );
  const activeSavedSingleRideIdRef = useRef<string | null>(null);
  const activeRideMakeupRef = useRef<PelotonMakeup>('team');
  const [editingTourStageId, setEditingTourStageId] = useState<string | null>(null);
  const [pendingTourStageResult, setPendingTourStageResult] = useState<TourStageResult | null>(null);
  const [stageRaceTeamSelection, setStageRaceTeamSelection] = useState<StageRaceTeamSelection>(() =>
    loadSavedTeamSelectionForDivision(tourDivision, selectedPlayerRiderId)
  );
  const [worldChampTeamSelection, setWorldChampTeamSelection] = useState<StageRaceTeamSelection>(() =>
    buildDefaultWorldChampionshipsTeamSelection(selectedPlayerRiderId, tourDivision, 50)
  );
  const [groupRideSelection, setGroupRideSelection] = useState<GroupRideSelection>(() =>
    loadSavedGroupRideSelectionForDivision(tourDivision, selectedPlayerRiderId)
  );
  const [savedCustomTours, setSavedCustomTours] = useState<StageRaceDefinition[]>(() =>
    loadSavedStageRaces()
  );
  const [tourDraft, setTourDraft] = useState<StageRaceDefinition>(() =>
    getDefaultTourPresetForDivision(tourDivision)
  );

  // Season Mode State & Persistence (3 Save Slots)
  const [seasonSlots, setSeasonSlots] = useState<SeasonSaveSlots>(() => loadSeasonSlots());
  const seasonSlotsRef = useRef<SeasonSaveSlots>(seasonSlots);
  useEffect(() => {
    seasonSlotsRef.current = seasonSlots;
  }, [seasonSlots]);
  const [activeSeasonSlotIndex, setActiveSeasonSlotIndex] = useState<SeasonSlotIndex | null>(null);
  const activeSeasonSlotIndexRef = useRef<SeasonSlotIndex | null>(null);
  const classicSeasonSettledForSessionRef = useRef<boolean>(false);
  const [isSeasonSetupOpen, setIsSeasonSetupOpen] = useState<boolean>(false);
  const [isSeasonHubOpen, setIsSeasonHubOpen] = useState<boolean>(false);
  const [isSeasonSquadSelectOpen, setIsSeasonSquadSelectOpen] = useState<boolean>(false);
  const [seasonSquadSelection, setSeasonSquadSelection] = useState<StageRaceTeamSelection>(() =>
    buildDefaultStageRaceTeamSelection(selectedPlayerRiderId, tourDivision)
  );
  const [latestSeasonResultLog, setLatestSeasonResultLog] = useState<SeasonEventResultLog | null>(
    null
  );

  // Career Mode State & Persistence (3 Save Slots)
  const [careerSlots, setCareerSlots] = useState<CareerSaveSlots>(() => loadCareerSlots());
  const careerSlotsRef = useRef<CareerSaveSlots>(careerSlots);
  const [customRiderProfiles, setCustomRiderProfiles] = useState<CustomRiderProfile[]>(() =>
    backfillCustomRiderVaultFromCareerSlots(loadCareerSlots())
  );
  const [isRiderVaultOpen, setIsRiderVaultOpen] = useState<boolean>(false);
  useEffect(() => {
    careerSlotsRef.current = careerSlots;
    setCustomRiderProfiles(loadCustomRiderProfiles());
  }, [careerSlots]);
  const [activeCareerSlotIndex, setActiveCareerSlotIndex] = useState<CareerSlotIndex | null>(null);
  const activeCareerSlotIndexRef = useRef<CareerSlotIndex | null>(null);
  const [isCareerSetupOpen, setIsCareerSetupOpen] = useState<boolean>(false);
  const [careerSetupSlotIndex, setCareerSetupSlotIndex] = useState<CareerSlotIndex>(0);
  const [isCareerHubOpen, setIsCareerHubOpen] = useState<boolean>(false);
  const activeCareerSessionRef = useRef<
    | null
    | {
        kind: 'training';
        standalone?: boolean;
        slotIndex: CareerSlotIndex | null;
        eventId: string;
        type: TrainingSessionType;
        targetDurationMin: number;
        rodeWithTeamLeader: boolean;
        referenceCpWatts: number;
        targetMinW: number;
        targetMaxW: number;
        structuredWorkout?: ParsedStructuredWorkout;
        grantReconBuff?: boolean;
        useCompanionEscort: boolean;
        botErgEnabledDefault: boolean;
        useBotErgRacePack: boolean;
      }
    | {
        kind: 'race';
        slotIndex: CareerSlotIndex;
        scheduleItem: CareerScheduleItem;
        competitionMultiplier: 1 | 1.5 | 2 | 4;
        preRaceRatingRank: number;
        fieldSize: number;
        expectedRank: number;
        isStageRace: boolean;
      }
    | ActiveTeamShootoutSession
  >(null);
  const careerTrainingTrackerRef = useRef<TrainingTrackerState | null>(null);
  const careerDsTrackerRef = useRef<DsExecutionTrackerState | null>(null);
  const careerEscortStateRef = useRef<WorkoutEscortState | null>(null);
  const careerEscortModeRef = useRef<EscortFormationMode | null>(null);
  const careerBotErgStateRef = useRef<BotErgState | null>(null);
  const careerHudTimerRef = useRef<number>(0);
  const careerSettledForSessionRef = useRef<boolean>(false);
  const trainingControlModeRef = useRef<TrainingControlMode>('terrain');
  const [trainingControlMode, setTrainingControlMode] = useState<TrainingControlMode>('terrain');
  const manualErgWattsRef = useRef<number>(MANUAL_ERG_DEFAULT_WATTS);
  const [manualErgWatts, setManualErgWatts] = useState<number>(MANUAL_ERG_DEFAULT_WATTS);
  const botErgWorkoutOffsetWattsRef = useRef<number>(0);
  const [botErgWorkoutOffsetWatts, setBotErgWorkoutOffsetWatts] = useState<number>(0);
  const careerWorkoutErgEnabledRef = useRef<boolean>(false);
  const [careerWorkoutErgEnabled, setCareerWorkoutErgEnabled] = useState<boolean>(false);
  const careerWorkoutBiasPctRef = useRef<number>(100);
  const [careerWorkoutBiasPct, setCareerWorkoutBiasPct] = useState<number>(100);
  const [workoutBiasPulseKey, setWorkoutBiasPulseKey] = useState<number>(0);
  const workoutTargetOffsetWattsRef = useRef<number>(0);
  const [workoutTargetOffsetWatts, setWorkoutTargetOffsetWatts] = useState<number>(0);
  const workoutTimelineOffsetSecRef = useRef<number>(0);
  const [workoutElapsedHudSec, setWorkoutElapsedHudSec] = useState<number>(0);
  const careerWorkoutLastStepIdxRef = useRef<number>(-1);
  const careerWorkoutAutoLapStepIdxRef = useRef<number>(-1);
  const careerWorkoutLastErgWattsRef = useRef<number | null>(null);
  const careerWorkoutLastErgSentMsRef = useRef<number>(0);
  const careerWorkoutSampleRef = useRef<StructuredWorkoutSample | null>(null);
  const [careerWorkoutHudSample, setCareerWorkoutHudSample] =
    useState<StructuredWorkoutSample | null>(null);
  const [careerEscortHudMode, setCareerEscortHudMode] =
    useState<EscortFormationMode | null>(null);
  const [careerBotErgHudSnapshot, setCareerBotErgHudSnapshot] =
    useState<BotErgHudSnapshot | null>(null);
  const careerReconStepRef = useRef<ReconStepSample | null>(null);
  const [careerReconStepHud, setCareerReconStepHud] =
    useState<ReconStepSample | null>(null);
  const resumeCareerMidRaceRef = useRef<(() => void) | null>(null);
  const resumeCareerStageRaceRef = useRef<(() => void) | null>(null);
  const requestRideLaunchRef = useRef<((launch: PendingRideLaunch) => void) | null>(null);
  const [careerTrainingHudSnapshot, setCareerTrainingHudSnapshot] =
    useState<TrainingHudSnapshot | null>(null);
  const [careerDsHudSnapshot, setCareerDsHudSnapshot] =
    useState<CareerDsHudSnapshot | null>(null);
  const [latestCareerTrainingDebrief, setLatestCareerTrainingDebrief] =
    useState<CareerTrainingDebriefData | null>(null);
  const [latestCareerRaceDebrief, setLatestCareerRaceDebrief] =
    useState<CareerRaceDebriefData | null>(null);

  // Post-race & post-training cooldown state + snapshot refs
  const [cooldownState, setCooldownState] = useState<CooldownSessionState>(() =>
    createIdleCooldownState(userPowerProfile.userCpWatts)
  );
  const cooldownStateRef = useRef<CooldownSessionState>(cooldownState);
  const cooldownOriginRouteRef = useRef<CourseRoute | null>(null);
  const cooldownOriginalRidersRef = useRef<RiderState[] | null>(null);
  const cooldownOriginalFinishersRef = useRef<RaceFinisher[] | null>(null);
  const cooldownOriginalElapsedSecRef = useRef<number | null>(null);
  const cooldownPromptShownRef = useRef<boolean>(false);
  const cooldownWorkoutCompletedTriggeredRef = useRef<boolean>(false);
  const cooldownWorkoutWasCompletedRef = useRef<boolean>(false);
  const cooldownFitDistanceBaseRef = useRef<number>(0);
  const cooldownVirtualDistMRef = useRef<number>(0);
  const cooldownForwardStartDistMRef = useRef<number>(0);
  const workoutTurnaroundDistBaseRef = useRef<number>(0);
  const workoutTurnaroundCountRef = useRef<number>(0);

  const resetCooldownSession = useCallback(() => {
    threeRendererRef.current?.exitTeamBusCooldown();
    const idle = createIdleCooldownState(userPowerProfileRef.current.userCpWatts);
    cooldownStateRef.current = idle;
    setCooldownState(idle);
    cooldownOriginRouteRef.current = null;
    cooldownOriginalRidersRef.current = null;
    cooldownOriginalFinishersRef.current = null;
    cooldownOriginalElapsedSecRef.current = null;
    cooldownPromptShownRef.current = false;
    cooldownWorkoutCompletedTriggeredRef.current = false;
    cooldownWorkoutWasCompletedRef.current = false;
    cooldownFitDistanceBaseRef.current = 0;
    cooldownVirtualDistMRef.current = 0;
    cooldownForwardStartDistMRef.current = 0;
    workoutTurnaroundDistBaseRef.current = 0;
    workoutTurnaroundCountRef.current = 0;
  }, []);

  const handleSaveCustomTour = useCallback((customTour: StageRaceDefinition): string | undefined => {
    const res = upsertSavedStageRace(customTour);
    setSavedCustomTours(res.tours);
    return res.error;
  }, []);

  const handleDeleteCustomTour = useCallback((tourId: string) => {
    const remaining = deleteSavedStageRace(tourId);
    setSavedCustomTours(remaining);
  }, []);

  // Refresh all live React states from local storage after a Cloud Restore or Merge
  const hydrateReactStateFromCloudBundle = useCallback(
    (bundle: CloudSaveBundle) => {
      isHydratingFromCloudRef.current = true;
      try {
        applyCloudSaveBundleToLocalStorage(bundle);
        void flushAppStorageWrites();
        setSavedTourSlots(loadStageRaceSlots());
        const nextSeasonSlots = loadSeasonSlots();
        seasonSlotsRef.current = nextSeasonSlots;
        setSeasonSlots(nextSeasonSlots);
        const nextCareerSlots = loadCareerSlots();
        careerSlotsRef.current = nextCareerSlots;
        setCareerSlots(nextCareerSlots);
        setCustomRiderProfiles(backfillCustomRiderVaultFromCareerSlots(nextCareerSlots));
        setSavedSingleRides(loadSavedSingleRides());
        setTrainerRaceHistory(loadTrainerRaceHistory());
        invalidateSavedRoutesCache();
        setSavedRoutes(loadSavedRoutes());
        setSavedCustomTours(loadSavedStageRaces());

        const nextPower = loadUserPowerProfile();
        userPowerProfileRef.current = nextPower;
        setUserPowerProfile(nextPower);

        const nextDiv: TourDivision =
          bundle.preferences?.tourDivision === 'womens' ? 'womens' : 'mens';
        setTourDivision(nextDiv);
        setRosterVersion((v) => v + 1);
        const nextPlayerId = loadSavedPlayerRiderForDivision(nextDiv);
        setSelectedPlayerRiderId(nextPlayerId);
        setStageRaceTeamSelection(
          loadSavedTeamSelectionForDivision(nextDiv, nextPlayerId)
        );
        setGroupRideSelection(
          loadSavedGroupRideSelectionForDivision(nextDiv, nextPlayerId)
        );
        if (bundle.preferences?.activeCustomRoute) {
          setActiveRouteState(bundle.preferences.activeCustomRoute);
          setActiveRoute(bundle.preferences.activeCustomRoute);
        }
      } finally {
        isHydratingFromCloudRef.current = false;
      }
    },
    []
  );

  // Track whether local device saves currently differ from the last synced Drive hash
  const lastKnownLocalFingerprintRef = useRef<{
    revisionHash: string;
    isEmpty: boolean;
  }>({ revisionHash: '', isEmpty: true });
  const localSaveFingerprint = useMemo(() => {
    if (gameState === 'playing') {
      return lastKnownLocalFingerprintRef.current;
    }
    const localBundle = collectLocalCloudSaveBundle();
    const summary = summarizeCloudSaveBundle(localBundle);
    const next = { revisionHash: summary.revisionHash, isEmpty: summary.isEmpty };
    lastKnownLocalFingerprintRef.current = next;
    return next;
  }, [
    gameState,
    storageWriteSeq,
    savedTourSlots,
    seasonSlots,
    careerSlots,
    customRiderProfiles,
    rosterVersion,
    savedSingleRides,
    trainerRaceHistory,
    savedRoutes,
    savedCustomTours,
    userPowerProfile,
    tourDivision,
    selectedPlayerRiderId,
    stageRaceTeamSelection,
    groupRideSelection,
    activeRoute,
    lastCloudSyncedAt,
  ]);

  const hasPendingLocalChanges = Boolean(
    cloudUser &&
      !localSaveFingerprint.isEmpty &&
      localSaveFingerprint.revisionHash &&
      localSaveFingerprint.revisionHash !== lastSyncedHashRef.current
  );

  // Inspect Google Drive appDataFolder and automatically reconcile with local saves via 3-way tracking
  const reconcileWithGoogleDrive = useCallback(
    async (
      token: string,
      options?: {
        mode?: 'interactive' | 'background';
        keepalive?: boolean;
      }
    ) => {
      const isBackground = options?.mode === 'background';
      setIsCloudBusy(true);
      if (!isBackground) {
        setCloudSyncStatus('checking');
        setCloudStatusMessage('Checking your Google Drive appDataFolder…');
      }
      try {
        const localNow = collectLocalCloudSaveBundle();
        const localSummary = summarizeCloudSaveBundle(localNow);
        const lookup = await fetchCloudSaveFromDrive(token);

        setRemoteCloudFileId(lookup.fileId);
        remoteCloudFileIdRef.current = lookup.fileId;
        setRemoteCloudBundle(lookup.bundle);

        const remoteSummary = lookup.bundle
          ? summarizeCloudSaveBundle(lookup.bundle)
          : null;

        const plan = computeThreeWayCloudReconciliationPlan({
          localRevisionHash: localSummary.revisionHash,
          localIsEmpty: localSummary.isEmpty,
          remoteRevisionHash: remoteSummary ? remoteSummary.revisionHash : null,
          remoteIsEmpty: remoteSummary ? remoteSummary.isEmpty : true,
          lastSyncedHash: lastSyncedHashRef.current,
          autoMergeOnDiverge: true,
        });

        if (plan === 'noop-both-empty') {
          setCloudSyncStatus('synced');
          setCloudStatusMessage(
            autoBackupEnabledRef.current
              ? 'Connected to Google Drive. Automatic backups are active.'
              : 'Connected to Google Drive. Auto-backup is currently paused.'
          );
          return;
        }

        if (plan === 'noop-in-sync') {
          const now = Date.now();
          saveCloudSyncLocalMeta({
            lastSyncedHash: remoteSummary!.revisionHash,
            lastSyncedAt: now,
            driveFileId: lookup.fileId ?? undefined,
          });
          lastSyncedHashRef.current = remoteSummary!.revisionHash;
          setLastCloudSyncedAt(now);
          setCloudSyncStatus('synced');
          setCloudStatusMessage('This device is in sync with your Google Drive.');
          return;
        }

        if (plan === 'upload-local-initial' || plan === 'upload-local-ahead') {
          setCloudSyncStatus('syncing');
          setCloudStatusMessage(
            plan === 'upload-local-initial'
              ? 'Creating cloud backup in your Google Drive appDataFolder…'
              : 'Backing up latest saves to Google Drive…'
          );
          const uploaded = await uploadCloudSaveToDrive({
            accessToken: token,
            bundle: localNow,
            existingFileId: lookup.fileId ?? remoteCloudFileIdRef.current,
            keepalive: Boolean(options?.keepalive),
          });
          setRemoteCloudFileId(uploaded.fileId);
          remoteCloudFileIdRef.current = uploaded.fileId;
          setRemoteCloudBundle(uploaded.bundle);
          setLastCloudSyncedAt(uploaded.updatedAt);
          lastSyncedHashRef.current = uploaded.bundle.revisionHash;
          setCloudSyncStatus('synced');
          setCloudStatusMessage(
            plan === 'upload-local-initial'
              ? 'Initial cloud backup created in your Google Drive appDataFolder.'
              : 'Backed up latest saves to Google Drive.'
          );
          return;
        }

        if (plan === 'restore-remote-fresh' || plan === 'restore-remote-ahead') {
          setCloudSyncStatus('syncing');
          setCloudStatusMessage('Syncing newer saves from Google Drive…');
          hydrateReactStateFromCloudBundle(lookup.bundle!);
          const now = Date.now();
          saveCloudSyncLocalMeta({
            lastSyncedHash: remoteSummary!.revisionHash,
            lastSyncedAt: now,
            driveFileId: lookup.fileId ?? undefined,
          });
          lastSyncedHashRef.current = remoteSummary!.revisionHash;
          setLastCloudSyncedAt(now);
          setCloudSyncStatus('synced');
          setCloudStatusMessage(
            plan === 'restore-remote-fresh'
              ? 'Restored your saved career and settings from Google Drive.'
              : 'Synced newer updates from Google Drive onto this device.'
          );
          return;
        }

        // plan === 'merge-both': non-destructively combine both devices and upload
        setCloudSyncStatus('syncing');
        setCloudStatusMessage('Merging saves with Google Drive…');
        const merged = mergeCloudSaveBundles(localNow, lookup.bundle!);
        hydrateReactStateFromCloudBundle(merged);
        const uploaded = await uploadCloudSaveToDrive({
          accessToken: token,
          bundle: merged,
          existingFileId: lookup.fileId ?? remoteCloudFileIdRef.current,
          keepalive: Boolean(options?.keepalive),
        });
        setRemoteCloudFileId(uploaded.fileId);
        remoteCloudFileIdRef.current = uploaded.fileId;
        setRemoteCloudBundle(uploaded.bundle);
        setLastCloudSyncedAt(uploaded.updatedAt);
        lastSyncedHashRef.current = uploaded.bundle.revisionHash;
        setCloudSyncStatus('synced');
        setCloudStatusMessage(
          'Merged saves across devices and updated your Google Drive backup.'
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Cloud sync failed.';
        if (msg === 'AUTH_EXPIRED') {
          setCloudSyncStatus('needs-token');
          setIsReconnectBannerDismissed(false);
          setCloudStatusMessage(
            'Your Google Drive session expired. Click Reconnect Drive to resume automatic backups.'
          );
        } else {
          setCloudSyncStatus('error');
          setCloudStatusMessage(msg);
        }
      } finally {
        setIsCloudBusy(false);
      }
    },
    [hydrateReactStateFromCloudBundle]
  );

  // Single-flight background backup runner reused across state updates and page-hide flushes
  const reconcileRef = useRef(reconcileWithGoogleDrive);
  reconcileRef.current = reconcileWithGoogleDrive;
  if (!syncRunnerRef.current) {
    syncRunnerRef.current = createSingleFlightAsyncRunner(async () => {
      if (
        !cloudUserRef.current ||
        !autoBackupEnabledRef.current ||
        cloudIsPlayingRef.current ||
        cloudSyncStatusRef.current === 'offline-file'
      ) {
        keepaliveOnUnloadRef.current = false;
        return;
      }

      const currentLocal = collectLocalCloudSaveBundle();
      if (
        lastSyncedHashRef.current &&
        currentLocal.revisionHash === lastSyncedHashRef.current &&
        cloudSyncStatusRef.current === 'synced'
      ) {
        keepaliveOnUnloadRef.current = false;
        return;
      }

      const token = await getAccessToken();
      if (!token) {
        keepaliveOnUnloadRef.current = false;
        setCloudSyncStatus('needs-token');
        setIsReconnectBannerDismissed(false);
        setCloudStatusMessage(
          'Your Google Drive session expired. Click Reconnect Drive to resume automatic backups.'
        );
        return;
      }

      const useKeepalive = keepaliveOnUnloadRef.current;
      keepaliveOnUnloadRef.current = false;
      await reconcileRef.current(token, {
        mode: 'background',
        keepalive: useKeepalive,
      });
    });
  }

  // Subscribe to Firebase Auth state on mount + attempt silent Drive reconnect on reload
  useEffect(() => {
    if (isOfflineFileProtocol()) {
      setCloudSyncStatus('offline-file');
      return;
    }
    let cancelled = false;
    const unsubscribe = initAuth(
      (user, token) => {
        if (cancelled) return;
        const profile: GoogleAccountProfile = {
          uid: user.uid,
          displayName: user.displayName,
          email: user.email,
          photoURL: user.photoURL,
        };
        cloudUserRef.current = profile;
        setCloudUser(profile);
        setIsReconnectBannerDismissed(false);
        void reconcileRef.current(token, { mode: 'interactive' });
      },
      (user) => {
        if (cancelled) return;
        if (user) {
          const profile: GoogleAccountProfile = {
            uid: user.uid,
            displayName: user.displayName,
            email: user.email,
            photoURL: user.photoURL,
          };
          cloudUserRef.current = profile;
          setCloudUser(profile);
          // Preload GIS silently (no popup) so clicking Reconnect Drive can skip account/consent screens
          void preloadGoogleIdentityServices();

          setCloudSyncStatus('needs-token');
          setIsReconnectBannerDismissed(false);
          setCloudStatusMessage(
            autoBackupEnabledRef.current
              ? 'Signed in. Click Reconnect Drive to resume automatic backups in this session.'
              : 'Signed in. Auto-backup is paused; click Reconnect Drive when you want to sync.'
          );
        } else {
          cloudUserRef.current = null;
          setCloudUser(null);
          setRemoteCloudBundle(null);
          setCloudSyncStatus('signed-out');
          setCloudStatusMessage(null);
          setIsReconnectBannerDismissed(false);
        }
      }
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Listen to IndexedDB/localStorage save activity across all storage modules
  useEffect(() => {
    const unsubscribe = subscribeAppStorageWrites(() => {
      if (isHydratingFromCloudRef.current) return;
      setStorageWriteSeq((seq) => seq + 1);
    });
    return () => unsubscribe();
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    if (isOfflineFileProtocol()) return;
    setIsCloudBusy(true);
    setCloudStatusMessage(null);
    try {
      const existingUser = cloudUserRef.current;
      if (existingUser) {
        const gisResult = await reconnectDriveWithGis(existingUser.email);
        if (gisResult.accessToken) {
          setIsReconnectBannerDismissed(false);
          await reconcileWithGoogleDrive(gisResult.accessToken, { mode: 'interactive' });
          return;
        }
        if (gisResult.cancelled) {
          setCloudStatusMessage('Google Drive reconnect was cancelled.');
          return;
        }
      }
      const res = await googleSignIn();
      if (res) {
        const profile: GoogleAccountProfile = {
          uid: res.user.uid,
          displayName: res.user.displayName,
          email: res.user.email,
          photoURL: res.user.photoURL,
        };
        cloudUserRef.current = profile;
        setCloudUser(profile);
        setIsReconnectBannerDismissed(false);
        await reconcileWithGoogleDrive(res.accessToken, { mode: 'interactive' });
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or failed.';
      setCloudSyncStatus('error');
      setCloudStatusMessage(msg);
    } finally {
      setIsCloudBusy(false);
    }
  }, [reconcileWithGoogleDrive]);

  const handleGoogleSignOut = useCallback(async () => {
    setIsCloudBusy(true);
    try {
      await googleSignOut();
      cloudUserRef.current = null;
      setCloudUser(null);
      setRemoteCloudBundle(null);
      setCloudSyncStatus('signed-out');
      setCloudStatusMessage('Signed out of Google Drive sync.');
      setIsReconnectBannerDismissed(false);
    } finally {
      setIsCloudBusy(false);
    }
  }, []);

  const handleRefreshCloudFromDrive = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      setCloudSyncStatus('needs-token');
      setIsReconnectBannerDismissed(false);
      setCloudStatusMessage('Please reconnect Google Drive to check your cloud save.');
      return;
    }
    await reconcileWithGoogleDrive(token, { mode: 'interactive' });
  }, [reconcileWithGoogleDrive]);

  const handleUploadLocalToDrive = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      setCloudSyncStatus('needs-token');
      setIsReconnectBannerDismissed(false);
      setCloudStatusMessage('Please reconnect Google Drive before uploading.');
      return;
    }
    setIsCloudBusy(true);
    setCloudSyncStatus('syncing');
    setCloudStatusMessage('Uploading local saves to your Google Drive appDataFolder…');
    try {
      const localNow = collectLocalCloudSaveBundle();
      const uploaded = await uploadCloudSaveToDrive({
        accessToken: token,
        bundle: localNow,
        existingFileId: remoteCloudFileId,
      });
      setRemoteCloudFileId(uploaded.fileId);
      remoteCloudFileIdRef.current = uploaded.fileId;
      setRemoteCloudBundle(uploaded.bundle);
      setLastCloudSyncedAt(uploaded.updatedAt);
      lastSyncedHashRef.current = uploaded.bundle.revisionHash;
      setCloudSyncStatus('synced');
      setCloudStatusMessage('Uploaded this device’s saves to Google Drive.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to upload to Google Drive.';
      if (msg === 'AUTH_EXPIRED') {
        setCloudSyncStatus('needs-token');
        setIsReconnectBannerDismissed(false);
        setCloudStatusMessage('Session expired. Reconnect Google Drive to upload.');
      } else {
        setCloudSyncStatus('error');
        setCloudStatusMessage(msg);
      }
    } finally {
      setIsCloudBusy(false);
    }
  }, [remoteCloudFileId]);

  const handleRestoreFromDrive = useCallback(async () => {
    if (!remoteCloudBundle) return;
    setIsCloudBusy(true);
    try {
      hydrateReactStateFromCloudBundle(remoteCloudBundle);
      const now = Date.now();
      saveCloudSyncLocalMeta({
        lastSyncedHash: remoteCloudBundle.revisionHash,
        lastSyncedAt: now,
        driveFileId: remoteCloudFileId ?? undefined,
      });
      lastSyncedHashRef.current = remoteCloudBundle.revisionHash;
      setLastCloudSyncedAt(now);
      setCloudSyncStatus('synced');
      setCloudStatusMessage('Loaded your Google Drive cloud save onto this device.');
    } finally {
      setIsCloudBusy(false);
    }
  }, [remoteCloudBundle, remoteCloudFileId, hydrateReactStateFromCloudBundle]);

  const handleMergeLocalAndDrive = useCallback(async () => {
    if (!remoteCloudBundle) return;
    const token = await getAccessToken();
    if (!token) {
      setCloudSyncStatus('needs-token');
      setIsReconnectBannerDismissed(false);
      setCloudStatusMessage('Please reconnect Google Drive before merging.');
      return;
    }
    setIsCloudBusy(true);
    setCloudSyncStatus('syncing');
    setCloudStatusMessage('Merging local and Google Drive saves…');
    try {
      const localNow = collectLocalCloudSaveBundle();
      const merged = mergeCloudSaveBundles(localNow, remoteCloudBundle);
      hydrateReactStateFromCloudBundle(merged);
      const uploaded = await uploadCloudSaveToDrive({
        accessToken: token,
        bundle: merged,
        existingFileId: remoteCloudFileId,
      });
      setRemoteCloudFileId(uploaded.fileId);
      remoteCloudFileIdRef.current = uploaded.fileId;
      setRemoteCloudBundle(uploaded.bundle);
      setLastCloudSyncedAt(uploaded.updatedAt);
      lastSyncedHashRef.current = uploaded.bundle.revisionHash;
      setCloudSyncStatus('synced');
      setCloudStatusMessage(
        'Merged local and Google Drive saves and updated your cloud backup.'
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to merge cloud save.';
      if (msg === 'AUTH_EXPIRED') {
        setCloudSyncStatus('needs-token');
        setIsReconnectBannerDismissed(false);
        setCloudStatusMessage('Session expired. Reconnect Google Drive to merge.');
      } else {
        setCloudSyncStatus('error');
        setCloudStatusMessage(msg);
      }
    } finally {
      setIsCloudBusy(false);
    }
  }, [remoteCloudBundle, remoteCloudFileId, hydrateReactStateFromCloudBundle]);

  const handleDeleteDriveSave = useCallback(async () => {
    if (!remoteCloudFileId) return;
    const token = await getAccessToken();
    if (!token) {
      setCloudSyncStatus('needs-token');
      setIsReconnectBannerDismissed(false);
      setCloudStatusMessage('Please reconnect Google Drive before deleting.');
      return;
    }
    setIsCloudBusy(true);
    setCloudSyncStatus('syncing');
    try {
      await deleteCloudSaveFromDrive({
        accessToken: token,
        fileId: remoteCloudFileId,
      });
      setRemoteCloudFileId(null);
      remoteCloudFileIdRef.current = null;
      setRemoteCloudBundle(null);
      lastSyncedHashRef.current = null;
      setCloudSyncStatus('synced');
      setCloudStatusMessage(
        'Deleted cloud save from your Google Drive appDataFolder. Local saves were kept.'
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete cloud save.';
      setCloudSyncStatus('error');
      setCloudStatusMessage(msg);
    } finally {
      setIsCloudBusy(false);
    }
  }, [remoteCloudFileId]);

  const handleToggleAutoBackup = useCallback(
    (nextEnabled: boolean) => {
      saveAutoBackupEnabled(nextEnabled);
      autoBackupEnabledRef.current = nextEnabled;
      setAutoBackupEnabled(nextEnabled);
      if (!nextEnabled) {
        setCloudStatusMessage(
          'Automatic Google Drive backups paused on this browser. Manual sync stays available.'
        );
        return;
      }
      setCloudStatusMessage('Automatic Google Drive backups enabled.');
      if (!cloudUserRef.current) return;
      void (async () => {
        const token = await getAccessToken();
        if (token) {
          await reconcileRef.current(token, { mode: 'interactive' });
        } else {
          setCloudSyncStatus('needs-token');
          setIsReconnectBannerDismissed(false);
          setCloudStatusMessage(
            'Auto-backup enabled. Click Reconnect Drive to resume syncing.'
          );
        }
      })();
    },
    []
  );

  // Automatic background backup on any save change outside active live gameplay
  useEffect(() => {
    if (
      !cloudUser ||
      !autoBackupEnabled ||
      cloudSyncStatus !== 'synced' ||
      isCloudBusy ||
      gameState === 'playing' ||
      isHydratingFromCloudRef.current
    ) {
      return;
    }

    if (
      lastSyncedHashRef.current &&
      localSaveFingerprint.revisionHash === lastSyncedHashRef.current
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      void syncRunnerRef.current?.trigger();
    }, 1000);

    return () => window.clearTimeout(timer);
  }, [
    cloudUser,
    autoBackupEnabled,
    cloudSyncStatus,
    isCloudBusy,
    gameState,
    storageWriteSeq,
    localSaveFingerprint.revisionHash,
    savedTourSlots,
    seasonSlots,
    careerSlots,
    customRiderProfiles,
    rosterVersion,
    savedSingleRides,
    trainerRaceHistory,
    savedRoutes,
    savedCustomTours,
    userPowerProfile,
    tourDivision,
    selectedPlayerRiderId,
    stageRaceTeamSelection,
    groupRideSelection,
    activeRoute,
  ]);

  // Best-effort flush when tab goes hidden or unloads with unsynced local edits
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const flushIfDirty = () => {
      if (
        !cloudUserRef.current ||
        !autoBackupEnabledRef.current ||
        cloudIsPlayingRef.current ||
        cloudSyncStatusRef.current !== 'synced'
      ) {
        return;
      }
      const currentLocal = collectLocalCloudSaveBundle();
      if (
        lastSyncedHashRef.current &&
        currentLocal.revisionHash === lastSyncedHashRef.current
      ) {
        return;
      }
      void (async () => {
        const token = await getAccessToken();
        if (!token) return;
        keepaliveOnUnloadRef.current = true;
        void syncRunnerRef.current?.trigger();
      })();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushIfDirty();
      }
    };
    window.addEventListener('pagehide', flushIfDirty);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushIfDirty);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const handleChangeTourDivision = useCallback((nextDivision: TourDivision) => {
    try {
      localStorage.setItem(TOUR_DIVISION_STORAGE_KEY, nextDivision);
    } catch {}
    setTourDivision(nextDivision);
    const nextRiderId = loadSavedPlayerRiderForDivision(nextDivision);
    setSelectedPlayerRiderId(nextRiderId);
    setStageRaceTeamSelection(loadSavedTeamSelectionForDivision(nextDivision, nextRiderId));
    setWorldChampTeamSelection(
      buildDefaultWorldChampionshipsTeamSelection(nextRiderId, nextDivision, 50)
    );
    setGroupRideSelection(loadSavedGroupRideSelectionForDivision(nextDivision, nextRiderId));
    singleTeamSelectionRef.current = null;
    singleTeamJobsRef.current = {};
    groupRideSelectionRef.current = null;
    setTourDraft(getDefaultTourPresetForDivision(nextDivision));
    setSavedTourSlots(loadStageRaceSlots());
  }, []);

  const handleRiderDatabaseUpdated = useCallback(
    (updatedDivision: TourDivision) => {
      setRosterVersion((v) => v + 1);
      if (updatedDivision === tourDivision) {
        const nextRiderId = loadSavedPlayerRiderForDivision(updatedDivision);
        setSelectedPlayerRiderId(nextRiderId);
        setStageRaceTeamSelection(
          loadSavedTeamSelectionForDivision(updatedDivision, nextRiderId)
        );
        setWorldChampTeamSelection(
          buildDefaultWorldChampionshipsTeamSelection(nextRiderId, updatedDivision, 50)
        );
        setGroupRideSelection(
          loadSavedGroupRideSelectionForDivision(updatedDivision, nextRiderId)
        );
      }
    },
    [tourDivision]
  );

  // Mutable game simulation state held in ref for decoupled 60fps physics
  const simRef = useRef<{
    riders: RiderState[];
    groups: PelotonGroup[];
    commentary: RaceCommentary[];
    activeRadioAnnouncements: ActiveRadioAnnouncement[];
    elapsedSeconds: number;
    lastKomAnnounced: boolean;
    lastFinishAnnounced: boolean;
    allFinishedAnnounced: boolean;
    winnerFinishTime: number | null;
    finishers: RaceFinisher[];
    bannerCrossings: BannerCrossingRecord[];
    activeSectorId: string;
    tacticalStatusText: string;
    lastHarmonyZeroTime?: number;
    lastPassCommentaryTime?: number;
    pelotonChaseRadioState?: PelotonChaseRadioState;
    sprintTrainState: SprintTrainCoordinatorState;
    timingState: RaceTimingState;
    difficulty?: DifficultyLevel;
    final600Slowed?: boolean;
    feedStationsMeters: number[];
    announcedFeedStations: Set<number>;
    yellCooldownSec: number;
    paceCar: NeutralPaceCarState;
    chaingangState?: GroupChaingangState;
  }>((() => {
    const bootRiders = createInitialRiders();
    const bootRoute = getActiveRoute();
    return {
      riders: bootRiders,
      groups: [],
      difficulty: 'normal',
      commentary: [
        {
          id: 'c-start',
          timestampSec: 0,
          distanceKm: 0,
          message: 'The peloton rolls out behind the Commissaire Pace Car!',
          importance: 'normal',
        },
      ],
      activeRadioAnnouncements: [],
      elapsedSeconds: 0,
      lastKomAnnounced: false,
      lastFinishAnnounced: false,
      allFinishedAnnounced: false,
      winnerFinishTime: null,
      finishers: [],
      bannerCrossings: [],
      activeSectorId: 's1',
      tacticalStatusText: 'Drafting in the peloton',
      lastHarmonyZeroTime: -999,
      pelotonChaseRadioState: createPelotonChaseRadioState(),
      sprintTrainState: createSprintTrainCoordinatorState(),
      timingState: createRaceTimingState(),
      final600Slowed: false,
      feedStationsMeters: resolveCourseFeedStations(bootRoute).map((km) => km * 1000),
      announcedFeedStations: new Set<number>(),
      yellCooldownSec: 0,
      paceCar: createNeutralPaceCar(bootRiders, bootRoute.totalDistanceKm),
    };
  })());

  // UI state for reactive React rendering (throttled)
  const [playerState, setPlayerState] = useState<RiderState>(simRef.current.riders[0]);
  const [allRidersState, setAllRidersState] = useState<RiderState[]>(simRef.current.riders);
  const [groupsState, setGroupsState] = useState<PelotonGroup[]>([]);
  const [commentaryState, setCommentaryState] = useState<RaceCommentary[]>(simRef.current.commentary);
  const [activeRadioState, setActiveRadioState] = useState<ActiveRadioAnnouncement[]>(
    simRef.current.activeRadioAnnouncements
  );
  const [zoom, setZoom] = useState<number>(1.0);
  const [finishersState, setFinishersState] = useState<RaceFinisher[]>([]);
  const [yellCooldownSec, setYellCooldownSec] = useState<number>(0);
  const [elapsedSecondsState, setElapsedSecondsState] = useState<number>(0);
  const [paceCarState, setPaceCarState] = useState<NeutralPaceCarState>(simRef.current.paceCar);
  const startCountdownRef = useRef<StartCountdownState>(createIdleStartCountdownState('race'));
  const [startCountdownHud, setStartCountdownHud] = useState<StartCountdownState>(() =>
    createIdleStartCountdownState('race')
  );
  const pendingFitStartRef = useRef<{
    route: CourseRoute;
    riderName: string;
    initialDistanceMeters: number;
    initialElapsedSimSeconds: number;
  } | null>(null);
  const pendingStartErgWattsRef = useRef<{ targetWatts: number; stepIdx: number } | null>(null);
  const [showLiveFinishersOverlay, setShowLiveFinishersOverlay] = useState<boolean>(false);
  const [breakawayCoopSession, setBreakawayCoopSession] = useState<BreakawayCoopSessionState>(() =>
    createInitialBreakawayCoopSession()
  );
  const breakawayCoopSessionRef = useRef<BreakawayCoopSessionState>(
    createInitialBreakawayCoopSession()
  );
  const playerAttackAnnounceGateRef = useRef<PlayerAttackAnnounceTracker>(
    createPlayerAttackAnnounceTracker()
  );
  const [chassePatateSession, setChassePatateSession] = useState<ChassePatateSessionState>(() =>
    createInitialChassePatateSession()
  );
  const chassePatateSessionRef = useRef<ChassePatateSessionState>(
    createInitialChassePatateSession()
  );
  const [baroudeurSession, setBaroudeurSession] = useState<BaroudeurSessionState>(() =>
    createInitialBaroudeurSession()
  );
  const baroudeurSessionRef = useRef<BaroudeurSessionState>(
    createInitialBaroudeurSession()
  );

  const pushSimCommentary = useCallback((item: RaceCommentary, syncState = false) => {
    simRef.current.commentary.push(item);
    simRef.current.activeRadioAnnouncements = enqueueRadioAnnouncement(
      simRef.current.activeRadioAnnouncements,
      item
    );
    if (syncState) {
      setCommentaryState([...simRef.current.commentary]);
      setActiveRadioState([...simRef.current.activeRadioAnnouncements]);
    }
  }, []);

  const syncHudSnapshotFromSim = useCallback(() => {
    throttledUiTimerRef.current = 0;
    const latestRiders = simRef.current.riders;
    const player = latestRiders.find((r) => r.isPlayer);
    if (player) setPlayerState({ ...player });
    setAllRidersState([...latestRiders]);
    setGroupsState([...simRef.current.groups]);
    const latestCommentary = simRef.current.commentary;
    setCommentaryState((prev) =>
      prev.length === latestCommentary.length &&
      (prev.length === 0 ||
        prev[prev.length - 1]?.id === latestCommentary[latestCommentary.length - 1]?.id)
        ? prev
        : [...latestCommentary]
    );
    setActiveRadioState((prev) =>
      prev.length === 0 && simRef.current.activeRadioAnnouncements.length === 0
        ? prev
        : [...simRef.current.activeRadioAnnouncements]
    );
    const latestFinishers = simRef.current.finishers;
    setFinishersState((prev) =>
      prev.length === latestFinishers.length ? prev : [...latestFinishers]
    );
    setYellCooldownSec((prev) => {
      const next = simRef.current.yellCooldownSec;
      return Math.abs(prev - next) < 0.05 && next === 0 && prev === 0 ? prev : next;
    });
    setElapsedSecondsState((prev) => {
      const next = simRef.current.elapsedSeconds;
      return Math.floor(prev) === Math.floor(next) ? prev : next;
    });
    if (cooldownStateRef.current.phase === 'active') {
      const nextCdElapsed = cooldownStateRef.current.elapsedSec;
      setCooldownState((prev) =>
        prev.phase === 'active' && Math.floor(prev.elapsedSec) === Math.floor(nextCdElapsed)
          ? prev
          : { ...cooldownStateRef.current }
      );
    }
    setPaceCarState((prev) => {
      const cur = simRef.current.paceCar;
      if (!prev.active && !cur.active) return prev;
      return { ...cur };
    });
    setFitSummary((prev) => {
      const next = fitRecorderRef.current.getSummary();
      if (
        prev.sampleCount === next.sampleCount &&
        prev.lapCount === next.lapCount &&
        prev.durationSeconds === next.durationSeconds &&
        prev.currentLapAvgPowerWatts === next.currentLapAvgPowerWatts &&
        prev.currentLapDurationSeconds === next.currentLapDurationSeconds
      ) {
        return prev;
      }
      return next;
    });
    setBreakawayCoopSession((prev) => {
      const cur = breakawayCoopSessionRef.current;
      if (
        prev.inSmallGroup === cur.inSmallGroup &&
        prev.bannerVisible === cur.bannerVisible &&
        prev.activeChoice === cur.activeChoice &&
        prev.groupSize === cur.groupSize &&
        prev.groupHarmony === cur.groupHarmony &&
        prev.hasPullingDomestique === cur.hasPullingDomestique &&
        Math.ceil(prev.bannerRemainingSec) === Math.ceil(cur.bannerRemainingSec)
      ) {
        return prev;
      }
      return { ...cur };
    });
    setChassePatateSession((prev) => {
      const cur = chassePatateSessionRef.current;
      if (!prev.visible && !cur.visible && prev.phase === cur.phase) {
        return prev;
      }
      return { ...cur };
    });
    setBaroudeurSession((prev) => {
      const cur = baroudeurSessionRef.current;
      if (!prev.visible && !cur.visible && prev.phase === cur.phase) {
        return prev;
      }
      return { ...cur };
    });
    setChaingangHudState((prev) => {
      const cur = simRef.current.chaingangState;
      if (!cur) return prev ? null : prev;
      return { ...cur };
    });
  }, []);
  syncHudSnapshotRef.current = syncHudSnapshotFromSim;

  const canvas3DRef = useRef<HTMLCanvasElement | null>(null);
  const canvas3DOverlayRef = useRef<HTMLCanvasElement | null>(null);
  const threeRendererRef = useRef<ThreeSceneRenderer | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const selectedRiderIdRef = useRef<string>(selectedRiderId);
  selectedRiderIdRef.current = selectedRiderId;
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const gameStateRef = useRef(gameState);
  gameStateRef.current = gameState;

  const [hudVisible, setHudVisible] = useState<boolean>(true);
  const hudVisibleRef = useRef<boolean>(true);
  const [showFpsCounter, setShowFpsCounter] = useState<boolean>(() => loadShowFpsPref());
  const handleSetShowFpsCounter = useCallback((next: boolean) => {
    setShowFpsCounter(next);
    saveShowFpsPref(next);
  }, []);
  const [miniMapVisible, setMiniMapVisible] = useState<boolean>(() => loadMiniMapVisiblePref());
  const miniMapVisibleRef = useRef<boolean>(miniMapVisible);
  miniMapVisibleRef.current = miniMapVisible;
  const [miniMapOrientation, setMiniMapOrientation] = useState<MiniMapOrientationMode>(() =>
    loadMiniMapOrientationPref()
  );
  const [miniMapZoomMode, setMiniMapZoomMode] = useState<MiniMapZoomMode>(() =>
    loadMiniMapZoomPref()
  );
  const handleToggleMiniMapVisible = useCallback(() => {
    setMiniMapVisible((prev) => {
      const next = !prev;
      miniMapVisibleRef.current = next;
      saveMiniMapVisiblePref(next);
      return next;
    });
  }, []);
  const handleHideMiniMap = useCallback(() => {
    setMiniMapVisible(false);
    saveMiniMapVisiblePref(false);
  }, []);
  const handleToggleMiniMapOrientation = useCallback(() => {
    setMiniMapOrientation((prev) => {
      const next: MiniMapOrientationMode = prev === 'heading-up' ? 'north-up' : 'heading-up';
      saveMiniMapOrientationPref(next);
      return next;
    });
  }, []);
  const handleToggleMiniMapZoom = useCallback(() => {
    setMiniMapZoomMode((prev) => {
      const next: MiniMapZoomMode = prev === 'local' ? 'wide' : 'local';
      saveMiniMapZoomPref(next);
      return next;
    });
  }, []);
  const [showPerfProfiler, setShowPerfProfiler] = useState<boolean>(false);
  const showPerfProfilerRef = useRef<boolean>(showPerfProfiler);
  showPerfProfilerRef.current = showPerfProfiler;
  const getPerfProfilerSnapshot = useCallback(
    () => threeRendererRef.current?.getProfilerSnapshot() ?? null,
    []
  );
  const [racingLineDebugMode, setRacingLineDebugMode] = useState<RacingLineDebugMode>(0);
  const racingLineDebugModeRef = useRef<RacingLineDebugMode>(0);
  racingLineDebugModeRef.current = racingLineDebugMode;
  const getRacingLineDebugTelemetry = useCallback(
    () => threeRendererRef.current?.getRacingLineDebugTelemetry() ?? null,
    []
  );
  const [packSolver, setPackSolver] = useState<PackSolverVersion>(() => {
    try {
      if (typeof window === 'undefined') return 'v2';
      const raw = new URLSearchParams(window.location.search).get('packSolver');
      return raw?.trim().toLowerCase() === 'v1' ? 'v1' : 'v2';
    } catch {
      return 'v2';
    }
  });
  const packSolverRef = useRef<PackSolverVersion>(packSolver);
  packSolverRef.current = packSolver;
  const [hudHiddenToast, setHudHiddenToast] = useState<{ text: string; fading: boolean } | null>(null);
  const hudHiddenToastFadeTimerRef = useRef<number | null>(null);
  const hudHiddenToastClearTimerRef = useRef<number | null>(null);

  const [profileHeightPx, setProfileHeightPx] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(PROFILE_HEIGHT_STORAGE_KEY);
      if (saved !== null) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed)) {
          return clampProfileHeightPx(parsed);
        }
      }
    } catch {}
    return clampProfileHeightPx(PROFILE_HEIGHT_DEFAULT_PX);
  });
  const [isDraggingProfileHeight, setIsDraggingProfileHeight] = useState<boolean>(false);
  const profileDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const handleWindowResizeClamp = () => {
      setProfileHeightPx((prev) => clampProfileHeightPx(prev));
    };
    window.addEventListener('resize', handleWindowResizeClamp);
    return () => {
      window.removeEventListener('resize', handleWindowResizeClamp);
      profileDragCleanupRef.current?.();
      profileDragCleanupRef.current = null;
    };
  }, []);

  const handleProfileResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();

      profileDragCleanupRef.current?.();
      profileDragCleanupRef.current = null;

      const startY = e.clientY;
      const startHeight = profileHeightPx;
      let latestHeight = startHeight;
      setIsDraggingProfileHeight(true);

      const handleMove = (ev: PointerEvent) => {
        latestHeight = clampProfileHeightPx(startHeight + (startY - ev.clientY));
        setProfileHeightPx(latestHeight);
      };

      const finishDrag = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        profileDragCleanupRef.current = null;
        setIsDraggingProfileHeight(false);
        try {
          localStorage.setItem(PROFILE_HEIGHT_STORAGE_KEY, String(latestHeight));
        } catch {}
      };

      profileDragCleanupRef.current = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
    },
    [profileHeightPx]
  );

  const handleProfileResizeDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const resetPx = clampProfileHeightPx(PROFILE_HEIGHT_DEFAULT_PX);
    setProfileHeightPx(resetPx);
    try {
      localStorage.setItem(PROFILE_HEIGHT_STORAGE_KEY, String(resetPx));
    } catch {}
  }, []);

  const toggleHudVisibility = useCallback(() => {
    const next = !hudVisibleRef.current;
    hudVisibleRef.current = next;
    setHudVisible(next);
    threeRendererRef.current?.setHudVisible(next && gameStateRef.current !== 'title');

    if (hudHiddenToastFadeTimerRef.current !== null) {
      window.clearTimeout(hudHiddenToastFadeTimerRef.current);
      hudHiddenToastFadeTimerRef.current = null;
    }
    if (hudHiddenToastClearTimerRef.current !== null) {
      window.clearTimeout(hudHiddenToastClearTimerRef.current);
      hudHiddenToastClearTimerRef.current = null;
    }

    if (!next) {
      if (hudToastTimerRef.current !== null) {
        window.clearTimeout(hudToastTimerRef.current);
        hudToastTimerRef.current = null;
      }
      setHudToast(null);
      setHudHiddenToast({ text: 'HUD Hidden — Press H to show', fading: false });
      hudHiddenToastFadeTimerRef.current = window.setTimeout(() => {
        setHudHiddenToast((prev) => (prev ? { ...prev, fading: true } : null));
        hudHiddenToastFadeTimerRef.current = null;
      }, 1500);
      hudHiddenToastClearTimerRef.current = window.setTimeout(() => {
        setHudHiddenToast(null);
        hudHiddenToastClearTimerRef.current = null;
      }, 1800);
    } else {
      setHudHiddenToast(null);
      syncHudSnapshotFromSim();
    }
  }, [syncHudSnapshotFromSim]);

  const hasSecondaryRaceModalOpen =
    isLeaderboardOpen ||
    isStandaloneRouteSelectOpen ||
    isStandaloneRosterOpen ||
    isRiderDatabaseModalOpen ||
    isTrainerSetupOpen ||
    isRouteEditorOpen ||
    isPlayerGuideOpen ||
    isCloudSyncModalOpen ||
    isSavedRidesModalOpen ||
    isRaceHistoryOpen ||
    isPrivacyPolicyOpen ||
    isSettingsModalOpen;

  // Sync dataset.state on document.body for ultra mode and testing
  useEffect(() => {
    document.body.dataset.state = gameState;
  }, [gameState]);

  const prepareRouteWithDem = useCallback(async (route: CourseRoute): Promise<{ route: CourseRoute; stale: boolean }> => {
    routeDemSyncAbortRef.current?.abort();
    const controller = new AbortController();
    routeDemSyncAbortRef.current = controller;
    const seq = ++routeDemSyncSeqRef.current;

    let overlayVisible = false;
    let latestPct = 0;
    const showTimer = window.setTimeout(() => {
      if (routeDemSyncSeqRef.current !== seq || controller.signal.aborted) return;
      overlayVisible = true;
      setRouteDemSyncState({ courseName: route.name, progressPct: latestPct });
    }, 120);

    try {
      const aligned = await alignRouteElevationWithDem(route, {
        signal: controller.signal,
        onProgress: (pct) => {
          latestPct = pct;
          if (overlayVisible && routeDemSyncSeqRef.current === seq && !controller.signal.aborted) {
            setRouteDemSyncState({ courseName: route.name, progressPct: pct });
          }
        },
      });
      const stale = routeDemSyncSeqRef.current !== seq || controller.signal.aborted;
      return { route: aligned, stale };
    } catch {
      const stale = routeDemSyncSeqRef.current !== seq || controller.signal.aborted;
      return { route, stale };
    } finally {
      window.clearTimeout(showTimer);
      if (routeDemSyncSeqRef.current === seq) {
        setRouteDemSyncState(null);
      }
    }
  }, []);

  // Check URL params for ?autostart=1
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      void (async () => {
        const { route: aligned, stale } = await prepareRouteWithDem(activeRoute);
        if (!stale) startGame('all-rounder', undefined, aligned);
      })();
    }
  }, []);

  useEffect(() => {
    if (gameState === 'title') {
      const idle = createIdleStartCountdownState('race');
      startCountdownRef.current = idle;
      setStartCountdownHud(idle);
      pendingFitStartRef.current = null;
      pendingStartErgWattsRef.current = null;
    }
  }, [gameState]);

  const handleBeginStartCountdown = useCallback(() => {
    if (startCountdownRef.current.phase !== 'ready') return;
    const nextCountdown = beginStartCountdownFromReady(startCountdownRef.current);
    startCountdownRef.current = nextCountdown;
    setStartCountdownHud({ ...nextCountdown });
    soundManager.playStartCountdownBeep(nextCountdown.displaySecond);
  }, []);

  const commitActiveRaceSession = useCallback(
    (options: {
      player: RiderState;
      route: CourseRoute;
      isTrainerConnected: boolean;
      resetPlayerPhysiology: boolean;
      initialSimWatts: number;
      raceSessionId: string;
      trainerUsedInSession: boolean;
      hideLiveFinishersOverlay?: boolean;
      clearActiveSavedSingleRideId?: boolean;
      standingStart?: boolean;
      countdownMode?: StartCountdownMode;
    }) => {
      const {
        player,
        route,
        isTrainerConnected,
        resetPlayerPhysiology,
        initialSimWatts,
        raceSessionId,
        trainerUsedInSession,
        hideLiveFinishersOverlay = false,
        clearActiveSavedSingleRideId = false,
        standingStart = false,
        countdownMode = 'race',
      } = options;

      simSpeedRef.current = 1;
      setSimSpeed(1);
      postFinishAutoSpeedRef.current = createInitialPostFinishAutoSpeedState();
      postFinishAutoFastForwardActiveRef.current = false;
      setPostFinishAutoFastForwardActive(false);
      finishLineLookBackActiveRef.current = false;
      threeRendererRef.current?.setLookBack(false);
      player.isTrainerControlled = isTrainerConnected;
      player.controlMode = 'tactical';
      player.realTrainerWatts = isTrainerConnected
        ? bleStateRef.current.rawPowerWatts
        : undefined;
      if (resetPlayerPhysiology) {
        player.wPrimeBal = player.wPrimeMax;
        player.glycogenPercent =
          typeof player.startingGlycogenPct === 'number'
            ? Math.max(0, Math.min(100, Math.round(player.startingGlycogenPct * 1000) / 10))
            : player.glycogenPercent;
        player.totalWPrimeBurned = 0;
        player.isBonked = false;
        player.bonkTimer = 0;
      } else if (isTrainerConnected) {
        player.isBonked = false;
        player.bonkTimer = 0;
      }

      simPowerModeRef.current = 'ai-auto';
      setSimPowerMode('ai-auto');
      simTargetWattsRef.current = initialSimWatts;
      setSimTargetWatts(initialSimWatts);
      lastManualBonkWarnSecRef.current = -999;
      player.breakawayCoopChoice = undefined;

      const resetBreakawaySession = createInitialBreakawayCoopSession();
      breakawayCoopSessionRef.current = resetBreakawaySession;
      setBreakawayCoopSession(resetBreakawaySession);
      const resetChassePatate = createInitialChassePatateSession();
      chassePatateSessionRef.current = resetChassePatate;
      setChassePatateSession(resetChassePatate);
      const resetBaroudeur = createInitialBaroudeurSession();
      baroudeurSessionRef.current = resetBaroudeur;
      setBaroudeurSession(resetBaroudeur);
      playerAttackAnnounceGateRef.current = createPlayerAttackAnnounceTracker();

      const sim = simRef.current;
      if (standingStart) {
        stageRidersForStandingStart(sim.riders, isTrainerConnected);
      }
      let hasErgHold = Boolean(pendingStartErgWattsRef.current);
      if (
        !hasErgHold &&
        activeCareerSessionRef.current?.kind === 'training' &&
        careerWorkoutErgEnabledRef.current &&
        isTrainerConnected &&
        bleStateRef.current.supportsSimControl
      ) {
        const initTargetWatts =
          activeCareerSessionRef.current.structuredWorkout &&
          careerWorkoutSampleRef.current &&
          !careerWorkoutSampleRef.current.isComplete
            ? careerWorkoutSampleRef.current.targetWatts
            : manualErgWattsRef.current;
        pendingStartErgWattsRef.current = {
          targetWatts: initTargetWatts,
          stepIdx: careerWorkoutSampleRef.current?.activeStep?.index ?? -1,
        };
        careerWorkoutLastStepIdxRef.current = -1;
        careerWorkoutLastErgWattsRef.current = null;
        careerWorkoutLastErgSentMsRef.current = 0;
        void bluetoothCyclingManager.exitErgMode();
        hasErgHold = true;
      }
      const readyCountdown = createReadyStartCountdownState({
        mode: countdownMode,
        hasStructuredErgHold: hasErgHold,
        preserveStandingZero: standingStart,
      });
      startCountdownRef.current = readyCountdown;
      setStartCountdownHud(readyCountdown);
      pendingFitStartRef.current = {
        route,
        riderName: player.name,
        initialDistanceMeters: Math.max(0, player.distance),
        initialElapsedSimSeconds: Math.max(0, sim.elapsedSeconds),
      };

      setPlayerState({ ...player });
      setAllRidersState([...sim.riders]);
      setGroupsState(sim.groups);
      setCommentaryState([...sim.commentary]);
      setActiveRadioState([...sim.activeRadioAnnouncements]);
      setFinishersState([...sim.finishers]);
      setYellCooldownSec(sim.yellCooldownSec);
      setElapsedSecondsState(sim.elapsedSeconds);
      setPaceCarState({ ...sim.paceCar });
      if (hideLiveFinishersOverlay) {
        setShowLiveFinishersOverlay(false);
      }
      setSelectedRiderId(player.id);
      powerSamplesRef.current = [];
      resetTargetMeterSmootherState(targetMeterSmootherRef.current);
      raceSessionIdRef.current = raceSessionId;
      trainerUsedInSessionRef.current = trainerUsedInSession;
      setLatestHistoryReceipt(null);
      if (clearActiveSavedSingleRideId) {
        activeSavedSingleRideIdRef.current = null;
      }
      setPendingRideLaunch(null);
      pendingBriefingSnapshotRef.current = null;
      setIsSavedRidesModalOpen(false);
      setIsRaceHistoryOpen(false);
      setIsTrainingCourseOverrideOpen(false);
      setWizardFlow('none');
      setWizardStep('none');
      setBriefingContext(null);
      setGameState('playing');
    },
    []
  );

  const startGame = useCallback(
    (
      optionsOrArchetype?:
        | {
            archetype?: RiderArchetype;
            playerRiderId?: string;
            route?: CourseRoute;
            pelotonSize?: number;
            makeup?: PelotonMakeup;
            difficulty?: DifficultyLevel;
            customTeamSelection?: StageRaceTeamSelection;
            groupRideSelection?: GroupRideSelection;
            stageJobs?: Record<string, StageJob>;
          }
        | RiderArchetype,
      playerRiderIdOverride?: string,
      routeOverride?: CourseRoute
    ) => {
      let riderId = selectedPlayerRiderId;
      let route = activeRoute;
      let size = pelotonSize;
      let makeup: PelotonMakeup = competitorMakeup;
      let diff: DifficultyLevel = difficulty;
      let customSel: StageRaceTeamSelection | undefined;
      let groupSel: GroupRideSelection | undefined;
      let stageJobs: Record<string, StageJob> | undefined;

      if (typeof optionsOrArchetype === 'string') {
        if (playerRiderIdOverride) riderId = playerRiderIdOverride;
        if (routeOverride) route = routeOverride;
      } else if (optionsOrArchetype && typeof optionsOrArchetype === 'object') {
        if (optionsOrArchetype.playerRiderId) riderId = optionsOrArchetype.playerRiderId;
        if (optionsOrArchetype.route) route = optionsOrArchetype.route;
        if (typeof optionsOrArchetype.pelotonSize === 'number') size = optionsOrArchetype.pelotonSize;
        if (optionsOrArchetype.makeup) makeup = optionsOrArchetype.makeup;
        if (optionsOrArchetype.difficulty) {
          diff = optionsOrArchetype.difficulty;
          setDifficulty(diff);
        }
        customSel = optionsOrArchetype.customTeamSelection;
        groupSel = optionsOrArchetype.groupRideSelection;
        stageJobs = optionsOrArchetype.stageJobs;
      }

      if (routeOverride) {
        route = routeOverride;
      }
      setActiveRoute(route);
      setActiveRouteState(route);
      resetCooldownSession();
      setActiveTourSave(null);
      activeTourSaveRef.current = null;
      activeSavedSingleRideIdRef.current = null;
      activeRideMakeupRef.current = makeup;
      setPendingTourStageResult(null);

      const raceDivision: TourDivision =
        customSel?.division ||
        groupSel?.division ||
        (riderId ? inferDivisionFromRiderId(riderId) : tourDivision);
      const routeBanners = resolveRouteBanners(route);
      let initial: RiderState[];
      if (makeup === 'team') {
        let resolvedTeamSel =
          customSel ||
          singleTeamSelectionRef.current ||
          buildDefaultStageRaceTeamSelection(riderId, raceDivision, undefined, route, false);
        if (
          activeSeasonSlotIndexRef.current !== null &&
          !resolvedTeamSel.seasonContext
        ) {
          const activeSeason =
            seasonSlotsRef.current[activeSeasonSlotIndexRef.current];
          if (activeSeason) {
            resolvedTeamSel = {
              ...resolvedTeamSel,
              seasonContext: buildSeasonSelectionContext(activeSeason),
            };
          }
        }
        const singleRaceUciCategory = resolveUciRaceCategory({
          uciCategory: route.uciCategory ?? resolvedTeamSel.uciCategory,
          id: route.id,
          name: route.name,
          stageCount: 1,
        });
        resolvedTeamSel = {
          ...resolvedTeamSel,
          uciCategory: singleRaceUciCategory,
          isStageRace: false,
        };
        singleTeamSelectionRef.current = resolvedTeamSel;
        initial = createCustomTeamPeloton(resolvedTeamSel, raceDivision, {
          route,
          uciCategory: singleRaceUciCategory,
          isStageRace: false,
        });
        const jobsToApply = stageJobs || singleTeamJobsRef.current;
        singleTeamJobsRef.current = jobsToApply;
        applyStageJobsToPeloton(initial, jobsToApply, route, undefined, routeBanners, {
          isStageRace: false,
          uciCategory: singleRaceUciCategory,
        });
        applyPreRaceSprintTrainSelectionToSquad(
          initial,
          resolvedTeamSel.protectedSprinterId,
          resolvedTeamSel.leadOutOrderIds,
          resolvedTeamSel.sprintTrainIncludedIds
        );
        setPlayerTeamOrder('sit-in');
        playerTeamOrderRef.current = 'sit-in';
        hasExplicitPlayerTeamOrderRef.current = false;
        resetTeamTacticsContextState(teamTacticsContextRef.current);
        autonomousDsStateRef.current = createInitialAutonomousDsState('sit-in');
        domestiquePilotStateRef.current = createInitialDomestiquePilotState();
      } else if (makeup === 'world-championships') {
        const clampedWorldSize = clampWorldChampionshipsPelotonSize(
          customSel?.worldChampPelotonSize ?? size,
          raceDivision
        );
        const resolvedWorldSel =
          customSel ||
          worldChampSelectionRef.current ||
          buildDefaultWorldChampionshipsTeamSelection(
            riderId,
            raceDivision,
            clampedWorldSize,
            route
          );
        worldChampSelectionRef.current = {
          ...resolvedWorldSel,
          worldChampPelotonSize: clampedWorldSize,
          uciCategory: 'worldtour',
          isStageRace: false,
        };
        initial = createWorldChampionshipsPeloton(
          worldChampSelectionRef.current,
          clampedWorldSize,
          raceDivision,
          route
        );
        const jobsToApply = stageJobs || worldChampJobsRef.current;
        worldChampJobsRef.current = jobsToApply;
        applyStageJobsToPeloton(initial, jobsToApply, route, undefined, routeBanners, {
          isStageRace: false,
          uciCategory: 'worldtour',
        });
        applyPreRaceSprintTrainSelectionToSquad(
          initial,
          worldChampSelectionRef.current.protectedSprinterId,
          worldChampSelectionRef.current.leadOutOrderIds,
          worldChampSelectionRef.current.sprintTrainIncludedIds
        );
        setPlayerTeamOrder('sit-in');
        playerTeamOrderRef.current = 'sit-in';
        hasExplicitPlayerTeamOrderRef.current = false;
        resetTeamTacticsContextState(teamTacticsContextRef.current);
        autonomousDsStateRef.current = createInitialAutonomousDsState('sit-in');
        domestiquePilotStateRef.current = createInitialDomestiquePilotState();
      } else if (makeup === 'group-ride') {
        const resolvedGroupSel =
          groupSel ||
          groupRideSelectionRef.current ||
          buildDefaultGroupRideSelection(riderId, raceDivision);
        groupRideSelectionRef.current = resolvedGroupSel;
        initial = createConfiguredPeloton({
          playerRiderId: resolvedGroupSel.playerRiderId || riderId,
          pelotonSize: resolvedGroupSel.riderIds.length,
          makeup: 'group-ride',
          division: raceDivision,
          groupRideRiderIds: resolvedGroupSel.riderIds,
        });
        const useBotErgStart = Boolean(
          activeCareerSessionRef.current?.kind === 'training' &&
            activeCareerSessionRef.current.type === 'z2_group' &&
            activeCareerSessionRef.current.botErgEnabledDefault
        );
        const startGroupOrder: TeamOrder = useBotErgStart ? 'work' : GROUP_RIDE_DEFAULT_ORDER;
        setPlayerTeamOrder(startGroupOrder);
        playerTeamOrderRef.current = startGroupOrder;
        hasExplicitPlayerTeamOrderRef.current = false;
        resetTeamTacticsContextState(teamTacticsContextRef.current);
        autonomousDsStateRef.current = createInitialAutonomousDsState('sit-in');
        domestiquePilotStateRef.current = createInitialDomestiquePilotState();
      } else if (activeCareerSessionRef.current?.kind === 'team_shootout') {
        const shootoutSess = activeCareerSessionRef.current;
        const cSlot = careerSlotsRef.current[shootoutSess.slotIndex];
        const baseRoster = getDefaultRosterForDivision(raceDivision);
        const liveRoster = cSlot
          ? materializeWorldRoster(baseRoster, cSlot.worldRosterOverlay, cSlot)
          : baseRoster;
        const shootoutSquad = cSlot
          ? liveRoster.filter((r) => r.team === cSlot.currentTeam)
          : liveRoster.filter((r) => shootoutSess.predictions.some((p) => p.riderId === r.id));
        resetTeamTacticsContextState(teamTacticsContextRef.current);
        initial = buildShootoutRiderStates({
          squad: shootoutSquad,
          playerRiderId: shootoutSess.predictions.find((p) => p.isPlayer)?.riderId ?? riderId,
          predictions: shootoutSess.predictions,
          division: raceDivision,
        });
        setPlayerTeamOrder('sit-in');
        playerTeamOrderRef.current = 'sit-in';
        hasExplicitPlayerTeamOrderRef.current = false;
        autonomousDsStateRef.current = createInitialAutonomousDsState('sit-in');
        domestiquePilotStateRef.current = createInitialDomestiquePilotState();
      } else {
        resetTeamTacticsContextState(teamTacticsContextRef.current);
        initial = createConfiguredPeloton({
          playerRiderId: riderId,
          pelotonSize: size,
          makeup,
          division: raceDivision,
        });
      }

      // Apply Season physiology fatigue penalty if launching a Season Classic or Monument
      if (activeSeasonSlotIndexRef.current !== null) {
        const activeSeason = seasonSlotsRef.current[activeSeasonSlotIndexRef.current];
        if (activeSeason) {
          applySeasonFatigueToRiders(initial, activeSeason.fatiguedRiderIds);
        }
      }
      classicSeasonSettledForSessionRef.current = false;
      setLatestSeasonResultLog(null);
      careerSettledForSessionRef.current = false;
      careerHudTimerRef.current = 0;
      setLatestCareerTrainingDebrief(null);
      setLatestCareerRaceDebrief(null);
      if (activeCareerSessionRef.current && activeCareerSessionRef.current.slotIndex !== null) {
        const cSlot = careerSlotsRef.current[activeCareerSessionRef.current.slotIndex];
        const pInit = initial.find((r) => r.isPlayer);
        if (cSlot && pInit && cSlot.activeJerseys.length > 0 && activeCareerSessionRef.current.kind === 'race') {
          const activeWorld = cSlot.activeJerseys.find((j) => j.type === 'world');
          const activeNat = cSlot.activeJerseys.find((j) => j.type === 'national');
          if (activeWorld) {
            pInit.jerseyColor = '#FFFFFF';
            pInit.accentColor = '#00E5FF';
          } else if (activeNat) {
            pInit.jerseyColor = '#FFD700';
            pInit.accentColor = '#121824';
          }
        }
        if (
          activeCareerSessionRef.current.kind === 'race' &&
          !activeCareerSessionRef.current.isStageRace &&
          careerDsTrackerRef.current &&
          pInit
        ) {
          const protectedLeader = resolveProtectedLeaderRider(
            initial,
            pInit.team,
            careerDsTrackerRef.current.protectedLeaderId,
            careerDsTrackerRef.current.protectedLeaderRole
          );
          const objectives = computeCareerRaceObjectivesForPeloton({
            route,
            riders: initial,
            player: pInit,
            protectedLeader,
            role: careerDsTrackerRef.current.role,
            stageJob: careerDsTrackerRef.current.stageJob,
            division: raceDivision,
            isSoloEntry: activeCareerSessionRef.current.scheduleItem.kind === 'nationals',
          });
          careerDsTrackerRef.current = {
            ...careerDsTrackerRef.current,
            protectedLeaderId:
              careerDsTrackerRef.current.protectedLeaderId ?? protectedLeader?.id ?? null,
            protectedLeaderTargetRank: objectives.protectedLeaderTargetRank,
            protectedLeaderGoalLabel: objectives.protectedLeaderGoalLabel,
            releaseDistanceKm: objectives.releaseDistanceKm,
            releaseLandmarkLabel: objectives.releaseLandmarkLabel,
            releaseShortLabel: objectives.releaseShortLabel,
          };
          setCareerDsHudSnapshot(buildCareerDsHudSnapshot(careerDsTrackerRef.current));
        }
      }

      const player = initial.find((r) => r.isPlayer) || initial[0];
      const isGroupRideStart = makeup === 'group-ride';
      const resolvedGroupSelStart = isGroupRideStart
        ? groupSel || groupRideSelectionRef.current
        : undefined;
      const isCareerEscortStart = Boolean(
        isGroupRideStart &&
          activeCareerSessionRef.current?.kind === 'training' &&
          activeCareerSessionRef.current.useCompanionEscort
      );
      const isCareerBotErgStart = Boolean(
        isGroupRideStart &&
          activeCareerSessionRef.current?.kind === 'training' &&
          activeCareerSessionRef.current.useBotErgRacePack
      );
      if (isCareerBotErgStart) {
        for (const r of initial) {
          r.botErgRacePackMode = true;
          r.chaingangPhase = undefined;
          r.pacelinePhase = undefined;
          r.pacelineLaneTargetM = undefined;
          r.pacelineRotationState = undefined;
          r.escortLaneTargetM = undefined;
          r.botErgClockSec = 0;
          r.botErgTargetDepthM = undefined;
        }
      } else {
        for (const r of initial) {
          r.botErgRacePackMode = false;
          r.botErgTargetPctCp = undefined;
          r.botErgClockSec = undefined;
          r.botErgTargetDepthM = undefined;
        }
      }
      const isChaingangStart =
        isGroupRideStart &&
        !isCareerEscortStart &&
        !isCareerBotErgStart &&
        (resolvedGroupSelStart?.trainingStyle || 'paceline') === 'chaingang' &&
        initial.length >= CHAINGANG_MIN_RIDERS;
      const startChaingangIntensity: ChaingangIntensity =
        resolvedGroupSelStart?.chaingangIntensity || CHAINGANG_DEFAULT_INTENSITY;
      let initialChaingangState: GroupChaingangState | undefined;
      if (isChaingangStart) {
        setChaingangIntensity(startChaingangIntensity);
        chaingangIntensityRef.current = startChaingangIntensity;
        initialChaingangState = initChaingangState(
          initial,
          startChaingangIntensity,
          route.sectors[0]?.avgGradient ?? 0
        );
        setChaingangHudState({ ...initialChaingangState });
      } else if (
        isGroupRideStart &&
        !isCareerEscortStart &&
        !isCareerBotErgStart &&
        initial.length >= 2
      ) {
        initialChaingangState = initTrainingPacelineState(
          initial,
          groupRidePullDurationRef.current,
          playerTeamOrderRef.current,
          route.sectors[0]?.avgGradient ?? 0
        );
        setChaingangHudState({ ...initialChaingangState });
      } else {
        setChaingangHudState(null);
      }

      const initialTimingState = createRaceTimingState();
      seedRaceTimingFromRiders(initialTimingState, initial, 0);
      const initialGroups = clusterGroupsWithHysteresis(initialTimingState, initial, [], 0, null);
      if (initialChaingangState) {
        for (const g of initialGroups) {
          g.chaingangState = initialChaingangState;
        }
      }
      resetRaceCommentCooldowns(initial, 0);
      if (!isCareerBotErgStart) {
        updateGroupPacelines(
          initialGroups,
          initial,
          0,
          playerTeamOrderRef.current,
          groupRidePullDurationRef.current
        );
      }
      updateTacticalLanes(initial, initialGroups);

      const feedStationsKm = resolveCourseFeedStations(route);
      const feedStationsMeters = feedStationsKm.map((km) => km * 1000);
      const routeNutrition = analyzeRouteNutrition(route);
      const nutritionNote =
        feedStationsKm.length > 0
          ? `1 starting gel + ${feedStationsKm.length} Feed Zone${feedStationsKm.length > 1 ? 's' : ''} (${feedStationsKm.map((k) => `${k.toFixed(1)}km`).join(', ')})`
          : '1 starting gel (short course — no Feed Zones)';

      const isTrainerConnectedAtStart = bleStateRef.current.trainerStatus === 'connected';
      const initialPaceCar = isGroupRideStart
        ? createInactiveNeutralPaceCar()
        : createNeutralPaceCar(initial, route.totalDistanceKm, { standingStart: true });
      const neutralRolloutNote =
        !isGroupRideStart && initialPaceCar.active && initialPaceCar.neutralEndMeters > 0
          ? ` Neutralized rollout behind the 65kg Pace Car (200W→300W) for ${(initialPaceCar.neutralEndMeters / 1000).toFixed(2)}km to KM 0.`
          : '';
      const groupPullLabel = formatGroupRidePullDuration(groupRidePullDurationRef.current);
      simSpeedRef.current = 1;
      setSimSpeed(1);

      const uniqueWorldNationCount =
        makeup === 'world-championships'
          ? new Set(initial.map((r) => (r.nationality || '').toUpperCase())).size
          : 0;
      const nationalChampCountryName =
        makeup === 'national-championships'
          ? getNationalTeamDisplayName(player.nationality || '')
          : '';
      const nationalChampFlag =
        makeup === 'national-championships'
          ? getCountryFlag(player.nationality || '')
          : '';

      const startAnnouncement: RaceCommentary = {
        id: `c-start-${Date.now()}`,
        timestampSec: 0,
        distanceKm: 0,
        message: isChaingangStart
          ? `🔄 Chaingang Mode ("through-and-off") rolls out! ${initial.length} ${player.team || 'team'} riders rotating right/left on ${route.name} (${route.totalDistanceKm}km). Intensity: [${getChaingangIntensityMeta(startChaingangIntensity).shortcut}] ${getChaingangIntensityMeta(startChaingangIntensity).label}.`
          : isGroupRideStart
          ? `🤝 Team Group Ride rolls out! ${initial.length} ${player.team || 'team'} ${initial.length === 1 ? 'rider' : 'riders'} rotating ${groupPullLabel} pulls on ${route.name} (${route.totalDistanceKm}km, ${route.totalAscentMeters}m D+). Start pace: [1] Warmup / Cooldown (matches your speed).`
          : makeup === 'world-championships'
          ? `🌈 World Championships roll out! ${initial.length} riders across ${uniqueWorldNationCount} national teams — ${player.name} leads ${getCountryFlag(player.nationality || '')} ${player.team} on ${route.name} (${route.totalDistanceKm}km, ${route.totalAscentMeters}m D+) [${diff.toUpperCase()}].${neutralRolloutNote} Nutrition: ${nutritionNote}.`
          : makeup === 'national-championships'
          ? `🥇 ${nationalChampFlag} ${nationalChampCountryName} National Championships! ${initial.length} independent ${nationalChampCountryName} pros including ${player.name} battle on ${route.name} (${route.totalDistanceKm}km, ${route.totalAscentMeters}m D+) [${diff.toUpperCase()}].${neutralRolloutNote} Nutrition: ${nutritionNote}.`
          : `Neutralized start! ${initial.length} WorldTour riders including ${player.name} (${player.phenotype}) roll out on ${route.name} (${route.totalDistanceKm}km, ${route.totalAscentMeters}m D+, est. ${formatDurationMinutes(routeNutrition.expectedMinutes)}) [${diff.toUpperCase()}].${neutralRolloutNote} Nutrition: ${nutritionNote}.`,
        importance: 'normal',
      };

      simRef.current = {
        riders: initial,
        groups: initialGroups,
        difficulty: diff,
        commentary: [startAnnouncement],
        activeRadioAnnouncements: enqueueRadioAnnouncement([], startAnnouncement),
        elapsedSeconds: 0,
        lastKomAnnounced: false,
        lastFinishAnnounced: false,
        allFinishedAnnounced: false,
        winnerFinishTime: null,
        finishers: [],
        bannerCrossings: [],
        activeSectorId: route.sectors[0]?.id || 's1',
        tacticalStatusText: isTrainerConnectedAtStart
          ? 'Smart Trainer SIM Mode Active'
          : isGroupRideStart
          ? 'Group Ride Paceline (1x)'
          : 'AI Simulation Mode (1x)',
        lastHarmonyZeroTime: -999,
        pelotonChaseRadioState: createPelotonChaseRadioState(),
        sprintTrainState: createSprintTrainCoordinatorState(),
        timingState: initialTimingState,
        final600Slowed: false,
        feedStationsMeters,
        announcedFeedStations: new Set<number>(),
        yellCooldownSec: 0,
        paceCar: initialPaceCar,
        chaingangState: initialChaingangState,
      };

      commitActiveRaceSession({
        player,
        route,
        isTrainerConnected: isTrainerConnectedAtStart,
        resetPlayerPhysiology: true,
        initialSimWatts: Math.round(player.criticalPower * 0.75),
        raceSessionId: `single-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        trainerUsedInSession: isTrainerConnectedAtStart,
        hideLiveFinishersOverlay: true,
        standingStart: true,
        countdownMode: isGroupRideStart ? 'ride' : 'race',
      });
    },
    [
      activeRoute,
      selectedPlayerRiderId,
      pelotonSize,
      competitorMakeup,
      difficulty,
      tourDivision,
      commitActiveRaceSession,
    ]
  );

  const hydrateCareerEphemeralRoster = useCallback(
    (career: CareerSaveState, reconBuffActive: boolean) => {
      const tourDiv = toTourDivision(career.division);
      const baseRoster = getDefaultRosterForDivision(tourDiv);
      const effectiveCareer: CareerSaveState = reconBuffActive
        ? {
            ...career,
            playerStats: {
              ...career.playerStats,
              personalCda: Math.max(0.245, career.playerStats.personalCda - 0.002),
            },
          }
        : career;
      const liveRoster = materializeWorldRoster(
        baseRoster,
        effectiveCareer.worldRosterOverlay,
        effectiveCareer
      );
      setEphemeralRosterOverride(tourDiv, liveRoster);
      return liveRoster;
    },
    []
  );

  // Launch a specific stage inside a Stage Race (either fresh or resuming mid-stage)
  const launchTourStage = useCallback(
    (
      saveData: StageRaceSaveData,
      useMidStageSnapshot = false,
      assignedJobsOverride?: Record<string, StageJob>
    ) => {
      const stageIdx = Math.min(Math.max(0, saveData.currentStageIndex), saveData.tour.stages.length - 1);
      const stage = saveData.tour.stages[stageIdx];
      if (!stage || !stage.route) return;

      const route = stage.route;
      setActiveRoute(route);
      setActiveRouteState(route);
      activeRideMakeupRef.current = 'team';
      setCompetitorMakeup('team');
      setPelotonSize(saveData.lockedRoster.length);
      setDifficulty(saveData.difficulty);
      setPendingTourStageResult(null);
      setShowLiveFinishersOverlay(false);

      const snap = useMidStageSnapshot ? saveData.midStageSnapshot : undefined;
      if (snap && snap.stageNumber === stage.stageNumber) {
        activeTourSaveRef.current = saveData;
        setActiveTourSave(saveData);
        if (saveData.seasonSlotIndex !== undefined) {
          activeSeasonSlotIndexRef.current = saveData.seasonSlotIndex;
          setActiveSeasonSlotIndex(saveData.seasonSlotIndex);
        } else {
          activeSeasonSlotIndexRef.current = null;
          setActiveSeasonSlotIndex(null);
        }

        const fallbackJerseys = resolveActiveStageRaceJerseys(
          saveData.riderStats,
          saveData.completedStages.length
        );
        const restoredRiders = restoreMidStageRiders(
          saveData.lockedRoster,
          snap.riders,
          saveData.focusedRiderId,
          fallbackJerseys
        );
        const hasRestoredSprintFlags = restoredRiders.some(
          (r) =>
            r.isUserTeam &&
            (r.includeInSprintTrain !== undefined ||
              r.isProtectedSprinter !== undefined ||
              r.leadOutOrder !== undefined)
        );
        if (!hasRestoredSprintFlags && saveData.teamSelection) {
          applyPreRaceSprintTrainSelectionToSquad(
            restoredRiders,
            saveData.teamSelection.protectedSprinterId,
            saveData.teamSelection.leadOutOrderIds,
            saveData.teamSelection.sprintTrainIncludedIds
          );
        }
        const isFollowUp = saveData.completedStages.length > 0;
        if (restoredRiders.some((r) => !r.isUserTeam && !r.stageJob)) {
          assignHiddenAiJobsToPeloton(
            restoredRiders,
            route,
            isFollowUp ? saveData.riderStats : undefined,
            resolveRouteBanners(route)
          );
        }
        const restoredTimingState = createRaceTimingState();
        seedRaceTimingFromRiders(restoredTimingState, restoredRiders, snap.elapsedSeconds);
        const restoredGroups = clusterGroupsWithHysteresis(
          restoredTimingState,
          restoredRiders,
          [],
          0,
          snap.winnerFinishTime
        );
        resetRaceCommentCooldowns(restoredRiders, snap.elapsedSeconds);
        updateGroupPacelines(restoredGroups, restoredRiders, 0);
        updateTacticalLanes(restoredRiders, restoredGroups);
        const player = restoredRiders.find((r) => r.isPlayer) || restoredRiders[0];
        const isCareerResume =
          activeCareerSessionRef.current?.kind === 'race' &&
          activeCareerSessionRef.current.isStageRace;
        if (isCareerResume && activeCareerSessionRef.current?.kind === 'race') {
          const cSlot = careerSlotsRef.current[activeCareerSessionRef.current.slotIndex];
          if (cSlot && cSlot.activeJerseys.length > 0 && player) {
            const hasWorld = cSlot.activeJerseys.some((j) => j.type === 'world');
            player.accentColor = hasWorld ? '#FFD700' : '#FFFFFF';
          }
          const cRole = activeCareerSessionRef.current.scheduleItem.assignedRole;
          const stageJob: StageJob =
            saveData.pendingStageJobs?.[player.id] ??
            (cRole === 'domestique' ? 'protect-leader' : 'win-stage');
          const proScaleCp = Math.max(
            100,
            player.criticalPower || cSlot?.playerStats.criticalPower || 300
          );
          const protectedLeader = resolveProtectedLeaderRider(
            restoredRiders,
            player.team,
            null,
            stageJob === 'protect-secondary'
              ? 'secondary-leader'
              : stageJob === 'protect-third'
                ? 'third-leader'
                : 'leader'
          );
          careerSettledForSessionRef.current = false;
          careerHudTimerRef.current = 0;
          careerTrainingTrackerRef.current = null;
          const savedDsTracker = sanitizeDsExecutionTrackerState(
            cSlot?.activeCareerStageRace?.midStageDsTrackerState
          );
          const resumeObjectives = computeCareerRaceObjectivesForPeloton({
            route,
            riders: restoredRiders,
            player,
            protectedLeader,
            role: cRole,
            stageJob,
            division: inferTourDivision(saveData),
          });
          careerDsTrackerRef.current = savedDsTracker
            ? {
                ...savedDsTracker,
                referenceCpWatts: proScaleCp,
                protectedLeaderId:
                  savedDsTracker.protectedLeaderId ?? protectedLeader?.id ?? null,
                protectedLeaderTargetRank:
                  savedDsTracker.protectedLeaderTargetRank ||
                  resumeObjectives.protectedLeaderTargetRank,
                protectedLeaderGoalLabel:
                  savedDsTracker.protectedLeaderGoalLabel ||
                  resumeObjectives.protectedLeaderGoalLabel,
                releaseDistanceKm:
                  savedDsTracker.releaseDistanceKm ?? resumeObjectives.releaseDistanceKm,
                releaseLandmarkLabel:
                  savedDsTracker.releaseLandmarkLabel ||
                  resumeObjectives.releaseLandmarkLabel,
                releaseShortLabel:
                  savedDsTracker.releaseShortLabel || resumeObjectives.releaseShortLabel,
                lastDistanceCompletedKm: Math.max(
                  savedDsTracker.lastDistanceCompletedKm,
                  (player?.distance ?? 0) / 1000
                ),
              }
            : createDsExecutionTracker({
                role: cRole,
                stageJob,
                referenceCpWatts: proScaleCp,
                referenceMaxSprintWatts:
                  player.maxSprintPower || cSlot?.playerStats.maxSprintPower,
                protectedLeaderId: protectedLeader?.id,
                protectedLeaderTargetRank: resumeObjectives.protectedLeaderTargetRank,
                protectedLeaderGoalLabel: resumeObjectives.protectedLeaderGoalLabel,
                releaseDistanceKm: resumeObjectives.releaseDistanceKm,
                releaseLandmarkLabel: resumeObjectives.releaseLandmarkLabel,
                releaseShortLabel: resumeObjectives.releaseShortLabel,
              });
          setCareerDsHudSnapshot(buildCareerDsHudSnapshot(careerDsTrackerRef.current));
        }

        const migratedSnapOrder = migrateSnapshotTeamOrder(
          snap.playerTeamOrder,
          snap.teamOrderSchemaVersion,
          false
        );
        setPlayerTeamOrder(migratedSnapOrder);
        playerTeamOrderRef.current = migratedSnapOrder;
        resetTeamTacticsContextState(teamTacticsContextRef.current);
        syncTeamTacticsClimbContextImmediate(teamTacticsContextRef.current, player, route);
        autonomousDsStateRef.current = createInitialAutonomousDsState(migratedSnapOrder);
        domestiquePilotStateRef.current = createInitialDomestiquePilotState();

        const restoredPaceCar = createNeutralPaceCar(restoredRiders, route.totalDistanceKm);
        const resumeTourAnnouncement: RaceCommentary = {
          id: `c-resume-${Date.now()}`,
          timestampSec: snap.elapsedSeconds,
          distanceKm: Math.round((player.distance / 1000) * 10) / 10,
          message: `Resumed ${saveData.tour.name} · Stage ${stage.stageNumber} (${stage.name}) at ${(player.distance / 1000).toFixed(1)}km.`,
          importance: 'normal',
        };
        simRef.current = {
          riders: restoredRiders,
          groups: restoredGroups,
          difficulty: saveData.difficulty,
          commentary: [...snap.commentary, resumeTourAnnouncement],
          activeRadioAnnouncements: enqueueRadioAnnouncement([], resumeTourAnnouncement),
          elapsedSeconds: snap.elapsedSeconds,
          lastKomAnnounced: snap.lastKomAnnounced,
          lastFinishAnnounced: snap.lastFinishAnnounced,
          allFinishedAnnounced: snap.allFinishedAnnounced,
          winnerFinishTime: snap.winnerFinishTime,
          finishers: [...snap.finishers],
          bannerCrossings: snap.bannerCrossings.map((b) => ({ ...b, riderOrderIds: [...b.riderOrderIds] })),
          activeSectorId: snap.activeSectorId || route.sectors[0]?.id || 's1',
          tacticalStatusText: snap.tacticalStatusText || 'Drafting in the peloton',
          lastHarmonyZeroTime: -999,
          pelotonChaseRadioState: createPelotonChaseRadioState(),
          sprintTrainState: createSprintTrainCoordinatorState(),
          timingState: restoredTimingState,
          final600Slowed: Boolean(snap.final600Slowed),
          feedStationsMeters: [...snap.feedStationsMeters],
          announcedFeedStations: new Set<number>(snap.announcedFeedStations),
          yellCooldownSec: snap.yellCooldownSec ?? 0,
          paceCar: restoredPaceCar,
        };

        const isTrainerConnectedOnResume = bleStateRef.current.trainerStatus === 'connected';
        commitActiveRaceSession({
          player,
          route,
          isTrainerConnected: isTrainerConnectedOnResume,
          resetPlayerPhysiology: false,
          initialSimWatts: Math.round(player.power || player.criticalPower * 0.75),
          raceSessionId: `stage-${saveData.tourRunId || saveData.tour.id}-s${stage.stageNumber}-${Date.now()}`,
          trainerUsedInSession: Boolean(isTrainerConnectedOnResume || snap.usedTrainerInStage),
          clearActiveSavedSingleRideId: true,
        });
        return;
      }

      const isFollowUpStage = saveData.completedStages.length > 0;
      const initialRiders = instantiateStagePelotonFromRoster(
        saveData.lockedRoster,
        isFollowUpStage ? saveData.riderStats : undefined,
        saveData.focusedRiderId,
        saveData.completedStages.length
      );
      if (saveData.seasonSlotIndex !== undefined) {
        activeSeasonSlotIndexRef.current = saveData.seasonSlotIndex;
        setActiveSeasonSlotIndex(saveData.seasonSlotIndex);
        const activeSeason = seasonSlotsRef.current[saveData.seasonSlotIndex];
        if (activeSeason) {
          applySeasonFatigueToRiders(initialRiders, activeSeason.fatiguedRiderIds);
        }
      } else {
        activeSeasonSlotIndexRef.current = null;
        setActiveSeasonSlotIndex(null);
      }
      setLatestSeasonResultLog(null);
      const banners = resolveRouteBanners(route);
      const userJobsToApply = assignedJobsOverride || saveData.pendingStageJobs || {};
      const stageRaceUciCategory =
        saveData.teamSelection?.uciCategory ??
        resolveUciRaceCategory({
          uciCategory: saveData.tour.uciCategory,
          id: saveData.tour.id,
          name: saveData.tour.name,
          stageCount: saveData.tour.stages.length,
        });
      applyStageJobsToPeloton(
        initialRiders,
        userJobsToApply,
        route,
        saveData.riderStats,
        banners,
        {
          isStageRace: true,
          uciCategory: stageRaceUciCategory,
        }
      );
      applyPreRaceSprintTrainSelectionToSquad(
        initialRiders,
        saveData.teamSelection?.protectedSprinterId,
        saveData.teamSelection?.leadOutOrderIds,
        saveData.teamSelection?.sprintTrainIncludedIds
      );

      const isCareerStageRace =
        activeCareerSessionRef.current?.kind === 'race' &&
        activeCareerSessionRef.current.isStageRace;
      const saveDivision = inferTourDivision(saveData);
      const resolvedTourRunId =
        saveData.tourRunId ||
        `tour-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const currentSlots = isCareerStageRace ? null : loadStageRaceSlots();
      const targetSlotIndex: StageRaceSlotIndex = isValidStageRaceSlotIndex(saveData.slotIndex)
        ? saveData.slotIndex
        : currentSlots
          ? findSlotIndexForStageRaceSave(currentSlots, saveData) ??
            findAutoTargetStageRaceSlot(currentSlots) ??
            0
          : 0;
      const persistedStageSave: StageRaceSaveData = {
        ...saveData,
        slotIndex: isCareerStageRace ? undefined : targetSlotIndex,
        division: saveDivision,
        tourRunId: resolvedTourRunId,
        phase: 'mid-stage',
        pendingStageJobs: userJobsToApply,
        midStageSnapshot: undefined,
        updatedAt: Date.now(),
      };
      if (isCareerStageRace && activeCareerSessionRef.current?.kind === 'race') {
        const cSess = activeCareerSessionRef.current;
        const cSlot =
          careerSlotsRef.current[cSess.slotIndex] ??
          loadCareerSlots()[cSess.slotIndex];
        const pInit = initialRiders.find((r) => r.isPlayer) || initialRiders[0];
        if (cSlot && cSlot.activeCareerStageRace) {
          hydrateCareerEphemeralRoster(
            cSlot,
            cSlot.activeCareerStageRace.reconBuffActive
          );
          if (pInit) {
            applyCareerStagePhysiologyToRider(
              pInit,
              cSlot,
              cSlot.activeCareerStageRace
            );
          }
        } else if (cSlot && cSlot.activeJerseys.length > 0 && pInit) {
          const hasWorld = cSlot.activeJerseys.some((j) => j.type === 'world');
          pInit.accentColor = hasWorld ? '#FFD700' : '#FFFFFF';
        }
        const cRole = cSlot?.activeCareerStageRace?.assignedRole ?? cSess.scheduleItem.assignedRole;
        const userSquadLive = initialRiders.filter((r) => r.isUserTeam);
        const gcCaptainHintId =
          userSquadLive.find((r) => r.activeJersey === 'gc')?.id ||
          userSquadLive.find((r) => r.gcRank === 1)?.id ||
          userSquadLive.find(
            (r) =>
              saveData.teamSelection?.riderIds[0] &&
              (r.id === saveData.teamSelection.riderIds[0] ||
                r.id.endsWith(`-${saveData.teamSelection.riderIds[0]}`))
          )?.id;
        const perStagePlan =
          pInit && userSquadLive.length > 1
            ? resolveTeamStagePlan({
                squad: userSquadLive,
                route,
                division: saveDivision,
                isStageRace: true,
                gcCaptainId: gcCaptainHintId,
                lockedPlayerId: pInit.id,
                lockedPlayerRole: cRole,
              })
            : null;
        if (perStagePlan && pInit) {
          const explicitSprinter = saveData.teamSelection?.protectedSprinterId;
          for (const tm of userSquadLive) {
            tm.teamStageGoal = perStagePlan.teamStageGoal;
            if (tm.id === pInit.id) continue;
            if (perStagePlan.roles[tm.id]) {
              tm.teamRole = perStagePlan.roles[tm.id];
            }
            if (perStagePlan.targets[tm.id]) {
              tm.teamTarget = perStagePlan.targets[tm.id];
            }
            if (explicitSprinter === undefined && perStagePlan.protectedSprinterId) {
              tm.isProtectedSprinter = tm.id === perStagePlan.protectedSprinterId;
              const loIdx = perStagePlan.leadOutOrderIds.indexOf(tm.id);
              tm.leadOutOrder = loIdx >= 0 ? loIdx + 1 : undefined;
            }
            if (!userJobsToApply[tm.id] && perStagePlan.jobs[tm.id]) {
              tm.stageJob = perStagePlan.jobs[tm.id];
            }
          }
          if (explicitSprinter === undefined && perStagePlan.protectedSprinterId) {
            pInit.isProtectedSprinter = pInit.id === perStagePlan.protectedSprinterId;
          }
        }
        const stageJob: StageJob =
          userJobsToApply[pInit.id] ??
          perStagePlan?.jobs[pInit.id] ??
          (cRole === 'domestique' ? 'protect-leader' : 'win-stage');
        const proScaleCp = Math.max(
          100,
          pInit.criticalPower || cSlot?.playerStats.criticalPower || 300
        );
        const preferredLeaderId =
          stageJob === 'protect-secondary'
            ? perStagePlan?.secondaryLeaderId ?? null
            : stageJob === 'protect-third'
              ? perStagePlan?.thirdLeaderId ?? null
              : perStagePlan?.stageLeaderId && perStagePlan.stageLeaderId !== pInit.id
                ? perStagePlan.stageLeaderId
                : null;
        const protectedLeader = resolveProtectedLeaderRider(
          initialRiders,
          pInit.team,
          preferredLeaderId,
          stageJob === 'protect-secondary'
            ? 'secondary-leader'
            : stageJob === 'protect-third'
              ? 'third-leader'
              : 'leader'
        );
        careerSettledForSessionRef.current = false;
        careerHudTimerRef.current = 0;
        careerTrainingTrackerRef.current = null;
        setLatestCareerTrainingDebrief(null);
        setLatestCareerRaceDebrief(null);
        const stageObjectives = computeCareerRaceObjectivesForPeloton({
          route,
          riders: initialRiders,
          player: pInit,
          protectedLeader,
          role: cRole,
          stageJob,
          division: saveDivision,
        });
        careerDsTrackerRef.current = createDsExecutionTracker({
          role: cRole,
          stageJob,
          referenceCpWatts: proScaleCp,
          referenceMaxSprintWatts:
            pInit.maxSprintPower || cSlot?.playerStats.maxSprintPower,
          protectedLeaderId: protectedLeader?.id,
          protectedLeaderTargetRank: stageObjectives.protectedLeaderTargetRank,
          protectedLeaderGoalLabel: stageObjectives.protectedLeaderGoalLabel,
          releaseDistanceKm: stageObjectives.releaseDistanceKm,
          releaseLandmarkLabel: stageObjectives.releaseLandmarkLabel,
          releaseShortLabel: stageObjectives.releaseShortLabel,
        });
        setCareerDsHudSnapshot(buildCareerDsHudSnapshot(careerDsTrackerRef.current));
        if (cSlot && cSlot.activeCareerStageRace) {
          const nextCareer: CareerSaveState = {
            ...cSlot,
            activeCareerStageRace: {
              ...cSlot.activeCareerStageRace,
              stageRaceSave: persistedStageSave,
            },
            updatedAt: Date.now(),
          };
          const nextCareerSlots = saveCareerSlot(cSess.slotIndex, nextCareer);
          careerSlotsRef.current = nextCareerSlots;
          setCareerSlots(nextCareerSlots);
        }
        activeTourSaveRef.current = persistedStageSave;
        setActiveTourSave(persistedStageSave);
      } else {
        const savedRes = saveStageRaceToSlot(persistedStageSave, targetSlotIndex);
        setSavedTourSlots(savedRes.slots);
        activeTourSaveRef.current = savedRes.saved;
        setActiveTourSave(savedRes.saved);
      }

      setPlayerTeamOrder('sit-in');
      playerTeamOrderRef.current = 'sit-in';
      hasExplicitPlayerTeamOrderRef.current = false;
      resetTeamTacticsContextState(teamTacticsContextRef.current);
      autonomousDsStateRef.current = createInitialAutonomousDsState('sit-in');
      domestiquePilotStateRef.current = createInitialDomestiquePilotState();

      const player = initialRiders.find((r) => r.isPlayer) || initialRiders[0];
      const stageTimingState = createRaceTimingState();
      seedRaceTimingFromRiders(stageTimingState, initialRiders, 0);
      const initialGroups = clusterGroupsWithHysteresis(stageTimingState, initialRiders, [], 0, null);
      resetRaceCommentCooldowns(initialRiders, 0);
      updateGroupPacelines(initialGroups, initialRiders, 0);
      updateTacticalLanes(initialRiders, initialGroups);

      const feedStationsKm = resolveCourseFeedStations(route);
      const feedStationsMeters = feedStationsKm.map((km) => km * 1000);
      const isTrainerConnectedOnStage = bleStateRef.current.trainerStatus === 'connected';

      const komCount = banners.filter((b) => b.type === 'kom').length;
      const sprintCount = banners.filter((b) => b.type === 'sprint').length;
      const recoveryNote = isFollowUpStage
        ? ' Overnight glycogen carry-over applied (80%–100% starting glycogen for riders finishing below 25%).'
        : '';

      const stagePaceCar = createNeutralPaceCar(initialRiders, route.totalDistanceKm, {
        standingStart: true,
      });
      const stageNeutralNote =
        stagePaceCar.active && stagePaceCar.neutralEndMeters > 0
          ? ` Neutralized rollout behind the Pace Car for ${(stagePaceCar.neutralEndMeters / 1000).toFixed(2)}km to KM 0.`
          : '';

      const stageStartAnnouncement: RaceCommentary = {
        id: `c-stage-start-${Date.now()}`,
        timestampSec: 0,
        distanceKm: 0,
        message: `STAGE ${stage.stageNumber}/${saveData.tour.stages.length} · ${stage.name} (${route.totalDistanceKm}km, ${route.totalAscentMeters}m D+) · ${komCount} KOM & ${sprintCount} Sprint banner(s).${stageNeutralNote}${recoveryNote}`,
        importance: 'normal',
      };

      resetCooldownSession();
      simRef.current = {
        riders: initialRiders,
        groups: initialGroups,
        difficulty: saveData.difficulty,
        commentary: [stageStartAnnouncement],
        activeRadioAnnouncements: enqueueRadioAnnouncement([], stageStartAnnouncement),
        elapsedSeconds: 0,
        lastKomAnnounced: false,
        lastFinishAnnounced: false,
        allFinishedAnnounced: false,
        winnerFinishTime: null,
        finishers: [],
        bannerCrossings: [],
        activeSectorId: route.sectors[0]?.id || 's1',
        tacticalStatusText: isTrainerConnectedOnStage
          ? 'Smart Trainer SIM Mode Active'
          : 'AI Simulation Mode (1x)',
        lastHarmonyZeroTime: -999,
        pelotonChaseRadioState: createPelotonChaseRadioState(),
        sprintTrainState: createSprintTrainCoordinatorState(),
        timingState: stageTimingState,
        final600Slowed: false,
        feedStationsMeters,
        announcedFeedStations: new Set<number>(),
        yellCooldownSec: 0,
        paceCar: stagePaceCar,
      };

      commitActiveRaceSession({
        player,
        route,
        isTrainerConnected: isTrainerConnectedOnStage,
        resetPlayerPhysiology: true,
        initialSimWatts: Math.round(player.criticalPower * 0.75),
        raceSessionId: `stage-${resolvedTourRunId}-s${stage.stageNumber}-${Date.now()}`,
        trainerUsedInSession: isTrainerConnectedOnStage,
        clearActiveSavedSingleRideId: true,
        standingStart: true,
        countdownMode: 'race',
      });
    },
    [commitActiveRaceSession, hydrateCareerEphemeralRoster]
  );

  const openTourStageBriefing = useCallback(
    (
      saveData: StageRaceSaveData,
      source: 'new-tour' | 'next-stage' | 'resume-between' | 'restart-stage'
    ) => {
      const stageIdx = Math.min(Math.max(0, saveData.currentStageIndex), saveData.tour.stages.length - 1);
      const stage = saveData.tour.stages[stageIdx];
      if (!stage || !stage.route) return;
      setActiveRoute(stage.route);
      setActiveRouteState(stage.route);
      setWizardStep('none');
      setBriefingContext({
        mode: 'stage-race',
        saveData,
        route: stage.route,
        source,
      });
    },
    []
  );

  const handleLaunchNewTour = useCallback(
    (tour: StageRaceDefinition, teamSelectionParam?: StageRaceTeamSelection) => {
      const chosenSelection: StageRaceTeamSelection = {
        ...(teamSelectionParam || stageRaceTeamSelection),
        division: tourDivision,
      };
      setStageRaceTeamSelection(chosenSelection);
      try {
        localStorage.setItem(STAGE_TEAM_KEYS[tourDivision], JSON.stringify(chosenSelection));
      } catch {}

      const readyTour: StageRaceDefinition = {
        ...tour,
        stages: tour.stages.map((s, idx) => ({
          ...s,
          stageNumber: idx + 1,
          route: s.route ? compactRouteForStorage(s.route) : null,
        })),
      };
      const tourUciCategory =
        chosenSelection.uciCategory ??
        resolveUciRaceCategory({
          uciCategory: readyTour.uciCategory,
          id: readyTour.id,
          name: readyTour.name,
          stageCount: readyTour.stages.length,
        });
      const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(
        {
          ...chosenSelection,
          uciCategory: tourUciCategory,
          isStageRace: true,
        },
        tourDivision,
        {
          tour: readyTour,
          uciCategory: tourUciCategory,
        }
      );
      const leadDef = lockedRoster.find((r) => r.isPlayer) || lockedRoster[0];
      const freshTourRunId = `tour-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const freshSlots = loadStageRaceSlots();
      setSavedTourSlots(freshSlots);
      const autoSlotIndex = findAutoTargetStageRaceSlot(freshSlots);
      const saveData: StageRaceSaveData = {
        version: 1,
        ...(autoSlotIndex !== null ? { slotIndex: autoSlotIndex } : {}),
        division: tourDivision,
        tourRunId: freshTourRunId,
        tour: readyTour,
        currentStageIndex: 0,
        phase: 'between-stages',
        playerRiderId: leadDef?.id || chosenSelection.riderIds[0] || selectedPlayerRiderId,
        focusedRiderId: leadDef?.id,
        teamSelection: chosenSelection,
        difficulty,
        lockedRoster,
        riderStats: initialStats,
        completedStages: [],
        updatedAt: Date.now(),
      };
      if (autoSlotIndex === null) {
        setPendingSlotReplacement({ mode: 'new-tour', saveData });
        return;
      }
      openTourStageBriefing(saveData, 'new-tour');
    },
    [stageRaceTeamSelection, selectedPlayerRiderId, difficulty, tourDivision, openTourStageBriefing]
  );

  const handleFocusRiderCamera = useCallback((riderId: string) => {
    soundManager.playClick();
    const targetRider = simRef.current.riders.find((r) => r.id === riderId);
    if (finishLineLookBackActiveRef.current && targetRider && !targetRider.hasFinished) {
      finishLineLookBackActiveRef.current = false;
      threeRendererRef.current?.setLookBack(false);
    }
    setSelectedRiderId(riderId);
  }, []);

  const exitCareerContext = useCallback((options?: { keepActiveSlot?: boolean }) => {
    void bluetoothCyclingManager.exitErgMode();
    trainingControlModeRef.current = 'terrain';
    setTrainingControlMode('terrain');
    manualErgWattsRef.current = MANUAL_ERG_DEFAULT_WATTS;
    setManualErgWatts(MANUAL_ERG_DEFAULT_WATTS);
    botErgWorkoutOffsetWattsRef.current = 0;
    setBotErgWorkoutOffsetWatts(0);
    careerWorkoutErgEnabledRef.current = false;
    setCareerWorkoutErgEnabled(false);
    careerWorkoutBiasPctRef.current = 100;
    setCareerWorkoutBiasPct(100);
    workoutTurnaroundDistBaseRef.current = 0;
    workoutTurnaroundCountRef.current = 0;
    workoutTargetOffsetWattsRef.current = 0;
    setWorkoutTargetOffsetWatts(0);
    workoutTimelineOffsetSecRef.current = 0;
    setWorkoutElapsedHudSec(0);
    careerWorkoutLastStepIdxRef.current = -1;
    careerWorkoutAutoLapStepIdxRef.current = -1;
    careerWorkoutLastErgWattsRef.current = null;
    careerWorkoutLastErgSentMsRef.current = 0;
    careerWorkoutSampleRef.current = null;
    setCareerWorkoutHudSample(null);
    careerEscortStateRef.current = null;
    careerEscortModeRef.current = null;
    setCareerEscortHudMode(null);
    careerBotErgStateRef.current = null;
    setCareerBotErgHudSnapshot(null);
    careerReconStepRef.current = null;
    setCareerReconStepHud(null);
    clearEphemeralRosterOverrides();
    activeCareerSessionRef.current = null;
    careerTrainingTrackerRef.current = null;
    careerDsTrackerRef.current = null;
    careerHudTimerRef.current = 0;
    careerSettledForSessionRef.current = false;
    setCareerTrainingHudSnapshot(null);
    setCareerDsHudSnapshot(null);
    setTeamShootoutHudSnapshot(null);
    setLatestCareerTrainingDebrief(null);
    setLatestCareerRaceDebrief(null);
    if (!options?.keepActiveSlot) {
      activeCareerSlotIndexRef.current = null;
      setActiveCareerSlotIndex(null);
      setIsCareerHubOpen(false);
    }
  }, []);

  const applyTrainingErgOutput = useCallback((targetWatts: number, stepIdx: number) => {
    const safeWatts = clampManualErgWatts(targetWatts);
    if (
      bleStateRef.current.trainerStatus === 'connected' &&
      bleStateRef.current.supportsSimControl
    ) {
      if (isStartCountdownBlocking(startCountdownRef.current)) {
        pendingStartErgWattsRef.current = {
          targetWatts: safeWatts,
          stepIdx,
        };
      } else {
        careerWorkoutLastStepIdxRef.current = stepIdx;
        careerWorkoutLastErgWattsRef.current = safeWatts;
        careerWorkoutLastErgSentMsRef.current = performance.now();
        void bluetoothCyclingManager.sendTargetPower(safeWatts);
      }
    } else if (bleStateRef.current.trainerStatus !== 'connected') {
      simTargetWattsRef.current = safeWatts;
      setSimTargetWatts(safeWatts);
    }
  }, []);

  const handleSetTrainingControlMode = useCallback(
    (nextMode: TrainingControlMode, options?: { showToast?: boolean }) => {
      const sess = activeCareerSessionRef.current;
      if (!sess || sess.kind !== 'training') return;
      if (sess.type === 'recon' && nextMode !== 'bot_erg') {
        if (options?.showToast) {
          setHudToast('Recon runs locked in automatic Bot ERG mode');
          if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
          hudToastTimerRef.current = window.setTimeout(() => {
            setHudToast(null);
            hudToastTimerRef.current = null;
          }, 1800);
        }
        return;
      }
      const allowed = getAllowedTrainingControlModes(sess.type);
      if (!allowed.includes(nextMode)) return;

      trainingControlModeRef.current = nextMode;
      setTrainingControlMode(nextMode);
      const isErg = nextMode === 'erg';
      careerWorkoutErgEnabledRef.current = isErg;
      setCareerWorkoutErgEnabled(isErg);

      if (nextMode === 'terrain') {
        pendingStartErgWattsRef.current = null;
        careerWorkoutLastStepIdxRef.current = -1;
        careerWorkoutLastErgWattsRef.current = null;
        careerWorkoutLastErgSentMsRef.current = 0;
        void bluetoothCyclingManager.exitErgMode();

        if (careerBotErgStateRef.current) {
          const disabledBot = setBotErgEnabled(careerBotErgStateRef.current, false);
          careerBotErgStateRef.current = disabledBot;
          setCareerBotErgHudSnapshot(
            sess.type === 'z2_group' ? getBotErgHudSnapshot(disabledBot) : null
          );
        }
        sess.useBotErgRacePack = sess.type === 'z2_group';
        if (sess.useCompanionEscort) {
          if (!careerEscortStateRef.current) {
            careerEscortStateRef.current = createWorkoutEscortState();
          }
          careerEscortModeRef.current = careerEscortModeRef.current ?? 'camp-escort';
          setCareerEscortHudMode(careerEscortModeRef.current);
        }
        if (options?.showToast) {
          setHudToast('Terrain Mode');
          if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
          hudToastTimerRef.current = window.setTimeout(() => {
            setHudToast(null);
            hudToastTimerRef.current = null;
          }, 1800);
        }
        return;
      }

      if (nextMode === 'erg') {
        if (careerBotErgStateRef.current) {
          const disabledBot = setBotErgEnabled(careerBotErgStateRef.current, false);
          careerBotErgStateRef.current = disabledBot;
          setCareerBotErgHudSnapshot(
            sess.type === 'z2_group' ? getBotErgHudSnapshot(disabledBot) : null
          );
        }
        sess.useBotErgRacePack = sess.type === 'z2_group';
        if (sess.useCompanionEscort) {
          if (!careerEscortStateRef.current) {
            careerEscortStateRef.current = createWorkoutEscortState();
          }
          careerEscortModeRef.current = careerEscortModeRef.current ?? 'camp-escort';
          setCareerEscortHudMode(careerEscortModeRef.current);
        }

        let targetWatts = manualErgWattsRef.current;
        let stepIdx = -1;
        if (sess.structuredWorkout) {
          const elapsed = Math.max(
            0,
            (careerTrainingTrackerRef.current?.elapsedSeconds ?? 0) +
              workoutTimelineOffsetSecRef.current
          );
          const rawSample = sampleStructuredWorkoutAtTime(
            sess.structuredWorkout,
            elapsed,
            sess.referenceCpWatts,
            careerWorkoutBiasPctRef.current
          );
          const sample = applyWorkoutWattOffsetToSample(
            rawSample,
            sess.referenceCpWatts,
            workoutTargetOffsetWattsRef.current
          );
          careerWorkoutSampleRef.current = sample;
          setCareerWorkoutHudSample(sample);
          setWorkoutElapsedHudSec(elapsed);
          if (!sample.isComplete) {
            targetWatts = sample.targetWatts;
            stepIdx = sample.activeStep?.index ?? -1;
          }
        }
        applyTrainingErgOutput(targetWatts, stepIdx);
        if (options?.showToast) {
          const hasFtms =
            bleStateRef.current.trainerStatus === 'connected' &&
            bleStateRef.current.supportsSimControl;
          setHudToast(hasFtms ? `ERG Mode · ${targetWatts} W` : `Virtual ERG · ${targetWatts} W`);
          if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
          hudToastTimerRef.current = window.setTimeout(() => {
            setHudToast(null);
            hudToastTimerRef.current = null;
          }, 1800);
        }
        return;
      }

      // nextMode === 'bot_erg'
      pendingStartErgWattsRef.current = null;
      careerWorkoutLastStepIdxRef.current = -1;
      careerWorkoutLastErgWattsRef.current = null;
      careerWorkoutLastErgSentMsRef.current = 0;
      void bluetoothCyclingManager.exitErgMode();

      let targetWatts: number;
      if (sess.structuredWorkout) {
        const elapsed = Math.max(
          0,
          (careerTrainingTrackerRef.current?.elapsedSeconds ?? 0) +
            workoutTimelineOffsetSecRef.current
        );
        const rawSample = sampleStructuredWorkoutAtTime(
          sess.structuredWorkout,
          elapsed,
          sess.referenceCpWatts,
          careerWorkoutBiasPctRef.current
        );
        const sample = applyWorkoutWattOffsetToSample(
          rawSample,
          sess.referenceCpWatts,
          workoutTargetOffsetWattsRef.current
        );
        careerWorkoutSampleRef.current = sample;
        setCareerWorkoutHudSample(sample);
        setWorkoutElapsedHudSec(elapsed);
        if (!sample.isComplete) {
          targetWatts = clampBotErgTargetWatts(sample.targetWatts);
        } else {
          targetWatts =
            careerBotErgStateRef.current?.targetWatts ??
            getDefaultBotErgTargetWatts({
              type: sess.type,
              referenceCpWatts: sess.referenceCpWatts,
            });
        }
      } else if (careerBotErgStateRef.current) {
        targetWatts = careerBotErgStateRef.current.targetWatts;
      } else {
        targetWatts = getDefaultBotErgTargetWatts({
          type: sess.type,
          referenceCpWatts: sess.referenceCpWatts,
        });
      }

      const nextBotState = careerBotErgStateRef.current
        ? setBotErgTargetWatts(setBotErgEnabled(careerBotErgStateRef.current, true), targetWatts)
        : createBotErgState({
            referenceCpWatts: sess.referenceCpWatts,
            enabled: true,
            targetWatts,
          });
      careerBotErgStateRef.current = nextBotState;
      sess.useBotErgRacePack = true;
      setCareerBotErgHudSnapshot(getBotErgHudSnapshot(nextBotState));
      setCareerEscortHudMode(null);
      if (options?.showToast) {
        setHudToast(`Bot ERG · ${nextBotState.targetWatts} W`);
        if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
        hudToastTimerRef.current = window.setTimeout(() => {
          setHudToast(null);
          hudToastTimerRef.current = null;
        }, 1800);
      }
    },
    [applyTrainingErgOutput]
  );

  const handleCycleTrainingControlMode = useCallback(() => {
    const sess = activeCareerSessionRef.current;
    if (!sess || sess.kind !== 'training') return;
    if (sess.type === 'recon') {
      setHudToast('Recon runs locked in automatic Bot ERG mode');
      if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
      hudToastTimerRef.current = window.setTimeout(() => {
        setHudToast(null);
        hudToastTimerRef.current = null;
      }, 1800);
      return;
    }
    const nextMode = cycleTrainingControlMode(trainingControlModeRef.current, sess.type);
    handleSetTrainingControlMode(nextMode, { showToast: true });
  }, [handleSetTrainingControlMode]);

  const handleAdjustManualErgWatts = useCallback(
    (deltaWatts: number) => {
      const nextWatts = clampManualErgWatts(manualErgWattsRef.current + deltaWatts);
      manualErgWattsRef.current = nextWatts;
      setManualErgWatts(nextWatts);
      if (trainingControlModeRef.current === 'erg') {
        applyTrainingErgOutput(nextWatts, -1);
      }
    },
    [applyTrainingErgOutput]
  );

  const handleAdjustBotErgTargetWatts = useCallback((deltaWatts: number) => {
    const sess = activeCareerSessionRef.current;
    if (!sess || sess.kind !== 'training') return;
    if (sess.type === 'recon') {
      setHudToast('Recon targets adjust automatically in Bot ERG mode');
      if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
      hudToastTimerRef.current = window.setTimeout(() => {
        setHudToast(null);
        hudToastTimerRef.current = null;
      }, 1600);
      return;
    }

    if (
      sess.structuredWorkout &&
      careerWorkoutSampleRef.current &&
      !careerWorkoutSampleRef.current.isComplete
    ) {
      const nextOffset = Math.max(-200, Math.min(200, botErgWorkoutOffsetWattsRef.current + deltaWatts));
      botErgWorkoutOffsetWattsRef.current = nextOffset;
      setBotErgWorkoutOffsetWatts(nextOffset);
      const targetWatts = clampBotErgTargetWatts(
        careerWorkoutSampleRef.current.targetWatts + nextOffset
      );
      const base =
        careerBotErgStateRef.current ??
        createBotErgState({
          referenceCpWatts: sess.referenceCpWatts,
          enabled: trainingControlModeRef.current === 'bot_erg',
          targetWatts,
        });
      const updated = setBotErgTargetWatts(base, targetWatts);
      careerBotErgStateRef.current = updated;
      setCareerBotErgHudSnapshot(getBotErgHudSnapshot(updated));
      return;
    }

    const base =
      careerBotErgStateRef.current ??
      createBotErgState({
        referenceCpWatts: sess.referenceCpWatts,
        enabled: trainingControlModeRef.current === 'bot_erg',
        targetWatts: getDefaultBotErgTargetWatts({
          type: sess.type,
          referenceCpWatts: sess.referenceCpWatts,
        }),
      });
    const updated = adjustBotErgTargetWatts(base, deltaWatts);
    careerBotErgStateRef.current = updated;
    setCareerBotErgHudSnapshot(getBotErgHudSnapshot(updated));
  }, []);

  const handleToggleCareerBotErg = useCallback(() => {
    const nextMode: TrainingControlMode =
      trainingControlModeRef.current === 'bot_erg' ? 'terrain' : 'bot_erg';
    handleSetTrainingControlMode(nextMode);
  }, [handleSetTrainingControlMode]);

  const handleToggleCareerWorkoutErg = useCallback(() => {
    const nextMode: TrainingControlMode =
      trainingControlModeRef.current === 'erg' ? 'terrain' : 'erg';
    handleSetTrainingControlMode(nextMode);
  }, [handleSetTrainingControlMode]);

  const handleAdjustIntervalTargetWatts = useCallback(
    (deltaWatts: number) => {
      const sess = activeCareerSessionRef.current;
      if (!sess || sess.kind !== 'training' || !sess.structuredWorkout) return;
      const nextOffset = clampWorkoutTargetOffsetWatts(
        workoutTargetOffsetWattsRef.current + deltaWatts
      );
      workoutTargetOffsetWattsRef.current = nextOffset;
      setWorkoutTargetOffsetWatts(nextOffset);
      const elapsed = Math.max(
        0,
        (careerTrainingTrackerRef.current?.elapsedSeconds ?? 0) +
          workoutTimelineOffsetSecRef.current
      );
      const rawSample = sampleStructuredWorkoutAtTime(
        sess.structuredWorkout,
        elapsed,
        sess.referenceCpWatts,
        careerWorkoutBiasPctRef.current
      );
      const sample = applyWorkoutWattOffsetToSample(
        rawSample,
        sess.referenceCpWatts,
        nextOffset
      );
      careerWorkoutSampleRef.current = sample;
      setCareerWorkoutHudSample(sample);
      setWorkoutElapsedHudSec(elapsed);
      if (trainingControlModeRef.current === 'erg' && !sample.isComplete) {
        applyTrainingErgOutput(sample.targetWatts, sample.activeStep?.index ?? -1);
      } else if (
        trainingControlModeRef.current === 'bot_erg' &&
        !sample.isComplete &&
        careerBotErgStateRef.current
      ) {
        const updated = setBotErgTargetWatts(
          careerBotErgStateRef.current,
          clampBotErgTargetWatts(sample.targetWatts)
        );
        careerBotErgStateRef.current = updated;
        setCareerBotErgHudSnapshot(getBotErgHudSnapshot(updated));
      }
      if (!sample.isComplete) {
        const offsetText =
          nextOffset === 0 ? '' : ` (${nextOffset > 0 ? '+' : ''}${nextOffset}W)`;
        setHudToast(`Target · ${sample.targetWatts} W${offsetText}`);
        if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
        hudToastTimerRef.current = window.setTimeout(() => {
          setHudToast(null);
          hudToastTimerRef.current = null;
        }, 1200);
      }
    },
    [applyTrainingErgOutput]
  );

  const handleSeekWorkoutInterval = useCallback(
    (direction: 'prev' | 'next') => {
      const sess = activeCareerSessionRef.current;
      if (!sess || sess.kind !== 'training' || !sess.structuredWorkout) return;
      const trackerElapsedSec = careerTrainingTrackerRef.current?.elapsedSeconds ?? 0;
      const seek = computeIntervalSeekOffsetSec({
        workout: sess.structuredWorkout,
        trackerElapsedSec,
        currentTimelineOffsetSec: workoutTimelineOffsetSecRef.current,
        direction,
      });
      workoutTimelineOffsetSecRef.current = seek.nextTimelineOffsetSec;
      setWorkoutElapsedHudSec(seek.targetWorkoutSec);
      const rawSample = sampleStructuredWorkoutAtTime(
        sess.structuredWorkout,
        seek.targetWorkoutSec,
        sess.referenceCpWatts,
        careerWorkoutBiasPctRef.current
      );
      const sample = applyWorkoutWattOffsetToSample(
        rawSample,
        sess.referenceCpWatts,
        workoutTargetOffsetWattsRef.current
      );
      careerWorkoutSampleRef.current = sample;
      setCareerWorkoutHudSample(sample);
      careerWorkoutLastStepIdxRef.current = -1;
      careerWorkoutLastErgWattsRef.current = null;
      careerWorkoutLastErgSentMsRef.current = 0;

      let completedLapMsg = '';
      if (fitRecorderRef.current.isActive()) {
        const lapRes = fitRecorderRef.current.triggerLap('manual');
        if (lapRes) {
          setFitSummary(fitRecorderRef.current.getSummary());
          flushFitBackupToStorage();
          completedLapMsg = ` · Lap ${lapRes.completedLapNumber} ${lapRes.completedLapAvgPowerWatts}W avg`;
        }
      }
      careerWorkoutAutoLapStepIdxRef.current = sample.isComplete ? -1 : (seek.targetStepIndex ?? -1);

      if (sample.isComplete) {
        if (trainingControlModeRef.current === 'erg') {
          trainingControlModeRef.current = 'terrain';
          setTrainingControlMode('terrain');
          careerWorkoutErgEnabledRef.current = false;
          setCareerWorkoutErgEnabled(false);
          void bluetoothCyclingManager.exitErgMode();
        }
        setHudToast(`Workout complete${completedLapMsg}`);
        if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
        hudToastTimerRef.current = window.setTimeout(() => {
          setHudToast(null);
          hudToastTimerRef.current = null;
        }, 1600);
        return;
      }

      if (trainingControlModeRef.current === 'erg') {
        applyTrainingErgOutput(sample.targetWatts, sample.activeStep?.index ?? -1);
      } else if (
        trainingControlModeRef.current === 'bot_erg' &&
        careerBotErgStateRef.current
      ) {
        const updated = setBotErgTargetWatts(
          careerBotErgStateRef.current,
          clampBotErgTargetWatts(sample.targetWatts)
        );
        careerBotErgStateRef.current = updated;
        setCareerBotErgHudSnapshot(getBotErgHudSnapshot(updated));
      }

      const blockNum = (seek.targetStepIndex ?? 0) + 1;
      const totalBlocks = sess.structuredWorkout.steps.length;
      const labelPrefix = seek.restartedCurrent ? 'Restarted' : 'Block';
      setHudToast(`${labelPrefix} ${blockNum}/${totalBlocks} · ${sample.targetWatts} W${completedLapMsg}`);
      if (hudToastTimerRef.current !== null) window.clearTimeout(hudToastTimerRef.current);
      hudToastTimerRef.current = window.setTimeout(() => {
        setHudToast(null);
        hudToastTimerRef.current = null;
      }, 1600);
    },
    [applyTrainingErgOutput, flushFitBackupToStorage]
  );

  const handleAdjustCareerWorkoutBias = useCallback(
    (deltaPct: number) => {
      const clamped = Math.max(
        MIN_INTENSITY_BIAS_PCT,
        Math.min(MAX_INTENSITY_BIAS_PCT, careerWorkoutBiasPctRef.current + deltaPct)
      );
      careerWorkoutBiasPctRef.current = clamped;
      setCareerWorkoutBiasPct(clamped);
      setWorkoutBiasPulseKey((k) => k + 1);
      const sess = activeCareerSessionRef.current;
      if (!sess || sess.kind !== 'training' || !sess.structuredWorkout) return;
      const elapsed = Math.max(
        0,
        (careerTrainingTrackerRef.current?.elapsedSeconds ?? 0) +
          workoutTimelineOffsetSecRef.current
      );
      const rawSample = sampleStructuredWorkoutAtTime(
        sess.structuredWorkout,
        elapsed,
        sess.referenceCpWatts,
        clamped
      );
      const sample = applyWorkoutWattOffsetToSample(
        rawSample,
        sess.referenceCpWatts,
        workoutTargetOffsetWattsRef.current
      );
      careerWorkoutSampleRef.current = sample;
      setCareerWorkoutHudSample(sample);
      setWorkoutElapsedHudSec(elapsed);
      if (trainingControlModeRef.current === 'erg' && !sample.isComplete) {
        applyTrainingErgOutput(sample.targetWatts, sample.activeStep?.index ?? -1);
      } else if (
        trainingControlModeRef.current === 'bot_erg' &&
        !sample.isComplete &&
        careerBotErgStateRef.current
      ) {
        const updated = setBotErgTargetWatts(
          careerBotErgStateRef.current,
          clampBotErgTargetWatts(sample.targetWatts)
        );
        careerBotErgStateRef.current = updated;
        setCareerBotErgHudSnapshot(getBotErgHudSnapshot(updated));
      }
    },
    [applyTrainingErgOutput]
  );

  const handleReturnToCareerHub = useCallback(() => {
    exitCareerContext({ keepActiveSlot: true });
    activeTourSaveRef.current = null;
    setActiveTourSave(null);
    setPendingTourStageResult(null);
    setGameState('title');
    if (activeCareerSlotIndexRef.current !== null) {
      const fresh = loadCareerSlots();
      careerSlotsRef.current = fresh;
      setCareerSlots(fresh);
      setIsCareerHubOpen(true);
    }
  }, [exitCareerContext]);

  const handleSaveAndExitTour = useCallback(() => {
    const active = activeTourSaveRef.current;
    if (!active) {
      setGameState('title');
      setWizardStep('none');
      return;
    }

    const stageIdx = Math.min(Math.max(0, active.currentStageIndex), active.tour.stages.length - 1);
    const currentStage = active.tour.stages[stageIdx];
    const currentFocusedId = simRef.current.riders.find((r) => r.isPlayer)?.id || active.focusedRiderId;

    let updatedSave: StageRaceSaveData;
    if (pendingTourStageResult || gameState === 'gameover') {
      updatedSave = {
        ...active,
        focusedRiderId: currentFocusedId,
        phase: active.currentStageIndex >= active.tour.stages.length ? 'completed' : 'between-stages',
        midStageSnapshot: undefined,
        updatedAt: Date.now(),
      };
    } else {
      const midSnapshot = buildMidStageSnapshot({
        stageNumber: currentStage?.stageNumber || stageIdx + 1,
        elapsedSeconds: simRef.current.elapsedSeconds,
        winnerFinishTime: simRef.current.winnerFinishTime,
        lastKomAnnounced: simRef.current.lastKomAnnounced,
        lastFinishAnnounced: simRef.current.lastFinishAnnounced,
        allFinishedAnnounced: simRef.current.allFinishedAnnounced,
        activeSectorId: simRef.current.activeSectorId,
        tacticalStatusText: simRef.current.tacticalStatusText,
        final600Slowed: simRef.current.final600Slowed,
        feedStationsMeters: simRef.current.feedStationsMeters,
        announcedFeedStations: simRef.current.announcedFeedStations,
        playerTeamOrder: playerTeamOrderRef.current,
        finishers: simRef.current.finishers,
        bannerCrossings: simRef.current.bannerCrossings,
        commentary: simRef.current.commentary,
        riders: simRef.current.riders,
        yellCooldownSec: simRef.current.yellCooldownSec,
        usedTrainerInStage: trainerUsedInSessionRef.current,
      });
      updatedSave = {
        ...active,
        focusedRiderId: currentFocusedId,
        phase: 'mid-stage',
        midStageSnapshot: midSnapshot,
        updatedAt: Date.now(),
      };
    }

    const isCareerTour =
      activeCareerSessionRef.current?.kind === 'race' &&
      activeCareerSessionRef.current.isStageRace;
    if (isCareerTour && activeCareerSessionRef.current?.kind === 'race') {
      const cSess = activeCareerSessionRef.current;
      const cState = careerSlotsRef.current[cSess.slotIndex];
      if (cState && cState.activeCareerStageRace) {
        const compactedCareerTour: StageRaceSaveData = {
          ...updatedSave,
          slotIndex: undefined,
          tour: {
            ...updatedSave.tour,
            stages: updatedSave.tour.stages.map((s) => ({
              ...s,
              route: s.route ? compactRouteForStorage(s.route) : null,
            })),
          },
          midStageSnapshot: updatedSave.midStageSnapshot
            ? {
                ...updatedSave.midStageSnapshot,
                commentary: updatedSave.midStageSnapshot.commentary.slice(-40),
              }
            : undefined,
        };
        const nextCareer: CareerSaveState = {
          ...cState,
          activeCareerStageRace:
            updatedSave.phase === 'completed'
              ? null
              : {
                  ...cState.activeCareerStageRace,
                  stageIndex: compactedCareerTour.currentStageIndex,
                  stageRaceSave: compactedCareerTour,
                  midStageDsTrackerState:
                    updatedSave.phase === 'mid-stage' && careerDsTrackerRef.current
                      ? { ...careerDsTrackerRef.current }
                      : null,
                },
          updatedAt: Date.now(),
        };
        const nextCareerSlots = saveCareerSlot(cSess.slotIndex, nextCareer);
        careerSlotsRef.current = nextCareerSlots;
        setCareerSlots(nextCareerSlots);
      }
      flushFitBackupToStorage();
      void flushAppStorageWrites();
      exitCareerContext({ keepActiveSlot: true });
      activeTourSaveRef.current = null;
      setActiveTourSave(null);
      setPendingTourStageResult(null);
      setWizardFlow('none');
      setWizardStep('none');
      setGameState('title');
      setIsCareerHubOpen(true);
      return;
    }

    const saveDivision = inferTourDivision(updatedSave);
    updatedSave.division = saveDivision;
    const currentSlots = loadStageRaceSlots();
    setSavedTourSlots(currentSlots);
    const targetSlotIndex =
      findSlotIndexForStageRaceSave(currentSlots, updatedSave) ??
      findAutoTargetStageRaceSlot(currentSlots);

    const linkedSeasonSlotIdx =
      updatedSave.seasonSlotIndex ?? activeSeasonSlotIndexRef.current;
    const isSeasonTour =
      linkedSeasonSlotIdx !== null && linkedSeasonSlotIdx !== undefined;

    if (targetSlotIndex === null && !isSeasonTour) {
      setPendingSlotReplacement({ mode: 'save-exit', saveData: updatedSave });
      return;
    }

    let persistedTourSave: StageRaceSaveData = updatedSave;
    if (targetSlotIndex !== null) {
      const res = saveStageRaceToSlot(
        { ...updatedSave, slotIndex: targetSlotIndex },
        targetSlotIndex
      );
      setSavedTourSlots(res.slots);
      persistedTourSave = res.saved;
    } else {
      // Compact stage routes and commentary when storing directly on Season save without overwriting full standalone tour slots
      persistedTourSave = {
        ...updatedSave,
        tour: {
          ...updatedSave.tour,
          stages: updatedSave.tour.stages.map((s) => ({
            ...s,
            route: s.route ? compactRouteForStorage(s.route) : null,
          })),
        },
        midStageSnapshot: updatedSave.midStageSnapshot
          ? {
              ...updatedSave.midStageSnapshot,
              commentary: updatedSave.midStageSnapshot.commentary.slice(-40),
            }
          : undefined,
      };
    }

    // If this stage race belongs to an active Season campaign, also keep activeStageRaceSave synced on the Season slot
    if (isSeasonTour) {
      const currentSeason =
        seasonSlotsRef.current[linkedSeasonSlotIdx] ||
        loadSeasonSlots()[linkedSeasonSlotIdx];
      if (currentSeason) {
        const updatedSeason: SeasonSaveData = {
          ...currentSeason,
          activeStageRaceSave:
            updatedSave.phase === 'completed'
              ? null
              : { ...persistedTourSave, seasonSlotIndex: linkedSeasonSlotIdx },
          updatedAt: Date.now(),
        };
        const nextSeasonSlots = saveSeasonToSlot(linkedSeasonSlotIdx, updatedSeason);
        seasonSlotsRef.current = nextSeasonSlots;
        setSeasonSlots(nextSeasonSlots);
      }
    }

    flushFitBackupToStorage();
    void flushAppStorageWrites();
    clearEphemeralRosterOverrides();
    activeTourSaveRef.current = null;
    setActiveTourSave(null);
    setPendingTourStageResult(null);
    setLatestSeasonResultLog(null);
    setWizardFlow('none');
    setWizardStep('none');
    setGameState('title');
    if (isSeasonTour) {
      setIsSeasonHubOpen(true);
    }
  }, [gameState, pendingTourStageResult, flushFitBackupToStorage, exitCareerContext]);

  const handleConfirmSlotReplacement = useCallback(
    (slotIndex: StageRaceSlotIndex) => {
      if (!pendingSlotReplacement) return;
      const { mode, saveData } = pendingSlotReplacement;
      setPendingSlotReplacement(null);
      if (mode === 'save-exit') {
        const res = saveStageRaceToSlot({ ...saveData, slotIndex }, slotIndex);
        setSavedTourSlots(res.slots);
        const linkedSeasonSlotIdx =
          saveData.seasonSlotIndex ?? activeSeasonSlotIndexRef.current;
        if (linkedSeasonSlotIdx !== null && linkedSeasonSlotIdx !== undefined) {
          const currentSeason =
            seasonSlotsRef.current[linkedSeasonSlotIdx] ||
            loadSeasonSlots()[linkedSeasonSlotIdx];
          if (currentSeason) {
            const updatedSeason: SeasonSaveData = {
              ...currentSeason,
              activeStageRaceSave:
                saveData.phase === 'completed'
                  ? null
                  : { ...res.saved, seasonSlotIndex: linkedSeasonSlotIdx },
              updatedAt: Date.now(),
            };
            const nextSeasonSlots = saveSeasonToSlot(linkedSeasonSlotIdx, updatedSeason);
            seasonSlotsRef.current = nextSeasonSlots;
            setSeasonSlots(nextSeasonSlots);
          }
        }
        flushFitBackupToStorage();
        void flushAppStorageWrites();
        activeTourSaveRef.current = null;
        setActiveTourSave(null);
        setPendingTourStageResult(null);
        setWizardFlow('none');
        setWizardStep('none');
        setGameState('title');
        if (linkedSeasonSlotIdx !== null && linkedSeasonSlotIdx !== undefined) {
          setIsSeasonHubOpen(true);
        }
        return;
      }
      openTourStageBriefing({ ...saveData, slotIndex }, 'new-tour');
    },
    [pendingSlotReplacement, openTourStageBriefing, flushFitBackupToStorage]
  );

  const handleSaveAndExitSingleRide = useCallback(() => {
    const riders = simRef.current.riders;
    const player = riders.find((r) => r.isPlayer) || riders[0];
    if (!player) {
      exitCareerContext({ keepActiveSlot: false });
      setWizardFlow('none');
      setWizardStep('none');
      setGameState('title');
      return;
    }

    const isTraining = isGroupRideRider(player) || activeRideMakeupRef.current === 'group-ride';
    if (isTraining) {
      flushFitBackupToStorage();
      activeSavedSingleRideIdRef.current = null;
      exitCareerContext({ keepActiveSlot: false });
      setWizardFlow('none');
      setWizardStep('none');
      setBriefingContext(null);
      setGameState('title');
      return;
    }
    const liveRoute = getActiveRoute();
    const resolvedDivision: TourDivision =
      (isTraining ? groupRideSelectionRef.current?.division : singleTeamSelectionRef.current?.division) ||
      tourDivision;

    const midSnapshot = buildMidStageSnapshot({
      stageNumber: 1,
      elapsedSeconds: simRef.current.elapsedSeconds,
      winnerFinishTime: simRef.current.winnerFinishTime,
      lastKomAnnounced: simRef.current.lastKomAnnounced,
      lastFinishAnnounced: simRef.current.lastFinishAnnounced,
      allFinishedAnnounced: simRef.current.allFinishedAnnounced,
      activeSectorId: simRef.current.activeSectorId,
      tacticalStatusText: simRef.current.tacticalStatusText,
      final600Slowed: simRef.current.final600Slowed,
      feedStationsMeters: simRef.current.feedStationsMeters,
      announcedFeedStations: simRef.current.announcedFeedStations,
      playerTeamOrder: playerTeamOrderRef.current,
      finishers: simRef.current.finishers,
      bannerCrossings: simRef.current.bannerCrossings,
      commentary: simRef.current.commentary,
      riders,
      yellCooldownSec: simRef.current.yellCooldownSec,
      usedTrainerInStage: trainerUsedInSessionRef.current,
    });

    const isCareerSingleRace =
      activeCareerSessionRef.current?.kind === 'race' &&
      !activeCareerSessionRef.current.isStageRace;
    if (isCareerSingleRace && activeCareerSessionRef.current?.kind === 'race') {
      const cSess = activeCareerSessionRef.current;
      const cState =
        careerSlotsRef.current[cSess.slotIndex] ?? loadCareerSlots()[cSess.slotIndex];
      const now = Date.now();
      if (cState) {
        const raceSnapshot: SavedSingleRideData = {
          version: 1,
          id: `career-mid-${cSess.slotIndex}-${cSess.scheduleItem.eventId}`,
          kind: 'single-race',
          division: resolvedDivision,
          makeup: activeRideMakeupRef.current,
          difficulty: simRef.current.difficulty || difficulty,
          playerRiderId: player.id || cState.playerRiderId,
          playerName: player.name,
          teamName: player.team,
          route: compactRouteForStorage(liveRoute),
          lockedRoster: buildLockedRosterFromRiders(riders),
          snapshot: {
            ...midSnapshot,
            commentary: midSnapshot.commentary.slice(-30),
          },
          customTeamSelection:
            activeRideMakeupRef.current === 'team'
              ? singleTeamSelectionRef.current || stageRaceTeamSelection
              : activeRideMakeupRef.current === 'world-championships'
                ? worldChampSelectionRef.current || worldChampTeamSelection
                : undefined,
          updatedAt: now,
        };
        const activeCareerMidRace: CareerActiveMidRaceState = {
          eventId: cSess.scheduleItem.eventId,
          eventName: cSess.scheduleItem.eventName,
          assignedRole: cSess.scheduleItem.assignedRole,
          reconBuffActive: cSess.scheduleItem.reconBuffActive,
          competitionMultiplier: cSess.competitionMultiplier,
          preRaceRatingRank: cSess.preRaceRatingRank,
          fieldSize: cSess.fieldSize,
          expectedRank: cSess.expectedRank,
          savedAt: now,
          raceSnapshot,
          dsTrackerState: careerDsTrackerRef.current
            ? { ...careerDsTrackerRef.current }
            : null,
        };
        const nextCareerSlots = saveCareerSlot(cSess.slotIndex, {
          ...cState,
          activeCareerMidRace,
          updatedAt: now,
        });
        careerSlotsRef.current = nextCareerSlots;
        setCareerSlots(nextCareerSlots);
      }
      flushFitBackupToStorage();
      void flushAppStorageWrites();
      exitCareerContext({ keepActiveSlot: true });
      activeSavedSingleRideIdRef.current = null;
      setWizardFlow('none');
      setWizardStep('none');
      setBriefingContext(null);
      setGameState('title');
      setIsCareerHubOpen(true);
      return;
    }

    const linkedSeasonSlotIdx = activeSeasonSlotIndexRef.current;
    const linkedSeasonEventIdx =
      linkedSeasonSlotIdx !== null
        ? seasonSlotsRef.current[linkedSeasonSlotIdx]?.currentEventIndex
        : undefined;

    const rideId = activeSavedSingleRideIdRef.current || `ride-${Date.now()}`;
    const res = saveSingleRideEvent({
      version: 1,
      id: rideId,
      kind: isTraining ? 'training-ride' : 'single-race',
      division: resolvedDivision,
      makeup: isTraining ? 'group-ride' : activeRideMakeupRef.current,
      difficulty: simRef.current.difficulty || difficulty,
      playerRiderId: player.id || selectedPlayerRiderId,
      playerName: player.name,
      teamName: player.team,
      route: liveRoute,
      lockedRoster: buildLockedRosterFromRiders(riders),
      snapshot: midSnapshot,
      customTeamSelection:
        !isTraining && activeRideMakeupRef.current === 'team'
          ? singleTeamSelectionRef.current || stageRaceTeamSelection
          : !isTraining && activeRideMakeupRef.current === 'world-championships'
          ? worldChampSelectionRef.current || worldChampTeamSelection
          : undefined,
      groupRideSelection: isTraining
        ? groupRideSelectionRef.current || groupRideSelection
        : undefined,
      groupRidePullDurationSec: isTraining ? groupRidePullDurationRef.current : undefined,
      ...(linkedSeasonSlotIdx !== null && !isTraining
        ? {
            seasonSlotIndex: linkedSeasonSlotIdx,
            seasonEventIndex: linkedSeasonEventIdx,
          }
        : {}),
      updatedAt: Date.now(),
    });

    if (linkedSeasonSlotIdx !== null && !isTraining) {
      const currentSeason =
        seasonSlotsRef.current[linkedSeasonSlotIdx] ||
        loadSeasonSlots()[linkedSeasonSlotIdx];
      if (currentSeason) {
        const updatedSeason: SeasonSaveData = {
          ...currentSeason,
          activeClassicMidRideId: res.saved.id,
          updatedAt: Date.now(),
        };
        const nextSeasonSlots = saveSeasonToSlot(linkedSeasonSlotIdx, updatedSeason);
        seasonSlotsRef.current = nextSeasonSlots;
        setSeasonSlots(nextSeasonSlots);
      }
    }

    flushFitBackupToStorage();
    void flushAppStorageWrites();
    setSavedSingleRides(res.rides);
    activeSavedSingleRideIdRef.current = null;
    setWizardFlow('none');
    setWizardStep('none');
    setBriefingContext(null);
    setGameState('title');
    if (linkedSeasonSlotIdx !== null && !isTraining) {
      setIsSeasonHubOpen(true);
    }
  }, [
    tourDivision,
    difficulty,
    selectedPlayerRiderId,
    stageRaceTeamSelection,
    worldChampTeamSelection,
    groupRideSelection,
    flushFitBackupToStorage,
    exitCareerContext,
  ]);

  const handleFinalizeCurrentTourStage = useCallback(() => {
    const active = activeTourSaveRef.current;
    if (!active) {
      setGameState('gameover');
      return;
    }

    const stageIdx = Math.min(Math.max(0, active.currentStageIndex), active.tour.stages.length - 1);
    const stage = active.tour.stages[stageIdx];
    const stageRoute = stage?.route || getActiveRoute();
    const stageDistKm = stageRoute.totalDistanceKm;
    const finishPts = resolveStageFinishPoints(stageRoute);

    const { updatedStats, stageResult } = finalizeStageForTour({
      stageNumber: stage?.stageNumber || stageIdx + 1,
      stageName: stage?.name || `Stage ${stageIdx + 1}`,
      stageDistanceKm: stageDistKm,
      previousStats: active.riderStats,
      lockedRoster: active.lockedRoster,
      riders: simRef.current.riders,
      finishers: simRef.current.finishers,
      bannerCrossings: simRef.current.bannerCrossings,
      finishPointsType: finishPts.finishPointsType,
      finishKomCategory: finishPts.finishKomCategory,
      isFlatSprintStage: isDesignatedFlatSprintStage(stageRoute, finishPts.finishPointsType),
    });

    const nextStageIndex = stageIdx + 1;
    const isFinalTourStage = nextStageIndex >= active.tour.stages.length;
    const saveDivision = inferTourDivision(active);
    const resolvedTourRunId =
      active.tourRunId || `tour-${active.tour.id}-${active.updatedAt || Date.now()}`;
    const playerRider =
      simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
    const usedTrainerOnStage = Boolean(
      trainerUsedInSessionRef.current || bleStateRef.current.trainerStatus === 'connected'
    );
    const playerFinishedStage = Boolean(
      playerRider?.hasFinished || simRef.current.finishers.some((f) => f.isPlayer)
    );
    const shouldLogStage = shouldLogTrainerRace({
      usedTrainer: usedTrainerOnStage,
      isGroupRide: false,
      playerHasFinished: playerFinishedStage,
    });
    const nextTrainerStagesCompleted =
      (active.trainerStagesCompleted ?? 0) + (shouldLogStage ? 1 : 0);

    const isCareerStageRace =
      activeCareerSessionRef.current?.kind === 'race' &&
      activeCareerSessionRef.current.isStageRace;

    const currentSlots = isCareerStageRace ? null : loadStageRaceSlots();
    const targetSlotIndex: StageRaceSlotIndex = currentSlots
      ? findSlotIndexForStageRaceSave(currentSlots, active) ??
        findAutoTargetStageRaceSlot(currentSlots) ??
        0
      : 0;

    const nextSave: StageRaceSaveData = {
      ...active,
      slotIndex: isCareerStageRace ? undefined : targetSlotIndex,
      division: saveDivision,
      tourRunId: resolvedTourRunId,
      trainerStagesCompleted: nextTrainerStagesCompleted,
      currentStageIndex: nextStageIndex,
      phase: isFinalTourStage ? 'completed' : 'between-stages',
      riderStats: updatedStats,
      completedStages: [...active.completedStages, stageResult],
      midStageSnapshot: undefined,
      updatedAt: Date.now(),
    };

    let finalSavedTour: StageRaceSaveData = nextSave;
    if (!isCareerStageRace) {
      const res = saveStageRaceToSlot(nextSave, targetSlotIndex);
      setSavedTourSlots(res.slots);
      finalSavedTour = res.saved;
    }

    // Settle Season Stage Race stage points, final GC/Sprint/KOM points, and <40% glycogen fatigue
    const seasonSlotIdx = isCareerStageRace
      ? null
      : nextSave.seasonSlotIndex ?? activeSeasonSlotIndexRef.current;
    if (seasonSlotIdx !== null && seasonSlotIdx !== undefined) {
      const currentSeason = seasonSlotsRef.current[seasonSlotIdx];
      if (currentSeason) {
        const settled = settleSeasonStageRaceStageResult({
          seasonSave: currentSeason,
          tourSave: finalSavedTour,
          stageResult,
          finalRiders: simRef.current.riders,
          isFinalStage: isFinalTourStage,
        });
        const nextSeasonSlots = saveSeasonToSlot(seasonSlotIdx, settled.updatedSeason);
        seasonSlotsRef.current = nextSeasonSlots;
        setSeasonSlots(nextSeasonSlots);
        setLatestSeasonResultLog(settled.resultLog);

        // Update the stage race slot with the fatigued lockedRoster for tomorrow's stage
        const updatedTourRes = saveStageRaceToSlot(settled.updatedTourSave, targetSlotIndex);
        setSavedTourSlots(updatedTourRes.slots);
        finalSavedTour = updatedTourRes.saved;
      }
    }

    // Settle Career Mode Stage Race execution (stage XP, Trust, Rep, overnight recovery/glycogen, Rest Day, & Tour Finale)
    if (
      isCareerStageRace &&
      activeCareerSessionRef.current?.kind === 'race' &&
      careerDsTrackerRef.current &&
      !careerSettledForSessionRef.current
    ) {
      const cSess = activeCareerSessionRef.current;
      const cState = careerSlotsRef.current[cSess.slotIndex];
      const activeCareerTour = cState?.activeCareerStageRace;
      if (cState && activeCareerTour) {
        careerSettledForSessionRef.current = true;
        const pFin = stageResult.finishers.find((f) => f.isPlayer);
        const pRank = pFin?.rank ?? stageResult.finishers.length;
        const protectedLeaderFinishRank = resolveProtectedLeaderFinishRank(
          stageResult.finishers,
          simRef.current.riders,
          cState.currentTeam,
          careerDsTrackerRef.current.protectedLeaderId,
          careerDsTrackerRef.current.protectedLeaderRole
        );
        const bannerPointsCollected = computePlayerBannerPointsCollected(
          simRef.current.bannerCrossings,
          pFin?.riderId ?? playerRider?.id
        );
        const isBunchSprintFinish = isBunchSprintFinishFromFinishers(stageResult.finishers);
        const endingGlycogenByRiderId: Record<string, number> = {};
        for (const r of simRef.current.riders) {
          endingGlycogenByRiderId[r.id] = Math.max(0, Math.min(100, r.glycogenPercent));
        }
        const tourDiv = toTourDivision(cState.division);
        const baseRoster = getDefaultRosterForDivision(tourDiv);
        const liveRoster = materializeWorldRoster(baseRoster, cState.worldRosterOverlay, cState);
        const settled = settleCareerStageResult({
          career: cState,
          activeStageRace: activeCareerTour,
          trackerState: careerDsTrackerRef.current,
          outcome: {
            finishRank: Math.max(1, pRank),
            fieldSize: Math.max(1, stageResult.finishers.length),
            competitionMultiplier: cSess.competitionMultiplier,
            preRaceRatingRank: cSess.preRaceRatingRank,
            expectedRank: cSess.expectedRank,
            protectedLeaderFinishRank,
            protectedLeaderTargetRank:
              careerDsTrackerRef.current.protectedLeaderTargetRank,
            bannerPointsCollected,
            isBunchSprintFinish,
          },
          updatedStageRaceSave: finalSavedTour,
          stageResult,
          playerEndingGlycogenPct: playerRider?.glycogenPercent ?? 100,
          playerTotalWPrimeBurned: Math.max(0, playerRider?.totalWPrimeBurned ?? 0),
          playerBaseWPrimeMax: playerRider?.baseWPrimeMax ?? playerRider?.wPrimeMax,
          endingGlycogenByRiderId,
          trainingFocus: cState.trainingFocus,
          liveRoster,
          baseRoster,
        });
        finalSavedTour = settled.updatedStageRaceSave;
        const nextCareerSlots = saveCareerSlot(cSess.slotIndex, settled.updatedCareer);
        careerSlotsRef.current = nextCareerSlots;
        setCareerSlots(nextCareerSlots);
        void flushAppStorageWrites();
        setCareerDsHudSnapshot(null);
        setLatestCareerRaceDebrief({
          eventName: `${cSess.scheduleItem.eventName} · Stage ${stageResult.stageNumber}`,
          dsGrade: settled.graded.dsGrade,
          compliancePct: settled.graded.compliancePct,
          dsTrustDelta: settled.graded.dsTrustDelta,
          reputationDelta:
            settled.graded.reputationDelta + (settled.finaleResult?.finaleRepBonus ?? 0),
          targetStat: settled.graded.raceReward.targetStat,
          specificXp: settled.graded.raceReward.specificXp,
          flexXp: settled.graded.raceReward.flexXp,
          totalXp:
            settled.graded.raceReward.grandTotalXp + (settled.finaleResult?.finaleBonusXp ?? 0),
          focusBonusXp: settled.payout.creditedFocusXp,
          focusStat: settled.graded.raceReward.focusStat,
          focusSpilledToFlex: settled.payout.focusSpilledToFlex,
          debriefNotes: settled.graded.debriefNotes,
          isStageRace: true,
          stageNumber: stageResult.stageNumber,
          totalStages: activeCareerTour.totalStages,
          overnightFatigueRecovery: settled.recovery.fatigueDelta,
          isRestDay: settled.recovery.isRestDay,
          overnightGlycogenPct: settled.recovery.overnightGlycogenPct,
          finalGcRank: settled.finaleResult?.playerGcRank,
          finalClassificationSummary: settled.finaleResult?.classificationSummary,
          offSeasonReady: settled.finaleResult?.offSeasonReady ?? false,
        });
      }
    }

    activeTourSaveRef.current = finalSavedTour;
    setActiveTourSave(finalSavedTour);
    setPendingTourStageResult(stageResult);
    flushFitBackupToStorage();
    const latestFit = fitRecorderRef.current.getSummary();
    setFitSummary(latestFit);
    const stageFitSession = fitRecorderRef.current.getSession();
    if (stageFitSession && stageFitSession.records.length > 0) {
      void saveFitBackupToVault({
        session: stageFitSession,
        rideMode: 'stage_race',
        summary: latestFit,
      }).then((archived) => {
        if (archived) setActiveFitBackupId(archived.id);
      });
    }

    if (shouldLogStage && playerRider) {
      const stageHistoryId = `${resolvedTourRunId}-stage-${stageResult.stageNumber}`;
      if (!historyLoggedSessionIdsRef.current.has(stageHistoryId)) {
        historyLoggedSessionIdsRef.current.add(stageHistoryId);
        const stageRecord = buildTourStageHistoryRecord({
          sessionId: stageHistoryId,
          tourRunId: resolvedTourRunId,
          saveData: finalSavedTour,
          stageResult,
          stageRoute,
          player: playerRider,
          allRiders: simRef.current.riders,
          fitSummary: latestFit,
          trainerName: bleStateRef.current.trainerName,
          userCpWatts: userPowerProfileRef.current.userCpWatts,
        });
        const stageAppend = appendTrainerRaceRecord(stageRecord);
        let latestRecords = stageAppend.records;
        let tourOverallRecordId: string | undefined;

        if (isFinalTourStage && nextTrainerStagesCompleted > 0) {
          const linkedStages = latestRecords.filter(
            (r) => r.eventKind === 'tour-stage' && r.tourRunId === resolvedTourRunId
          );
          const overallRecord = buildTourOverallHistoryRecord({
            tourRunId: resolvedTourRunId,
            saveData: finalSavedTour,
            linkedStageRecords: linkedStages,
            trainerName: bleStateRef.current.trainerName,
            userCpWatts: userPowerProfileRef.current.userCpWatts,
          });
          const overallAppend = appendTrainerRaceRecord(overallRecord);
          latestRecords = overallAppend.records;
          tourOverallRecordId = overallRecord.id;
        }

        setTrainerRaceHistory(latestRecords);
        setLatestHistoryReceipt({
          recordId: stageRecord.id,
          eventKind: tourOverallRecordId ? 'tour-overall' : 'tour-stage',
          courseName: stageRecord.courseName,
          ...(tourOverallRecordId ? { tourOverallRecordId } : {}),
          prDelta: stageAppend.prDelta,
        });
        const careerSessForLink = activeCareerSessionRef.current;
        if (isFinalTourStage && careerSessForLink?.kind === 'race') {
          const curCareer = careerSlotsRef.current[careerSessForLink.slotIndex];
          const linkedHistoryId = tourOverallRecordId ?? stageRecord.id;
          if (curCareer) {
            const patchedCareer: CareerSaveState = {
              ...curCareer,
              schedule: curCareer.schedule.map((s) =>
                s.eventId === careerSessForLink.scheduleItem.eventId
                  ? { ...s, historyRecordId: linkedHistoryId }
                  : s
              ),
              updatedAt: Date.now(),
            };
            const patchedSlots = saveCareerSlot(careerSessForLink.slotIndex, patchedCareer);
            careerSlotsRef.current = patchedSlots;
            setCareerSlots(patchedSlots);
            void flushAppStorageWrites();
          }
        }
      }
    } else {
      setLatestHistoryReceipt(null);
    }

    setGameState('gameover');
  }, [flushFitBackupToStorage]);

  const recordCompletedSingleRaceIfTrainer = useCallback(
    (latestFitSummary?: FitSummaryStats): string | null => {
      const riders = simRef.current.riders;
      const player = riders.find((r) => r.isPlayer) || riders[0];
      if (!player) {
        setLatestHistoryReceipt(null);
        return null;
      }

      const isGroupRide =
        isGroupRideRider(player) || activeRideMakeupRef.current === 'group-ride';
      const usedTrainer = Boolean(
        trainerUsedInSessionRef.current || bleStateRef.current.trainerStatus === 'connected'
      );
      const playerFinished = Boolean(
        player.hasFinished || simRef.current.finishers.some((f) => f.isPlayer)
      );

      if (
        !shouldLogTrainerRace({
          usedTrainer,
          isGroupRide,
          playerHasFinished: playerFinished,
        })
      ) {
        setLatestHistoryReceipt(null);
        return null;
      }

      const sessionId = raceSessionIdRef.current;
      if (historyLoggedSessionIdsRef.current.has(sessionId)) {
        return null;
      }
      historyLoggedSessionIdsRef.current.add(sessionId);

      const liveRoute = getActiveRoute();
      const rawMakeup = activeRideMakeupRef.current;
      const normalizedMakeup: TrainerRaceMakeup =
        rawMakeup === 'group-ride' ? 'team' : rawMakeup;
      const resolvedDivision: TourDivision =
        singleTeamSelectionRef.current?.division ||
        worldChampSelectionRef.current?.division ||
        inferDivisionFromRiderId(player.id);

      const record = buildSingleRaceHistoryRecord({
        sessionId,
        division: resolvedDivision,
        raceMakeup: normalizedMakeup,
        difficulty: simRef.current.difficulty || difficulty,
        route: liveRoute,
        player,
        allRiders: riders,
        finishers: simRef.current.finishers,
        elapsedSeconds: simRef.current.elapsedSeconds,
        fitSummary: latestFitSummary ?? fitRecorderRef.current.getSummary(),
        trainerName: bleStateRef.current.trainerName,
        userCpWatts: userPowerProfileRef.current.userCpWatts,
      });

      const appended = appendTrainerRaceRecord(record);
      setTrainerRaceHistory(appended.records);
      setLatestHistoryReceipt({
        recordId: record.id,
        eventKind: 'single-race',
        courseName: record.courseName,
        prDelta: appended.prDelta,
      });
      return record.id;
    },
    [tourDivision, difficulty]
  );

  const handleFinalizeCurrentSingleRace = useCallback(() => {
    const riders = simRef.current.riders;
    const player = riders.find((r) => r.isPlayer) || riders[0];
    const isGroupRide = Boolean(
      (player && isGroupRideRider(player)) || activeRideMakeupRef.current === 'group-ride'
    );
    const liveRoute = getActiveRoute();
    const totalMeters = Math.max(1000, (liveRoute.totalDistanceKm || 1) * 1000);

    // If any riders are still on the course when the podium is opened (e.g. clicking PODIUM early),
    // project their finish times and finalize the full classification just like finalizeStageForTour.
    if (!isGroupRide && riders.length > 0 && simRef.current.finishers.length < riders.length) {
      const completedFinishers: RaceFinisher[] = [...simRef.current.finishers].sort(
        (a, b) => a.rank - b.rank
      );
      const finishedSet = new Set(completedFinishers.map((f) => f.riderId));
      for (const r of riders) {
        if (finishedSet.has(r.id)) {
          r.activeGelRemaining = 0;
        }
      }
      const remaining = riders
        .filter((r) => !finishedSet.has(r.id))
        .sort((a, b) => b.distance - a.distance);

      let lastFinishTime =
        completedFinishers.length > 0
          ? completedFinishers[completedFinishers.length - 1].finishTimeSec
          : simRef.current.elapsedSeconds || totalMeters / 11.5;
      const winnerTime =
        completedFinishers.length > 0
          ? completedFinishers[0].finishTimeSec
          : lastFinishTime;

      for (const r of remaining) {
        const remainingMeters = Math.max(0, totalMeters - r.distance);
        const estTimeToFinishSec = remainingMeters / Math.max(6.0, r.speed || 9.0);
        const estGapFromWinner =
          typeof r.liveTimeGapSec === 'number' &&
          Number.isFinite(r.liveTimeGapSec) &&
          r.liveTimeGapSec > 0
            ? r.liveTimeGapSec
            : estTimeToFinishSec;
        const projectedFinishSec = Math.max(
          lastFinishTime + 0.5,
          winnerTime + estGapFromWinner
        );
        lastFinishTime = projectedFinishSec;
        projectUnfinishedRiderEndOfStageGlycogen(r, estTimeToFinishSec, 1.0);
        const rank = completedFinishers.length + 1;
        const deltaSec = Math.max(0, projectedFinishSec - winnerTime);
        const deltaText = rank === 1 ? 'Winner' : `+${deltaSec.toFixed(1)}`;
        completedFinishers.push({
          rank,
          riderId: r.id,
          name: r.name,
          lastName: getRiderLastName(r.name),
          team: r.team || 'WorldTour',
          nationality: r.nationality || 'FRA',
          jerseyColor: r.jerseyColor,
          isPlayer: r.isPlayer,
          isUserTeam: r.isUserTeam,
          finishTimeSec: projectedFinishSec,
          deltaSeconds: deltaSec,
          deltaText,
          phenotype: r.phenotype,
        });
      }

      const stageFinishMeta = resolveStageFinishPoints(liveRoute);
      const isFlatSprint = isDesignatedFlatSprintStage(
        liveRoute,
        stageFinishMeta.finishPointsType
      );
      const uciFinishers = computeOfficialUciGCTimes(completedFinishers, {
        isFlatSprintStage: isFlatSprint,
      });
      simRef.current.finishers = uciFinishers;
      if (uciFinishers.length > 0) {
        simRef.current.winnerFinishTime = uciFinishers[0].finishTimeSec;
      }
      const uciMap = new Map(uciFinishers.map((f) => [f.riderId, f]));
      for (const r of riders) {
        const uciFin = uciMap.get(r.id);
        if (uciFin) {
          r.hasFinished = true;
          r.activeGelRemaining = 0;
          r.distance = Math.max(r.distance, totalMeters);
          r.finishTime = uciFin.finishTimeSec;
          r.finishRank = uciFin.rank;
          r.finishDeltaText = uciFin.deltaText;
          r.officialGCTime = uciFin.officialGCTime ?? uciFin.gcFinishTimeSec;
        }
      }
    } else {
      for (const r of riders) {
        r.activeGelRemaining = 0;
      }
    }

    simRef.current.allFinishedAnnounced = true;
    if (postFinishAutoFastForwardActiveRef.current) {
      postFinishAutoFastForwardActiveRef.current = false;
      setPostFinishAutoFastForwardActive(false);
    }

    const playerDone = riders.find((r) => r.isPlayer);
    if (playerDone) setPlayerState({ ...playerDone });
    setAllRidersState([...riders]);
    setFinishersState([...simRef.current.finishers]);

    if (activeSavedSingleRideIdRef.current) {
      setSavedSingleRides(deleteSavedSingleRide(activeSavedSingleRideIdRef.current));
      activeSavedSingleRideIdRef.current = null;
    }
    flushFitBackupToStorage();
    const latestFit = fitRecorderRef.current.getSummary();
    setFitSummary(latestFit);
    const raceFitSession = fitRecorderRef.current.getSession();
    if (raceFitSession && raceFitSession.records.length > 0) {
      void saveFitBackupToVault({
        session: raceFitSession,
        rideMode: isGroupRide ? 'group_ride' : 'single_race',
        summary: latestFit,
      }).then((archived) => {
        if (archived) setActiveFitBackupId(archived.id);
      });
    }
    const loggedHistoryRecordId = recordCompletedSingleRaceIfTrainer(latestFit);

    // Settle Season Classic / Monument points & fatigue if active (once per race session)
    if (
      activeSeasonSlotIndexRef.current !== null &&
      !isGroupRide &&
      !classicSeasonSettledForSessionRef.current
    ) {
      const sIdx = activeSeasonSlotIndexRef.current;
      const latestSlots = loadSeasonSlots();
      const activeSeason = seasonSlotsRef.current[sIdx] || latestSlots[sIdx];
      if (activeSeason) {
        classicSeasonSettledForSessionRef.current = true;
        const settled = settleSeasonClassicResult({
          seasonSave: activeSeason,
          finishers: simRef.current.finishers,
          finalRiders: riders,
        });
        const nextSeasonSlots = saveSeasonToSlot(sIdx, settled.updatedSeason);
        seasonSlotsRef.current = nextSeasonSlots;
        setSeasonSlots(nextSeasonSlots);
        void flushAppStorageWrites();
        setLatestSeasonResultLog(settled.resultLog);
      }
    }

    // Settle Career Mode Training Ride, standalone Training Ride, or Career 1-day Race
    if (activeCareerSessionRef.current && !careerSettledForSessionRef.current) {
      const cSess = activeCareerSessionRef.current;
      if (cSess.kind === 'training' && cSess.standalone) {
        careerSettledForSessionRef.current = true;
        void bluetoothCyclingManager.exitErgMode();
        trainingControlModeRef.current = 'terrain';
        setTrainingControlMode('terrain');
        manualErgWattsRef.current = MANUAL_ERG_DEFAULT_WATTS;
        setManualErgWatts(MANUAL_ERG_DEFAULT_WATTS);
        botErgWorkoutOffsetWattsRef.current = 0;
        setBotErgWorkoutOffsetWatts(0);
        careerWorkoutErgEnabledRef.current = false;
        setCareerWorkoutErgEnabled(false);
        careerWorkoutLastStepIdxRef.current = -1;
        careerWorkoutLastErgWattsRef.current = null;
        careerWorkoutLastErgSentMsRef.current = 0;
        careerWorkoutSampleRef.current = null;
        setCareerWorkoutHudSample(null);
        careerEscortStateRef.current = null;
        careerEscortModeRef.current = null;
        setCareerEscortHudMode(null);
        careerBotErgStateRef.current = null;
        setCareerBotErgHudSnapshot(null);
        careerTrainingTrackerRef.current = null;
        setCareerTrainingHudSnapshot(null);
        setLatestCareerTrainingDebrief(null);
      } else {
        const cState = cSess.slotIndex !== null ? careerSlotsRef.current[cSess.slotIndex] : null;
        if (cState && cSess.slotIndex !== null) {
          if (cSess.kind === 'training' && careerTrainingTrackerRef.current) {
          careerSettledForSessionRef.current = true;
          const workoutCompletedFlag = Boolean(
            careerWorkoutSampleRef.current?.isComplete || cooldownWorkoutWasCompletedRef.current
          );
          void bluetoothCyclingManager.exitErgMode();
          trainingControlModeRef.current = 'terrain';
          setTrainingControlMode('terrain');
          manualErgWattsRef.current = MANUAL_ERG_DEFAULT_WATTS;
          setManualErgWatts(MANUAL_ERG_DEFAULT_WATTS);
          botErgWorkoutOffsetWattsRef.current = 0;
          setBotErgWorkoutOffsetWatts(0);
          careerWorkoutErgEnabledRef.current = false;
          setCareerWorkoutErgEnabled(false);
          careerWorkoutLastStepIdxRef.current = -1;
          careerWorkoutLastErgWattsRef.current = null;
          careerWorkoutLastErgSentMsRef.current = 0;
          careerWorkoutSampleRef.current = null;
          setCareerWorkoutHudSample(null);
          careerEscortStateRef.current = null;
          careerEscortModeRef.current = null;
          setCareerEscortHudMode(null);
          careerBotErgStateRef.current = null;
          setCareerBotErgHudSnapshot(null);
          const nextEvent = cState.schedule.find((s) => s.eventId === cSess.eventId) ?? cState.schedule.find((s) => s.status === 'upcoming');
          const finalized = finalizeTrainingSession(careerTrainingTrackerRef.current, {
            sessionsAlreadyInBlock: nextEvent?.trainingSessionsUsedInBlock ?? 0,
            rodeWithTeamLeader: cSess.rodeWithTeamLeader,
            trainingFocus: cState.trainingFocus,
            workoutCompletedFlag,
          });
          const targetStat = getTrainingTargetStat(cSess.type);
          const reconBuffEarned =
            finalized.eligibleForRewards &&
            (finalized.reconBuffEarned ||
              Boolean(
                cSess.grantReconBuff &&
                  finalized.metrics.activeMinutes >= 15 &&
                  finalized.metrics.inZoneRatio >= 0.75
              ));
          let payout: ReturnType<typeof applyCareerXpPayout> | null = null;
          if (finalized.eligibleForRewards) {
            const updatedSchedule = cState.schedule.map((s) => {
              if (nextEvent && s.eventId === nextEvent.eventId) {
                return {
                  ...s,
                  trainingSessionsUsedInBlock: s.trainingSessionsUsedInBlock + 1,
                  reconBuffActive: s.reconBuffActive || reconBuffEarned,
                };
              }
              return s;
            });
            payout = applyCareerXpPayout({
              stats: cState.playerStats,
              xpBank: cState.xpBank,
              specificXpPools: cState.specificXpPools,
              flexXp: finalized.reward.flexXp,
              specificXp: finalized.reward.specificXp,
              targetStat,
              specificStatSplit: finalized.specificStatSplit,
              focusStat: finalized.reward.focusStat,
              focusBonusXp: finalized.reward.focusBonusXp,
            });
            const updatedCareer: CareerSaveState = {
              ...cState,
              xpBank: payout.xpBank,
              specificXpPools: payout.specificXpPools,
              playerFatigue: Math.max(
                0,
                Math.min(100, cState.playerFatigue + finalized.reward.fatigueDelta)
              ),
              dsTrust: Math.max(
                0,
                Math.min(100, cState.dsTrust + finalized.reward.dsTrustDelta)
              ),
              schedule: updatedSchedule,
              updatedAt: Date.now(),
            };
            const nextCareerSlots = saveCareerSlot(cSess.slotIndex, updatedCareer);
            careerSlotsRef.current = nextCareerSlots;
            setCareerSlots(nextCareerSlots);
            void flushAppStorageWrites();
          }
          setCareerTrainingHudSnapshot(null);
          setLatestCareerTrainingDebrief({
            sessionLabel:
              cSess.structuredWorkout?.name ?? cSess.type.replace(/_/g, ' ').toUpperCase(),
            inZoneRatio: finalized.metrics.inZoneRatio,
            activeMinutes: finalized.metrics.activeMinutes,
            completedGoals: finalized.completedGoals,
            targetStat,
            specificXp: finalized.reward.specificXp,
            specificXpBreakdown: payout?.creditedSpecificByStat,
            flexXp: finalized.reward.flexXp,
            totalXp: finalized.reward.grandTotalXp,
            completionBonusXp: finalized.reward.completionBonusXp,
            completedPrescribedWorkout: finalized.completedPrescribedWorkout,
            focusBonusXp: payout?.creditedFocusXp ?? 0,
            focusStat: finalized.reward.focusStat,
            focusSpilledToFlex: payout?.focusSpilledToFlex ?? false,
            fatigueDelta: finalized.reward.fatigueDelta,
            dsTrustDelta: finalized.reward.dsTrustDelta,
            reconBuffEarned,
          });
        } else if (cSess.kind === 'team_shootout') {
          careerSettledForSessionRef.current = true;
          const pFin = simRef.current.finishers.find((f) => f.isPlayer);
          const pRank = Math.max(1, Math.min(cSess.teamSize, pFin?.rank ?? cSess.teamSize));
          const nextEvent =
            cState.schedule.find((s) => s.eventId === cSess.eventId) ??
            cState.schedule.find((s) => s.status === 'upcoming');
          const reward = calculateShootoutReward({
            distanceKm: cSess.distanceKm,
            finishRank: pRank,
            expectedRank: cSess.playerExpectedRank,
            teamSize: cSess.teamSize,
            archetype: cSess.archetype,
            sessionsAlreadyInBlock: nextEvent?.trainingSessionsUsedInBlock ?? 0,
            trainingFocus: cState.trainingFocus,
          });
          const payout = applyCareerXpPayout({
            stats: cState.playerStats,
            xpBank: cState.xpBank,
            specificXpPools: cState.specificXpPools,
            flexXp: reward.flexXp,
            specificXp: reward.specificXp,
            targetStat: reward.targetStat,
            focusStat: reward.focusStat,
            focusBonusXp: reward.focusBonusXp,
          });
          const updatedSchedule = cState.schedule.map((s) =>
            nextEvent && s.eventId === nextEvent.eventId
              ? { ...s, trainingSessionsUsedInBlock: s.trainingSessionsUsedInBlock + 1 }
              : s
          );
          const updatedCareer: CareerSaveState = {
            ...cState,
            xpBank: payout.xpBank,
            specificXpPools: payout.specificXpPools,
            dsTrust: Math.max(0, Math.min(100, cState.dsTrust + reward.dsTrustDelta)),
            schedule: updatedSchedule,
            updatedAt: Date.now(),
          };
          const nextCareerSlots = saveCareerSlot(cSess.slotIndex, updatedCareer);
          careerSlotsRef.current = nextCareerSlots;
          setCareerSlots(nextCareerSlots);
          void flushAppStorageWrites();

          const shootoutResults = buildShootoutDebriefRows({
            predictions: cSess.predictions,
            finishers: simRef.current.finishers,
          });
          setTeamShootoutHudSnapshot(null);
          setLatestCareerTrainingDebrief({
            sessionLabel: 'TEAM SHOOTOUT',
            inZoneRatio: 1,
            activeMinutes: Math.max(1, Math.round(simRef.current.elapsedSeconds / 60)),
            completedGoals: [],
            targetStat: reward.targetStat,
            specificXp: reward.specificXp,
            flexXp: reward.flexXp,
            totalXp: reward.grandTotalXp,
            focusBonusXp: payout.creditedFocusXp,
            focusStat: reward.focusStat,
            focusSpilledToFlex: payout.focusSpilledToFlex,
            fatigueDelta: 0,
            dsTrustDelta: reward.dsTrustDelta,
            reconBuffEarned: false,
            isTeamShootout: true,
            actualRank: pRank,
            expectedRank: cSess.playerExpectedRank,
            playerBibLabel: cSess.playerBibLabel,
            teamSize: cSess.teamSize,
            baseXp: reward.baseXp,
            performanceMultiplier: reward.performanceMultiplier,
            blockMultiplier: reward.blockMultiplier,
            shootoutOutcome: reward.outcome,
            shootoutResults,
          });
        } else if (cSess.kind === 'race' && careerDsTrackerRef.current) {
          careerSettledForSessionRef.current = true;
          const pFin = simRef.current.finishers.find((f) => f.isPlayer);
          const pRank = pFin?.rank ?? simRef.current.finishers.length;
          const protectedLeaderFinishRank = resolveProtectedLeaderFinishRank(
            simRef.current.finishers,
            riders,
            cState.currentTeam,
            careerDsTrackerRef.current.protectedLeaderId,
            careerDsTrackerRef.current.protectedLeaderRole
          );
          const bannerPointsCollected = computePlayerBannerPointsCollected(
            simRef.current.bannerCrossings,
            pFin?.riderId ?? riders.find((r) => r.isPlayer)?.id
          );
          const isBunchSprintFinish = isBunchSprintFinishFromFinishers(
            simRef.current.finishers
          );
          const graded = gradeRaceExecution(careerDsTrackerRef.current, {
            finishRank: Math.max(1, pRank),
            fieldSize: Math.max(1, riders.length),
            competitionMultiplier: cSess.competitionMultiplier,
            preRaceRatingRank: cSess.preRaceRatingRank,
            expectedRank: cSess.expectedRank,
            protectedLeaderFinishRank,
            protectedLeaderTargetRank:
              careerDsTrackerRef.current.protectedLeaderTargetRank,
            bannerPointsCollected,
            isBunchSprintFinish,
            trainingFocus: cState.trainingFocus,
          });
          const targetStat = graded.raceReward.targetStat;
          let newJerseyEarned: 'national' | 'world' | null = null;
          let nextJerseys = [...cState.activeJerseys];
          if (pRank === 1 && cSess.scheduleItem.kind === 'nationals') {
            newJerseyEarned = 'national';
            nextJerseys = [
              ...nextJerseys.filter((j) => j.type !== 'national'),
              {
                type: 'national',
                nationality: cState.nationality,
                earnedSeasonYear: cState.seasonYear,
                expiresAfterSeasonYear: cState.seasonYear + 1,
              },
            ];
          } else if (pRank === 1 && cSess.scheduleItem.kind === 'worlds') {
            newJerseyEarned = 'world';
            nextJerseys = [
              ...nextJerseys.filter((j) => j.type !== 'world'),
              {
                type: 'world',
                nationality: cState.nationality,
                earnedSeasonYear: cState.seasonYear,
                expiresAfterSeasonYear: cState.seasonYear + 1,
              },
            ];
          }

          // Update UCI standings inside activeSeasonState
          let nextSeasonState = cState.activeSeasonState;
          const riderPtsLookup: Record<string, number> = {};
          if (nextSeasonState) {
            const nextRiderStandings = { ...nextSeasonState.riderStandings };
            const nextTeamStandings = { ...nextSeasonState.teamStandings };
            const ptsTable = [100, 65, 50, 40, 32, 26, 22, 18, 15, 13, 12, 11, 10, 9, 8];
            const mult = cSess.competitionMultiplier;
            simRef.current.finishers.slice(0, ptsTable.length).forEach((fin, idx) => {
              const pts = Math.round(ptsTable[idx] * mult);
              const prevR = nextRiderStandings[fin.riderId];
              const isWin = idx === 0;
              const isPod = idx < 3;
              nextRiderStandings[fin.riderId] = prevR
                ? {
                    ...prevR,
                    points: prevR.points + pts,
                    classicWins: prevR.classicWins + (isWin ? 1 : 0),
                    podiums: prevR.podiums + (isPod ? 1 : 0),
                    eventsEntered: prevR.eventsEntered + 1,
                  }
                : {
                    riderId: fin.riderId,
                    riderName: fin.name,
                    teamName: fin.team,
                    nationality: fin.nationality || 'USA',
                    jerseyColor: fin.jerseyColor,
                    rating: 75,
                    phenotype: 'All-Rounder',
                    points: pts,
                    stageWins: 0,
                    classicWins: isWin ? 1 : 0,
                    monumentWins: 0,
                    gcWins: 0,
                    sprintJerseys: 0,
                    komJerseys: 0,
                    podiums: isPod ? 1 : 0,
                    eventsEntered: 1,
                    isUserTeam: fin.team === cState.currentTeam,
                  };
              const prevT = nextTeamStandings[fin.team];
              nextTeamStandings[fin.team] = prevT
                ? { ...prevT, points: prevT.points + pts }
                : {
                    teamName: fin.team,
                    jerseyColor: fin.jerseyColor,
                    accentColor: '#FFD700',
                    points: pts,
                    stageWins: 0,
                    classicWins: isWin ? 1 : 0,
                    monumentWins: 0,
                    gcWins: 0,
                    sprintJerseys: 0,
                    komJerseys: 0,
                    podiums: isPod ? 1 : 0,
                    isUserTeam: fin.team === cState.currentTeam,
                  };
            });
            for (const [rid, st] of Object.entries(nextRiderStandings)) {
              riderPtsLookup[rid] = st.points;
            }
            nextSeasonState = {
              ...nextSeasonState,
              riderStandings: nextRiderStandings,
              teamStandings: nextTeamStandings,
              updatedAt: Date.now(),
            };
          }

          const tourDiv = toTourDivision(cState.division);
          const liveRoster = materializeWorldRoster(
            getDefaultRosterForDivision(tourDiv),
            cState.worldRosterOverlay,
            cState
          );
          const racedIds = riders.map((r) => r.id);
          const raceWinFin = simRef.current.finishers[0];
          const winTimeSec = raceWinFin?.finishTimeSec ?? simRef.current.elapsedSeconds;
          const completedSingleSummary = {
            completedAt: Date.now(),
            isFastSimmed: false,
            isStageRace: false,
            fieldSize: Math.max(1, riders.length),
            playerRank: Math.max(1, pRank),
            ...(typeof pFin?.finishTimeSec === 'number'
              ? {
                  playerFinishTimeSec: Math.max(0, pFin.finishTimeSec),
                  playerDeltaText:
                    pRank <= 1
                      ? '—'
                      : `+${Math.max(0, Math.round(pFin.finishTimeSec - winTimeSec))}s`,
                }
              : {}),
            ...(raceWinFin
              ? { winnerName: raceWinFin.name, winnerTeam: raceWinFin.team }
              : {}),
            dsGrade: graded.dsGrade,
            compliancePct: graded.compliancePct,
            xpEarned: graded.raceReward.totalXp,
            topFinishers: simRef.current.finishers.slice(0, 10).map((fin, idx) => {
              const gapSec = Math.max(0, Math.round((fin.finishTimeSec ?? winTimeSec) - winTimeSec));
              return {
                rank: fin.rank ?? idx + 1,
                riderId: fin.riderId,
                name: fin.name,
                team: fin.team,
                nationality: fin.nationality,
                jerseyColor: fin.jerseyColor,
                finishTimeSec: fin.finishTimeSec,
                deltaText: idx === 0 || gapSec <= 0 ? '—' : `+${gapSec}s`,
                isPlayer: Boolean(fin.isPlayer),
              };
            }),
          };
          const completedSchedule = cState.schedule.map((s) =>
            s.eventId === cSess.scheduleItem.eventId
              ? {
                  ...s,
                  status: 'completed' as const,
                  playerDecision: 'enter' as const,
                  reconBuffActive: false,
                  ...(loggedHistoryRecordId ? { historyRecordId: loggedHistoryRecordId } : {}),
                  completedSummary: completedSingleSummary,
                }
              : s
          );
          const siblingSettlement = settleCareerBlockSiblings({
            career: {
              schedule: completedSchedule,
              activeSeasonState: nextSeasonState,
              playerRiderId: cState.playerRiderId,
              currentTeam: cState.currentTeam,
              division: cState.division,
              seasonYear: cState.seasonYear,
            },
            blockEventId: cSess.scheduleItem.eventId,
            liveRoster,
            excludedRiderIds: racedIds,
          });
          nextSeasonState = siblingSettlement.activeSeasonState;
          if (nextSeasonState) {
            for (const [rid, st] of Object.entries(nextSeasonState.riderStandings)) {
              riderPtsLookup[rid] = st.points;
            }
          }
          const updatedSchedule = refreshWorldsEligibility(
            siblingSettlement.schedule,
            cState,
            liveRoster,
            riderPtsLookup
          );

          const racePayout = applyCareerXpPayout({
            stats: cState.playerStats,
            xpBank: cState.xpBank,
            specificXpPools: cState.specificXpPools,
            flexXp: graded.raceReward.flexXp,
            specificXp: graded.raceReward.specificXp,
            targetStat,
            focusStat: graded.raceReward.focusStat,
            focusBonusXp: graded.raceReward.focusBonusXp,
          });
          const updatedCareer: CareerSaveState = {
            ...cState,
            dsTrust: Math.max(0, Math.min(100, cState.dsTrust + graded.dsTrustDelta)),
            reputation: Math.max(0, cState.reputation + graded.reputationDelta),
            xpBank: racePayout.xpBank,
            specificXpPools: racePayout.specificXpPools,
            playerFatigue: Math.max(
              0,
              Math.min(100, cState.playerFatigue + (cSess.scheduleItem.tier === 1 ? 18 : 13))
            ),
            activeJerseys: nextJerseys,
            schedule: updatedSchedule,
            activeSeasonState: nextSeasonState,
            activeCareerMidRace: null,
            updatedAt: Date.now(),
          };

          const allDone = updatedSchedule.every((s) => s.status !== 'upcoming');
          const nextCareerSlots = saveCareerSlot(cSess.slotIndex, updatedCareer);
          careerSlotsRef.current = nextCareerSlots;
          setCareerSlots(nextCareerSlots);
          void flushAppStorageWrites();
          setCareerDsHudSnapshot(null);
          setLatestCareerRaceDebrief({
            eventName: cSess.scheduleItem.eventName,
            dsGrade: graded.dsGrade,
            compliancePct: graded.compliancePct,
            dsTrustDelta: graded.dsTrustDelta,
            reputationDelta: graded.reputationDelta,
            targetStat,
            specificXp: graded.raceReward.specificXp,
            flexXp: graded.raceReward.flexXp,
            totalXp: graded.raceReward.grandTotalXp,
            focusBonusXp: racePayout.creditedFocusXp,
            focusStat: graded.raceReward.focusStat,
            focusSpilledToFlex: racePayout.focusSpilledToFlex,
            debriefNotes: graded.debriefNotes,
            newJerseyEarned,
            offSeasonReady: allDone,
          });
          }
        }
      }
    }

    setGameState('gameover');
  }, [
    flushFitBackupToStorage,
    getActiveRoute,
    recordCompletedSingleRaceIfTrainer,
  ]);

  const getCooldownReferenceCpWatts = useCallback((): number => {
    const isTrainerConnectedNow = bleStateRef.current.trainerStatus === 'connected';
    if (isTrainerConnectedNow) {
      return Math.max(80, Math.round(userPowerProfileRef.current.userCpWatts || 250));
    }
    const player =
      simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
    return Math.max(
      80,
      Math.round(
        activeCareerSessionRef.current?.kind === 'training'
          ? activeCareerSessionRef.current.referenceCpWatts
          : player?.criticalPower || userPowerProfileRef.current.userCpWatts || 250
      )
    );
  }, []);

  const openCooldownPrompt = useCallback(
    (summary: CooldownFinishSummary) => {
      if (cooldownPromptShownRef.current || cooldownStateRef.current.phase !== 'none') return;
      cooldownPromptShownRef.current = true;
      if (postFinishAutoFastForwardActiveRef.current) {
        postFinishAutoFastForwardActiveRef.current = false;
        setPostFinishAutoFastForwardActive(false);
      }
      const refCp = getCooldownReferenceCpWatts();
      const nextState: CooldownSessionState = {
        phase: 'prompt',
        origin: summary.origin,
        mode: null,
        elapsedSec: 0,
        ergTargetWatts: resolveDefaultTeamBusErgWatts(refCp),
        referenceCpWatts: refCp,
        cameraPreset: 'bus-awning',
        turnaroundCount: 0,
        finishSummary: summary,
      };
      cooldownStateRef.current = nextState;
      setCooldownState(nextState);
    },
    [getCooldownReferenceCpWatts]
  );

  const snapshotOfficialStateBeforeCooldown = useCallback((origin: CooldownOrigin) => {
    const liveRoute = getActiveRoute();
    if (!cooldownOriginRouteRef.current) {
      cooldownOriginRouteRef.current = liveRoute;
    }
    if (!cooldownOriginalRidersRef.current) {
      cooldownOriginalRidersRef.current = simRef.current.riders.map((r) => ({ ...r }));
    }
    if (!cooldownOriginalFinishersRef.current) {
      cooldownOriginalFinishersRef.current = simRef.current.finishers.map((f) => ({ ...f }));
    }
    if (cooldownOriginalElapsedSecRef.current === null) {
      cooldownOriginalElapsedSecRef.current = simRef.current.elapsedSeconds;
    }
    if (origin === 'training' && careerWorkoutSampleRef.current?.isComplete) {
      cooldownWorkoutWasCompletedRef.current = true;
    }
  }, [getActiveRoute]);

  const anchorFitForCooldownLap = useCallback((playerDistM: number) => {
    const cumulativeDistM = workoutTurnaroundDistBaseRef.current + Math.max(0, playerDistM);
    if (fitRecorderRef.current.isActive()) {
      fitRecorderRef.current.triggerManualLap();
      const fitSess = fitRecorderRef.current.getSession();
      const lastRec =
        fitSess && fitSess.records.length > 0
          ? fitSess.records[fitSess.records.length - 1]
          : null;
      const lastRecordedDist = lastRec?.courseDistanceMeters ?? cumulativeDistM;
      cooldownFitDistanceBaseRef.current = Math.max(cumulativeDistM, lastRecordedDist);
    } else {
      cooldownFitDistanceBaseRef.current = Math.max(0, cumulativeDistM);
    }
    cooldownVirtualDistMRef.current = 0;
  }, []);

  const handleStartTeamBusErgCooldown = useCallback(() => {
    const player =
      simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
    if (!player) return;

    snapshotOfficialStateBeforeCooldown('race');
    anchorFitForCooldownLap(player.distance);

    const refCp = getCooldownReferenceCpWatts();
    const initialErgWatts = resolveDefaultTeamBusErgWatts(refCp);
    const teammates = simRef.current.riders.filter(
      (r) => !r.isPlayer && (r.isUserTeam || (player.team && r.team === player.team))
    );

    finishLineLookBackActiveRef.current = false;
    threeRendererRef.current?.setLookBack(false);
    threeRendererRef.current?.enterTeamBusCooldown(player, teammates);

    const hasFtms =
      bleStateRef.current.trainerStatus === 'connected' &&
      bleStateRef.current.supportsSimControl;
    if (hasFtms) {
      void bluetoothCyclingManager.sendTargetPower(initialErgWatts);
    } else {
      simPowerModeRef.current = 'manual';
      setSimPowerMode('manual');
      simTargetWattsRef.current = initialErgWatts;
      setSimTargetWatts(initialErgWatts);
    }

    const nextState: CooldownSessionState = {
      phase: 'active',
      origin: 'race',
      mode: 'team-bus-erg',
      elapsedSec: 0,
      ergTargetWatts: initialErgWatts,
      referenceCpWatts: refCp,
      cameraPreset: 'bus-awning',
      turnaroundCount: 0,
      finishSummary: cooldownStateRef.current.finishSummary,
    };
    cooldownStateRef.current = nextState;
    setCooldownState(nextState);
    if (gameStateRef.current !== 'playing') {
      setGameState('playing');
    }
  }, [
    anchorFitForCooldownLap,
    getCooldownReferenceCpWatts,
    snapshotOfficialStateBeforeCooldown,
  ]);

  const handleStartReverseCourseCooldown = useCallback(() => {
    const player =
      simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
    if (!player) return;
    const origin: CooldownOrigin = cooldownStateRef.current.origin || 'race';
    const liveRoute = getActiveRoute();

    snapshotOfficialStateBeforeCooldown(origin);
    anchorFitForCooldownLap(player.distance);

    const turnaroundDistM =
      origin === 'race'
        ? liveRoute.totalDistanceKm * 1000
        : Math.max(300, Math.min(liveRoute.totalDistanceKm * 1000, player.distance));
    const reversedRoute = buildReversedCourseRoute(liveRoute, turnaroundDistM);

    threeRendererRef.current?.exitTeamBusCooldown();
    finishLineLookBackActiveRef.current = false;
    threeRendererRef.current?.setLookBack(false);

    setActiveRoute(reversedRoute);
    setActiveRouteState(reversedRoute);
    threeRendererRef.current?.setCourse(reversedRoute, reversedRoute.theme);

    const soloRider: RiderState = {
      ...player,
      distance: 0,
      hasFinished: false,
      finishTime: undefined,
      finishRank: undefined,
      finishDeltaText: undefined,
      speed: Math.max(6.5, player.speed || 8),
      lane3dM: 0,
      raceMode: 'group-ride',
      draftBenefit: 0,
      isBraking: false,
      wPrimeBal: Math.max(player.wPrimeBal, player.wPrimeMax * 0.65),
      glycogenPercent: Math.max(player.glycogenPercent, 65),
      manualOrderTimer: 0,
      manualOrderArmed: false,
      botErgRacePackMode: false,
    };
    simRef.current.riders = [soloRider];
    simRef.current.groups = [];
    simRef.current.paceCar.active = false;
    simRef.current.allFinishedAnnounced = false;
    simRef.current.finishers = [];

    // Default to Terrain mode cleanly (Training cooldown unlocks Terrain / ERG / Bot-ERG)
    void bluetoothCyclingManager.exitErgMode();
    trainingControlModeRef.current = 'terrain';
    setTrainingControlMode('terrain');
    careerWorkoutErgEnabledRef.current = false;
    setCareerWorkoutErgEnabled(false);
    careerWorkoutSampleRef.current = null;
    setCareerWorkoutHudSample(null);

    const refCp = getCooldownReferenceCpWatts();
    const defaultErgW = resolveDefaultTeamBusErgWatts(refCp);
    manualErgWattsRef.current = defaultErgW;
    setManualErgWatts(defaultErgW);

    const nextState: CooldownSessionState = {
      phase: 'active',
      origin,
      mode: 'reverse-course',
      elapsedSec: 0,
      ergTargetWatts: defaultErgW,
      referenceCpWatts: refCp,
      cameraPreset: 'bus-awning',
      turnaroundCount: 1,
      finishSummary: cooldownStateRef.current.finishSummary,
    };
    cooldownStateRef.current = nextState;
    setCooldownState(nextState);
    setPlayerState({ ...soloRider });
    setAllRidersState([soloRider]);
    if (gameStateRef.current !== 'playing') {
      setGameState('playing');
    }
  }, [
    anchorFitForCooldownLap,
    getActiveRoute,
    getCooldownReferenceCpWatts,
    snapshotOfficialStateBeforeCooldown,
  ]);

  const handleStartContinueForwardCooldown = useCallback(() => {
    const player =
      simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
    if (!player) return;

    snapshotOfficialStateBeforeCooldown('training');
    anchorFitForCooldownLap(player.distance);
    cooldownForwardStartDistMRef.current = player.distance;

    player.hasFinished = false;
    player.finishTime = undefined;
    finishLineLookBackActiveRef.current = false;
    threeRendererRef.current?.setLookBack(false);

    // Clear completed structured workout block & default to Terrain mode (all 3 modes unlocked)
    void bluetoothCyclingManager.exitErgMode();
    trainingControlModeRef.current = 'terrain';
    setTrainingControlMode('terrain');
    careerWorkoutErgEnabledRef.current = false;
    setCareerWorkoutErgEnabled(false);
    careerWorkoutSampleRef.current = null;
    setCareerWorkoutHudSample(null);

    const refCp = getCooldownReferenceCpWatts();
    const defaultErgW = resolveDefaultTeamBusErgWatts(refCp);
    manualErgWattsRef.current = defaultErgW;
    setManualErgWatts(defaultErgW);

    const nextState: CooldownSessionState = {
      phase: 'active',
      origin: 'training',
      mode: 'continue-forward',
      elapsedSec: 0,
      ergTargetWatts: defaultErgW,
      referenceCpWatts: refCp,
      cameraPreset: 'bus-awning',
      turnaroundCount: 0,
      finishSummary: cooldownStateRef.current.finishSummary,
    };
    cooldownStateRef.current = nextState;
    setCooldownState(nextState);
    if (gameStateRef.current !== 'playing') {
      setGameState('playing');
    }
  }, [
    anchorFitForCooldownLap,
    getCooldownReferenceCpWatts,
    snapshotOfficialStateBeforeCooldown,
  ]);

  const applyCooldownErgTargetWatts = useCallback((nextWattsRaw: number) => {
    const nextWatts = clampCooldownErgWatts(nextWattsRaw);
    const cd = cooldownStateRef.current;
    const nextCd: CooldownSessionState = {
      ...cd,
      ergTargetWatts: nextWatts,
    };
    cooldownStateRef.current = nextCd;
    setCooldownState(nextCd);
    manualErgWattsRef.current = nextWatts;
    setManualErgWatts(nextWatts);

    const hasFtms =
      bleStateRef.current.trainerStatus === 'connected' &&
      bleStateRef.current.supportsSimControl;
    const isErgActive =
      cd.mode === 'team-bus-erg' || trainingControlModeRef.current === 'erg';
    const isBotErgActive =
      cd.origin === 'training' && trainingControlModeRef.current === 'bot_erg';

    if (isErgActive) {
      if (hasFtms) {
        void bluetoothCyclingManager.sendTargetPower(nextWatts);
      } else {
        simPowerModeRef.current = 'manual';
        setSimPowerMode('manual');
        simTargetWattsRef.current = nextWatts;
        setSimTargetWatts(nextWatts);
      }
    } else if (isBotErgActive) {
      if (careerBotErgStateRef.current) {
        const updatedBotErg = setBotErgTargetWatts(
          careerBotErgStateRef.current,
          clampBotErgTargetWatts(nextWatts)
        );
        careerBotErgStateRef.current = updatedBotErg;
        setCareerBotErgHudSnapshot(getBotErgHudSnapshot(updatedBotErg));
      }
      if (!hasFtms) {
        simPowerModeRef.current = 'manual';
        setSimPowerMode('manual');
        simTargetWattsRef.current = nextWatts;
        setSimTargetWatts(nextWatts);
      }
    }
  }, []);

  const handleAdjustCooldownErgWatts = useCallback(
    (deltaWatts: number) => {
      const base =
        cooldownStateRef.current.mode === 'team-bus-erg'
          ? cooldownStateRef.current.ergTargetWatts
          : trainingControlModeRef.current === 'bot_erg' && careerBotErgStateRef.current
          ? careerBotErgStateRef.current.targetWatts
          : manualErgWattsRef.current;
      applyCooldownErgTargetWatts(base + deltaWatts);
    },
    [applyCooldownErgTargetWatts]
  );

  const handleSetCooldownErgPctCp = useCallback(
    (pct: number) => {
      const refCp = Math.max(80, cooldownStateRef.current.referenceCpWatts);
      applyCooldownErgTargetWatts(Math.round((refCp * pct) / 100));
    },
    [applyCooldownErgTargetWatts]
  );

  const handleCycleTeamBusCamera = useCallback(() => {
    const nextPreset = cycleTeamBusCameraPreset(cooldownStateRef.current.cameraPreset);
    const nextCd: CooldownSessionState = {
      ...cooldownStateRef.current,
      cameraPreset: nextPreset,
    };
    cooldownStateRef.current = nextCd;
    setCooldownState(nextCd);
  }, []);

  const handleSelectCooldownTrainingMode = useCallback(
    (nextMode: TrainingControlMode) => {
      trainingControlModeRef.current = nextMode;
      setTrainingControlMode(nextMode);
      const isErg = nextMode === 'erg';
      careerWorkoutErgEnabledRef.current = isErg;
      setCareerWorkoutErgEnabled(isErg);

      const hasFtms =
        bleStateRef.current.trainerStatus === 'connected' &&
        bleStateRef.current.supportsSimControl;
      const targetW = clampCooldownErgWatts(
        cooldownStateRef.current.ergTargetWatts || manualErgWattsRef.current
      );

      if (nextMode === 'terrain') {
        void bluetoothCyclingManager.exitErgMode();
        if (careerBotErgStateRef.current) {
          careerBotErgStateRef.current = setBotErgEnabled(careerBotErgStateRef.current, false);
        }
        return;
      }

      if (nextMode === 'erg') {
        if (careerBotErgStateRef.current) {
          careerBotErgStateRef.current = setBotErgEnabled(careerBotErgStateRef.current, false);
        }
        applyCooldownErgTargetWatts(targetW);
        return;
      }

      // 'bot_erg'
      void bluetoothCyclingManager.exitErgMode();
      if (careerBotErgStateRef.current) {
        careerBotErgStateRef.current = setBotErgTargetWatts(
          setBotErgEnabled(careerBotErgStateRef.current, true),
          clampBotErgTargetWatts(targetW)
        );
      }
      if (!hasFtms) {
        simPowerModeRef.current = 'manual';
        setSimPowerMode('manual');
        simTargetWattsRef.current = targetW;
        setSimTargetWatts(targetW);
      }
    },
    [applyCooldownErgTargetWatts]
  );

  const handleEndCooldownRide = useCallback(() => {
    threeRendererRef.current?.exitTeamBusCooldown();
    void bluetoothCyclingManager.exitErgMode();

    // Restore snapshotted official route, riders, finishers & finish time for accurate Results
    if (cooldownOriginRouteRef.current) {
      const origRoute = cooldownOriginRouteRef.current;
      setActiveRoute(origRoute);
      setActiveRouteState(origRoute);
      threeRendererRef.current?.setCourse(origRoute, origRoute.theme);
    }
    if (cooldownOriginalRidersRef.current && cooldownOriginalRidersRef.current.length > 0) {
      simRef.current.riders = cooldownOriginalRidersRef.current;
    }
    if (cooldownOriginalFinishersRef.current) {
      simRef.current.finishers = cooldownOriginalFinishersRef.current;
    }
    if (cooldownOriginalElapsedSecRef.current !== null) {
      simRef.current.elapsedSeconds = cooldownOriginalElapsedSecRef.current;
    }

    const idle = createIdleCooldownState(userPowerProfileRef.current.userCpWatts);
    cooldownStateRef.current = idle;
    setCooldownState(idle);

    if (activeTourSaveRef.current) {
      handleFinalizeCurrentTourStage();
    } else {
      handleFinalizeCurrentSingleRace();
    }
  }, [handleFinalizeCurrentSingleRace, handleFinalizeCurrentTourStage]);

  const handleFinishImmediatelyFromCooldownPrompt = useCallback(() => {
    const idle = createIdleCooldownState(userPowerProfileRef.current.userCpWatts);
    cooldownStateRef.current = idle;
    setCooldownState(idle);
    if (activeTourSaveRef.current) {
      handleFinalizeCurrentTourStage();
    } else {
      handleFinalizeCurrentSingleRace();
    }
  }, [handleFinalizeCurrentSingleRace, handleFinalizeCurrentTourStage]);

  const handleOpenRaceHistory = useCallback((recordId?: string) => {
    setRaceHistoryInitialRecordId(recordId ?? null);
    setIsRaceHistoryOpen(true);
  }, []);

  const handleUpdateRaceHistoryNote = useCallback((recordId: string, notes: string) => {
    setTrainerRaceHistory(updateTrainerRaceNote(recordId, notes));
  }, []);

  const handleDeleteRaceHistoryRecord = useCallback((recordId: string) => {
    setTrainerRaceHistory(deleteTrainerRaceRecord(recordId));
  }, []);

  const handleImportRaceHistoryJson = useCallback((rawText: string) => {
    const res = importTrainerHistoryJson(rawText);
    if (res.ok) {
      setTrainerRaceHistory(res.records);
    }
    return {
      ok: res.ok,
      added: res.added,
      skipped: res.skipped,
      error: res.error,
    };
  }, []);

  const handleStartNextTourStage = useCallback(() => {
    const active = activeTourSaveRef.current;
    if (!active) return;
    if (active.currentStageIndex >= active.tour.stages.length) {
      if (activeCareerSessionRef.current?.kind === 'race' && activeCareerSessionRef.current.isStageRace) {
        handleReturnToCareerHub();
        return;
      }
      setGameState('title');
      setWizardStep('none');
      return;
    }
    let briefingSave = active;
    if (activeCareerSessionRef.current?.kind === 'race' && activeCareerSessionRef.current.isStageRace) {
      const slotIdx = activeCareerSessionRef.current.slotIndex;
      const cSlot =
        careerSlotsRef.current[slotIdx] ?? loadCareerSlots()[slotIdx];
      if (cSlot) {
        const activeTour = cSlot.activeCareerStageRace;
        hydrateCareerEphemeralRoster(cSlot, Boolean(activeTour?.reconBuffActive));
        if (activeTour) {
          briefingSave = syncCareerStageRaceSaveWithCareer(cSlot, {
            ...activeTour,
            stageRaceSave: active,
          });
          activeTourSaveRef.current = briefingSave;
          setActiveTourSave(briefingSave);
        }
      }
    }
    openTourStageBriefing(briefingSave, 'next-stage');
  }, [openTourStageBriefing, handleReturnToCareerHub, hydrateCareerEphemeralRoster]);

  const handleDiscardSavedTourSlot = useCallback((slotIndex: StageRaceSlotIndex) => {
    const nextSlots = clearStageRaceSlot(slotIndex);
    setSavedTourSlots(nextSlots);
  }, []);

  // Season Mode Handlers
  const handleOpenCareerHub = useCallback((slotIndex: CareerSlotIndex) => {
    const fresh = loadCareerSlots();
    careerSlotsRef.current = fresh;
    setCareerSlots(fresh);
    if (!fresh[slotIndex]) {
      setCareerSetupSlotIndex(slotIndex);
      setIsCareerSetupOpen(true);
      return;
    }
    activeCareerSlotIndexRef.current = slotIndex;
    setActiveCareerSlotIndex(slotIndex);
    activeSeasonSlotIndexRef.current = null;
    setActiveSeasonSlotIndex(null);
    setIsCareerHubOpen(true);
  }, []);

  const handleStartNewCareerInSlot = useCallback((slotIndex: CareerSlotIndex) => {
    setCareerSetupSlotIndex(slotIndex);
    setIsCareerSetupOpen(true);
  }, []);

  const handleConfirmNewCareer = useCallback(
    (slotIndex: CareerSlotIndex, state: CareerSaveState) => {
      const next = saveCareerSlot(slotIndex, state);
      careerSlotsRef.current = next;
      setCareerSlots(next);
      void flushAppStorageWrites();
      activeCareerSlotIndexRef.current = slotIndex;
      setActiveCareerSlotIndex(slotIndex);
      setIsCareerSetupOpen(false);
      setIsCareerHubOpen(true);
    },
    []
  );

  const handleDeleteCareerSlot = useCallback(
    (slotIndex: CareerSlotIndex) => {
      const next = deleteCareerSlot(slotIndex);
      careerSlotsRef.current = next;
      setCareerSlots(next);
      void flushAppStorageWrites();
      if (activeCareerSlotIndexRef.current === slotIndex) {
        exitCareerContext({ keepActiveSlot: false });
      }
    },
    [exitCareerContext]
  );

  const handleUpdateCareer = useCallback((nextCareer: CareerSaveState) => {
    const slotIdx = activeCareerSlotIndexRef.current;
    if (slotIdx === null) return;
    const nextSlots = saveCareerSlot(slotIdx, nextCareer);
    careerSlotsRef.current = nextSlots;
    setCareerSlots(nextSlots);
    setCustomRiderProfiles(loadCustomRiderProfiles());
    void flushAppStorageWrites();
  }, []);

  const handleRenameCustomRiderProfile = useCallback((profileId: string, nextName: string) => {
    const updated = renameCustomRiderProfile(profileId, nextName);
    setCustomRiderProfiles(updated);
    void flushAppStorageWrites();
  }, []);

  const handleDeleteCustomRiderProfile = useCallback((profileId: string) => {
    const updated = deleteCustomRiderProfile(profileId);
    setCustomRiderProfiles(updated);
    void flushAppStorageWrites();
  }, []);

  const handleImportCustomRiderProfiles = useCallback(
    (incoming: ReadonlyArray<CustomRiderProfile>) => {
      const result = importCustomRiderProfiles(incoming);
      setCustomRiderProfiles(result.profiles);
      void flushAppStorageWrites();
      return {
        importedCount: result.importedCount,
        updatedCount: result.updatedCount,
        skippedCount: result.skippedCount,
      };
    },
    []
  );

  const handleExitCareerTrainingWithoutSaving = useCallback(() => {
    flushFitBackupToStorage();
    exitCareerContext({ keepActiveSlot: true });
    setGameState('title');
    if (activeCareerSlotIndexRef.current !== null) {
      const fresh = loadCareerSlots();
      careerSlotsRef.current = fresh;
      setCareerSlots(fresh);
      setIsCareerHubOpen(true);
    }
  }, [exitCareerContext, flushFitBackupToStorage]);

  const handleAbandonCareerStageRace = useCallback(() => {
    const slotIdx = activeCareerSlotIndexRef.current;
    if (slotIdx === null) return;
    const career = careerSlotsRef.current[slotIdx];
    if (!career || !career.activeCareerStageRace) return;
    const tourDiv = toTourDivision(career.division);
    const baseRoster = getDefaultRosterForDivision(tourDiv);
    const liveRoster = materializeWorldRoster(baseRoster, career.worldRosterOverlay, career);
    const cal = buildDefaultSeasonCalendar(tourDiv);
    const nextCareer = abandonCareerStageRace({
      career,
      liveRoster,
      seasonCalendar: cal,
    });
    const nextSlots = saveCareerSlot(slotIdx, nextCareer);
    careerSlotsRef.current = nextSlots;
    setCareerSlots(nextSlots);
    void flushAppStorageWrites();
    exitCareerContext({ keepActiveSlot: true });
    activeTourSaveRef.current = null;
    setActiveTourSave(null);
    setPendingTourStageResult(null);
  }, [exitCareerContext]);

  const handleDiscardCareerMidRace = useCallback(() => {
    const slotIdx = activeCareerSlotIndexRef.current;
    if (slotIdx === null) return;
    const career = careerSlotsRef.current[slotIdx] ?? loadCareerSlots()[slotIdx];
    if (!career || !career.activeCareerMidRace) return;
    const nextSlots = saveCareerSlot(slotIdx, {
      ...career,
      activeCareerMidRace: null,
      updatedAt: Date.now(),
    });
    careerSlotsRef.current = nextSlots;
    setCareerSlots(nextSlots);
    void flushAppStorageWrites();
    exitCareerContext({ keepActiveSlot: true });
  }, [exitCareerContext]);

  const handleRestartCareerMidStage = useCallback(() => {
    const slotIdx = activeCareerSlotIndexRef.current;
    if (slotIdx === null) return;
    const career = careerSlotsRef.current[slotIdx] ?? loadCareerSlots()[slotIdx];
    const active = career?.activeCareerStageRace;
    if (!career || !active || active.stageRaceSave.phase !== 'mid-stage') return;
    const nextSlots = saveCareerSlot(slotIdx, {
      ...career,
      activeCareerStageRace: {
        ...active,
        midStageDsTrackerState: null,
        stageRaceSave: {
          ...active.stageRaceSave,
          phase: 'between-stages',
          midStageSnapshot: undefined,
          updatedAt: Date.now(),
        },
      },
      updatedAt: Date.now(),
    });
    careerSlotsRef.current = nextSlots;
    setCareerSlots(nextSlots);
    void flushAppStorageWrites();
    exitCareerContext({ keepActiveSlot: true });
  }, [exitCareerContext]);

  const handleLaunchCareerTraining = useCallback(
    (req: CareerTrainingLaunchRequest) => {
      const slotIdx = activeCareerSlotIndexRef.current;
      if (slotIdx === null) return;
      const career = careerSlotsRef.current[slotIdx];
      if (!career) return;

      const tourDiv = toTourDivision(career.division);
      const baseRoster = getDefaultRosterForDivision(tourDiv);
      const liveRoster = materializeWorldRoster(baseRoster, career.worldRosterOverlay, career);
      setEphemeralRosterOverride(tourDiv, liveRoster);

      const teammates = liveRoster
        .filter((r) => r.team === career.currentTeam && r.id !== career.playerRiderId)
        .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      const routeToUse = req.reconRoute || activeRoute;
      if (req.type === 'team_shootout') {
        const fullSquad = liveRoster.filter((r) => r.team === career.currentTeam);
        const evalRes = evaluateShootoutPredictions({
          squad: fullSquad,
          playerRiderId: career.playerRiderId,
          playerFatigue: career.playerFatigue,
          route: routeToUse,
          division: tourDiv,
        });
        setIsCareerHubOpen(false);
        requestRideLaunchRef.current?.({
          kind: 'career-team-shootout',
          slotIndex: slotIdx,
          playerRiderId: career.playerRiderId,
          route: routeToUse,
          difficulty,
          division: tourDiv,
          targetEventId: req.targetEventId,
          archetype: evalRes.archetype,
          archetypeLabel: evalRes.archetypeLabel,
          distanceKm: evalRes.distanceKm,
          ascentMeters: evalRes.ascentMeters,
          baseXp: evalRes.baseXp,
          targetStat: evalRes.targetStat,
          predictions: evalRes.predictions,
          squadRiderIds: evalRes.predictions.map((p) => p.riderId),
          returnTo: 'career-hub',
        });
        return;
      }
      let riderIds: string[];
      if (req.type === 'recon') {
        const targetItem =
          career.schedule.find((s) => s.eventId === req.targetEventId) ??
          career.schedule.find((s) => s.status === 'upcoming');
        const savedLockedRoster =
          targetItem && career.activeCareerMidRace?.eventId === targetItem.eventId
            ? career.activeCareerMidRace.raceSnapshot.lockedRoster
            : targetItem && career.activeCareerStageRace?.eventId === targetItem.eventId
              ? career.activeCareerStageRace.stageRaceSave.lockedRoster
              : null;
        const cal = buildDefaultSeasonCalendar(tourDiv, savedRoutes, savedCustomTours);
        const matchingCal = targetItem
          ? cal.find(
              (e) =>
                e.title === targetItem.eventName ||
                e.tour?.name === targetItem.eventName
            )
          : undefined;
        const worldSquadIds =
          targetItem?.kind === 'worlds'
            ? buildDefaultWorldChampionshipsTeamSelection(
                career.playerRiderId,
                tourDiv,
                60
              ).riderIds
            : null;
        const isStageRaceEvent = Boolean(targetItem && targetItem.stageCount > 1);
        const rankedTourTeammateIds =
          isStageRaceEvent && matchingCal?.tour
            ? [...teammates]
                .sort(
                  (a, b) =>
                    computeSeasonCourseFitRating(b, matchingCal.tour!, tourDiv) -
                      computeSeasonCourseFitRating(a, matchingCal.tour!, tourDiv) ||
                    (b.rating ?? 0) - (a.rating ?? 0)
                )
                .map((r) => r.id)
            : teammates.map((r) => r.id);
        const routeArch = classifyCourseArchetype(routeToUse).archetype;
        const rankedDayTeammateIds = [...teammates]
          .sort(
            (a, b) =>
              computeStageLeadershipScore(b, routeArch, tourDiv) -
                computeStageLeadershipScore(a, routeArch, tourDiv) ||
              (b.rating ?? 0) - (a.rating ?? 0)
          )
          .map((r) => r.id);
        const tourSquadSize = Math.max(
          1,
          Math.min(getDefaultTeamSizeForDivision(tourDiv), 1 + teammates.length)
        );
        riderIds = resolveReconRaceSquadRiderIds({
          playerRiderId: career.playerRiderId,
          playerTeam: career.currentTeam,
          eventKind: targetItem?.kind ?? 'season',
          isStageRace: isStageRaceEvent,
          savedLockedRoster,
          worldSquadRiderIds: worldSquadIds,
          rankedTourTeammateIds,
          tourSquadSize,
          rankedDayTeammateIds,
          dayMaxTeammates: 3,
        });
      } else {
        const pickedMates = req.rodeWithTeamLeader
          ? teammates.slice(0, 5)
          : teammates.slice(1, 6);
        riderIds = [career.playerRiderId, ...pickedMates.map((r) => r.id)];
      }

      const groupSel: GroupRideSelection = {
        division: tourDiv,
        teamName: career.currentTeam,
        playerRiderId: career.playerRiderId,
        riderIds,
        trainingStyle: req.type === 'chaingang' ? 'chaingang' : 'paceline',
      };

      // Defer session refs, workout trackers, CP/ERG calculation, and bot-ERG setup until
      // executePendingRideLaunch so any smart trainer paired at the start line takes effect live.
      setIsCareerHubOpen(false);
      requestRideLaunchRef.current?.({
        kind: 'career-training',
        slotIndex: slotIdx,
        playerRiderId: career.playerRiderId,
        riderCriticalPower: career.playerStats.criticalPower,
        route: routeToUse,
        pelotonSize: riderIds.length,
        difficulty,
        division: tourDiv,
        groupRideSelection: groupSel,
        trainingType: req.type,
        durationMinutes: req.type === 'recon' ? 0 : req.durationMinutes,
        rodeWithTeamLeader: req.rodeWithTeamLeader,
        targetEventId: req.targetEventId,
        structuredWorkout: req.type === 'recon' ? undefined : req.structuredWorkout,
        grantReconBuff: req.type === 'recon' ? true : req.grantReconBuff,
        botErgEnabled: req.type === 'recon' ? true : req.botErgEnabled,
        returnTo: 'career-hub',
      });
    },
    [activeRoute, difficulty, savedRoutes, savedCustomTours]
  );

  const handleLaunchCareerRace = useCallback(
    (item: CareerScheduleItem) => {
      const slotIdx = activeCareerSlotIndexRef.current;
      if (slotIdx === null) return;
      const career = careerSlotsRef.current[slotIdx];
      if (!career) return;
      if (career.activeCareerMidRace?.eventId === item.eventId) {
        resumeCareerMidRaceRef.current?.();
        return;
      }
      if (career.activeCareerStageRace?.eventId === item.eventId) {
        resumeCareerStageRaceRef.current?.();
        return;
      }

      const tourDiv = toTourDivision(career.division);
      const baseRoster = getDefaultRosterForDivision(tourDiv);
      const effectiveCareer: CareerSaveState = item.reconBuffActive
        ? {
            ...career,
            playerStats: {
              ...career.playerStats,
              personalCda: Math.max(0.245, career.playerStats.personalCda - 0.002),
            },
          }
        : career;
      const liveRoster = materializeWorldRoster(
        baseRoster,
        effectiveCareer.worldRosterOverlay,
        effectiveCareer
      );
      setEphemeralRosterOverride(tourDiv, liveRoster);

      const cal = buildDefaultSeasonCalendar(tourDiv, savedRoutes, savedCustomTours);
      const matchedEvent = cal.find(
        (ev) => ev.title === item.eventName || item.eventId.startsWith(`season-${ev.eventIndex}-`)
      );
      const resolvedTourById = item.tourId
        ? savedCustomTours.find((t) => t.id === item.tourId) ??
          SHIPPED_STAGE_RACE_PRESETS.find((p) => p.preset.id === item.tourId)?.preset
        : undefined;
      const tourToLaunch = resolvedTourById ?? matchedEvent?.tour;

      const rankedRoster = [...liveRoster].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      const preRaceRatingRank =
        Math.max(
          0,
          rankedRoster.findIndex((r) => r.id === career.playerRiderId)
        ) + 1;

      const teammates = liveRoster
        .filter((r) => r.team === career.currentTeam && r.id !== career.playerRiderId)
        .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));

      const playerPro = liveRoster.find((r) => r.id === career.playerRiderId);

      // Multi-stage Career Event: route through TeamBriefingModal -> StartLinePairingModal -> Stage 1..N
      if (item.stageCount > 1 && tourToLaunch) {
        const readyTour: StageRaceDefinition = {
          ...tourToLaunch,
          stages: tourToLaunch.stages.map((s, idx) => ({
            ...s,
            stageNumber: idx + 1,
            route: s.route ? compactRouteForStorage(s.route) : null,
          })),
        };
        const stage1Route = readyTour.stages[0]?.route ?? null;
        const careerTourUciCat =
          item.uciCategory ??
          resolveUciRaceCategory({
            uciCategory: readyTour.uciCategory,
            id: readyTour.id,
            name: readyTour.name,
            stageCount: readyTour.stages.length,
          });
        const careerTeamTiers = classifyDivisionTeamTiers(tourDiv);
        const playerTeamTier = careerTeamTiers[career.currentTeam]?.tier;
        const squadSize = Math.max(
          1,
          Math.min(getDefaultTeamSizeForDivision(tourDiv), 1 + teammates.length)
        );
        const rankedTourTeammates = [...teammates].sort(
          (a, b) =>
            computeSeasonCourseFitRating(b, readyTour, tourDiv) -
              computeSeasonCourseFitRating(a, readyTour, tourDiv) ||
            (b.rating ?? 0) - (a.rating ?? 0)
        );
        const selectedTeammates = rankedTourTeammates.slice(0, Math.max(0, squadSize - 1));
        const careerSquad = playerPro ? [playerPro, ...selectedTeammates] : selectedTeammates;
        const stagePlan = resolveTeamStagePlan({
          squad: careerSquad,
          route: stage1Route,
          division: tourDiv,
          isStageRace: true,
          uciCategory: careerTourUciCat,
          teamTier: playerTeamTier,
          lockedPlayerId: career.playerRiderId,
          lockedPlayerRole: item.assignedRole,
        });
        const orderedSquadIds =
          stagePlan.orderedRiderIds.length > 0
            ? stagePlan.orderedRiderIds
            : [career.playerRiderId, ...selectedTeammates.map((r) => r.id)];
        const careerTourAiRoles = computeSeasonAiTeamRoleProfiles(liveRoster, {
          division: tourDiv,
        });
        const careerTourSlotType = readyTour.stages.length >= 4 ? 'grand-tour' : 'stage-race';
        const careerTourSeasonContext = {
          eventIndex: 0,
          calendar: [
            {
              eventIndex: 0,
              slotType: careerTourSlotType as 'grand-tour' | 'stage-race',
              tier: (careerTourUciCat === 'worldtour' ? 'tier-1' : 'tier-2') as
                | 'tier-1'
                | 'tier-2',
              uciCategory: careerTourUciCat,
              slotLabel: careerTourSlotType === 'grand-tour' ? 'GRAND TOUR' : 'STAGE RACE',
              title: readyTour.name,
              tour: readyTour,
              opponentMode: 'grand-tour-top5' as const,
              status: 'in-progress' as const,
            },
          ],
          fatiguedRiderIds: career.activeSeasonState?.fatiguedRiderIds ?? {},
          aiRoleProfilesByRiderId: careerTourAiRoles,
        };
        const tSel: StageRaceTeamSelection = {
          division: tourDiv,
          teamName: career.currentTeam,
          playerRiderId: career.playerRiderId,
          riderIds: orderedSquadIds,
          ridersPerTeam: Math.max(1, orderedSquadIds.length),
          leaderCount: stagePlan.leaderCount,
          teamCount: 18,
          leaderTarget: stagePlan.leaderTarget,
          secondaryLeaderTarget: stagePlan.secondaryLeaderTarget,
          thirdLeaderTarget: stagePlan.thirdLeaderTarget,
          protectedSprinterId: stagePlan.protectedSprinterId,
          opponentMode: 'grand-tour-top5',
          uciCategory: careerTourUciCat,
          isStageRace: true,
          seasonContext: careerTourSeasonContext,
        };
        const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(
          tSel,
          tourDiv,
          {
            tour: readyTour,
            uciCategory: careerTourUciCat,
          }
        );
        // Apply player's starting Career fatigue into Stage 1 lockedRoster & initialStats
        const hydratedLockedRoster = lockedRoster.map((def) => {
          if (
            !(def.isPlayer || def.id === career.playerRiderId || def.proId === career.playerRiderId)
          ) {
            return def;
          }
          const eff = computeEffectivePhysiologyForFatigue({
            baseCP: def.baseCriticalPower ?? def.criticalPower,
            baseWPrimeMax: def.baseWPrimeMax ?? def.wPrimeMax,
            baseSprintPower: def.baseMaxSprintPower ?? def.maxSprintPower,
            fatigue: career.playerFatigue,
            startingGlycogenPct: 1.0,
          });
          if (initialStats[def.id]) {
            initialStats[def.id] = {
              ...initialStats[def.id],
              seasonFatigue: career.playerFatigue,
              startingGlycogenPct: 1.0,
            };
          }
          return {
            ...def,
            criticalPower: eff.effectiveCP,
            wPrimeMax: eff.effectiveWPrimeMax,
            maxSprintPower: eff.effectiveSprintPower,
            seasonFatigue: career.playerFatigue,
            startingGlycogenPct: 1.0,
            isSeasonFatigued: career.playerFatigue > 0,
          };
        });
        const comp = computeSeasonCompetitionMultiplier(hydratedLockedRoster);
        const fieldSize = hydratedLockedRoster.length;
        const clampedRank = Math.min(fieldSize, preRaceRatingRank);
        const expectedRank = computeExpectedRank({
          preRaceRatingRank: clampedRank,
          fieldSize,
        });
        const stageJob: StageJob =
          stagePlan.jobs[career.playerRiderId] ??
          (item.assignedRole === 'domestique' ? 'protect-leader' : 'win-stage');
        const defaultJobs: Record<string, StageJob> = {};
        for (const rId of orderedSquadIds) {
          defaultJobs[rId] = stagePlan.jobs[rId] ?? 'protect-leader';
        }
        const dsProtectedLeaderId =
          stagePlan.stageLeaderId && stagePlan.stageLeaderId !== career.playerRiderId
            ? stagePlan.stageLeaderId
            : stagePlan.secondaryLeaderId && stagePlan.secondaryLeaderId !== career.playerRiderId
              ? stagePlan.secondaryLeaderId
              : selectedTeammates[0]?.id;
        const saveData: StageRaceSaveData = {
          version: 1,
          division: tourDiv,
          tourRunId: `career-s${slotIdx}-e${item.eventId}-${Date.now()}`,
          tour: readyTour,
          currentStageIndex: 0,
          phase: 'between-stages',
          playerRiderId: career.playerRiderId,
          focusedRiderId: career.playerRiderId,
          teamSelection: tSel,
          pendingStageJobs: defaultJobs,
          difficulty,
          lockedRoster: hydratedLockedRoster,
          riderStats: initialStats,
          completedStages: [],
          updatedAt: Date.now(),
        };
        const activeStageRace = createCareerActiveStageRace({
          eventId: item.eventId,
          eventName: item.eventName,
          totalStages: readyTour.stages.length,
          assignedRole: item.assignedRole,
          reconBuffActive: item.reconBuffActive,
          competitionMultiplier: comp.multiplier,
          preRaceRatingRank: clampedRank,
          fieldSize,
          expectedRank,
          stageRaceSave: saveData,
        });
        const nextCareer: CareerSaveState = {
          ...career,
          activeCareerStageRace: activeStageRace,
          updatedAt: Date.now(),
        };
        const nextSlots = saveCareerSlot(slotIdx, nextCareer);
        careerSlotsRef.current = nextSlots;
        setCareerSlots(nextSlots);
        void flushAppStorageWrites();

        careerTrainingTrackerRef.current = null;
        careerEscortStateRef.current = null;
        careerEscortModeRef.current = null;
        setCareerEscortHudMode(null);
        careerBotErgStateRef.current = null;
        setCareerBotErgHudSnapshot(null);
        careerDsTrackerRef.current = createDsExecutionTracker({
          role: item.assignedRole,
          stageJob,
          referenceCpWatts: effectiveCareer.playerStats.criticalPower,
          referenceMaxSprintWatts: effectiveCareer.playerStats.maxSprintPower,
          protectedLeaderId: dsProtectedLeaderId,
        });
        activeCareerSessionRef.current = {
          kind: 'race',
          slotIndex: slotIdx,
          scheduleItem: item,
          competitionMultiplier: comp.multiplier,
          preRaceRatingRank: clampedRank,
          fieldSize,
          expectedRank,
          isStageRace: true,
        };
        setCareerTrainingHudSnapshot(null);
        setCareerDsHudSnapshot(null);
        setIsCareerHubOpen(false);
        openTourStageBriefing(saveData, 'new-tour');
        return;
      }

      // Single-day Career Events (Classics, Monuments, Nationals, Worlds)
      const resolvedRouteById = item.routeId
        ? savedRoutes.find((r) => r.id === item.routeId) ??
          SHIPPED_COURSE_ROUTES.find((r) => r.id === item.routeId)
        : undefined;
      const routeToUse =
        resolvedRouteById ??
        matchedEvent?.route ??
        tourToLaunch?.stages?.[0]?.route ??
        activeRoute;
      const fieldSize = Math.min(72, liveRoster.length);
      const expectedRank = computeExpectedRank({
        preRaceRatingRank: Math.min(fieldSize, preRaceRatingRank),
        fieldSize,
      });
      const routeArch = classifyCourseArchetype(routeToUse).archetype;
      const rankedDayTeammates = [...teammates].sort(
        (a, b) =>
          computeStageLeadershipScore(b, routeArch, tourDiv) -
            computeStageLeadershipScore(a, routeArch, tourDiv) ||
          (b.rating ?? 0) - (a.rating ?? 0)
      );
      const dayMaxTeammates = Math.max(0, getDefaultTeamSizeForDivision(tourDiv) - 1);
      const selectedDayTeammates = rankedDayTeammates.slice(
        0,
        Math.min(dayMaxTeammates, rankedDayTeammates.length)
      );
      const dayCareerSquad = playerPro ? [playerPro, ...selectedDayTeammates] : selectedDayTeammates;
      const isTeamDayRace = item.kind !== 'nationals' && item.kind !== 'worlds';
      const careerDayUciCat =
        item.uciCategory ??
        resolveUciRaceCategory({
          id: routeToUse.id,
          name: item.eventName || routeToUse.name,
          stageCount: 1,
        });
      const careerDayTeamTiers = classifyDivisionTeamTiers(tourDiv);
      const careerDayTeamTier = careerDayTeamTiers[career.currentTeam]?.tier;
      const racePlan = isTeamDayRace
        ? resolveTeamStagePlan({
            squad: dayCareerSquad,
            route: routeToUse,
            division: tourDiv,
            isStageRace: false,
            uciCategory: careerDayUciCat,
            teamTier: careerDayTeamTier,
            lockedPlayerId: career.playerRiderId,
            lockedPlayerRole: item.assignedRole,
          })
        : null;
      const dayProtectedLeaderId =
        racePlan && racePlan.stageLeaderId && racePlan.stageLeaderId !== career.playerRiderId
          ? racePlan.stageLeaderId
          : racePlan?.secondaryLeaderId && racePlan.secondaryLeaderId !== career.playerRiderId
            ? racePlan.secondaryLeaderId
            : selectedDayTeammates[0]?.id;

      const competitionMultiplier: 1 | 1.5 | 2 | 4 =
        item.tier === 1 ? 2 : item.tier === 2 ? 1.5 : 1;
      const clampedPreRaceRank = Math.min(fieldSize, preRaceRatingRank);

      // Defer session refs and DS execution tracker until executePendingRideLaunch so backing out
      // of the Pre-Race Briefing or Start-Line Pairing leaves zero stale Career race state.
      setIsCareerHubOpen(false);
      if (item.kind === 'nationals') {
        const natSel: StageRaceTeamSelection = {
          division: tourDiv,
          teamName: career.currentTeam,
          playerRiderId: career.playerRiderId,
          riderIds: [career.playerRiderId],
          ridersPerTeam: 1,
          leaderCount: 1,
          teamCount: 1,
          leaderTarget: 'gc',
          secondaryLeaderTarget: 'sprint',
          opponentMode: 'rival-match',
        };
        const natJobs: Record<string, StageJob> = {
          [career.playerRiderId]: 'win-stage',
        };
        const natCode = (playerPro?.nationality || '').toUpperCase();
        const natField = natCode
          ? liveRoster
              .filter((r) => (r.nationality || '').toUpperCase() === natCode)
              .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
          : rankedRoster;
        const natFieldSize = Math.max(1, Math.min(36, natField.length));
        const natRatingIdx = natField.findIndex((r) => r.id === career.playerRiderId);
        const natPreRaceRank = natRatingIdx >= 0 ? Math.min(natFieldSize, natRatingIdx + 1) : clampedPreRaceRank;
        const natExpectedRank = computeExpectedRank({
          preRaceRatingRank: natPreRaceRank,
          fieldSize: natFieldSize,
        });
        setBriefingContext({
          mode: 'career-single-day',
          slotIndex: slotIdx,
          scheduleItem: item,
          playerRiderId: career.playerRiderId,
          route: routeToUse,
          pelotonSize: natFieldSize,
          makeup: 'national-championships',
          difficulty,
          division: tourDiv,
          teamSelection: natSel,
          initialJobs: natJobs,
          competitionMultiplier,
          preRaceRatingRank: natPreRaceRank,
          fieldSize: natFieldSize,
          expectedRank: natExpectedRank,
          protectedLeaderId: undefined,
          referenceCpWatts: effectiveCareer.playerStats.criticalPower,
          referenceMaxSprintWatts: effectiveCareer.playerStats.maxSprintPower,
          reconBuffActive: Boolean(item.reconBuffActive),
          eventKind: 'nationals',
        });
      } else if (item.kind === 'worlds') {
        const baseWSel = buildDefaultWorldChampionshipsTeamSelection(
          career.playerRiderId,
          tourDiv,
          60,
          routeToUse
        );
        const worldSquad = baseWSel.riderIds
          .map((id) => liveRoster.find((r) => r.id === id))
          .filter((r): r is NonNullable<typeof r> => Boolean(r));
        const worldPlan = resolveTeamStagePlan({
          squad: worldSquad,
          route: routeToUse,
          division: tourDiv,
          isStageRace: false,
          uciCategory: 'worldtour',
          lockedPlayerId: career.playerRiderId,
          lockedPlayerRole: item.assignedRole,
        });
        const orderedWorldIds =
          worldPlan.orderedRiderIds.length > 0
            ? worldPlan.orderedRiderIds
            : baseWSel.riderIds;
        const wSel: StageRaceTeamSelection = {
          ...baseWSel,
          playerRiderId: career.playerRiderId,
          riderIds: orderedWorldIds,
          leaderCount: worldPlan.leaderCount,
          leaderTarget: worldPlan.leaderTarget,
          secondaryLeaderTarget: worldPlan.secondaryLeaderTarget,
          thirdLeaderTarget: worldPlan.thirdLeaderTarget,
          protectedSprinterId: worldPlan.protectedSprinterId,
          uciCategory: 'worldtour',
          isStageRace: false,
        };
        const worldJobs: Record<string, StageJob> = {};
        for (const rId of orderedWorldIds) {
          worldJobs[rId] =
            worldPlan.jobs[rId] ??
            (rId === career.playerRiderId && item.assignedRole !== 'domestique'
              ? 'win-stage'
              : 'protect-leader');
        }
        const worldProtectedLeaderId =
          worldPlan.stageLeaderId && worldPlan.stageLeaderId !== career.playerRiderId
            ? worldPlan.stageLeaderId
            : worldPlan.secondaryLeaderId && worldPlan.secondaryLeaderId !== career.playerRiderId
              ? worldPlan.secondaryLeaderId
              : orderedWorldIds.find((id) => id !== career.playerRiderId);
        const worldPeloton = createWorldChampionshipsPeloton(wSel, 60, tourDiv, routeToUse);
        const worldSorted = [...worldPeloton].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
        const worldFieldSize = worldSorted.length > 0 ? worldSorted.length : fieldSize;
        const worldPlayerIdx = worldSorted.findIndex((r) => r.isPlayer || r.id === career.playerRiderId);
        const worldPreRaceRank = worldPlayerIdx >= 0 ? worldPlayerIdx + 1 : Math.min(worldFieldSize, clampedPreRaceRank);
        const worldExpectedRank = computeExpectedRank({
          preRaceRatingRank: worldPreRaceRank,
          fieldSize: worldFieldSize,
        });
        setBriefingContext({
          mode: 'career-single-day',
          slotIndex: slotIdx,
          scheduleItem: item,
          playerRiderId: career.playerRiderId,
          route: routeToUse,
          pelotonSize: 60,
          makeup: 'world-championships',
          difficulty,
          division: tourDiv,
          teamSelection: wSel,
          initialJobs: worldJobs,
          competitionMultiplier,
          preRaceRatingRank: worldPreRaceRank,
          fieldSize: worldFieldSize,
          expectedRank: worldExpectedRank,
          protectedLeaderId: worldProtectedLeaderId,
          referenceCpWatts: effectiveCareer.playerStats.criticalPower,
          referenceMaxSprintWatts: effectiveCareer.playerStats.maxSprintPower,
          reconBuffActive: Boolean(item.reconBuffActive),
          eventKind: 'worlds',
        });
      } else {
        const orderedSquadIds =
          racePlan && racePlan.orderedRiderIds.length > 0
            ? racePlan.orderedRiderIds
            : [career.playerRiderId, ...selectedDayTeammates.map((r) => r.id)];
        const careerDayAiRoles = computeSeasonAiTeamRoleProfiles(liveRoster, {
          division: tourDiv,
        });
        const careerDaySlotType = item.tier === 1 ? 'monument' : 'classic';
        const careerDaySeasonContext = {
          eventIndex: 0,
          calendar: [
            {
              eventIndex: 0,
              slotType: careerDaySlotType as 'monument' | 'classic',
              tier: (careerDayUciCat === 'worldtour' ? 'tier-1' : 'tier-2') as
                | 'tier-1'
                | 'tier-2',
              uciCategory: careerDayUciCat,
              slotLabel: careerDaySlotType === 'monument' ? 'MONUMENT' : 'CLASSIC',
              title: item.eventName || routeToUse.name,
              route: routeToUse,
              opponentMode: 'grand-tour-top5' as const,
              status: 'in-progress' as const,
            },
          ],
          fatiguedRiderIds: career.activeSeasonState?.fatiguedRiderIds ?? {},
          aiRoleProfilesByRiderId: careerDayAiRoles,
        };
        const tSel: StageRaceTeamSelection = {
          division: tourDiv,
          teamName: career.currentTeam,
          playerRiderId: career.playerRiderId,
          riderIds: orderedSquadIds,
          ridersPerTeam: Math.max(1, orderedSquadIds.length),
          leaderCount: racePlan?.leaderCount ?? (item.assignedRole === 'domestique' ? 1 : 2),
          teamCount: 18,
          leaderTarget: racePlan?.leaderTarget ?? 'gc',
          secondaryLeaderTarget: racePlan?.secondaryLeaderTarget ?? 'sprint',
          thirdLeaderTarget: racePlan?.thirdLeaderTarget,
          protectedSprinterId: racePlan?.protectedSprinterId,
          opponentMode: 'grand-tour-top5',
          uciCategory: careerDayUciCat,
          isStageRace: false,
          seasonContext: careerDaySeasonContext,
        };
        const jobs: Record<string, StageJob> = {};
        if (racePlan) {
          for (const rId of orderedSquadIds) {
            jobs[rId] = racePlan.jobs[rId] ?? 'protect-leader';
          }
        } else if (item.assignedRole === 'domestique') {
          jobs[career.playerRiderId] = 'protect-leader';
        } else {
          jobs[career.playerRiderId] = 'win-stage';
        }
        const dayPeloton = createCustomTeamPeloton(tSel, tourDiv, {
          route: routeToUse,
          uciCategory: careerDayUciCat,
          isStageRace: false,
        });
        const daySorted = [...dayPeloton].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
        const dayFieldSize = daySorted.length > 0 ? daySorted.length : fieldSize;
        const dayPlayerIdx = daySorted.findIndex((r) => r.isPlayer || r.id === career.playerRiderId);
        const dayPreRaceRank = dayPlayerIdx >= 0 ? dayPlayerIdx + 1 : Math.min(dayFieldSize, clampedPreRaceRank);
        const dayExpectedRank = computeExpectedRank({
          preRaceRatingRank: dayPreRaceRank,
          fieldSize: dayFieldSize,
        });
        setBriefingContext({
          mode: 'career-single-day',
          slotIndex: slotIdx,
          scheduleItem: item,
          playerRiderId: career.playerRiderId,
          route: routeToUse,
          pelotonSize: dayFieldSize,
          makeup: 'team',
          difficulty,
          division: tourDiv,
          teamSelection: tSel,
          initialJobs: jobs,
          competitionMultiplier,
          preRaceRatingRank: dayPreRaceRank,
          fieldSize: dayFieldSize,
          expectedRank: dayExpectedRank,
          protectedLeaderId: dayProtectedLeaderId,
          referenceCpWatts: effectiveCareer.playerStats.criticalPower,
          referenceMaxSprintWatts: effectiveCareer.playerStats.maxSprintPower,
          reconBuffActive: Boolean(item.reconBuffActive),
          eventKind: 'season',
        });
      }
    },
    [activeRoute, difficulty, openTourStageBriefing, savedRoutes, savedCustomTours]
  );

  const handleSelectSeasonSlot = useCallback(
    (slotIndex: SeasonSlotIndex) => {
      const latestSlots = loadSeasonSlots();
      seasonSlotsRef.current = latestSlots;
      setSeasonSlots(latestSlots);
      setSavedSingleRides(loadSavedSingleRides());
      const existing = latestSlots[slotIndex];
      if (existing && existing.division !== tourDivision) {
        handleChangeTourDivision(existing.division);
      }
      activeSeasonSlotIndexRef.current = slotIndex;
      setActiveSeasonSlotIndex(slotIndex);
      setIsSeasonSetupOpen(false);
      setIsSavedRidesModalOpen(false);
      setIsSeasonHubOpen(true);
    },
    [tourDivision, handleChangeTourDivision]
  );

  const handleCreateSeasonInSlot = useCallback(
    (newSeason: SeasonSaveData) => {
      if (newSeason.division !== tourDivision) {
        handleChangeTourDivision(newSeason.division);
      }
      const nextSeasonSlots = saveSeasonToSlot(newSeason.slotIndex, newSeason);
      seasonSlotsRef.current = nextSeasonSlots;
      setSeasonSlots(nextSeasonSlots);
      activeSeasonSlotIndexRef.current = newSeason.slotIndex;
      setActiveSeasonSlotIndex(newSeason.slotIndex);
      setIsSeasonSetupOpen(false);
      setIsSeasonHubOpen(true);
    },
    [tourDivision, handleChangeTourDivision]
  );

  const handleDeleteSeasonSlot = useCallback((slotIndex: SeasonSlotIndex) => {
    const nextSlots = clearSeasonSlot(slotIndex);
    seasonSlotsRef.current = nextSlots;
    setSeasonSlots(nextSlots);
    if (activeSeasonSlotIndexRef.current === slotIndex) {
      activeSeasonSlotIndexRef.current = null;
      setActiveSeasonSlotIndex(null);
      setIsSeasonHubOpen(false);
      setIsSeasonSquadSelectOpen(false);
    }
  }, []);

  const handleReturnToSeasonHub = useCallback(() => {
    flushFitBackupToStorage();
    const activeTour = activeTourSaveRef.current;
    const seasonIdx =
      activeTour?.seasonSlotIndex ?? activeSeasonSlotIndexRef.current;

    if (seasonIdx !== null && seasonIdx !== undefined) {
      activeSeasonSlotIndexRef.current = seasonIdx;
      setActiveSeasonSlotIndex(seasonIdx);
      if (activeTour) {
        const currentSeason =
          seasonSlotsRef.current[seasonIdx] || loadSeasonSlots()[seasonIdx];
        if (currentSeason) {
          const isDone = activeTour.currentStageIndex >= activeTour.tour.stages.length;
          const updatedSeason: SeasonSaveData = {
            ...currentSeason,
            activeStageRaceSave: isDone ? null : activeTour,
            updatedAt: Date.now(),
          };
          const nextSeasonSlots = saveSeasonToSlot(seasonIdx, updatedSeason);
          seasonSlotsRef.current = nextSeasonSlots;
          setSeasonSlots(nextSeasonSlots);
        }
      } else {
        const freshSlots = loadSeasonSlots();
        const latestForIdx = seasonSlotsRef.current[seasonIdx] || freshSlots[seasonIdx];
        if (latestForIdx) {
          const nextSlots: SeasonSaveSlots = [...freshSlots] as SeasonSaveSlots;
          nextSlots[seasonIdx] = latestForIdx;
          seasonSlotsRef.current = nextSlots;
          setSeasonSlots(nextSlots);
        }
      }
    }
    void flushAppStorageWrites();

    activeTourSaveRef.current = null;
    activeSavedSingleRideIdRef.current = null;
    setActiveTourSave(null);
    setPendingTourStageResult(null);
    setLatestSeasonResultLog(null);
    setBriefingContext(null);
    setWizardFlow('none');
    setWizardStep('none');
    setGameState('title');
    setIsSeasonHubOpen(true);
  }, [flushFitBackupToStorage]);


  const handleConfirmSeasonSquad = useCallback(
    (chosenSquad: StageRaceTeamSelection) => {
      const slotIdx = activeSeasonSlotIndexRef.current;
      if (slotIdx === null) return;
      const activeSeason = seasonSlotsRef.current[slotIdx];
      if (!activeSeason) return;

      const currentEvent =
        activeSeason.calendar[
          Math.min(activeSeason.currentEventIndex, activeSeason.calendar.length - 1)
        ];
      if (!currentEvent) return;

      const configuredSquadSize = getEffectiveSquadSizeForSelection(
        chosenSquad,
        activeSeason.division
      );
      const seasonContext = {
        ...buildSeasonSelectionContext(activeSeason, currentEvent.eventIndex),
        ridersPerTeam: configuredSquadSize,
      };
      const lockedSquadPersisted: StageRaceTeamSelection = {
        ...chosenSquad,
        division: activeSeason.division,
        ridersPerTeam: configuredSquadSize,
        teamName: activeSeason.userTeamName,
        teamCount: SEASON_TEAM_COUNT,
        opponentMode: currentEvent.opponentMode,
        seasonContext: undefined,
      };
      const lockedSquad: StageRaceTeamSelection = {
        ...lockedSquadPersisted,
        seasonContext,
      };

      const updatedSeasonWithSquad: SeasonSaveData = {
        ...activeSeason,
        ridersPerTeam: configuredSquadSize,
        lastSquadSelection: lockedSquadPersisted,
        updatedAt: Date.now(),
      };
      const nextSeasonSlots = saveSeasonToSlot(slotIdx, updatedSeasonWithSquad);
      seasonSlotsRef.current = nextSeasonSlots;
      setSeasonSlots(nextSeasonSlots);

      setStageRaceTeamSelection(lockedSquad);
      singleTeamSelectionRef.current = lockedSquad;
      setDifficulty(activeSeason.difficulty);
      setIsSeasonSquadSelectOpen(false);

      if (currentEvent.slotType === 'classic' || currentEvent.slotType === 'monument') {
        const route = currentEvent.route || activeRoute;
        setActiveRoute(route);
        setActiveRouteState(route);
        setCompetitorMakeup('team');
        setPelotonSize(getSeasonPelotonSize(updatedSeasonWithSquad, configuredSquadSize));
        setBriefingContext({
          mode: 'single-team',
          route,
          difficulty: activeSeason.difficulty,
          source: 'season',
        });
        return;
      }

      // Stage Race or Grand Tour
      const tour = currentEvent.tour;
      if (!tour) return;

      const readyTour: StageRaceDefinition = {
        ...tour,
        stages: tour.stages.map((s, idx) => ({
          ...s,
          stageNumber: idx + 1,
          route: s.route ? compactRouteForStorage(s.route) : null,
        })),
      };

      const seasonTourUciCategory =
        currentEvent.uciCategory ??
        lockedSquad.uciCategory ??
        resolveUciRaceCategory({
          uciCategory: readyTour.uciCategory,
          id: readyTour.id,
          name: readyTour.name,
          stageCount: readyTour.stages.length,
        });
      const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(
        {
          ...lockedSquad,
          uciCategory: seasonTourUciCategory,
          isStageRace: true,
        },
        activeSeason.division,
        {
          tour: readyTour,
          uciCategory: seasonTourUciCategory,
        }
      );
      applySeasonFatigueToLockedRoster(lockedRoster, activeSeason.fatiguedRiderIds);
      const comp = computeSeasonCompetitionMultiplier(lockedRoster);
      const leadDef = lockedRoster.find((r) => r.isPlayer) || lockedRoster[0];
      const freshTourRunId = `season-s${slotIdx + 1}-e${currentEvent.eventIndex}-${Date.now()}`;
      const freshTourSlots = loadStageRaceSlots();
      const autoTourSlot: StageRaceSlotIndex =
        findAutoTargetStageRaceSlot(freshTourSlots) ?? 0;

      const saveData: StageRaceSaveData = {
        version: 1,
        slotIndex: autoTourSlot,
        division: activeSeason.division,
        tourRunId: freshTourRunId,
        tour: readyTour,
        currentStageIndex: 0,
        phase: 'between-stages',
        playerRiderId: leadDef?.id || lockedSquadPersisted.riderIds[0] || selectedPlayerRiderId,
        focusedRiderId: leadDef?.id,
        teamSelection: lockedSquadPersisted,
        difficulty: activeSeason.difficulty,
        lockedRoster,
        riderStats: initialStats,
        completedStages: [],
        updatedAt: Date.now(),
        seasonSlotIndex: slotIdx,
        seasonEventIndex: currentEvent.eventIndex,
        seasonCompetitionMultiplier: comp.multiplier,
        seasonTop10AvgRating: comp.top10AvgRating,
      };

      const withActiveTour: SeasonSaveData = {
        ...updatedSeasonWithSquad,
        activeStageRaceSave: saveData,
        updatedAt: Date.now(),
      };
      const seasonTourSlots = saveSeasonToSlot(slotIdx, withActiveTour);
      seasonSlotsRef.current = seasonTourSlots;
      setSeasonSlots(seasonTourSlots);

      openTourStageBriefing(saveData, 'new-tour');
    },
    [activeRoute, selectedPlayerRiderId, openTourStageBriefing]
  );

  const executeResumeSingleRide = useCallback(
    (ride: SavedSingleRideData) => {
      if (ride.division !== tourDivision) {
        handleChangeTourDivision(ride.division);
      }
      activeTourSaveRef.current = null;
      setActiveTourSave(null);
      setPendingTourStageResult(null);
      setShowLiveFinishersOverlay(false);
      classicSeasonSettledForSessionRef.current = false;
      if (ride.seasonSlotIndex !== undefined) {
        activeSeasonSlotIndexRef.current = ride.seasonSlotIndex;
        setActiveSeasonSlotIndex(ride.seasonSlotIndex);
      } else {
        activeSeasonSlotIndexRef.current = null;
        setActiveSeasonSlotIndex(null);
      }

      const isCareerMidRace =
        activeCareerSessionRef.current?.kind === 'race' &&
        !activeCareerSessionRef.current.isStageRace;
      activeSavedSingleRideIdRef.current = isCareerMidRace ? null : ride.id;
      activeRideMakeupRef.current = ride.makeup;
      setActiveRoute(ride.route);
      setActiveRouteState(ride.route);
      setCompetitorMakeup(ride.makeup);
      setDifficulty(ride.difficulty);
      setPelotonSize(ride.lockedRoster.length);
      if (ride.playerRiderId) {
        setSelectedPlayerRiderId(ride.playerRiderId);
      }
      if (ride.customTeamSelection) {
        singleTeamSelectionRef.current = ride.customTeamSelection;
        setStageRaceTeamSelection(ride.customTeamSelection);
      }
      if (ride.groupRideSelection) {
        groupRideSelectionRef.current = ride.groupRideSelection;
        setGroupRideSelection(ride.groupRideSelection);
      }
      if (typeof ride.groupRidePullDurationSec === 'number') {
        const clampedPull = clampGroupRidePullDuration(ride.groupRidePullDurationSec);
        setGroupRidePullDurationSec(clampedPull);
        groupRidePullDurationRef.current = clampedPull;
      }

      if (ride.makeup === 'world-championships' && ride.customTeamSelection) {
        worldChampSelectionRef.current = ride.customTeamSelection;
        setWorldChampTeamSelection(ride.customTeamSelection);
      }
      const restoredRiders = restoreSavedRideRiders(ride);
      const restoredSingleTimingState = createRaceTimingState();
      seedRaceTimingFromRiders(restoredSingleTimingState, restoredRiders, ride.snapshot.elapsedSeconds);
      const restoredGroups = clusterGroupsWithHysteresis(
        restoredSingleTimingState,
        restoredRiders,
        [],
        0,
        ride.snapshot.winnerFinishTime
      );
      resetRaceCommentCooldowns(restoredRiders, ride.snapshot.elapsedSeconds);
      const isTraining = ride.kind === 'training-ride' || ride.makeup === 'group-ride';
      const migratedRideOrder = migrateSnapshotTeamOrder(
        ride.snapshot.playerTeamOrder,
        ride.snapshot.teamOrderSchemaVersion,
        isTraining
      );
      updateGroupPacelines(
        restoredGroups,
        restoredRiders,
        0,
        migratedRideOrder,
        groupRidePullDurationRef.current
      );
      updateTacticalLanes(restoredRiders, restoredGroups);
      const isResumedChaingang =
        isTraining &&
        groupRideSelection.trainingStyle === 'chaingang' &&
        isChaingangField(restoredRiders);
      let resumedChaingangState: GroupChaingangState | undefined;
      if (isResumedChaingang) {
        const resumeIntensity =
          groupRideSelection.chaingangIntensity ||
          chaingangIntensityRef.current ||
          CHAINGANG_DEFAULT_INTENSITY;
        setChaingangIntensity(resumeIntensity);
        chaingangIntensityRef.current = resumeIntensity;
        resumedChaingangState = stepChaingangGroup({
          riders: restoredRiders,
          groups: restoredGroups,
          intensity: resumeIntensity,
          dtSeconds: 0,
          style: 'chaingang',
        }).state;
        for (const g of restoredGroups) {
          g.chaingangState = resumedChaingangState;
        }
        setChaingangHudState({ ...resumedChaingangState });
      } else if (isTraining && restoredRiders.length >= 2) {
        resumedChaingangState = switchConveyorToPaceline({
          riders: restoredRiders,
          groups: restoredGroups,
          order: migratedRideOrder,
          pullDurationSec: groupRidePullDurationRef.current,
        });
        setChaingangHudState({ ...resumedChaingangState });
      } else {
        setChaingangHudState(null);
      }
      const player = restoredRiders.find((r) => r.isPlayer) || restoredRiders[0];

      if (isCareerMidRace && activeCareerSessionRef.current?.kind === 'race') {
        const cSess = activeCareerSessionRef.current;
        const cSlot = careerSlotsRef.current[cSess.slotIndex];
        if (cSlot && cSlot.activeJerseys.length > 0 && player) {
          const hasWorld = cSlot.activeJerseys.some((j) => j.type === 'world');
          player.accentColor = hasWorld ? '#FFD700' : '#FFFFFF';
        }
        const cRole = cSess.scheduleItem.assignedRole;
        const stageJob: StageJob =
          cRole === 'domestique' ? 'protect-leader' : 'win-stage';
        const proScaleCp = Math.max(
          100,
          player.criticalPower || cSlot?.playerStats.criticalPower || 300
        );
        const protectedLeader = resolveProtectedLeaderRider(
          restoredRiders,
          player.team,
          null,
          'leader'
        );
        const savedDsTracker = sanitizeDsExecutionTrackerState(
          cSlot?.activeCareerMidRace?.dsTrackerState
        );
        const resumeSingleObjectives = computeCareerRaceObjectivesForPeloton({
          route: ride.route,
          riders: restoredRiders,
          player,
          protectedLeader,
          role: cRole,
          stageJob,
          division: cSlot ? toTourDivision(cSlot.division) : tourDivision,
          isSoloEntry: cSess.scheduleItem.kind === 'nationals',
        });
        careerSettledForSessionRef.current = false;
        careerHudTimerRef.current = 0;
        careerTrainingTrackerRef.current = null;
        careerDsTrackerRef.current = savedDsTracker
          ? {
              ...savedDsTracker,
              referenceCpWatts: proScaleCp,
              protectedLeaderId:
                savedDsTracker.protectedLeaderId ?? protectedLeader?.id ?? null,
              protectedLeaderTargetRank:
                savedDsTracker.protectedLeaderTargetRank ||
                resumeSingleObjectives.protectedLeaderTargetRank,
              protectedLeaderGoalLabel:
                savedDsTracker.protectedLeaderGoalLabel ||
                resumeSingleObjectives.protectedLeaderGoalLabel,
              releaseDistanceKm:
                savedDsTracker.releaseDistanceKm ??
                resumeSingleObjectives.releaseDistanceKm,
              releaseLandmarkLabel:
                savedDsTracker.releaseLandmarkLabel ||
                resumeSingleObjectives.releaseLandmarkLabel,
              releaseShortLabel:
                savedDsTracker.releaseShortLabel ||
                resumeSingleObjectives.releaseShortLabel,
              lastDistanceCompletedKm: Math.max(
                savedDsTracker.lastDistanceCompletedKm,
                (player?.distance ?? 0) / 1000
              ),
            }
          : createDsExecutionTracker({
              role: cRole,
              stageJob,
              referenceCpWatts: proScaleCp,
              referenceMaxSprintWatts:
                player.maxSprintPower || cSlot?.playerStats.maxSprintPower,
              protectedLeaderId: protectedLeader?.id,
              protectedLeaderTargetRank:
                resumeSingleObjectives.protectedLeaderTargetRank,
              protectedLeaderGoalLabel:
                resumeSingleObjectives.protectedLeaderGoalLabel,
              releaseDistanceKm: resumeSingleObjectives.releaseDistanceKm,
              releaseLandmarkLabel: resumeSingleObjectives.releaseLandmarkLabel,
              releaseShortLabel: resumeSingleObjectives.releaseShortLabel,
            });
        setCareerDsHudSnapshot(buildCareerDsHudSnapshot(careerDsTrackerRef.current));
      }

      setPlayerTeamOrder(migratedRideOrder);
      playerTeamOrderRef.current = migratedRideOrder;
      resetTeamTacticsContextState(teamTacticsContextRef.current);
      if (!isTraining) {
        syncTeamTacticsClimbContextImmediate(teamTacticsContextRef.current, player, ride.route);
      }
      autonomousDsStateRef.current = createInitialAutonomousDsState(migratedRideOrder);
      domestiquePilotStateRef.current = createInitialDomestiquePilotState();

      const restoredPaceCar = isTraining
        ? createInactiveNeutralPaceCar()
        : createNeutralPaceCar(restoredRiders, ride.route.totalDistanceKm);

      const resumeRideAnnouncement: RaceCommentary = {
        id: `c-resume-ride-${Date.now()}`,
        timestampSec: ride.snapshot.elapsedSeconds,
        distanceKm: Math.round((player.distance / 1000) * 10) / 10,
        message: `Resumed ${isTraining ? 'Team Training Ride' : ride.route.name} at ${(player.distance / 1000).toFixed(1)}km.`,
        importance: 'normal',
      };

      simRef.current = {
        riders: restoredRiders,
        groups: restoredGroups,
        difficulty: ride.difficulty,
        commentary: [...ride.snapshot.commentary, resumeRideAnnouncement],
        activeRadioAnnouncements: enqueueRadioAnnouncement([], resumeRideAnnouncement),
        elapsedSeconds: ride.snapshot.elapsedSeconds,
        lastKomAnnounced: ride.snapshot.lastKomAnnounced,
        lastFinishAnnounced: ride.snapshot.lastFinishAnnounced,
        allFinishedAnnounced: ride.snapshot.allFinishedAnnounced,
        winnerFinishTime: ride.snapshot.winnerFinishTime,
        finishers: [...ride.snapshot.finishers],
        bannerCrossings: ride.snapshot.bannerCrossings.map((b) => ({
          ...b,
          riderOrderIds: [...b.riderOrderIds],
        })),
        activeSectorId: ride.snapshot.activeSectorId || ride.route.sectors[0]?.id || 's1',
        tacticalStatusText: ride.snapshot.tacticalStatusText || 'Drafting in the peloton',
        lastHarmonyZeroTime: -999,
        pelotonChaseRadioState: createPelotonChaseRadioState(),
        sprintTrainState: createSprintTrainCoordinatorState(),
        timingState: restoredSingleTimingState,
        final600Slowed: Boolean(ride.snapshot.final600Slowed),
        feedStationsMeters: [...ride.snapshot.feedStationsMeters],
        announcedFeedStations: new Set<number>(ride.snapshot.announcedFeedStations),
        yellCooldownSec: ride.snapshot.yellCooldownSec ?? 0,
        paceCar: restoredPaceCar,
        chaingangState: resumedChaingangState,
      };

      const isTrainerConnectedOnResume = bleStateRef.current.trainerStatus === 'connected';
      commitActiveRaceSession({
        player,
        route: ride.route,
        isTrainerConnected: isTrainerConnectedOnResume,
        resetPlayerPhysiology: false,
        initialSimWatts: Math.round(player.power || player.criticalPower * 0.75),
        raceSessionId: `single-${ride.id}-${Date.now()}`,
        trainerUsedInSession: Boolean(
          isTrainerConnectedOnResume || ride.snapshot.usedTrainerInStage
        ),
      });
    },
    [tourDivision, handleChangeTourDivision, commitActiveRaceSession]
  );

  const executePendingRideLaunch = useCallback(
    async (launch: PendingRideLaunch) => {
      setPendingRideLaunch(null);
      pendingBriefingSnapshotRef.current = null;
      const initializeLiveTrainingSession = (params: {
        standalone: boolean;
        slotIndex: CareerSlotIndex | null;
        eventId: string;
        trainingType: TrainingSessionType;
        durationMinutes: number;
        rodeWithTeamLeader: boolean;
        riderCriticalPower: number;
        structuredWorkout?: ParsedStructuredWorkout;
        grantReconBuff?: boolean;
        botErgEnabled?: boolean;
      }) => {
        // Re-read live Bluetooth trainer state after Start-Line Pairing so ERG mode,
        // reference CP, workout watt bands, and bot-ERG reflect any newly paired trainer.
        const isTrainerConnected = bleStateRef.current.trainerStatus === 'connected';
        const refCp = resolveReferenceCpWatts({
          smartTrainerMode: isTrainerConnected,
          userPowerProfile: userPowerProfileRef.current,
          riderCriticalPower: params.riderCriticalPower,
        });
        const isLockedRecon = params.trainingType === 'recon';
        const resolvedStructuredWorkout = isLockedRecon
          ? undefined
          : params.structuredWorkout ??
            buildFallbackIntervalWorkout(params.trainingType, params.durationMinutes) ??
            undefined;
        const initReconStep = isLockedRecon ? sampleReconSweetSpotAtTime(0, refCp) : null;
        const initWorkoutSample = resolvedStructuredWorkout
          ? sampleStructuredWorkoutAtTime(resolvedStructuredWorkout, 0, refCp, 100)
          : null;
        const band = getTrainingZoneBand(params.trainingType);
        const targetMinW = initReconStep
          ? initReconStep.minWatts
          : initWorkoutSample
            ? Math.round(refCp * initWorkoutSample.bandMinPctCp)
            : Math.round(refCp * band.minPctCp);
        const targetMaxW = initReconStep
          ? initReconStep.maxWatts
          : initWorkoutSample
            ? Math.round(refCp * initWorkoutSample.bandMaxPctCp)
            : Math.round(refCp * band.maxPctCp);

        const useCompanionEscort = isLockedRecon
          ? false
          : isCareerStructuredWorkoutSession(params.trainingType, resolvedStructuredWorkout);
        const canEnableErg = isLockedRecon
          ? false
          : Boolean(
              resolvedStructuredWorkout &&
                isTrainerConnected &&
                bleStateRef.current.supportsSimControl
            );
        const useBotErg = isLockedRecon
          ? true
          : params.trainingType === 'z2_group' &&
            !resolvedStructuredWorkout &&
            !canEnableErg &&
            (params.botErgEnabled ?? true);
        const botErgEnabledDefault = useBotErg;

        const targetDurationSec = isLockedRecon
          ? undefined
          : resolvedStructuredWorkout
            ? resolvedStructuredWorkout.totalDurationSec
            : Math.max(300, Math.round(params.durationMinutes * 60));
        careerTrainingTrackerRef.current = createTrainingTrackerState({
          type: params.trainingType,
          referenceCpWatts: refCp,
          targetDurationSec,
          goalMode: useCompanionEscort ? 'workout' : useBotErg ? 'bot_erg' : 'paceline',
        });
        careerDsTrackerRef.current = null;
        careerReconStepRef.current = initReconStep;
        setCareerReconStepHud(initReconStep);
        if (useCompanionEscort) {
          careerEscortStateRef.current = createWorkoutEscortState();
          careerEscortModeRef.current = 'camp-escort';
          setCareerEscortHudMode('camp-escort');
        } else {
          careerEscortStateRef.current = null;
          careerEscortModeRef.current = null;
          setCareerEscortHudMode(null);
        }
        if (useBotErg) {
          const initBotState = createBotErgState({
            referenceCpWatts: refCp,
            enabled: botErgEnabledDefault,
            targetWatts: initReconStep
              ? clampBotErgTargetWatts(initReconStep.targetWatts)
              : getDefaultBotErgTargetWatts({
                  type: params.trainingType,
                  referenceCpWatts: refCp,
                }),
          });
          careerBotErgStateRef.current = initBotState;
          setCareerBotErgHudSnapshot(getBotErgHudSnapshot(initBotState));
        } else {
          careerBotErgStateRef.current = null;
          setCareerBotErgHudSnapshot(null);
        }
        const initialControlMode: TrainingControlMode = canEnableErg
          ? 'erg'
          : useBotErg
          ? 'bot_erg'
          : 'terrain';
        trainingControlModeRef.current = initialControlMode;
        setTrainingControlMode(initialControlMode);
        manualErgWattsRef.current = MANUAL_ERG_DEFAULT_WATTS;
        setManualErgWatts(MANUAL_ERG_DEFAULT_WATTS);
        botErgWorkoutOffsetWattsRef.current = 0;
        setBotErgWorkoutOffsetWatts(0);
        careerWorkoutBiasPctRef.current = 100;
        setCareerWorkoutBiasPct(100);
        workoutTargetOffsetWattsRef.current = 0;
        setWorkoutTargetOffsetWatts(0);
        workoutTimelineOffsetSecRef.current = 0;
        setWorkoutElapsedHudSec(0);
        careerWorkoutSampleRef.current = initWorkoutSample;
        setCareerWorkoutHudSample(initWorkoutSample);
        careerWorkoutErgEnabledRef.current = canEnableErg;
        setCareerWorkoutErgEnabled(canEnableErg);
        careerWorkoutAutoLapStepIdxRef.current = initWorkoutSample
          ? (initWorkoutSample.activeStep?.index ?? -1)
          : -1;
        if (canEnableErg && initWorkoutSample) {
          careerWorkoutLastStepIdxRef.current = -1;
          careerWorkoutLastErgWattsRef.current = null;
          careerWorkoutLastErgSentMsRef.current = 0;
          pendingStartErgWattsRef.current = {
            targetWatts: initWorkoutSample.targetWatts,
            stepIdx: initWorkoutSample.activeStep?.index ?? -1,
          };
          void bluetoothCyclingManager.exitErgMode();
        } else {
          careerWorkoutLastStepIdxRef.current = -1;
          careerWorkoutLastErgWattsRef.current = null;
          careerWorkoutLastErgSentMsRef.current = 0;
          pendingStartErgWattsRef.current = null;
          void bluetoothCyclingManager.exitErgMode();
        }
        activeCareerSessionRef.current = {
          kind: 'training',
          standalone: params.standalone,
          slotIndex: params.slotIndex,
          eventId: params.eventId,
          type: params.trainingType,
          targetDurationMin: params.durationMinutes,
          rodeWithTeamLeader: params.rodeWithTeamLeader,
          referenceCpWatts: refCp,
          targetMinW,
          targetMaxW,
          structuredWorkout: resolvedStructuredWorkout,
          grantReconBuff: params.grantReconBuff,
          useCompanionEscort,
          botErgEnabledDefault,
          useBotErgRacePack: useBotErg,
        };
        setCareerTrainingHudSnapshot(getTrainingHudSnapshot(careerTrainingTrackerRef.current));
        setCareerDsHudSnapshot(null);
      };

      switch (launch.kind) {
        case 'single-individual': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.route);
          if (stale) return;
          startGame({
            playerRiderId: launch.playerRiderId,
            route: alignedRoute,
            pelotonSize: launch.pelotonSize,
            makeup: launch.makeup,
            difficulty: launch.difficulty,
          });
          return;
        }
        case 'single-team': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.route);
          if (stale) return;
          startGame({
            playerRiderId: launch.playerRiderId,
            route: alignedRoute,
            pelotonSize: launch.pelotonSize,
            makeup: 'team',
            difficulty: launch.difficulty,
            customTeamSelection: launch.customTeamSelection,
            stageJobs: launch.stageJobs,
          });
          return;
        }
        case 'world-championships': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.route);
          if (stale) return;
          startGame({
            playerRiderId: launch.playerRiderId,
            route: alignedRoute,
            pelotonSize: launch.pelotonSize,
            makeup: 'world-championships',
            difficulty: launch.difficulty,
            customTeamSelection: launch.customTeamSelection,
            stageJobs: launch.stageJobs,
          });
          return;
        }
        case 'group-ride': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.route);
          if (stale) return;
          if (launch.trainingConfig) {
            const rosterRider = getDefaultRosterForDivision(launch.division).find(
              (r) => r.id === launch.playerRiderId
            );
            initializeLiveTrainingSession({
              standalone: true,
              slotIndex: null,
              eventId: '',
              trainingType: launch.trainingConfig.trainingType,
              durationMinutes: launch.trainingConfig.durationMinutes,
              rodeWithTeamLeader: false,
              riderCriticalPower: rosterRider?.criticalPower ?? 350,
              structuredWorkout: launch.trainingConfig.structuredWorkout,
              grantReconBuff: false,
              botErgEnabled: launch.trainingConfig.botErgEnabled,
            });
          } else {
            activeCareerSessionRef.current = null;
            careerTrainingTrackerRef.current = null;
            careerBotErgStateRef.current = null;
            careerEscortStateRef.current = null;
            careerEscortModeRef.current = null;
            careerWorkoutSampleRef.current = null;
            careerWorkoutErgEnabledRef.current = false;
            setCareerTrainingHudSnapshot(null);
            setCareerBotErgHudSnapshot(null);
            setCareerEscortHudMode(null);
            setCareerWorkoutHudSample(null);
            setCareerWorkoutErgEnabled(false);
          }
          startGame({
            playerRiderId: launch.playerRiderId,
            route: alignedRoute,
            pelotonSize: launch.pelotonSize,
            makeup: 'group-ride',
            difficulty: launch.difficulty,
            groupRideSelection: launch.groupRideSelection,
          });
          return;
        }
        case 'stage-race-stage':
        case 'resume-stage-race-mid': {
          const stageIdx = Math.min(
            Math.max(0, launch.saveData.currentStageIndex),
            Math.max(0, launch.saveData.tour.stages.length - 1)
          );
          const stageRoute = launch.saveData.tour.stages[stageIdx]?.route;
          let alignedSaveData = launch.saveData;
          if (stageRoute) {
            const { route: alignedRoute, stale } = await prepareRouteWithDem(stageRoute);
            if (stale) return;
            if (alignedRoute !== stageRoute) {
              alignedSaveData = {
                ...launch.saveData,
                tour: {
                  ...launch.saveData.tour,
                  stages: launch.saveData.tour.stages.map((s, idx) =>
                    idx === stageIdx ? { ...s, route: alignedRoute } : s
                  ),
                },
              };
            }
          }
          launchTourStage(
            alignedSaveData,
            launch.kind === 'resume-stage-race-mid',
            launch.kind === 'stage-race-stage' ? launch.stageJobs : undefined
          );
          return;
        }
        case 'resume-single-ride': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.ride.route);
          if (stale) return;
          const alignedRide =
            alignedRoute !== launch.ride.route
              ? { ...launch.ride, route: alignedRoute }
              : launch.ride;
          executeResumeSingleRide(alignedRide);
          return;
        }
        case 'career-training': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.route);
          if (stale) return;
          activeTourSaveRef.current = null;
          setActiveTourSave(null);

          initializeLiveTrainingSession({
            standalone: false,
            slotIndex: launch.slotIndex,
            eventId: launch.targetEventId,
            trainingType: launch.trainingType,
            durationMinutes: launch.durationMinutes,
            rodeWithTeamLeader: launch.rodeWithTeamLeader,
            riderCriticalPower: launch.riderCriticalPower,
            structuredWorkout: launch.structuredWorkout,
            grantReconBuff: launch.grantReconBuff,
            botErgEnabled: launch.botErgEnabled,
          });

          startGame({
            playerRiderId: launch.playerRiderId,
            route: alignedRoute,
            pelotonSize: launch.pelotonSize,
            makeup: 'group-ride',
            difficulty: launch.difficulty,
            groupRideSelection: launch.groupRideSelection,
          });
          return;
        }
        case 'career-team-shootout': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.route);
          if (stale) return;
          activeTourSaveRef.current = null;
          setActiveTourSave(null);
          careerTrainingTrackerRef.current = null;
          careerDsTrackerRef.current = null;
          careerEscortStateRef.current = null;
          careerEscortModeRef.current = null;
          setCareerEscortHudMode(null);
          careerBotErgStateRef.current = null;
          setCareerBotErgHudSnapshot(null);
          setCareerTrainingHudSnapshot(null);
          setCareerDsHudSnapshot(null);

          const playerPred = launch.predictions.find((p) => p.isPlayer);
          const playerExpectedRank = playerPred?.predictedRank ?? launch.predictions.length;
          const playerBibLabel = playerPred?.bibLabel ?? '01';
          activeCareerSessionRef.current = {
            kind: 'team_shootout',
            slotIndex: launch.slotIndex,
            eventId: launch.targetEventId,
            routeName: alignedRoute.name,
            distanceKm: launch.distanceKm,
            ascentMeters: launch.ascentMeters,
            archetype: launch.archetype,
            archetypeLabel: launch.archetypeLabel,
            teamSize: launch.predictions.length,
            baseXp: launch.baseXp,
            targetStat: launch.targetStat,
            playerExpectedRank,
            playerBibLabel,
            predictions: launch.predictions,
          };
          setTeamShootoutHudSnapshot({
            routeName: alignedRoute.name,
            archetypeLabel: launch.archetypeLabel,
            liveRank: playerExpectedRank,
            expectedRank: playerExpectedRank,
            playerBibLabel,
            teamSize: launch.predictions.length,
            distanceRemainingKm: launch.distanceKm,
            baseXp: launch.baseXp,
          });

          startGame({
            playerRiderId: launch.playerRiderId,
            route: alignedRoute,
            pelotonSize: launch.predictions.length,
            makeup: 'rivals',
            difficulty: launch.difficulty,
          });
          return;
        }
        case 'career-single-day-race': {
          const { route: alignedRoute, stale } = await prepareRouteWithDem(launch.route);
          if (stale) return;
          const careerSlot =
            careerSlotsRef.current[launch.slotIndex] ?? loadCareerSlots()[launch.slotIndex];
          if (careerSlot) {
            hydrateCareerEphemeralRoster(careerSlot, launch.reconBuffActive);
          }
          careerTrainingTrackerRef.current = null;
          careerEscortStateRef.current = null;
          careerEscortModeRef.current = null;
          setCareerEscortHudMode(null);
          careerBotErgStateRef.current = null;
          setCareerBotErgHudSnapshot(null);
          careerDsTrackerRef.current = createDsExecutionTracker({
            role: launch.scheduleItem.assignedRole,
            stageJob: launch.stageJob,
            referenceCpWatts: launch.referenceCpWatts,
            referenceMaxSprintWatts: launch.referenceMaxSprintWatts,
            protectedLeaderId: launch.protectedLeaderId,
          });
          activeCareerSessionRef.current = {
            kind: 'race',
            slotIndex: launch.slotIndex,
            scheduleItem: launch.scheduleItem,
            competitionMultiplier: launch.competitionMultiplier,
            preRaceRatingRank: launch.preRaceRatingRank,
            fieldSize: launch.fieldSize,
            expectedRank: launch.expectedRank,
            isStageRace: false,
          };
          setCareerTrainingHudSnapshot(null);
          setCareerDsHudSnapshot(buildCareerDsHudSnapshot(careerDsTrackerRef.current));

          startGame({
            playerRiderId: launch.playerRiderId,
            route: alignedRoute,
            pelotonSize: launch.pelotonSize,
            makeup: launch.makeup,
            difficulty: launch.difficulty,
            customTeamSelection: launch.customTeamSelection,
            stageJobs: launch.stageJobs,
          });
          return;
        }
      }
    },
    [prepareRouteWithDem, startGame, launchTourStage, executeResumeSingleRide, hydrateCareerEphemeralRoster]
  );

  const requestRideLaunch = useCallback(
    (launch: PendingRideLaunch, briefingSnapshot?: BriefingContext | null) => {
      if (!shouldOpenStartLinePairing(bleStateRef.current)) {
        void executePendingRideLaunch(launch);
        return;
      }
      pendingBriefingSnapshotRef.current =
        launch.returnTo === 'briefing' ? briefingSnapshot ?? briefingContext : null;
      setIsSavedRidesModalOpen(false);
      setIsTrainingCourseOverrideOpen(false);
      setWizardStep('none');
      setBriefingContext(null);
      setPendingRideLaunch(launch);
    },
    [briefingContext, executePendingRideLaunch]
  );

  requestRideLaunchRef.current = requestRideLaunch;

  const handleResumeCareerStageRace = useCallback(() => {
    const slotIdx = activeCareerSlotIndexRef.current;
    if (slotIdx === null) return;
    const career = careerSlotsRef.current[slotIdx] ?? loadCareerSlots()[slotIdx];
    const active = career?.activeCareerStageRace;
    if (!career || !active) return;

    const tourDiv = toTourDivision(career.division);
    if (tourDiv !== tourDivision) {
      handleChangeTourDivision(tourDiv);
    }
    hydrateCareerEphemeralRoster(career, active.reconBuffActive);

    const scheduleItem =
      career.schedule.find((s) => s.eventId === active.eventId) ?? {
        eventId: active.eventId,
        eventName: active.eventName,
        kind: 'season' as const,
        tier: active.totalStages >= 8 ? (1 as const) : (2 as const),
        stageCount: active.totalStages,
        mandatoryByDs: true,
        nominated: true,
        inviteEligible: true,
        playerDecision: 'enter' as const,
        status: 'upcoming' as const,
        assignedRole: active.assignedRole,
        trainingSessionsUsedInBlock: 0,
        reconBuffActive: active.reconBuffActive,
      };

    activeCareerSessionRef.current = {
      kind: 'race',
      slotIndex: slotIdx,
      scheduleItem,
      competitionMultiplier: active.competitionMultiplier,
      preRaceRatingRank: active.preRaceRatingRank,
      fieldSize: active.fieldSize,
      expectedRank: active.expectedRank,
      isStageRace: true,
    };
    setCareerTrainingHudSnapshot(null);
    careerEscortStateRef.current = null;
    careerEscortModeRef.current = null;
    setCareerEscortHudMode(null);
    careerBotErgStateRef.current = null;
    setCareerBotErgHudSnapshot(null);
    setIsCareerHubOpen(false);

    if (active.stageRaceSave.phase === 'mid-stage' && active.stageRaceSave.midStageSnapshot) {
      const stageIdx = Math.min(
        Math.max(0, active.stageRaceSave.currentStageIndex),
        Math.max(0, active.stageRaceSave.tour.stages.length - 1)
      );
      const stageRoute = active.stageRaceSave.tour.stages[stageIdx]?.route ?? activeRoute;
      const resumeSaveData =
        career.skinTone
          ? {
              ...active.stageRaceSave,
              lockedRoster: active.stageRaceSave.lockedRoster.map((r) =>
                r.isPlayer || r.id === career.playerRiderId
                  ? { ...r, skinTone: career.skinTone! }
                  : r
              ),
            }
          : active.stageRaceSave;
      requestRideLaunch({
        kind: 'resume-stage-race-mid',
        saveData: resumeSaveData,
        route: stageRoute,
        division: tourDiv,
        returnTo: 'career-hub',
      });
    } else {
      const syncedSave = syncCareerStageRaceSaveWithCareer(career, active);
      openTourStageBriefing(syncedSave, 'resume-between');
    }
  }, [
    activeRoute,
    tourDivision,
    handleChangeTourDivision,
    openTourStageBriefing,
    requestRideLaunch,
    hydrateCareerEphemeralRoster,
  ]);

  const handleResumeCareerMidRace = useCallback(() => {
    const slotIdx = activeCareerSlotIndexRef.current;
    if (slotIdx === null) return;
    const career = careerSlotsRef.current[slotIdx] ?? loadCareerSlots()[slotIdx];
    const mid = career?.activeCareerMidRace;
    if (!career || !mid) return;

    const tourDiv = toTourDivision(career.division);
    if (tourDiv !== tourDivision) {
      handleChangeTourDivision(tourDiv);
    }
    hydrateCareerEphemeralRoster(career, mid.reconBuffActive);

    const scheduleItem =
      career.schedule.find((s) => s.eventId === mid.eventId) ?? {
        eventId: mid.eventId,
        eventName: mid.eventName,
        kind: 'season' as const,
        tier: mid.competitionMultiplier >= 2 ? (1 as const) : (2 as const),
        stageCount: 1,
        mandatoryByDs: true,
        nominated: true,
        inviteEligible: true,
        playerDecision: 'enter' as const,
        status: 'upcoming' as const,
        assignedRole: mid.assignedRole,
        trainingSessionsUsedInBlock: 0,
        reconBuffActive: mid.reconBuffActive,
      };

    activeCareerSessionRef.current = {
      kind: 'race',
      slotIndex: slotIdx,
      scheduleItem,
      competitionMultiplier: mid.competitionMultiplier,
      preRaceRatingRank: mid.preRaceRatingRank,
      fieldSize: mid.fieldSize,
      expectedRank: mid.expectedRank,
      isStageRace: false,
    };
    setCareerTrainingHudSnapshot(null);
    careerEscortStateRef.current = null;
    careerEscortModeRef.current = null;
    setCareerEscortHudMode(null);
    careerBotErgStateRef.current = null;
    setCareerBotErgHudSnapshot(null);
    setIsCareerHubOpen(false);
    const resumeRide = career.skinTone
      ? {
          ...mid.raceSnapshot,
          lockedRoster: mid.raceSnapshot.lockedRoster.map((r) =>
            r.isPlayer || r.id === career.playerRiderId
              ? { ...r, skinTone: career.skinTone! }
              : r
          ),
        }
      : mid.raceSnapshot;
    requestRideLaunch({
      kind: 'resume-single-ride',
      ride: resumeRide,
      route: resumeRide.route,
      division: tourDiv,
      returnTo: 'career-hub',
    });
  }, [tourDivision, handleChangeTourDivision, hydrateCareerEphemeralRoster, requestRideLaunch]);

  resumeCareerStageRaceRef.current = handleResumeCareerStageRace;
  resumeCareerMidRaceRef.current = handleResumeCareerMidRace;

  const handleResumeSavedTourSlot = useCallback(
    (slotIndex: StageRaceSlotIndex) => {
      const freshSlots = loadStageRaceSlots();
      const rawSave = savedTourSlots[slotIndex] || freshSlots[slotIndex];
      if (!rawSave || rawSave.phase === 'completed') return;
      const division = inferTourDivision(rawSave);
      const save: StageRaceSaveData = {
        ...rawSave,
        division,
        slotIndex,
      };
      if (division !== tourDivision) {
        handleChangeTourDivision(division);
      }
      setIsSavedRidesModalOpen(false);
      const isMidStage = save.phase === 'mid-stage' && Boolean(save.midStageSnapshot);
      if (isMidStage) {
        const stageIdx = Math.min(
          Math.max(0, save.currentStageIndex),
          Math.max(0, save.tour.stages.length - 1)
        );
        const stageRoute = save.tour.stages[stageIdx]?.route || activeRoute;
        requestRideLaunch({
          kind: 'resume-stage-race-mid',
          saveData: save,
          route: stageRoute,
          division,
          returnTo: 'saved-rides',
        });
      } else {
        openTourStageBriefing(save, 'resume-between');
      }
    },
    [
      savedTourSlots,
      tourDivision,
      activeRoute,
      handleChangeTourDivision,
      requestRideLaunch,
      openTourStageBriefing,
    ]
  );

  const handleResumeSingleRide = useCallback(
    (ride: SavedSingleRideData) => {
      if (ride.division !== tourDivision) {
        handleChangeTourDivision(ride.division);
      }
      requestRideLaunch({
        kind: 'resume-single-ride',
        ride,
        route: ride.route,
        division: ride.division,
        returnTo: 'saved-rides',
      });
    },
    [tourDivision, handleChangeTourDivision, requestRideLaunch]
  );

  const handleLaunchNextSeasonEvent = useCallback(() => {
    const slotIdx = activeSeasonSlotIndexRef.current;
    if (slotIdx === null) return;
    const latestSeasonSlots = loadSeasonSlots();
    const activeSeason = seasonSlotsRef.current[slotIdx] || latestSeasonSlots[slotIdx];
    if (!activeSeason || activeSeason.status === 'completed') return;

    if (activeSeason.division !== tourDivision) {
      handleChangeTourDivision(activeSeason.division);
    }

    const freshSingleRides = loadSavedSingleRides();
    setSavedSingleRides(freshSingleRides);
    const midResume = resolveSeasonMidRaceResume(activeSeason, freshSingleRides);

    if (midResume?.kind === 'stage-race-mid') {
      const stageIdx = Math.min(
        Math.max(0, midResume.tourSave.currentStageIndex),
        Math.max(0, midResume.tourSave.tour.stages.length - 1)
      );
      const stageRoute = midResume.tourSave.tour.stages[stageIdx]?.route || activeRoute;
      setIsSeasonHubOpen(false);
      requestRideLaunch({
        kind: 'resume-stage-race-mid',
        saveData: {
          ...midResume.tourSave,
          division: activeSeason.division,
          seasonSlotIndex: slotIdx,
        },
        route: stageRoute,
        division: activeSeason.division,
        returnTo: 'season-hub',
      });
      return;
    }

    if (midResume?.kind === 'classic-mid') {
      setIsSeasonHubOpen(false);
      requestRideLaunch({
        kind: 'resume-single-ride',
        ride: {
          ...midResume.ride,
          seasonSlotIndex: slotIdx,
          seasonEventIndex: activeSeason.currentEventIndex,
        },
        route: midResume.ride.route,
        division: midResume.ride.division,
        returnTo: 'season-hub',
      });
      return;
    }

    // If an active Stage Race is between stages for this Season event, open the next stage briefing
    if (
      activeSeason.activeStageRaceSave &&
      activeSeason.activeStageRaceSave.currentStageIndex <
        activeSeason.activeStageRaceSave.tour.stages.length
    ) {
      setIsSeasonHubOpen(false);
      openTourStageBriefing(activeSeason.activeStageRaceSave, 'resume-between');
      return;
    }

    const defaultSquad = buildDefaultSeasonEventSquadSelection(activeSeason);
    setSeasonSquadSelection(defaultSquad);
    setIsSeasonHubOpen(false);
    setIsSeasonSquadSelectOpen(true);
  }, [
    tourDivision,
    activeRoute,
    handleChangeTourDivision,
    requestRideLaunch,
    openTourStageBriefing,
  ]);

  const handleBackFromStartLinePairing = useCallback(() => {
    const launch = pendingRideLaunch;
    setPendingRideLaunch(null);
    if (!launch) return;
    if (launch.returnTo === 'single-rider') {
      setWizardFlow('single-race');
      setWizardStep('rider');
      return;
    }
    if (launch.returnTo === 'briefing' && pendingBriefingSnapshotRef.current) {
      setBriefingContext(pendingBriefingSnapshotRef.current);
      pendingBriefingSnapshotRef.current = null;
      return;
    }
    if (launch.returnTo === 'saved-rides') {
      setIsSavedRidesModalOpen(true);
      return;
    }
    if (launch.returnTo === 'season-hub') {
      setIsSeasonHubOpen(true);
      return;
    }
    if (launch.returnTo === 'career-hub') {
      exitCareerContext({ keepActiveSlot: true });
      setIsCareerHubOpen(true);
    }
  }, [pendingRideLaunch, exitCareerContext]);

  const handleDeleteSingleRide = useCallback((rideId: string) => {
    const next = deleteSavedSingleRide(rideId);
    setSavedSingleRides(next);
    // Clear any dangling Season Classic mid-race pointer referencing the deleted ride
    const currentSeasons = loadSeasonSlots();
    let seasonChanged = false;
    let updatedSeasons: SeasonSaveSlots = currentSeasons;
    for (let i = 0; i < currentSeasons.length; i++) {
      const s = currentSeasons[i];
      if (s && s.activeClassicMidRideId === rideId) {
        updatedSeasons = saveSeasonToSlot(
          i as SeasonSlotIndex,
          { ...s, activeClassicMidRideId: null, updatedAt: Date.now() },
          updatedSeasons
        );
        seasonChanged = true;
      }
    }
    if (seasonChanged) {
      seasonSlotsRef.current = updatedSeasons;
      setSeasonSlots(updatedSeasons);
    }
  }, []);

  const handleSaveRouteToLibrary = useCallback((route: CourseRoute) => {
    const res = upsertSavedRoute(route);
    setSavedRoutes(res.routes);
    if (!res.error && res.savedRoute.id === activeRoute.id) {
      setActiveRoute(res.savedRoute);
      setActiveRouteState(res.savedRoute);
      try {
        appHeavyStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, JSON.stringify(res.savedRoute));
      } catch {}
    }
    return { savedRoute: res.savedRoute, error: res.error };
  }, [activeRoute.id]);

  const handleDeleteSavedRoute = useCallback((routeId: string) => {
    const nextSaved = deleteSavedRoute(routeId);
    setSavedRoutes(nextSaved);
    if (activeRoute.id === routeId) {
      const fallback = nextSaved[0] || DEFAULT_GPX_ROUTES[0] || CLASSIC_ROUTE;
      setActiveRoute(fallback);
      setActiveRouteState(fallback);
      try {
        appHeavyStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, JSON.stringify(compactRouteForStorage(fallback)));
      } catch {}
    }
  }, [activeRoute.id]);

  const handleApplyRoute = useCallback((newRoute: CourseRoute, shouldSaveToLibrary = false) => {
    let resolved = newRoute;
    if (shouldSaveToLibrary) {
      const res = upsertSavedRoute(newRoute);
      setSavedRoutes(res.routes);
      resolved = res.savedRoute;
    }
    const compacted = compactRouteForStorage(resolved);

    // If editing a stage inside the Stage Race Editor, update that stage instead of switching standalone route
    if (editingTourStageId) {
      const updatedTour: StageRaceDefinition = {
        ...tourDraft,
        stages: tourDraft.stages.map((s) =>
          s.id === editingTourStageId ? { ...s, route: compacted } : s
        ),
      };
      setTourDraft(updatedTour);
      if (!isOfficialStageRacePresetId(updatedTour.id) || updatedTour.isCustom) {
        const res = upsertSavedStageRace(updatedTour);
        setSavedCustomTours(res.tours);
      }
      setEditingTourStageId(null);
      setIsRouteEditorOpen(false);
      setRouteToEditInBuilder(null);
      setWizardFlow('stage-race');
      setWizardStep('stage-race-stages');
      return;
    }

    setActiveRoute(compacted);
    setActiveRouteState(compacted);
    try {
      appHeavyStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, JSON.stringify(compacted));
    } catch {}
    setBriefingContext((prev) =>
      prev && prev.mode === 'group-ride' ? { ...prev, route: compacted } : prev
    );
    setIsRouteEditorOpen(false);
    setRouteToEditInBuilder(null);
  }, [editingTourStageId, tourDraft]);

  const pauseGame = useCallback(() => {
    setGameState((prev) => {
      const next = prev === 'playing' ? 'paused' : 'playing';
      if (next === 'paused') {
        void bluetoothCyclingManager.exitErgMode();
        flushFitBackupToStorage();
        setFitSummary(fitRecorderRef.current.getSummary());
      } else if (
        !isStartCountdownBlocking(startCountdownRef.current) &&
        activeCareerSessionRef.current?.kind === 'training' &&
        careerWorkoutErgEnabledRef.current &&
        bleStateRef.current.trainerStatus === 'connected' &&
        bleStateRef.current.supportsSimControl
      ) {
        const w =
          activeCareerSessionRef.current.structuredWorkout &&
          careerWorkoutSampleRef.current &&
          !careerWorkoutSampleRef.current.isComplete
            ? careerWorkoutSampleRef.current.targetWatts
            : manualErgWattsRef.current;
        careerWorkoutLastErgWattsRef.current = w;
        careerWorkoutLastErgSentMsRef.current = performance.now();
        void bluetoothCyclingManager.sendTargetPower(w);
      }
      return next;
    });
  }, [flushFitBackupToStorage]);

  const handleTriggerManualLap = useCallback(() => {
    if (!fitRecorderRef.current.isActive()) return;
    const player = simRef.current.riders.find((r) => r.isPlayer);
    if (!player || player.hasFinished) return;

    const lapResult = fitRecorderRef.current.triggerManualLap();
    if (!lapResult) return;

    soundManager.playClick();
    setFitSummary(fitRecorderRef.current.getSummary());
    flushFitBackupToStorage();

    pushSimCommentary(
      {
        id: `fit-lap-${Date.now()}`,
        timestampSec: simRef.current.elapsedSeconds,
        distanceKm: player.distance / 1000,
        message: `⏱️ FIT Lap ${lapResult.completedLapNumber} split marked at ${(player.distance / 1000).toFixed(2)} km.`,
        importance: 'normal',
      },
      true
    );
  }, [flushFitBackupToStorage, pushSimCommentary]);

  const resolveCurrentFitRideMode = useCallback((): FitBackupRideMode => {
    if (activeTourSaveRef.current) return 'stage_race';
    const player = simRef.current.riders.find((r) => r.isPlayer);
    if (activeRideMakeupRef.current === 'group-ride' || (player && isGroupRideRider(player))) {
      return 'group_ride';
    }
    return 'single_race';
  }, []);

  const archiveActiveFitToVault = useCallback(
    async (
      overrideMode?: FitBackupRideMode,
      precompiled?: { bytes: Uint8Array; filename: string }
    ): Promise<FitBackupSummaryRecord | null> => {
      const session = fitRecorderRef.current.getSession();
      if (!session || session.records.length === 0) return null;
      const summary = fitRecorderRef.current.getSummary();
      const archived = await saveFitBackupToVault({
        session,
        rideMode: overrideMode ?? resolveCurrentFitRideMode(),
        bytes: precompiled?.bytes,
        filename: precompiled?.filename,
        summary,
      });
      if (archived) {
        setActiveFitBackupId(archived.id);
      }
      return archived;
    },
    [resolveCurrentFitRideMode]
  );

  const handleDownloadActiveFit = useCallback((): string | null => {
    const exported = fitRecorderRef.current.exportFitBinary();
    if (!exported) return null;
    triggerFitFileDownload(exported.bytes, exported.filename);
    void archiveActiveFitToVault(undefined, exported);
    if (gameState === 'gameover') {
      clearFitBackupFromStorage();
      setSavedFitBackup(null);
    }
    return exported.filename;
  }, [archiveActiveFitToVault, gameState]);

  const handleDownloadBackupFit = useCallback((): string | null => {
    const backup = savedFitBackup || loadFitBackupFromStorage();
    if (!backup || backup.records.length === 0) return null;
    const bytes = encodeFitSessionToBytes(backup);
    const filename = buildFitFilename(backup.routeName, backup.startTimestampMs);
    triggerFitFileDownload(bytes, filename);
    void saveFitBackupToVault({
      session: backup,
      rideMode: 'recovered',
      bytes,
      filename,
    });
    return filename;
  }, [savedFitBackup]);

  const handleDismissBackupFit = useCallback(() => {
    clearFitBackupFromStorage();
    setSavedFitBackup(null);
  }, []);

  const handleConnectIntervals = useCallback(async (): Promise<boolean> => {
    setIntervalsFeedback({});
    try {
      await connectIntervalsOAuth();
      const status = await refreshIntervalsStatus();
      return status.connected;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not connect to Intervals.icu.';
      setIntervalsFeedback({ error: msg });
      await refreshIntervalsStatus();
      return false;
    }
  }, [refreshIntervalsStatus]);

  const handleDisconnectIntervals = useCallback(async (): Promise<void> => {
    setIntervalsFeedback({});
    await disconnectIntervals();
    await refreshIntervalsStatus();
  }, [refreshIntervalsStatus]);

  const handleSyncIntervalsEstimates = useCallback(
    async (windowRange: IntervalsCurveWindow): Promise<void> => {
      setIsSyncingIntervals(true);
      setIntervalsFeedback({});
      try {
        const res = await fetchIntervalsEstimates(windowRange);
        const cur = userPowerProfileRef.current;

        const nextCp = res.eFtpWatts ?? cur.userCpWatts;
        const nextSprint = Math.max(nextCp + 50, res.pMaxWatts ?? cur.userMaxSprintWatts);
        const nextWPrime = res.wPrimeJoules ?? cur.userWPrimeJoules;

        const updatedProfile = sanitizeUserPowerProfile({
          ...cur,
          enabled: true,
          userCpWatts: nextCp,
          userMaxSprintWatts: nextSprint,
          ...(nextWPrime !== undefined ? { userWPrimeJoules: nextWPrime } : {}),
          intervalsEstimate: {
            window: res.window,
            eFtpWatts: res.eFtpWatts,
            wPrimeJoules: res.wPrimeJoules,
            pMaxWatts: res.pMaxWatts,
            modelType: res.modelType ?? undefined,
            syncedAt: res.syncedAt,
          },
        });

        handleUpdateUserPowerProfile(updatedProfile);
        setIntervalsFeedback({
          error: null,
          warnings: res.warnings,
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Could not pull performance estimates from Intervals.icu.';
        setIntervalsFeedback({ error: msg });
        await refreshIntervalsStatus();
      } finally {
        setIsSyncingIntervals(false);
      }
    },
    [handleUpdateUserPowerProfile, refreshIntervalsStatus]
  );

  const handleDownloadFitBackupById = useCallback((backupId: string) => {
    void getFitBackupById(backupId).then((record) => {
      if (!record || record.bytes.byteLength === 0) return;
      soundManager.playClick();
      triggerFitFileDownload(record.bytes, record.filename);
    });
  }, []);

  const handleDeleteFitBackupById = useCallback(
    (backupId: string) => {
      soundManager.playClick();
      void deleteFitBackup(backupId).then(() => {
        if (activeFitBackupId === backupId) {
          setActiveFitBackupId(null);
        }
      });
    },
    [activeFitBackupId]
  );

  const handleUploadFitBackupById = useCallback(
    async (backupId: string): Promise<void> => {
      if (uploadingBackupId) return;
      const record = await getFitBackupById(backupId);
      if (!record || record.bytes.byteLength < 14) return;

      setUploadingBackupId(backupId);
      try {
        const meta = buildIntervalsActivityMetadata(record);
        const result = await uploadFitToIntervals({
          bytes: record.bytes,
          filename: record.filename,
          name: meta.name,
          description: meta.description,
          externalId: meta.externalId,
        });
        await updateFitBackupUploadState(backupId, {
          intervalsUploadStatus: 'uploaded',
          intervalsActivityId: result.activityId ?? undefined,
          intervalsActivityUrl: result.activityUrl,
          intervalsUploadedAt: Date.now(),
          intervalsLastError: undefined,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Upload to Intervals.icu failed.';
        await updateFitBackupUploadState(backupId, {
          intervalsUploadStatus: 'error',
          intervalsLastError: msg,
        });
        await refreshIntervalsStatus();
      } finally {
        setUploadingBackupId(null);
      }
    },
    [refreshIntervalsStatus, uploadingBackupId]
  );

  const handleUploadActiveFitToIntervals = useCallback(() => {
    void (async () => {
      const archived = await archiveActiveFitToVault();
      const targetId = archived?.id ?? activeFitBackupId;
      if (!targetId) return;
      await handleUploadFitBackupById(targetId);
    })();
  }, [activeFitBackupId, archiveActiveFitToVault, handleUploadFitBackupById]);

  const handleConnectStrava = useCallback(async (): Promise<boolean> => {
    setStravaFeedback({});
    try {
      const result = await connectStravaOAuth();
      if (result.status === 'redirecting') {
        return false;
      }
      const status = await refreshStravaStatus();
      return status.connected;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not connect to Strava.';
      setStravaFeedback({ error: msg });
      await refreshStravaStatus();
      return false;
    }
  }, [refreshStravaStatus]);

  const handleDisconnectStrava = useCallback(async (): Promise<void> => {
    setStravaFeedback({});
    await disconnectStrava();
    await refreshStravaStatus();
  }, [refreshStravaStatus]);

  const handleUploadFitBackupToStravaById = useCallback(
    async (backupId: string): Promise<void> => {
      if (uploadingStravaBackupId) return;
      const record = await getFitBackupById(backupId);
      if (!record || record.bytes.byteLength < 14) return;

      setUploadingStravaBackupId(backupId);
      setStravaUploadPhase('uploading');
      try {
        const meta = buildIntervalsActivityMetadata(record);
        const result = await uploadFitToStrava({
          bytes: record.bytes,
          filename: record.filename,
          name: meta.name,
          description: meta.description,
          externalId: `${meta.externalId}.fit`,
          onStageChange: (phase) => {
            setStravaUploadPhase(phase);
          },
        });
        if (result.status === 'ready') {
          await updateFitBackupStravaUploadState(backupId, {
            stravaUploadStatus: 'uploaded',
            stravaActivityId: result.activityId ?? undefined,
            stravaActivityUrl: result.activityUrl,
            stravaUploadedAt: Date.now(),
            stravaLastError: undefined,
          });
        } else {
          await updateFitBackupStravaUploadState(backupId, {
            stravaUploadStatus: 'processing_timeout',
            stravaActivityUrl: result.activityUrl,
            stravaLastError: undefined,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upload to Strava failed.';
        await updateFitBackupStravaUploadState(backupId, {
          stravaUploadStatus: 'error',
          stravaLastError: msg,
        });
        await refreshStravaStatus();
      } finally {
        setUploadingStravaBackupId(null);
        setStravaUploadPhase(null);
      }
    },
    [refreshStravaStatus, uploadingStravaBackupId]
  );

  const handleUploadActiveFitToStrava = useCallback(() => {
    void (async () => {
      const archived = await archiveActiveFitToVault();
      const targetId = archived?.id ?? activeFitBackupId;
      if (!targetId) return;
      await handleUploadFitBackupToStravaById(targetId);
    })();
  }, [activeFitBackupId, archiveActiveFitToVault, handleUploadFitBackupToStravaById]);

  const activeFitBackupRecord = activeFitBackupId
    ? fitBackups.find((b) => b.id === activeFitBackupId) ?? null
    : null;

  const handleYellToPull = useCallback(() => {
    if (activeCareerSessionRef.current?.kind === 'team_shootout') return;
    if (isGroupRideField(simRef.current.riders)) return;
    if (simRef.current.yellCooldownSec > 0) return;
    const player = simRef.current.riders.find((r) => r.isPlayer);
    if (!player || player.hasFinished) return;

    const result = triggerYellToPull(player.id, simRef.current.groups, simRef.current.riders);
    if (result.eligibleCount === 0) return;

    simRef.current.yellCooldownSec = YELL_TO_PULL_COOLDOWN_SECONDS;
    setYellCooldownSec(YELL_TO_PULL_COOLDOWN_SECONDS);

    if (result.convertedRiderIds.length > 0) {
      soundManager.playAttackChime();
    } else {
      soundManager.playWarningBeep();
    }

    pushSimCommentary({
      id: `yell-${Date.now()}`,
      timestampSec: simRef.current.elapsedSeconds,
      distanceKm: player.distance / 1000,
      message: result.message,
      importance: result.convertedRiderIds.length > 0 ? 'attack' : 'normal',
    });

    throttledUiTimerRef.current = 0;
    setPlayerState({ ...player });
    setAllRidersState([...simRef.current.riders]);
    setGroupsState([...simRef.current.groups]);
    setCommentaryState([...simRef.current.commentary]);
    setActiveRadioState([...simRef.current.activeRadioAnnouncements]);
  }, [pushSimCommentary]);

  const handleTriggerPlayerRotateOff = useCallback(() => {
    const player = simRef.current.riders.find((r) => r.isPlayer);
    if (!player || player.hasFinished) return;

    const isPacelineConveyorNow =
      isGroupRideField(simRef.current.riders) &&
      isChaingangField(simRef.current.riders) &&
      isTrainingPacelineState(simRef.current.chaingangState);
    if (isPacelineConveyorNow) {
      const cgRot = triggerConveyorRotateOff({
        riders: simRef.current.riders,
        groups: simRef.current.groups,
        state: simRef.current.chaingangState,
      });
      if (cgRot.state) {
        simRef.current.chaingangState = cgRot.state;
        setChaingangHudState({ ...cgRot.state });
      }
      soundManager.playClick();
      pushSimCommentary(
        {
          id: `rotate-off-${Date.now()}`,
          timestampSec: simRef.current.elapsedSeconds,
          distanceKm: player.distance / 1000,
          message: cgRot.message,
          importance: 'normal',
        },
        true
      );
      throttledUiTimerRef.current = 0;
      setPlayerState({ ...player });
      setAllRidersState([...simRef.current.riders]);
      setGroupsState([...simRef.current.groups]);
      setCommentaryState([...simRef.current.commentary]);
      setActiveRadioState([...simRef.current.activeRadioAnnouncements]);
      return;
    }

    const result = triggerPlayerRotateOff({
      player,
      allRiders: simRef.current.riders,
      groups: simRef.current.groups,
      groupRidePullDurationSec: groupRidePullDurationRef.current,
      crosswindSkew: threeRendererRef.current?.getActiveCrosswindSkew() ?? 0,
    });

    soundManager.playClick();
    pushSimCommentary(
      {
        id: `rotate-off-${Date.now()}`,
        timestampSec: simRef.current.elapsedSeconds,
        distanceKm: player.distance / 1000,
        message: result.message,
        importance: 'normal',
      },
      true
    );

    throttledUiTimerRef.current = 0;
    setPlayerState({ ...player });
    setAllRidersState([...simRef.current.riders]);
    setGroupsState([...simRef.current.groups]);
    setCommentaryState([...simRef.current.commentary]);
    setActiveRadioState([...simRef.current.activeRadioAnnouncements]);
  }, [pushSimCommentary]);

  const handleStepPlayerLaneSide = useCallback((direction: PlayerLaneSide) => {
    const player = simRef.current.riders.find((r) => r.isPlayer);
    if (!player || player.hasFinished) return;
    applyPlayerLaneSideDirectionStep(player, direction);
    soundManager.playClick();
    throttledUiTimerRef.current = 0;
    setPlayerState({ ...player });
    setAllRidersState([...simRef.current.riders]);
  }, []);

  const handleSetPlayerLaneSide = useCallback((side: PlayerLaneSide | null) => {
    const player = simRef.current.riders.find((r) => r.isPlayer);
    if (!player || player.hasFinished) return;
    const res = setPlayerLaneSideExplicit(player, side);
    if (res.changed) {
      soundManager.playClick();
    }
    throttledUiTimerRef.current = 0;
    setPlayerState({ ...player });
    setAllRidersState([...simRef.current.riders]);
  }, []);

  const showHudActionToast = useCallback((text: string, durationMs = 2200) => {
    setHudToast(text);
    if (hudToastTimerRef.current !== null) {
      window.clearTimeout(hudToastTimerRef.current);
    }
    hudToastTimerRef.current = window.setTimeout(() => {
      setHudToast(null);
      hudToastTimerRef.current = null;
    }, durationMs);
  }, []);

  const handleToggleDomestiquePilot = useCallback(() => {
    if (activeCareerSessionRef.current?.kind === 'team_shootout') return;
    const riders = simRef.current.riders;
    const activePlayer = riders.find((r) => r.isPlayer);
    const isGrp = isGroupRideField(riders);
    const isCg = isChaingangField(riders);
    const isSolo =
      isSoloRaceMode(activeRideMakeupRef.current) || isSoloRaceMode(activePlayer?.raceMode);
    const res = toggleDomestiquePilot({
      state: domestiquePilotStateRef.current,
      player: activePlayer,
      allRiders: riders,
      groups: simRef.current.groups,
      isGroupRide: isGrp,
      isChaingang: isCg,
      isSoloRace: isSolo,
    });
    domestiquePilotStateRef.current = res.nextState;
    if (res.toggled) {
      soundManager.playClick();
      if (res.radioNotice && activePlayer) {
        pushSimCommentary(
          {
            id: `dom-pilot-${res.engaged ? 'on' : 'off'}-${Math.round(simRef.current.elapsedSeconds * 1000)}`,
            timestampSec: simRef.current.elapsedSeconds,
            distanceKm: Math.round((activePlayer.distance / 1000) * 10) / 10,
            message: res.radioNotice.message,
            importance: res.radioNotice.importance,
          },
          true
        );
      }
      showHudActionToast(
        res.engaged
          ? `Pilot locked — ${res.hud.activeLeaderName || 'Leader'} on your wheel`
          : 'Pilot released',
        2200
      );
    } else if (res.hud.visible && !res.hud.canEngage && res.hud.disabledReason) {
      showHudActionToast(res.hud.disabledReason, 2000);
    }
  }, [pushSimCommentary, showHudActionToast]);

  const handleFormSprintTrain = useCallback(() => {
    if (activeCareerSessionRef.current?.kind === 'team_shootout') return;
    const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
    if (isSoloRaceMode(activeRideMakeupRef.current) || isSoloRaceMode(activePlayer?.raceMode)) {
      return;
    }
    const liveRoute = getActiveRoute();
    const totalMeters = Math.max(1000, (liveRoute?.totalDistanceKm || 48.5) * 1000);
    const requestedMode = teamTacticsContextRef.current.trainContextMode;
    const liveBanners = liveRoute ? resolveRouteBanners(liveRoute) : undefined;
    const res = commandPlayerFormSprintTrain(
      simRef.current.sprintTrainState,
      simRef.current.riders,
      simRef.current.groups,
      totalMeters,
      requestedMode,
      liveBanners
    );
    if (res.ok) {
      soundManager.playClick();
      const player = simRef.current.riders.find((r) => r.isPlayer);
      const isMountain = res.trainMode === 'mountain';
      const isBannerSprint = !isMountain && res.targetKind === 'banner';
      const bannerLabel = res.bannerName || 'Sprint Banner';
      const trainName = isMountain ? 'Mountain Train' : 'Sprint Train';
      const trainEmoji = isMountain ? '⛰️' : '🚂';
      if (player) {
        simRef.current.commentary = [
          {
            id: `sprint-train-${res.disbanded ? 'disband' : 'form'}-${Math.round(simRef.current.elapsedSeconds * 10)}`,
            timestampSec: simRef.current.elapsedSeconds,
            distanceKm: player.distance / 1000,
            message: res.disbanded
              ? `${trainEmoji} ${player.team || 'Your squad'} disbands the ${trainName} — riders return to independent racing.`
              : isMountain
              ? `${trainEmoji} ${player.team || 'Your squad'} forms a ${res.trainDepth}-rider Mountain Train and drives selection tempo!`
              : isBannerSprint
              ? `${trainEmoji} ${player.team || 'Your squad'} forms a ${res.trainDepth}-rider Sprint Train for ${bannerLabel} in the ${res.laneLabel} lane!`
              : `${trainEmoji} ${player.team || 'Your squad'} forms a ${res.trainDepth}-rider Sprint Train in the ${res.laneLabel} lane!`,
            importance: 'attack' as const,
          },
          ...simRef.current.commentary,
        ].slice(0, 60);
        setCommentaryState([...simRef.current.commentary]);
        setPlayerState({ ...player });
      }
      throttledUiTimerRef.current = 0;
      setAllRidersState([...simRef.current.riders]);
      showHudActionToast(
        res.disbanded
          ? `${trainName} disbanded`
          : isBannerSprint
          ? `${trainName} (${bannerLabel}): ${res.laneLabel} (${res.trainDepth}R)`
          : `${trainName}: ${res.laneLabel} (${res.trainDepth} riders)`,
        2400
      );
    } else if (res.reason) {
      showHudActionToast(res.reason, 2200);
    }
  }, [showHudActionToast]);

  const handleFullGasSprintTrain = useCallback(() => {
    if (activeCareerSessionRef.current?.kind === 'team_shootout') return;
    const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
    if (isSoloRaceMode(activeRideMakeupRef.current) || isSoloRaceMode(activePlayer?.raceMode)) {
      return;
    }
    const liveRoute = getActiveRoute();
    const totalMeters = Math.max(1000, (liveRoute?.totalDistanceKm || 48.5) * 1000);
    const res = commandPlayerFullGasSprintTrain(
      simRef.current.sprintTrainState,
      simRef.current.riders,
      totalMeters
    );
    if (res.ok) {
      soundManager.playAttackChime();
      const player = simRef.current.riders.find((r) => r.isPlayer);
      const isMountain = res.trainMode === 'mountain';
      const isBannerSprint = !isMountain && res.targetKind === 'banner';
      const bannerSuffix = isBannerSprint ? ` for ${res.bannerName || 'Sprint Banner'}` : '';
      const releasedNote =
        res.releasedStragglers && res.releasedStragglers > 0
          ? ` (${res.releasedStragglers} straggler${res.releasedStragglers === 1 ? '' : 's'} released)`
          : '';
      if (player) {
        simRef.current.commentary = [
          {
            id: `sprint-train-fullgas-${Math.round(simRef.current.elapsedSeconds * 10)}`,
            timestampSec: simRef.current.elapsedSeconds,
            distanceKm: player.distance / 1000,
            message: isMountain
              ? `🔥 DRILL IT! ${res.pullerName} burns to empty on the climb for the ${res.committedDepth}-rider Mountain Train${releasedNote}!`
              : res.lookBackWaiting
              ? `⚡ FULL GAS ORDERED! ${res.pullerName} checks back for the ${res.committedDepth}-rider train${bannerSuffix}${releasedNote}!`
              : `⚡ FULL GAS! ${res.pullerName} drives the ${res.committedDepth}-rider Sprint Train${bannerSuffix}${releasedNote}!`,
            importance: 'attack' as const,
          },
          ...simRef.current.commentary,
        ].slice(0, 60);
        setCommentaryState([...simRef.current.commentary]);
        setPlayerState({ ...player });
      }
      throttledUiTimerRef.current = 0;
      setAllRidersState([...simRef.current.riders]);
      showHudActionToast(
        isMountain
          ? `🔥 Drill It: ${res.pullerName} (${res.committedDepth}R${releasedNote})!`
          : `⚡ Pull${bannerSuffix}: ${res.pullerName} (${res.committedDepth}R${releasedNote})!`,
        2400
      );
    } else if (res.reason) {
      showHudActionToast(res.reason, 2200);
    }
  }, [showHudActionToast]);

  const handleTogglePacelineDebug = useCallback(() => {
    const next = !pacelineDebugEnabledRef.current;
    pacelineDebugEnabledRef.current = next;
    setPacelineDebugEnabled(next);
    threeRendererRef.current?.setPacelineDebugEnabled(next);
    setHudToast(next ? 'Paceline Debug: On' : 'Paceline Debug: Off');
    if (hudToastTimerRef.current !== null) {
      window.clearTimeout(hudToastTimerRef.current);
    }
    hudToastTimerRef.current = window.setTimeout(() => {
      setHudToast(null);
      hudToastTimerRef.current = null;
    }, 1800);
  }, []);

  const handleTogglePackSolver = useCallback(() => {
    const next: PackSolverVersion = packSolverRef.current === 'v1' ? 'v2' : 'v1';
    packSolverRef.current = next;
    setPackSolver(next);
    threeRendererRef.current?.setPackSolver(next);
    setHudToast(`Pack Solver: ${next.toUpperCase()}`);
    if (hudToastTimerRef.current !== null) {
      window.clearTimeout(hudToastTimerRef.current);
    }
    hudToastTimerRef.current = window.setTimeout(() => {
      setHudToast(null);
      hudToastTimerRef.current = null;
    }, 2200);
  }, []);

  const handleSelectBreakawayCoopChoice = useCallback(
    (choice: BreakawayCoopChoice) => {
      const player = simRef.current.riders.find((r) => r.isPlayer);
      if (!player || player.hasFinished) return;

      soundManager.playClick();
      const nextSession = applyPlayerBreakawayCoopChoice({
        session: breakawayCoopSessionRef.current,
        choice,
        player,
        allRiders: simRef.current.riders,
        groups: simRef.current.groups,
      });
      breakawayCoopSessionRef.current = nextSession;
      setBreakawayCoopSession({ ...nextSession });

      pushSimCommentary(
        {
          id: `breakaway-coop-${Date.now()}`,
          timestampSec: simRef.current.elapsedSeconds,
          distanceKm: player.distance / 1000,
          message:
            choice === 'pull'
              ? '🔄 Breakaway stance -> Taking Pulls (sharing turns to maintain harmony)'
              : '🛡️ Breakaway stance -> Sitting In (conserving energy; group harmony may drop)',
          importance: 'normal',
        },
        true
      );

      throttledUiTimerRef.current = 0;
      setPlayerState({ ...player });
      setAllRidersState([...simRef.current.riders]);
      setGroupsState([...simRef.current.groups]);
    },
    [pushSimCommentary]
  );

  const handleDismissBreakawayCoopBanner = useCallback(() => {
    soundManager.playClick();
    const nextSession = dismissBreakawayCoopBanner(breakawayCoopSessionRef.current);
    breakawayCoopSessionRef.current = nextSession;
    setBreakawayCoopSession({ ...nextSession });
  }, []);

  // Zoom controls helper callbacks
  const handleZoomIn = useCallback(() => {
    setZoom((prev) => Math.min(2.5, Math.round((prev + 0.2) * 10) / 10));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) => Math.max(0.4, Math.round((prev - 0.2) * 10) / 10));
  }, []);

  const handleResetZoom = useCallback(() => {
    setZoom(1.0);
  }, []);

  // Canvas Mouse Wheel Zoom Listener
  useEffect(() => {
    const canvas3D = canvas3DRef.current;
    if (!canvas3D) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((prev) => {
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        const next = Math.max(0.4, Math.min(2.5, prev + delta));
        return Math.round(next * 100) / 100;
      });
    };

    canvas3D.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      canvas3D.removeEventListener('wheel', handleWheel);
    };
  }, [render3DAntialiasEnabled]);

  // Keyboard shortcut listener (1-6 mapped to Team Orders & Sprint Train; always 1x real-time simulation)
  useEffect(() => {
    const showCornerToast = (msg: string, durationMs = 2200) => {
      setHudToast(msg);
      if (hudToastTimerRef.current !== null) {
        window.clearTimeout(hudToastTimerRef.current);
      }
      hudToastTimerRef.current = window.setTimeout(() => {
        setHudToast(null);
        hudToastTimerRef.current = null;
      }, durationMs);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        if (
          gameState === 'title' &&
          wizardStep === 'none' &&
          !briefingContext &&
          !pendingRideLaunch &&
          !isSavedRidesModalOpen &&
          !isRaceHistoryOpen &&
          !isPlayerGuideOpen &&
          !isPrivacyPolicyOpen &&
          !isSettingsModalOpen &&
          !isCloudSyncModalOpen &&
          !isRouteEditorOpen &&
          !isStandaloneRosterOpen &&
          !isStandaloneRouteSelectOpen &&
          !isTrainingCourseOverrideOpen &&
          !isTrainerSetupOpen &&
          !pendingSlotReplacement &&
          !routeDemSyncState
        ) {
          void (async () => {
            const { route: aligned, stale } = await prepareRouteWithDem(activeRoute);
            if (!stale) startGame(selectedArchetype, undefined, aligned);
          })();
        } else if (
          (gameState === 'playing' || gameState === 'paused') &&
          !hasSecondaryRaceModalOpen &&
          !briefingContext
        ) {
          pauseGame();
        }
      } else if (e.code === 'Escape') {
        if (hasSecondaryRaceModalOpen) {
          e.preventDefault();
          if (isSettingsModalOpen) setIsSettingsModalOpen(false);
          else if (isPrivacyPolicyOpen) setIsPrivacyPolicyOpen(false);
          else if (isCloudSyncModalOpen) setIsCloudSyncModalOpen(false);
          else if (isPlayerGuideOpen) setIsPlayerGuideOpen(false);
          else if (isRouteEditorOpen) {
            setIsRouteEditorOpen(false);
            setRouteToEditInBuilder(null);
          } else if (isRiderDatabaseModalOpen) setIsRiderDatabaseModalOpen(false);
          else if (isTrainerSetupOpen) setIsTrainerSetupOpen(false);
          else if (isStandaloneRouteSelectOpen) setIsStandaloneRouteSelectOpen(false);
          else if (isStandaloneRosterOpen) setIsStandaloneRosterOpen(false);
          else if (isLeaderboardOpen) setIsLeaderboardOpen(false);
          else if (isSavedRidesModalOpen) setIsSavedRidesModalOpen(false);
          else if (isRaceHistoryOpen) setIsRaceHistoryOpen(false);
        } else if ((gameState === 'playing' || gameState === 'paused') && !briefingContext) {
          e.preventDefault();
          pauseGame();
        }
      } else if (e.code === 'KeyP' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (
          (gameState === 'playing' || gameState === 'paused') &&
          !briefingContext &&
          !hasSecondaryRaceModalOpen
        ) {
          e.preventDefault();
          pauseGame();
        }
      } else if (
        e.code === 'KeyH' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        gameState === 'playing' &&
        !hasSecondaryRaceModalOpen &&
        !briefingContext &&
        !pendingRideLaunch &&
        wizardStep === 'none'
      ) {
        e.preventDefault();
        toggleHudVisibility();
      } else if (e.code === 'KeyM' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const renderer3D = threeRendererRef.current;
        if (renderer3D) {
          const result = renderer3D.cycleTerrainColorMode();
          use3DSatelliteTerrainRef.current = result.mode !== 'vertex';
          showCornerToast(result.toastLabel, 2200);
        }
      } else if (
        (e.code === 'Digit1' ||
          e.code === 'Digit2' ||
          e.code === 'Digit3' ||
          e.code === 'Digit4' ||
          e.code === 'Digit5' ||
          e.code === 'Digit6') &&
        gameState === 'playing'
      ) {
        const digit = e.code.slice('Digit'.length);
        if (
          isChaingangField(simRef.current.riders) &&
          !isTrainingPacelineState(simRef.current.chaingangState)
        ) {
          if (digit === '5') {
            handleChaingangRegroup();
          } else if (digit === '6') {
            handleChaingangRoll();
          } else {
            const cgIntensity = getChaingangIntensityForShortcut(digit);
            if (cgIntensity) {
              handleChangeChaingangIntensity(cgIntensity);
            }
          }
        } else if (isGroupRideField(simRef.current.riders)) {
          const careerSess = activeCareerSessionRef.current;
          const activePlayerForHotkeys = simRef.current.riders.find((r) => r.isPlayer);
          const isAdaptiveCareerTrainingHotkeys = Boolean(
            careerSess?.kind === 'training' &&
              (careerSess.useBotErgRacePack ||
                careerSess.useCompanionEscort ||
                activePlayerForHotkeys?.botErgRacePackMode)
          );
          if (!isAdaptiveCareerTrainingHotkeys) {
            const groupOrder = getGroupRideOrderForShortcut(digit);
            if (groupOrder) {
              handleSetTeamOrder(groupOrder);
            }
          }
        } else {
          if (activeCareerSessionRef.current?.kind === 'team_shootout') {
            return;
          }
          const activePlayer = simRef.current.riders.find((r) => r.isPlayer);
          const isSoloShortcuts =
            isSoloRaceMode(activeRideMakeupRef.current) ||
            isSoloRaceMode(activePlayer?.raceMode);
          if (digit === '5' && activePlayer?.teamRole === 'domestique' && !isSoloShortcuts) {
            handleToggleDomestiquePilot();
          } else if (canIssueTeamOrders(activePlayer)) {
            if (digit === '5') {
              if (!isSoloShortcuts) handleFormSprintTrain();
            } else if (digit === '6') {
              if (!isSoloShortcuts) handleFullGasSprintTrain();
            } else {
              const raceOrderMap: Record<string, TeamOrder | undefined> = {
                '1': 'sit-in',
                '2': 'control',
                '3': 'chase',
                '4': 'break',
              };
              const raceOrder = raceOrderMap[digit];
              if (raceOrder) {
                handleSetTeamOrder(raceOrder);
              }
            }
          }
        }
      } else if (
        (e.code === 'ArrowLeft' || e.code === 'ArrowRight') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        gameState === 'playing' &&
        !hasSecondaryRaceModalOpen &&
        !briefingContext
      ) {
        e.preventDefault();
        if (!e.repeat) {
          handleStepPlayerLaneSide(e.code === 'ArrowLeft' ? 'left' : 'right');
        }
      } else if (
        e.code === 'ArrowUp' &&
        gameState === 'playing' &&
        bleStateRef.current.trainerStatus !== 'connected'
      ) {
        e.preventDefault();
        handleNudgeSimWatts(MANUAL_WATTS_KEYBOARD_NUDGE);
      } else if (
        (e.key === 'ArrowDown' || e.code === 'ArrowDown') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        if (!e.repeat) {
          threeRendererRef.current?.setLookBack(true);
        }
      } else if (
        e.code === 'KeyB' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        gameState === 'playing' &&
        !hasSecondaryRaceModalOpen &&
        !briefingContext
      ) {
        e.preventDefault();
        if (!e.repeat) {
          manualBrakeStateRef.current.isHeld = true;
        }
      } else if (
        e.code === 'KeyE' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        gameState === 'playing' &&
        !hasSecondaryRaceModalOpen &&
        !briefingContext &&
        activeCareerSessionRef.current?.kind === 'training'
      ) {
        e.preventDefault();
        if (!e.repeat) {
          handleCycleTrainingControlMode();
        }
      } else if (
        (e.code === 'Comma' || e.key === ',' || e.code === 'Period' || e.key === '.') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        gameState === 'playing' &&
        !hasSecondaryRaceModalOpen &&
        !briefingContext
      ) {
        const isIncrease = e.code === 'Period' || e.key === '.';
        const sign = isIncrease ? 1 : -1;
        const delta = sign * WORKOUT_TARGET_STEP_WATTS;
        const cd = cooldownStateRef.current;
        const isCooldownErgAdjustable =
          cd.phase === 'active' &&
          (cd.mode === 'team-bus-erg' ||
            (cd.origin === 'training' &&
              (trainingControlModeRef.current === 'erg' ||
                trainingControlModeRef.current === 'bot_erg')));
        const sess = activeCareerSessionRef.current;
        const isTrainingActive = cd.phase !== 'active' && sess?.kind === 'training';
        const hasActiveWorkout = Boolean(
          isTrainingActive &&
            sess?.structuredWorkout &&
            careerWorkoutSampleRef.current &&
            !careerWorkoutSampleRef.current.isComplete
        );
        const isManualSimActive =
          bleStateRef.current.trainerStatus !== 'connected' &&
          simPowerModeRef.current === 'manual' &&
          !isTrainingActive &&
          !isCooldownErgAdjustable;

        if (isCooldownErgAdjustable) {
          e.preventDefault();
          handleAdjustCooldownErgWatts(delta);
          const nextW =
            cd.mode === 'team-bus-erg'
              ? cooldownStateRef.current.ergTargetWatts
              : trainingControlModeRef.current === 'bot_erg' && careerBotErgStateRef.current
              ? careerBotErgStateRef.current.targetWatts
              : manualErgWattsRef.current;
          const label =
            cd.mode === 'team-bus-erg'
              ? 'Team Bus ERG'
              : trainingControlModeRef.current === 'bot_erg'
              ? 'Bot ERG'
              : 'ERG';
          showCornerToast(`${label} · ${nextW} W`, 1200);
        } else if (hasActiveWorkout) {
          e.preventDefault();
          handleAdjustIntervalTargetWatts(delta);
        } else if (isTrainingActive && trainingControlModeRef.current === 'bot_erg') {
          e.preventDefault();
          handleAdjustBotErgTargetWatts(sign * BOT_ERG_TARGET_STEP_WATTS);
          const nextBotW = careerBotErgStateRef.current?.targetWatts;
          if (typeof nextBotW === 'number') {
            showCornerToast(`Bot ERG · ${nextBotW} W`, 1200);
          }
        } else if (isTrainingActive && trainingControlModeRef.current === 'erg') {
          e.preventDefault();
          handleAdjustManualErgWatts(sign * MANUAL_ERG_STEP_WATTS);
          const hasFtms =
            bleStateRef.current.trainerStatus === 'connected' &&
            bleStateRef.current.supportsSimControl;
          showCornerToast(
            `${hasFtms ? 'ERG' : 'Virtual ERG'} · ${manualErgWattsRef.current} W`,
            1200
          );
        } else if (isManualSimActive) {
          e.preventDefault();
          handleNudgeSimWatts(delta);
          showCornerToast(`Target · ${simTargetWattsRef.current} W`, 1200);
        }
      } else if (
        (e.code === 'BracketLeft' ||
          e.key === '[' ||
          e.code === 'BracketRight' ||
          e.key === ']') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        gameState === 'playing' &&
        !hasSecondaryRaceModalOpen &&
        !briefingContext &&
        cooldownStateRef.current.phase !== 'active' &&
        activeCareerSessionRef.current?.kind === 'training' &&
        Boolean(activeCareerSessionRef.current.structuredWorkout)
      ) {
        e.preventDefault();
        if (!e.repeat) {
          const isNext = e.code === 'BracketRight' || e.key === ']';
          handleSeekWorkoutInterval(isNext ? 'next' : 'prev');
        }
      } else if (
        e.code === 'KeyT' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const renderer3D = threeRendererRef.current;
        if (renderer3D) {
          const result = renderer3D.cycleTerrainColorMode();
          use3DSatelliteTerrainRef.current = result.mode !== 'vertex';
          showCornerToast(result.toastLabel, 2200);
        }
      } else if (
        e.code === 'KeyW' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const renderer3D = threeRendererRef.current;
        if (renderer3D) {
          const result = renderer3D.cycleWeatherMode();
          weather3DModeRef.current = result.mode;
          showCornerToast(result.toastLabel, 2400);
        }
      } else if (
        e.code === 'KeyN' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const next = !show3DNameTagsRef.current;
        show3DNameTagsRef.current = next;
        threeRendererRef.current?.setOverlayTagsVisible(next);
        showCornerToast(next ? '3D Tags: On' : '3D Tags: Off', 2200);
      } else if (
        e.code === 'KeyC' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const renderer3D = threeRendererRef.current;
        if (renderer3D) {
          if (finishLineLookBackActiveRef.current) {
            finishLineLookBackActiveRef.current = false;
            renderer3D.setLookBack(false);
          }
          const result = renderer3D.cycleCameraMode(e.shiftKey ? -1 : 1);
          camera3DModeRef.current = result.mode;
          showCornerToast(result.toastLabel, 2200);
        }
      } else if (e.code === 'KeyK' && gameState === 'playing') {
        if (bleStateRef.current.trainerStatus === 'connected') {
          handleTriggerManualLap();
        }
      } else if (e.code === 'KeyY' && gameState === 'playing') {
        handleYellToPull();
      } else if (e.code === 'KeyO' && gameState === 'playing') {
        const careerSess = activeCareerSessionRef.current;
        const activePlayerForHotkeys = simRef.current.riders.find((r) => r.isPlayer);
        const isAdaptiveCareerTrainingHotkeys = Boolean(
          careerSess?.kind === 'training' &&
            (careerSess.useBotErgRacePack ||
              careerSess.useCompanionEscort ||
              activePlayerForHotkeys?.botErgRacePackMode)
        );
        if (!isAdaptiveCareerTrainingHotkeys) {
          e.preventDefault();
          handleTriggerPlayerRotateOff();
        }
      } else if (e.code === 'KeyL') {
        if (!isGroupRideField(simRef.current.riders)) {
          setIsLeaderboardOpen((prev) => !prev);
        }
      } else if (e.key === '+' || e.key === '=' || e.code === 'KeyZ') {
        handleZoomIn();
      } else if (e.key === '-' || e.key === '_' || e.code === 'KeyX') {
        handleZoomOut();
      } else if (e.key === '0') {
        handleResetZoom();
      } else if (
        e.code === 'KeyV' &&
        e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        handleTogglePackSolver();
      } else if (
        e.code === 'KeyV' &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const next = !show3DDraftConeRef.current;
        show3DDraftConeRef.current = next;
        threeRendererRef.current?.setDraftVisualizerEnabled(next);
        showCornerToast(next ? 'Draft Cone: On' : 'Draft Cone: Off', 2200);
      } else if (
        e.code === 'KeyD' &&
        e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const prev = racingLineDebugModeRef.current;
        const next: RacingLineDebugMode = prev === 0 ? 1 : prev === 1 ? 2 : 0;
        racingLineDebugModeRef.current = next;
        setRacingLineDebugMode(next);
        threeRendererRef.current?.setRacingLineDebugMode(next);
        showCornerToast(
          next === 0
            ? 'RaceLine Debug: Off'
            : next === 1
            ? 'RaceLine Debug: Ribbon + Tracking'
            : 'RaceLine Debug: Ribbon + Corridor Edges',
          2200
        );
      } else if (
        e.code === 'KeyD' &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        handleTogglePacelineDebug();
      } else if (e.code === 'KeyG' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const next = !miniMapVisibleRef.current;
        miniMapVisibleRef.current = next;
        setMiniMapVisible(next);
        saveMiniMapVisiblePref(next);
        showCornerToast(next ? 'Mini-Map: On' : 'Mini-Map: Off', 1800);
      } else if (e.code === 'KeyF' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShowFpsCounter((prev) => {
          const next = !prev;
          saveShowFpsPref(next);
          return next;
        });
      } else if (e.code === 'KeyF' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShowPerfProfiler((prev) => {
          const next = !prev;
          showPerfProfilerRef.current = next;
          threeRendererRef.current?.setProfilerEnabled(next);
          return next;
        });
      } else if (e.code === 'KeyF' && e.shiftKey && (e.ctrlKey || e.metaKey)) {
        const liveFinishMeters = getActiveRoute().totalDistanceKm * 1000;
        simRef.current.riders.forEach((r, idx) => {
          r.distance = Math.max(0, liveFinishMeters - 150 + (20 - idx) * 3);
        });
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.code === 'ArrowDown') {
        threeRendererRef.current?.setLookBack(finishLineLookBackActiveRef.current);
      }
      if (e.code === 'KeyB' || e.key === 'b' || e.key === 'B') {
        resetManualBrakeState(manualBrakeStateRef.current);
      }
    };

    const clearHeldInputs = () => {
      threeRendererRef.current?.setLookBack(finishLineLookBackActiveRef.current);
      resetManualBrakeState(manualBrakeStateRef.current);
    };

    if (gameState !== 'playing' || hasSecondaryRaceModalOpen || Boolean(briefingContext)) {
      resetManualBrakeState(manualBrakeStateRef.current);
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', clearHeldInputs);
    document.addEventListener('visibilitychange', clearHeldInputs);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', clearHeldInputs);
      document.removeEventListener('visibilitychange', clearHeldInputs);
      resetManualBrakeState(manualBrakeStateRef.current);
    };
  }, [
    gameState,
    wizardStep,
    briefingContext,
    pendingRideLaunch,
    isSavedRidesModalOpen,
    isRaceHistoryOpen,
    isPlayerGuideOpen,
    isPrivacyPolicyOpen,
    isSettingsModalOpen,
    isCloudSyncModalOpen,
    isRouteEditorOpen,
    isStandaloneRosterOpen,
    isStandaloneRouteSelectOpen,
    isRiderDatabaseModalOpen,
    isTrainingCourseOverrideOpen,
    isTrainerSetupOpen,
    isLeaderboardOpen,
    hasSecondaryRaceModalOpen,
    pendingSlotReplacement,
    routeDemSyncState,
    selectedArchetype,
    prepareRouteWithDem,
    startGame,
    pauseGame,
    toggleHudVisibility,
    handleSetTeamOrder,
    handleChangeChaingangIntensity,
    handleChaingangRegroup,
    handleChaingangRoll,
    handleNudgeSimWatts,
    handleTriggerManualLap,
    handleYellToPull,
    handleTriggerPlayerRotateOff,
    handleStepPlayerLaneSide,
    handleTogglePacelineDebug,
    handleTogglePackSolver,
    handleZoomIn,
    handleZoomOut,
    handleResetZoom,
    handleCycleTrainingControlMode,
    handleAdjustBotErgTargetWatts,
    handleAdjustManualErgWatts,
    handleAdjustIntervalTargetWatts,
    handleSeekWorkoutInterval,
    handleAdjustCooldownErgWatts,
  ]);

  // OpenBikeControl (Stages SB200 & compatible controllers):
  // - L/R steering buttons -> lane stepping
  // - Gear up/down shifters in ERG mode (excluding Bot ERG) -> ±1% target adjustment
  useEffect(() => {
    return bluetoothCyclingManager.subscribeControllerActions((action) => {
      if (gameState !== 'playing' || hasSecondaryRaceModalOpen || briefingContext) return;
      if (action.type === 'steer') {
        handleStepPlayerLaneSide(action.direction);
        return;
      }
      if (action.type === 'shift') {
        const sess = activeCareerSessionRef.current;
        const ergResolution = resolveControllerShiftErgAction({
          direction: action.direction,
          cooldownPhase: cooldownStateRef.current.phase,
          cooldownMode: cooldownStateRef.current.mode,
          trainingControlMode: trainingControlModeRef.current,
          careerWorkoutErgEnabled: careerWorkoutErgEnabledRef.current,
          hasStructuredWorkout: Boolean(sess?.kind === 'training' && sess.structuredWorkout),
          workoutSampleIsComplete: Boolean(careerWorkoutSampleRef.current?.isComplete),
          manualErgWatts: manualErgWattsRef.current,
          cooldownErgWatts:
            cooldownStateRef.current.mode === 'team-bus-erg'
              ? cooldownStateRef.current.ergTargetWatts
              : manualErgWattsRef.current,
        });
        if (!ergResolution) return;
        if (ergResolution.kind === 'workout_bias_pct') {
          handleAdjustCareerWorkoutBias(ergResolution.deltaPct);
          const nextPct = careerWorkoutBiasPctRef.current;
          const nextW = careerWorkoutSampleRef.current?.targetWatts;
          showHudActionToast(
            typeof nextW === 'number' ? `Target · ${nextPct}% (${nextW} W)` : `Target · ${nextPct}%`,
            1200
          );
        } else if (ergResolution.kind === 'cooldown_erg_watts') {
          handleAdjustCooldownErgWatts(ergResolution.deltaWatts);
          const nextW =
            cooldownStateRef.current.mode === 'team-bus-erg'
              ? cooldownStateRef.current.ergTargetWatts
              : manualErgWattsRef.current;
          const label =
            cooldownStateRef.current.mode === 'team-bus-erg' ? 'Team Bus ERG' : 'ERG';
          showHudActionToast(`${label} · ${nextW} W`, 1200);
        } else if (ergResolution.kind === 'manual_erg_watts') {
          handleAdjustManualErgWatts(ergResolution.deltaWatts);
          const hasFtms =
            bleStateRef.current.trainerStatus === 'connected' &&
            bleStateRef.current.supportsSimControl;
          showHudActionToast(
            `${hasFtms ? 'ERG' : 'Virtual ERG'} · ${manualErgWattsRef.current} W`,
            1200
          );
        }
      }
    });
  }, [
    gameState,
    hasSecondaryRaceModalOpen,
    briefingContext,
    handleStepPlayerLaneSide,
    handleAdjustCareerWorkoutBias,
    handleAdjustCooldownErgWatts,
    handleAdjustManualErgWatts,
    showHudActionToast,
  ]);

  // Main 60 Hz Simulation & Canvas Animation Loop
  useEffect(() => {
    let animId: number;
    let lastTime = performance.now();
    throttledUiTimerRef.current = 0;

    const loop = (currentTime: number) => {
      const rawDt = Math.max(0, (currentTime - lastTime) / 1000);
      lastTime = currentTime;

      const isTrainerConnectedNow = bleStateRef.current.trainerStatus === 'connected';
      let frameVisualDt = 0;
      let frameSimSpeed = 1;

      if (gameState === 'playing') {
        if (isTrainerConnectedNow) {
          trainerUsedInSessionRef.current = true;
        }
        const realFrameDt = Math.min(0.25, rawDt);

        const countdownStep = stepStartCountdown(startCountdownRef.current, realFrameDt);
        startCountdownRef.current = countdownStep.nextState;
        if (countdownStep.beepSecond !== null) {
          soundManager.playStartCountdownBeep(countdownStep.beepSecond);
        }
        if (countdownStep.justLaunchedGo) {
          soundManager.playStartGoHorn();
          const pendingFit = pendingFitStartRef.current;
          if (pendingFit) {
            pendingFitStartRef.current = null;
            startFitRecordingForRide(pendingFit.route, pendingFit.riderName, {
              initialDistanceMeters: pendingFit.initialDistanceMeters,
              initialElapsedSimSeconds: pendingFit.initialElapsedSimSeconds,
            });
          }
          const pendingErg = pendingStartErgWattsRef.current;
          if (pendingErg) {
            pendingStartErgWattsRef.current = null;
            if (
              careerWorkoutErgEnabledRef.current &&
              bleStateRef.current.trainerStatus === 'connected' &&
              bleStateRef.current.supportsSimControl
            ) {
              careerWorkoutLastStepIdxRef.current = pendingErg.stepIdx;
              careerWorkoutLastErgWattsRef.current = pendingErg.targetWatts;
              careerWorkoutLastErgSentMsRef.current = performance.now();
              void bluetoothCyclingManager.sendTargetPower(pendingErg.targetWatts);
            }
          }
          throttledUiTimerRef.current = 999;
        }
        if (countdownStep.displayChanged) {
          setStartCountdownHud({ ...countdownStep.nextState });
        }
        const isCountdownHolding = isStartCountdownBlocking(startCountdownRef.current);
        if (isCountdownHolding && startCountdownRef.current.preserveStandingZero !== false) {
          stageRidersForStandingStart(simRef.current.riders, isTrainerConnectedNow);
        }

        if (simRef.current.activeRadioAnnouncements.length > 0 && realFrameDt > 0) {
          simRef.current.activeRadioAnnouncements = tickRadioAnnouncements(
            simRef.current.activeRadioAnnouncements,
            realFrameDt
          );
        }

        const simRidersNow = simRef.current.riders;
        const playerFinishedNow = Boolean(
          simRidersNow.find((r) => r.isPlayer)?.hasFinished ||
            simRef.current.finishers.some((f) => f.isPlayer)
        );
        const allFinishedNow =
          simRef.current.allFinishedAnnounced ||
          (simRidersNow.length > 0 && simRef.current.finishers.length >= simRidersNow.length);

        const autoSpeedStep = stepPostFinishAutoSpeed(
          postFinishAutoSpeedRef.current,
          realFrameDt,
          playerFinishedNow,
          allFinishedNow,
          isTrainerConnectedNow
        );
        postFinishAutoSpeedRef.current = autoSpeedStep.nextState;
        if (autoSpeedStep.justEngaged && !isTrainerConnectedNow) {
          simSpeedRef.current = POST_FINISH_AUTO_FAST_FORWARD_SPEED;
          setSimSpeed(POST_FINISH_AUTO_FAST_FORWARD_SPEED);
        }
        if (autoSpeedStep.autoFastForwardActive !== postFinishAutoFastForwardActiveRef.current) {
          postFinishAutoFastForwardActiveRef.current = autoSpeedStep.autoFastForwardActive;
          setPostFinishAutoFastForwardActive(autoSpeedStep.autoFastForwardActive);
        }

        const stepPlan = computeSimulationStepPlan(
          rawDt,
          simSpeedRef.current,
          isTrainerConnectedNow,
          autoSpeedStep.autoFastForwardActive
        );
        const effectiveSimSpeed = isCountdownHolding ? 1 : stepPlan.effectiveSimSpeed;
        frameVisualDt = isCountdownHolding ? realFrameDt : stepPlan.clampedFrameDt;
        frameSimSpeed = effectiveSimSpeed;
        let liveRoute = getActiveRoute();
        let routeFinishMeters = liveRoute.totalDistanceKm * 1000;
        let routeBanners = resolveRouteBanners(liveRoute);
        const currentDifficulty = simRef.current.difficulty || difficulty;
        const aiDrainMultiplier = getDifficultyAiDrainMultiplier(currentDifficulty);
        const simStartWallMs = performance.now();

        const simSubSteps = isCountdownHolding ? 0 : stepPlan.subSteps;
        for (let sub = 0; sub < simSubSteps; sub++) {
          if (simRef.current.allFinishedAnnounced) break;
          if (sub > 0 && performance.now() - simStartWallMs >= MAX_SIM_WALL_BUDGET_MS) {
            break;
          }

          const simDt = stepPlan.stepDt;
          const tickStartTime = simRef.current.elapsedSeconds;
          simRef.current.elapsedSeconds += simDt;
          const tickEndTime = simRef.current.elapsedSeconds;
          if (simRef.current.yellCooldownSec > 0) {
            simRef.current.yellCooldownSec = Math.max(0, simRef.current.yellCooldownSec - simDt);
          }

          if (cooldownStateRef.current.phase === 'active') {
            cooldownStateRef.current.elapsedSec += simDt;
          }

          // Dedicated stationary Team Bus ERG cooldown tick (zero peloton/road physics, continuous 1Hz FIT)
          if (
            cooldownStateRef.current.phase === 'active' &&
            cooldownStateRef.current.mode === 'team-bus-erg'
          ) {
            const pRider =
              simRef.current.riders.find((r) => r.isPlayer) || simRef.current.riders[0];
            if (pRider) {
              const liveBleWatts = isTrainerConnectedNow
                ? Math.max(0, Math.round(bleStateRef.current.rawPowerWatts))
                : cooldownStateRef.current.ergTargetWatts;
              const virtualSpeedMps = estimateStationaryRollerSpeedMps(
                liveBleWatts,
                pRider.weightKg || 72
              );
              cooldownVirtualDistMRef.current += virtualSpeedMps * simDt;
              pRider.isTrainerControlled = isTrainerConnectedNow;
              pRider.realTrainerWatts = isTrainerConnectedNow ? liveBleWatts : undefined;
              pRider.hudRealTrainerWatts3s = isTrainerConnectedNow ? liveBleWatts : undefined;
              pRider.power = liveBleWatts;
              pRider.hudProWatts3s = liveBleWatts;
              pRider.speed = virtualSpeedMps;
              pRider.currentGradient = 0;
              pRider.draftBenefit = 0;
              pRider.isBraking = false;
              pRider.cadence =
                isTrainerConnectedNow && bleStateRef.current.cadenceRpm !== null
                  ? bleStateRef.current.cadenceRpm
                  : liveBleWatts <= 2
                  ? 0
                  : Math.min(105, Math.max(70, Math.round(72 + liveBleWatts * 0.11)));

              if (isTrainerConnectedNow && fitRecorderRef.current.isActive()) {
                fitRecorderRef.current.syncSensors(bleStateRef.current);
                const hasConnectedHrm =
                  bleStateRef.current.hrStatus === 'connected' ||
                  (bleStateRef.current.heartRateBpm !== null &&
                    bleStateRef.current.heartRateBpm > 0);
                const recorded = fitRecorderRef.current.stepAndMaybeRecord({
                  elapsedSimSeconds: simRef.current.elapsedSeconds,
                  distanceMeters:
                    cooldownFitDistanceBaseRef.current + cooldownVirtualDistMRef.current,
                  speedMps: virtualSpeedMps,
                  powerWatts: liveBleWatts,
                  cadenceRpm: pRider.cadence,
                  heartRateBpm:
                    hasConnectedHrm && bleStateRef.current.heartRateBpm !== null
                      ? bleStateRef.current.heartRateBpm
                      : undefined,
                  fallbackAltitudeMeters: getElevationAtDistance(
                    cooldownFitDistanceBaseRef.current,
                    cooldownOriginRouteRef.current ?? liveRoute
                  ),
                  gradePercent: 0,
                });
                if (
                  recorded &&
                  simRef.current.elapsedSeconds - lastFitBackupFlushSecRef.current >= 5
                ) {
                  lastFitBackupFlushSecRef.current = simRef.current.elapsedSeconds;
                  flushFitBackupToStorage();
                }
              }
            }
            continue;
          }

          const riders = simRef.current.riders;
          let prevLeadDistance = 0;
          for (let i = 0; i < riders.length; i++) {
            if (riders[i].distance > prevLeadDistance) prevLeadDistance = riders[i].distance;
          }
          const isGroupRideNow = isGroupRideField(riders);
          const isSoloRaceNow =
            !isGroupRideNow &&
            (isSoloRaceMode(activeRideMakeupRef.current) ||
              isSoloRaceMode(riders.find((r) => r.isPlayer)?.raceMode));
          setRaceCommentTime(riders, simRef.current.elapsedSeconds);

          // 0. Neutralized Start Pace Car Physics & KM 0 Flag Drop Transition (skipped on training group rides)
          const paceStep = isGroupRideNow
            ? { crossedKmZero: false }
            : stepNeutralPaceCar(simRef.current.paceCar, simDt, liveRoute, {
                spline: threeRendererRef.current?.getCourseSpline() ?? null,
                isWetRoad: Boolean(threeRendererRef.current?.isRoadWet()),
              });
          if (paceStep.crossedKmZero) {
            soundManager.playAttackChime();
            pushSimCommentary({
              id: `km0-flag-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
              timestampSec: simRef.current.elapsedSeconds,
              distanceKm: simRef.current.paceCar.neutralEndMeters / 1000,
              message: `🚩 KM 0 — Flag drops at ${(simRef.current.paceCar.neutralEndMeters / 1000).toFixed(2)}km! Neutralized start complete — racing is LIVE!`,
              importance: 'attack',
            });
          }
          const isNeutralizedNow = !isGroupRideNow && simRef.current.paceCar.active;

          // Still-air racing: zero crosswind/echelon skew
          const activeCrosswindSkew = 0;

          // 1. Batch-calculate drafting benefits and peloton groups (Virtual Timing Mats + Hysteresis)
          updateAllRidersDraft(riders, {
            dtSeconds: simDt,
            crosswindSkew: activeCrosswindSkew,
          });

          const groups = clusterGroupsWithHysteresis(
            simRef.current.timingState,
            riders,
            simRef.current.groups,
            simDt,
            simRef.current.winnerFinishTime
          );
          updateGroup1LeaderTracking(riders, groups, simDt);
          const prevBreakawaySession = breakawayCoopSessionRef.current;
          const simPlayerForCoop = riders.find((r) => r.isPlayer);
          const nextBreakawaySession = stepBreakawayCoopSession(prevBreakawaySession, {
            player: simPlayerForCoop,
            allRiders: riders,
            groups,
            isNeutralized: isNeutralizedNow,
            simDtSeconds: simDt,
            realDtSeconds: stepPlan.subSteps > 0 ? realFrameDt / stepPlan.subSteps : 0,
          });
          breakawayCoopSessionRef.current = nextBreakawaySession;
          if (
            nextBreakawaySession.bannerVisible !== prevBreakawaySession.bannerVisible ||
            nextBreakawaySession.inSmallGroup !== prevBreakawaySession.inSmallGroup ||
            nextBreakawaySession.activeChoice !== prevBreakawaySession.activeChoice
          ) {
            setBreakawayCoopSession({ ...nextBreakawaySession });
          }

          const prevChassePatate = chassePatateSessionRef.current;
          const nextChassePatate = stepChassePatateSession(prevChassePatate, {
            player: simPlayerForCoop,
            allRiders: riders,
            groups,
            isNeutralized: isNeutralizedNow,
            isGroupRide: isGroupRideNow,
            simDtSeconds: simDt,
            realDtSeconds: stepPlan.subSteps > 0 ? realFrameDt / stepPlan.subSteps : 0,
          });
          chassePatateSessionRef.current = nextChassePatate;
          if (nextChassePatate.justActivated || nextChassePatate.justResolved) {
            if (nextChassePatate.radioMessage && simPlayerForCoop) {
              pushSimCommentary(
                {
                  id: `chasse-patate-${nextChassePatate.justActivated ? 'start' : 'end'}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: simPlayerForCoop.distance / 1000,
                  message: nextChassePatate.radioMessage,
                  importance: nextChassePatate.radioImportance,
                },
                true
              );
            }
            if (nextChassePatate.justActivated) {
              soundManager.playClick();
            } else if (nextChassePatate.outcome === 'caught-front') {
              soundManager.playAttackChime();
            } else {
              soundManager.playClick();
            }
            setChassePatateSession({ ...nextChassePatate });
          } else if (nextChassePatate.visible !== prevChassePatate.visible) {
            setChassePatateSession({ ...nextChassePatate });
          }

          const prevBaroudeur = baroudeurSessionRef.current;
          const nextBaroudeur = stepBaroudeurSession(prevBaroudeur, {
            player: simPlayerForCoop,
            allRiders: riders,
            groups,
            isNeutralized: isNeutralizedNow,
            isGroupRide: isGroupRideNow,
            simDtSeconds: simDt,
            realDtSeconds: stepPlan.subSteps > 0 ? realFrameDt / stepPlan.subSteps : 0,
          });
          baroudeurSessionRef.current = nextBaroudeur;
          if (nextBaroudeur.justActivated || nextBaroudeur.justResolved) {
            if (nextBaroudeur.radioMessage && simPlayerForCoop) {
              pushSimCommentary(
                {
                  id: `baroudeur-${nextBaroudeur.justActivated ? 'start' : 'end'}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: simPlayerForCoop.distance / 1000,
                  message: nextBaroudeur.radioMessage,
                  importance: nextBaroudeur.radioImportance,
                },
                true
              );
            }
            if (nextBaroudeur.justActivated) {
              soundManager.playClick();
            } else if (nextBaroudeur.outcome === 'won') {
              soundManager.playAttackChime();
            } else {
              soundManager.playClick();
            }
            setBaroudeurSession({ ...nextBaroudeur });
          } else if (nextBaroudeur.visible !== prevBaroudeur.visible) {
            setBaroudeurSession({ ...nextBaroudeur });
          }
          if (
            !isGroupRideNow &&
            simPlayerForCoop &&
            simPlayerForCoop.raceMode === 'team' &&
            simPlayerForCoop.teamRole === 'domestique' &&
            !simPlayerForCoop.hasFinished
          ) {
            const dsOrderStep = stepAutonomousDomestiqueDsOrder({
              state: autonomousDsStateRef.current,
              player: simPlayerForCoop,
              allRiders: riders,
              groups,
              elapsedSeconds: simRef.current.elapsedSeconds,
              totalDistanceKm: liveRoute.totalDistanceKm,
              stageProfile: analyzeStageProfile(liveRoute),
              routeBanners,
              isNeutralized: isNeutralizedNow,
            });
            autonomousDsStateRef.current = dsOrderStep.nextState;
            if (
              dsOrderStep.wantTrainFormation &&
              simPlayerForCoop.team &&
              !simRef.current.sprintTrainState.activeTrains[simPlayerForCoop.team]
            ) {
              commandPlayerFormSprintTrain(
                simRef.current.sprintTrainState,
                riders,
                groups,
                liveRoute.totalDistanceKm * 1000,
                dsOrderStep.trainMode ?? 'sprint',
                routeBanners
              );
            }
            if (dsOrderStep.changed) {
              playerTeamOrderRef.current = dsOrderStep.order;
              setPlayerTeamOrder(dsOrderStep.order);
              if (dsOrderStep.radioMessage) {
                pushSimCommentary(
                  {
                    id: `ds-order-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                    timestampSec: simRef.current.elapsedSeconds,
                    distanceKm: simPlayerForCoop.distance / 1000,
                    message: dsOrderStep.radioMessage,
                    importance: dsOrderStep.radioImportance || 'normal',
                  },
                  true
                );
                if (
                  dsOrderStep.order === 'chase' ||
                  dsOrderStep.wantTrainFormation ||
                  dsOrderStep.radioImportance === 'attack'
                ) {
                  soundManager.playClick();
                }
              }
            }
          }
          if (!isGroupRideNow && !isNeutralizedNow) {
            updatePelotonGroupChaseStates(
              groups,
              riders,
              simRef.current.elapsedSeconds,
              liveRoute.totalDistanceKm
            );
          }
          const splineForTrain = threeRendererRef.current?.getCourseSpline() ?? null;
          const sampleTrainLookaheadCurvature = splineForTrain
            ? (distM: number): number => {
                const c30 = splineForTrain.sampleRoadCurvature(distM + 30);
                const c40 = splineForTrain.sampleRoadCurvature(distM + 40);
                const c50 = splineForTrain.sampleRoadCurvature(distM + 50);
                let peak = c30;
                if (Math.abs(c40) > Math.abs(peak)) peak = c40;
                if (Math.abs(c50) > Math.abs(peak)) peak = c50;
                return peak;
              }
            : null;
          if (!isNeutralizedNow && !isGroupRideNow && !isSoloRaceNow) {
            const leadSector = getSectorAtDistance(
              groups[0]?.leadDistance ?? riders[0]?.distance ?? 0,
              liveRoute
            );
            updateSprintTrains(
              simRef.current.sprintTrainState,
              riders,
              groups,
              liveRoute,
              simDt,
              simRef.current.elapsedSeconds,
              leadSector?.roadType === 'cobbles' ||
                leadSector?.roadType === 'sterrato' ||
                leadSector?.roadType === 'ribinou',
              sampleTrainLookaheadCurvature
            );
            const autoDisband = simRef.current.sprintTrainState.lastAutoDisbandEvent;
            if (autoDisband && autoDisband.isPlayerTeam) {
              simRef.current.sprintTrainState.lastAutoDisbandEvent = null;
              const bannerLabel = autoDisband.bannerName || 'Sprint Banner';
              const disbandMsg =
                autoDisband.reason === 'points_claimed'
                  ? `🚂 ${autoDisband.teamName} stands down the Sprint Train — all points at ${bannerLabel} have been claimed.`
                  : `🚂 ${bannerLabel} cleared! ${autoDisband.teamName} disbands the Sprint Train and eases back into the peloton.`;
              pushSimCommentary(
                {
                  id: `sprint-train-autodisband-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: (simPlayerForCoop?.distance ?? 0) / 1000,
                  message: disbandMsg,
                  importance: 'normal',
                },
                true
              );
              showHudActionToast(
                autoDisband.reason === 'points_claimed'
                  ? `Sprint Train disbanded — ${bannerLabel} points claimed`
                  : `${bannerLabel} cleared — Sprint Train easing back`,
                2600
              );
            }
          }
          if (!isGroupRideNow && simPlayerForCoop && !simPlayerForCoop.hasFinished) {
            const activePlayerTrain =
              !isSoloRaceNow && simPlayerForCoop.team
                ? simRef.current.sprintTrainState.activeTrains[simPlayerForCoop.team]
                : undefined;
            const isMountainTrainPullingNow = Boolean(
              activePlayerTrain &&
                activePlayerTrain.trainMode === 'mountain' &&
                activePlayerTrain.phase === 'PULLING'
            );
            stepTeamTacticsContext({
              state: teamTacticsContextRef.current,
              player: simPlayerForCoop,
              allRiders: riders,
              groups,
              route: liveRoute,
              dtSeconds: simDt,
              isMountainTrainPulling: isMountainTrainPullingNow,
            });
          }
          const isBotErgRacePackActive = Boolean(
            isGroupRideNow &&
              activeCareerSessionRef.current?.kind === 'training' &&
              activeCareerSessionRef.current.useBotErgRacePack &&
              careerBotErgStateRef.current &&
              (trainingControlModeRef.current === 'bot_erg' ||
                activeCareerSessionRef.current.type === 'z2_group')
          );
          const isCareerEscortActive = Boolean(
            isGroupRideNow &&
              activeCareerSessionRef.current?.kind === 'training' &&
              activeCareerSessionRef.current.useCompanionEscort &&
              !isBotErgRacePackActive &&
              careerEscortStateRef.current
          );
          const wasGroupRideRegroup =
            isGroupRideNow && Boolean(riders[0]?.groupRideRegroupActive);
          if (!isCareerEscortActive && !isBotErgRacePackActive) {
            updateGroupPacelines(
              groups,
              riders,
              simDt,
              playerTeamOrderRef.current,
              groupRidePullDurationRef.current,
              !isGroupRideNow && isNeutralizedNow,
              hasExplicitPlayerTeamOrderRef.current,
              activeCrosswindSkew,
              !isNeutralizedNow && !isGroupRideNow && !isSoloRaceNow
                ? simRef.current.sprintTrainState
                : null,
              sampleTrainLookaheadCurvature,
              !isGroupRideNow ? teamTacticsContextRef.current : undefined
            );
          }
          const simPlayerForPull = riders.find((r) => r.isPlayer);
          if (simPlayerForPull) {
            const pilotStep = updateDomestiquePilotState({
              state: domestiquePilotStateRef.current,
              player: simPlayerForPull,
              allRiders: riders,
              groups,
              dtSeconds: simDt,
              isGroupRide: isGroupRideNow,
              isChaingang: isChaingangField(riders),
              isSoloRace: isSoloRaceNow,
            });
            domestiquePilotStateRef.current = pilotStep.nextState;
            if (pilotStep.releasedReason && pilotStep.radioNotice) {
              pushSimCommentary(
                {
                  id: `dom-pilot-rel-${pilotStep.releasedReason}-${Math.round(simRef.current.elapsedSeconds * 1000)}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: Math.round((simPlayerForPull.distance / 1000) * 10) / 10,
                  message: pilotStep.radioNotice.message,
                  importance: pilotStep.radioNotice.importance,
                },
                true
              );
              showHudActionToast(
                pilotStep.releasedReason === 'leader-launched'
                  ? 'Leader launched — Pilot released'
                  : 'Pilot released',
                2200
              );
            }
          }
          if (simPlayerForPull && !simPlayerForPull.hasFinished) {
            const simDomestiqueDsOrder =
              simPlayerForPull.teamRole === 'domestique' && !isGroupRideNow
                ? evaluatePlayerDomestiqueDsOrder({
                    player: simPlayerForPull,
                    allRiders: riders,
                    groups,
                    playerTeamOrder: playerTeamOrderRef.current,
                    teamTacticsContext: teamTacticsContextRef.current,
                    totalDistanceKm: liveRoute.totalDistanceKm,
                    stageProfile: analyzeStageProfile(liveRoute),
                    routeBanners,
                    isNeutralized: isNeutralizedNow,
                    neutralPaceCarWatts: simRef.current.paceCar.powerWatts,
                    neutralRemainingKm: Math.max(
                      0,
                      (simRef.current.paceCar.neutralEndMeters - simPlayerForPull.distance) / 1000
                    ),
                    previousOrderId: simPlayerForPull.activeDomestiqueDsOrderId ?? null,
                  })
                : null;
            simPlayerForPull.activeDomestiqueDsOrderId =
              simPlayerForPull.teamRole === 'domestique' && !isGroupRideNow
                ? (simDomestiqueDsOrder?.id ?? null)
                : null;
            const simMeter = evaluateSmoothedPlayerPullAndMeterState({
              smoother: targetMeterSmootherRef.current,
              player: simPlayerForPull,
              allRiders: riders,
              groups,
              teamOrder: playerTeamOrderRef.current,
              userPowerProfile: userPowerProfileRef.current,
              domestiqueDsOrder: simDomestiqueDsOrder,
              isNeutralized: isNeutralizedNow,
              fallbackRealWatts: isTrainerConnectedNow ? bleStateRef.current.rawPowerWatts : undefined,
              rawLiveRealWattsForBuffer: isTrainerConnectedNow
                ? bleStateRef.current.rawPowerWatts
                : undefined,
              dtSeconds: simDt,
              timestampMs: performance.now(),
            });
            stepPlayerPullInZoneStats(simPlayerForPull, simMeter, simDt);
            const activeCareerSess = activeCareerSessionRef.current;
            if (activeCareerSess?.kind === 'training' && careerTrainingTrackerRef.current) {
              const playerGroup = groups.find((g) => g.riderIds.includes(simPlayerForPull.id));
              const pGap = Math.max(
                0,
                (playerGroup?.leadDistance ?? simPlayerForPull.distance) -
                  simPlayerForPull.distance
              );
              const isFront =
                simPlayerForPull.targetRole === 'pull' ||
                (playerGroup !== undefined &&
                  Math.abs(simPlayerForPull.distance - playerGroup.leadDistance) <= 1.2);
              const draftEff = Math.max(0, Math.min(1, simPlayerForPull.draftBenefit || 0));
              const structuredWorkout = activeCareerSess.structuredWorkout;
              const workoutClockSec = Math.max(
                0,
                careerTrainingTrackerRef.current.elapsedSeconds +
                  workoutTimelineOffsetSecRef.current
              );
              const wSample = structuredWorkout
                ? applyWorkoutWattOffsetToSample(
                    sampleStructuredWorkoutAtTime(
                      structuredWorkout,
                      workoutClockSec,
                      activeCareerSess.referenceCpWatts,
                      careerWorkoutBiasPctRef.current
                    ),
                    activeCareerSess.referenceCpWatts,
                    workoutTargetOffsetWattsRef.current
                  )
                : null;
              careerWorkoutSampleRef.current = wSample;
              if (wSample) {
                // Record automatic FIT workout laps on every interval block transition
                // regardless of ERG, Bot ERG, or Terrain control mode.
                if (!wSample.isComplete && wSample.activeStep) {
                  const currentAutoLapStepIdx = wSample.activeStep.index;
                  const prevAutoLapStepIdx = careerWorkoutAutoLapStepIdxRef.current;
                  if (
                    prevAutoLapStepIdx >= 0 &&
                    currentAutoLapStepIdx !== prevAutoLapStepIdx &&
                    fitRecorderRef.current.isActive()
                  ) {
                    const autoLap = fitRecorderRef.current.triggerLap('time');
                    if (autoLap) {
                      setFitSummary(fitRecorderRef.current.getSummary());
                      flushFitBackupToStorage();
                      showHudActionToast(
                        `Lap ${autoLap.completedLapNumber} · ${autoLap.completedLapAvgPowerWatts} W avg`,
                        2200
                      );
                    }
                  }
                  careerWorkoutAutoLapStepIdxRef.current = currentAutoLapStepIdx;
                }
                if (
                  wSample.isComplete &&
                  !cooldownWorkoutCompletedTriggeredRef.current &&
                  cooldownStateRef.current.phase === 'none'
                ) {
                  cooldownWorkoutCompletedTriggeredRef.current = true;
                  cooldownWorkoutWasCompletedRef.current = true;
                  const remainingMeters = Math.max(0, routeFinishMeters - simPlayerForPull.distance);
                  openCooldownPrompt({
                    origin: 'training',
                    routeName: liveRoute.name,
                    stageDistanceKm: liveRoute.totalDistanceKm,
                    finishTimeSec: simRef.current.elapsedSeconds,
                    workoutTitle: activeCareerSess.structuredWorkout?.name || 'Structured Workout',
                    remainingCourseMeters: remainingMeters,
                    isGroupRide: true,
                  });
                }
                if (wSample.isComplete && careerWorkoutErgEnabledRef.current) {
                  trainingControlModeRef.current = 'terrain';
                  setTrainingControlMode('terrain');
                  careerWorkoutErgEnabledRef.current = false;
                  careerWorkoutLastStepIdxRef.current = -1;
                  careerWorkoutLastErgWattsRef.current = null;
                  careerWorkoutLastErgSentMsRef.current = 0;
                  void bluetoothCyclingManager.exitErgMode();
                  setCareerWorkoutErgEnabled(false);
                } else if (
                  !wSample.isComplete &&
                  careerWorkoutErgEnabledRef.current &&
                  bleStateRef.current.trainerStatus === 'connected' &&
                  bleStateRef.current.supportsSimControl
                ) {
                  const nowMs = performance.now();
                  const stepIdx = wSample.activeStep?.index ?? -1;
                  const lastIdx = careerWorkoutLastStepIdxRef.current;
                  const lastWatts = careerWorkoutLastErgWattsRef.current;
                  const lastMs = careerWorkoutLastErgSentMsRef.current;
                  const stepChanged = stepIdx !== lastIdx;
                  const rampChanged =
                    Boolean(wSample.activeStep?.isRamp) &&
                    (lastWatts === null || Math.abs(wSample.targetWatts - lastWatts) >= 3) &&
                    nowMs - lastMs >= 2000;
                  if (stepChanged || rampChanged) {
                    careerWorkoutLastStepIdxRef.current = stepIdx;
                    careerWorkoutLastErgWattsRef.current = wSample.targetWatts;
                    careerWorkoutLastErgSentMsRef.current = nowMs;
                    void bluetoothCyclingManager.sendTargetPower(wSample.targetWatts);
                  }
                } else if (
                  !wSample.isComplete &&
                  trainingControlModeRef.current === 'bot_erg' &&
                  careerBotErgStateRef.current
                ) {
                  const desiredBotW = clampBotErgTargetWatts(wSample.targetWatts);
                  if (careerBotErgStateRef.current.targetWatts !== desiredBotW) {
                    careerBotErgStateRef.current = setBotErgTargetWatts(
                      careerBotErgStateRef.current,
                      desiredBotW
                    );
                  }
                }
              }
              if (careerWorkoutErgEnabledRef.current && !isTrainerConnectedNow) {
                const desiredVirtualErgW =
                  wSample && !wSample.isComplete
                    ? wSample.targetWatts
                    : manualErgWattsRef.current;
                if (simTargetWattsRef.current !== desiredVirtualErgW) {
                  simTargetWattsRef.current = desiredVirtualErgW;
                }
              }
              let liveReconStep: ReconStepSample | null = null;
              if (activeCareerSess.type === 'recon' && careerTrainingTrackerRef.current) {
                liveReconStep = sampleReconSweetSpotAtTime(
                  careerTrainingTrackerRef.current.elapsedSeconds,
                  activeCareerSess.referenceCpWatts
                );
                careerReconStepRef.current = liveReconStep;
                if (careerBotErgStateRef.current) {
                  const desiredReconW = clampBotErgTargetWatts(liveReconStep.targetWatts);
                  if (careerBotErgStateRef.current.targetWatts !== desiredReconW) {
                    careerBotErgStateRef.current = setBotErgTargetWatts(
                      careerBotErgStateRef.current,
                      desiredReconW
                    );
                  }
                }
              }
              const dynamicTargetBand = liveReconStep
                ? {
                    targetWatts: liveReconStep.targetWatts,
                    minWatts: liveReconStep.minWatts,
                    maxWatts: liveReconStep.maxWatts,
                    minPctCp: liveReconStep.minPctCp,
                    maxPctCp: liveReconStep.maxPctCp,
                  }
                : resolveDynamicTrainingTarget({
                    type: activeCareerSess.type,
                    referenceCpWatts: activeCareerSess.referenceCpWatts,
                    controlMode: trainingControlModeRef.current,
                    manualErgWatts: manualErgWattsRef.current,
                    botErgTargetWatts: careerBotErgStateRef.current?.targetWatts ?? null,
                    botErgWorkoutOffsetWatts: 0,
                    workoutSample: wSample,
                  });
              const { powerWatts: liveRefWatts, targetPullWatts: liveTargetPullWatts } =
                resolveTrainingSampleWatts({
                  smartTrainerMode: isTrainerConnectedNow,
                  realTrainerWatts: simPlayerForPull.realTrainerWatts,
                  rawBleWatts: bleStateRef.current.rawPowerWatts,
                  simProWatts: simPlayerForPull.power || 0,
                  targetRealWatts: simMeter?.targetRealWatts,
                  targetProWatts: simMeter?.targetProWatts,
                  workoutTargetWatts: dynamicTargetBand
                    ? dynamicTargetBand.targetWatts
                    : wSample
                      ? wSample.targetWatts
                      : undefined,
                });
              careerTrainingTrackerRef.current = stepTrainingTracker(
                careerTrainingTrackerRef.current,
                {
                  powerWatts: liveRefWatts,
                  isOnFront: Boolean(isFront),
                  isDrafting: Boolean(draftEff > 0.15),
                  draftEfficiency: draftEff,
                  gapToGroupMeters: pGap,
                  gradePct: activeSector?.avgGradient ?? 0,
                  targetPullWatts: liveTargetPullWatts,
                  ...(liveReconStep
                    ? { stepId: liveReconStep.stepId }
                    : wSample
                      ? {
                          isWarmup: wSample.isWarmupOrCooldown,
                          stepId: wSample.activeStep?.id,
                        }
                      : {}),
                  ...(dynamicTargetBand
                    ? {
                        activeIntervalTarget: {
                          minPctCp: dynamicTargetBand.minPctCp,
                          maxPctCp: dynamicTargetBand.maxPctCp,
                        },
                      }
                    : {}),
                },
                simDt
              );

              if (careerBotErgStateRef.current) {
                const aiPackRiders = riders.filter((r) => !r.isPlayer && !r.hasFinished);
                let packFrontDist = simPlayerForPull.distance;
                let packRearDist = simPlayerForPull.distance;
                if (aiPackRiders.length > 0) {
                  packFrontDist = -Infinity;
                  packRearDist = Infinity;
                  for (let k = 0; k < aiPackRiders.length; k++) {
                    const d = aiPackRiders[k].distance;
                    if (d > packFrontDist) packFrontDist = d;
                    if (d < packRearDist) packRearDist = d;
                  }
                }
                const gapAheadOfPackMeters = Math.max(0, simPlayerForPull.distance - packFrontDist);
                const gapBehindPackMeters = Math.max(0, packRearDist - simPlayerForPull.distance);
                careerBotErgStateRef.current = stepBotErgController(
                  careerBotErgStateRef.current,
                  {
                    rawWatts: liveRefWatts,
                    gapAheadOfPackMeters,
                    gapBehindPackMeters,
                    isOnFront: Boolean(isFront),
                    isDrafting: Boolean(draftEff > 0.15),
                    ftmsErgActive: careerWorkoutErgEnabledRef.current,
                  },
                  simDt
                );
              }
            } else if (activeCareerSess?.kind === 'race' && careerDsTrackerRef.current) {
              const playerGroupIdx = groups.findIndex((g) =>
                g.riderIds.includes(simPlayerForPull.id)
              );
              const myGroup = playerGroupIdx >= 0 ? groups[playerGroupIdx] : null;
              const desiredLeaderRole = careerDsTrackerRef.current.protectedLeaderRole;
              const leaderRider = resolveProtectedLeaderRider(
                riders,
                simPlayerForPull.team,
                careerDsTrackerRef.current.protectedLeaderId,
                desiredLeaderRole
              );
              if (leaderRider && !careerDsTrackerRef.current.protectedLeaderId) {
                careerDsTrackerRef.current = {
                  ...careerDsTrackerRef.current,
                  protectedLeaderId: leaderRider.id,
                };
              }
              simPlayerForPull.careerProtectedLeaderId = leaderRider?.id ?? null;
              simPlayerForPull.careerFreeRoleUnlocked = Boolean(
                careerDsTrackerRef.current.freeRoleUnlocked
              );
              const pivotTargetLeader =
                simDomestiqueDsOrder?.targetLeaderId
                  ? riders.find((r) => r.id === simDomestiqueDsOrder.targetLeaderId && !r.hasFinished)
                  : undefined;
              const gradingLeaderRider = pivotTargetLeader ?? leaderRider;
              const leaderGroupIdx = gradingLeaderRider
                ? groups.findIndex((g) => g.riderIds.includes(gradingLeaderRider.id))
                : -1;
              const gapToLeader = gradingLeaderRider
                ? Math.abs(simPlayerForPull.distance - gradingLeaderRider.distance)
                : undefined;
              const inSameGroupAsProtectedLeader = Boolean(
                gradingLeaderRider &&
                  ((playerGroupIdx >= 0 && leaderGroupIdx === playerGroupIdx) ||
                    (gapToLeader !== undefined && gapToLeader <= PROTECT_STEADY_MAX_GAP_METERS))
              );
              const distRemainingKm = Math.max(
                0,
                (liveRoute.totalDistanceKm * 1000 - simPlayerForPull.distance) / 1000
              );
              const leaderBehindM = gradingLeaderRider
                ? simPlayerForPull.distance - gradingLeaderRider.distance
                : -1;
              const playerLane = simPlayerForPull.lane3dM ?? 0;
              const leaderLane = gradingLeaderRider?.lane3dM ?? 0;
              const protectedLeaderInPlayerDraft = Boolean(
                inSameGroupAsProtectedLeader &&
                  gradingLeaderRider &&
                  leaderBehindM >= 0.4 &&
                  leaderBehindM <= PROTECT_GAIN_MAX_GAP_METERS &&
                  (gradingLeaderRider.wheelLockLeaderId === simPlayerForPull.id ||
                    (Math.abs(playerLane - leaderLane) <= 1.05 &&
                      (gradingLeaderRider.draftBenefit ?? 0) >= 0.12))
              );
              const leaderCracked = Boolean(
                leaderRider &&
                  distRemainingKm <= 15 &&
                  leaderRider.distance < simPlayerForPull.distance - 220
              );
              let protectedLeaderRank: number | undefined;
              if (leaderRider) {
                if (leaderRider.hasFinished) {
                  protectedLeaderRank = simRef.current.finishers.find(
                    (f) => f.riderId === leaderRider.id
                  )?.rank;
                } else {
                  let aheadCount = 0;
                  for (const r of riders) {
                    if (r.id === leaderRider.id) continue;
                    if (r.hasFinished || r.distance > leaderRider.distance) {
                      aheadCount += 1;
                    }
                  }
                  protectedLeaderRank = aheadCount + 1;
                }
              }
              const totalActiveRiders = Math.max(
                1,
                riders.reduce((cnt, r) => cnt + (r.hasFinished ? 0 : 1), 0)
              );
              const largestGroupSize = groups.reduce(
                (maxLen, g) => Math.max(maxLen, g.riderIds.length),
                0
              );
              const gapToNextGroupMeters =
                groups.length > 1
                  ? Math.max(0, groups[0].leadDistance - groups[1].leadDistance)
                  : 0;
              const maxBreakSize = Math.min(
                12,
                Math.max(6, Math.floor(totalActiveRiders * 0.22))
              );
              const inBreakaway = Boolean(
                playerGroupIdx === 0 &&
                  groups.length > 1 &&
                  groups[0].riderIds.length <= maxBreakSize &&
                  (groups[0].riderIds.length < largestGroupSize || gapToNextGroupMeters >= 15)
              );
              const gapToBreakawayMeters =
                groups.length > 1 &&
                playerGroupIdx > 0 &&
                groups[0].riderIds.length <= maxBreakSize
                  ? Math.max(0, groups[0].leadDistance - simPlayerForPull.distance)
                  : undefined;
              const distFromGroupFrontM = myGroup
                ? Math.max(0, myGroup.leadDistance - simPlayerForPull.distance)
                : 999;
              const playerDraftEff = Math.max(
                0,
                Math.min(1, simPlayerForPull.draftBenefit || 0)
              );
              const isFrontOfGroupPuller = Boolean(
                myGroup && distFromGroupFrontM <= 2.5 && playerDraftEff < 0.25
              );
              const inFrontPullingQueue = Boolean(
                myGroup &&
                  (distFromGroupFrontM <= 15.0 ||
                    simPlayerForPull.pacelinePhase === 'rotating-off' ||
                    simPlayerForPull.chaseStatus === 'PEELING_OFF')
              );
              const activePlayerTrain = simPlayerForPull.team
                ? simRef.current.sprintTrainState.activeTrains[simPlayerForPull.team]
                : undefined;
              const trainSlotIdxRaw = activePlayerTrain
                ? activePlayerTrain.riderIds.indexOf(simPlayerForPull.id)
                : -1;
              const trainSlotIndex = trainSlotIdxRaw >= 0 ? trainSlotIdxRaw : null;
              const isPeelingOffTrain = simPlayerForPull.sprintTrainStatus === 'PEELING_OFF';
              let gapToMarkedRivalMeters: number | undefined;
              const currentJob = careerDsTrackerRef.current.stageJob;
              if (currentJob === 'mark-gc' || currentJob === 'mark-kom') {
                const markedRivals = riders.filter(
                  (other) => !other.hasFinished && isMarkedRivalForJob(simPlayerForPull, other)
                );
                if (markedRivals.length > 0) {
                  const targetRival =
                    markedRivals.find(
                      (r) =>
                        (r.targetRole === 'attack' || r.targetRole === 'bridge') &&
                        r.distance >= simPlayerForPull.distance - 8
                    ) ??
                    [...markedRivals].sort((a, b) =>
                      currentJob === 'mark-gc'
                        ? (a.gcRank ?? 999) - (b.gcRank ?? 999) || (b.rating ?? 0) - (a.rating ?? 0)
                        : (a.komRank ?? 999) - (b.komRank ?? 999) || (b.rating ?? 0) - (a.rating ?? 0)
                    )[0];
                  if (targetRival) {
                    gapToMarkedRivalMeters = Math.abs(
                      simPlayerForPull.distance - targetRival.distance
                    );
                  }
                }
              }
              const liveGradePct =
                (simPlayerForPull.currentGradient ??
                  getGradientAtDistance(simPlayerForPull.distance)) *
                100;
              const wasDutyReleased = careerDsTrackerRef.current.dutyReleased;
              careerDsTrackerRef.current = stepDsExecutionTracker(
                careerDsTrackerRef.current,
                {
                  powerWatts: simPlayerForPull.power || 0,
                  distanceRemainingKm: distRemainingKm,
                  distanceCompletedKm: simPlayerForPull.distance / 1000,
                  wPrimeFraction:
                    simPlayerForPull.wPrimeMax && simPlayerForPull.wPrimeMax > 0
                      ? simPlayerForPull.wPrimeBal / simPlayerForPull.wPrimeMax
                      : 1,
                  draftEfficiency: playerDraftEff,
                  gradePct: liveGradePct,
                  isNeutralized: isNeutralizedNow,
                  activeTeamOrder: playerTeamOrderRef.current,
                  activeDsOrder: simDomestiqueDsOrder
                    ? {
                        id: simDomestiqueDsOrder.id,
                        targetRole: simDomestiqueDsOrder.targetRole,
                        showWattMeter: simDomestiqueDsOrder.showWattMeter,
                        targetWatts: simDomestiqueDsOrder.targetWatts,
                        pctCp: simDomestiqueDsOrder.pctCp,
                        urgency: simDomestiqueDsOrder.urgency,
                        targetLeaderId: simDomestiqueDsOrder.targetLeaderId,
                        isPivot: simDomestiqueDsOrder.isPivot,
                      }
                    : null,
                  activeTrainMode: activePlayerTrain?.trainMode ?? null,
                  inTrain: Boolean(
                    simPlayerForPull.sprintTrainStatus &&
                      simPlayerForPull.sprintTrainStatus !== 'IDLE' &&
                      !isPeelingOffTrain
                  ),
                  trainSlotIndex,
                  isPeelingOffTrain,
                  inBreakaway,
                  isAttackingOrOffFront:
                    simPlayerForPull.targetRole === 'attack' ||
                    simPlayerForPull.targetRole === 'bridge',
                  isFrontOfGroupPuller,
                  inFrontPullingQueue,
                  gapToProtectedLeaderMeters: gapToLeader,
                  aheadOfProtectedLeader: Boolean(
                    gradingLeaderRider && simPlayerForPull.distance >= gradingLeaderRider.distance
                  ),
                  inSameGroupAsProtectedLeader,
                  protectedLeaderInPlayerDraft,
                  isPilotingLeader: Boolean(
                    domestiquePilotStateRef.current.active &&
                      simPlayerForPull.pilotedLeaderId != null &&
                      (!gradingLeaderRider || simPlayerForPull.pilotedLeaderId === gradingLeaderRider.id)
                  ),
                  protectedLeaderActive: Boolean(leaderRider && !leaderRider.hasFinished),
                  protectedLeaderCracked: leaderCracked,
                  protectedLeaderRank,
                  gapToMarkedRivalMeters,
                  gapToBreakawayMeters,
                  gapToNextGroupMeters:
                    playerGroupIdx > 0 && groups[playerGroupIdx - 1]
                      ? Math.max(0, groups[playerGroupIdx - 1].leadDistance - simPlayerForPull.distance)
                      : undefined,
                },
                simDt
              );
              if (!wasDutyReleased && careerDsTrackerRef.current.dutyReleased) {
                const lockedPct = Math.round(
                  careerDsTrackerRef.current.lockedDomestiqueScore ??
                    careerDsTrackerRef.current.domestiqueScore
                );
                const landmarkText =
                  careerDsTrackerRef.current.releaseLandmarkLabel ||
                  `${(simPlayerForPull.distance / 1000).toFixed(1)} km`;
                const leaderDisplay = leaderRider
                  ? getRiderLastName(leaderRider.name)
                  : careerDsTrackerRef.current.protectedLeaderLabel;
                pushSimCommentary(
                  {
                    id: `c-ds-release-${Date.now()}`,
                    timestampSec: simRef.current.elapsedSeconds,
                    distanceKm: Math.round((simPlayerForPull.distance / 1000) * 10) / 10,
                    message: `📻 DS Radio: Duty complete at ${landmarkText} — Domestique score locked at ${lockedPct}%! Stay with ${leaderDisplay} to earn Overtime Bonus Flex XP & DS Trust.`,
                    importance: 'finish',
                  },
                  true
                );
                soundManager.playClick();
              }
            } else {
              simPlayerForPull.careerProtectedLeaderId = null;
              simPlayerForPull.careerFreeRoleUnlocked = false;
            }
          }

          let escortTargetsById: Map<string, WorkoutEscortTeammateTarget> | null = null;
          if (isCareerEscortActive && careerEscortStateRef.current && simPlayerForPull) {
            const activeCareerSess = activeCareerSessionRef.current;
            const wSample = careerWorkoutSampleRef.current;
            const trainingType =
              activeCareerSess?.kind === 'training' ? activeCareerSess.type : 'intervals_threshold';
            const fallbackBand = getTrainingZoneBand(trainingType);
            const escortTargetPctCp = wSample
              ? wSample.targetPctCp
              : (fallbackBand.minPctCp + fallbackBand.maxPctCp) / 2;
            const escortIsWarmupOrCooldown = wSample
              ? wSample.isWarmupOrCooldown || wSample.isComplete
              : (careerTrainingTrackerRef.current?.elapsedSeconds ?? 0) < TRAINING_WARMUP_SECONDS;
            const activeMates = riders.filter((r) => !r.isPlayer && !r.hasFinished);
            const escortStep = stepWorkoutEscort(
              careerEscortStateRef.current,
              {
                playerPosMeters: simPlayerForPull.distance,
                playerSpeedMps: simPlayerForPull.speed,
                targetPctCp: escortTargetPctCp,
                isWarmupOrCooldown: escortIsWarmupOrCooldown,
                teammateIds: activeMates.map((m) => m.id),
                currentTeammates: activeMates.map((m) => ({
                  id: m.id,
                  posMeters: m.distance,
                  speedMps: m.speed,
                  laneOffset: m.escortLaneTargetM ?? m.lane3dM ?? 0,
                })),
              },
              simDt
            );
            careerEscortStateRef.current = escortStep.state;
            careerEscortModeRef.current = escortStep.formationMode;
            escortTargetsById = new Map(escortStep.targets.map((t) => [t.id, t]));
            simPlayerForPull.escortLaneTargetM = null;
            simPlayerForPull.chaingangPhase = undefined;
          } else if (simPlayerForPull && simPlayerForPull.escortLaneTargetM !== null) {
            simPlayerForPull.escortLaneTargetM = null;
          }

          if (isBotErgRacePackActive && simPlayerForPull && careerBotErgStateRef.current) {
            const botErgState = careerBotErgStateRef.current;
            const aiPeers = riders.filter((r) => !r.isPlayer && !r.hasFinished);
            const avgAiCp =
              aiPeers.length > 0
                ? aiPeers.reduce((s, r) => s + (r.criticalPower || 360), 0) / aiPeers.length
                : simPlayerForPull.criticalPower || 360;
            const cpRatio =
              (simPlayerForPull.criticalPower || 360) / Math.max(100, avgAiCp);
            const basePctCp =
              botErgState.enabled && !careerWorkoutErgEnabledRef.current
                ? botErgState.recommendedBotBasePctCp
                : botErgState.targetPctCp;
            const effectiveBotErgPctCp = Math.max(
              0.28,
              Math.min(1.65, basePctCp * cpRatio)
            );
            for (const r of riders) {
              r.botErgRacePackMode = true;
              r.chaingangPhase = undefined;
              r.pacelinePhase = undefined;
              r.pacelineLaneTargetM = undefined;
              r.pacelineRotationState = undefined;
              r.escortLaneTargetM = undefined;
              r.botErgTargetPctCp = r.isPlayer ? undefined : effectiveBotErgPctCp;
            }
          } else {
            for (const r of riders) {
              if (r.botErgRacePackMode) {
                r.botErgRacePackMode = false;
                r.botErgTargetPctCp = undefined;
                r.botErgClockSec = undefined;
                r.botErgTargetDepthM = undefined;
              }
            }
          }

          const isConveyorNow =
            isGroupRideNow &&
            !isCareerEscortActive &&
            !isBotErgRacePackActive &&
            isChaingangField(riders);
          if (isConveyorNow) {
            const isPacelineConveyorNow = isTrainingPacelineState(simRef.current.chaingangState);
            const activeCareerWorkoutSample =
              activeCareerSessionRef.current?.kind === 'training' &&
              activeCareerSessionRef.current.structuredWorkout
                ? careerWorkoutSampleRef.current
                : null;
            const effectiveTargetPctCpOverride =
              activeCareerWorkoutSample && !activeCareerWorkoutSample.isComplete
                ? activeCareerWorkoutSample.targetPctCp
                : undefined;
            const cgStep = stepChaingangGroup({
              riders,
              groups,
              prevState: simRef.current.chaingangState,
              intensity: chaingangIntensityRef.current,
              dtSeconds: simDt,
              style: isPacelineConveyorNow ? 'paceline' : 'chaingang',
              pacelineOrder: playerTeamOrderRef.current,
              pullDurationSec: groupRidePullDurationRef.current,
              ...(typeof effectiveTargetPctCpOverride === 'number'
                ? { targetPctCpOverride: effectiveTargetPctCpOverride }
                : {}),
            });
            simRef.current.chaingangState = cgStep.state;
            for (const g of groups) {
              g.chaingangState = cgStep.state;
            }
            if (cgStep.justStartedRegroup) {
              pushSimCommentary({
                id: `cg-regroup-start-${Math.round(simRef.current.elapsedSeconds)}`,
                timestampSec: simRef.current.elapsedSeconds,
                distanceKm: riders[0].distance / 1000,
                message: '🔄 Group separated >20s — Gentle Regroup active! Front easing to Z1 until rejoined.',
                importance: 'climb',
              });
            } else if (cgStep.justResolvedRegroup) {
              pushSimCommentary({
                id: `cg-regroup-done-${Math.round(simRef.current.elapsedSeconds)}`,
                timestampSec: simRef.current.elapsedSeconds,
                distanceKm: riders[0].distance / 1000,
                message: isPacelineConveyorNow
                  ? '✅ Group reunited — Resuming Paceline rotation!'
                  : '✅ Group reunited — Resuming Chaingang rotation!',
                importance: 'normal',
              });
            }
          } else if (isGroupRideNow) {
            const isGroupRideRegroup = Boolean(riders[0]?.groupRideRegroupActive);
            if (!wasGroupRideRegroup && isGroupRideRegroup) {
              pushSimCommentary({
                id: `group-regroup-start-${Math.round(simRef.current.elapsedSeconds)}`,
                timestampSec: simRef.current.elapsedSeconds,
                distanceKm: riders[0].distance / 1000,
                message: '🔄 Groups split >30s — Regroup Mode active! Front group waiting in Z1, chasing riders pushing Z4.',
                importance: 'climb',
              });
            } else if (wasGroupRideRegroup && !isGroupRideRegroup) {
              pushSimCommentary({
                id: `group-regroup-done-${Math.round(simRef.current.elapsedSeconds)}`,
                timestampSec: simRef.current.elapsedSeconds,
                distanceKm: riders[0].distance / 1000,
                message: '✅ Group reunited — Regroup complete, resuming training paceline!',
                importance: 'normal',
              });
            }
          }
          if (isNeutralizedNow || isGroupRideNow) {
            for (const g of groups) g.harmony = 100;
            for (const r of riders) r.harmony = 100;
          }
          updateTacticalLanes(riders, groups);
          const groupLookup = getPelotonGroupLookup(riders, groups);

          if (!isNeutralizedNow && !isGroupRideNow) {
            if (!simRef.current.pelotonChaseRadioState) {
              simRef.current.pelotonChaseRadioState = createPelotonChaseRadioState();
            }
            const chaseRadioEvt = evaluatePelotonChaseRadioUpdate({
              groups,
              allRiders: riders,
              elapsedSeconds: simRef.current.elapsedSeconds,
              totalDistanceKm: liveRoute.totalDistanceKm,
              state: simRef.current.pelotonChaseRadioState,
              allowUserTeamAutoCoalition: !hasExplicitPlayerTeamOrderRef.current,
            });
            if (chaseRadioEvt) {
              pushSimCommentary(chaseRadioEvt, true);
              if (chaseRadioEvt.importance === 'attack') {
                soundManager.playClick();
              }
            }
          }

          const passReactionEvents =
            isNeutralizedNow || isGroupRideNow
              ? []
              : evaluateGroupAttackPasses(
                  riders,
                  groups,
                  simDt,
                  liveRoute.totalDistanceKm
                );
          if (passReactionEvents.length > 0) {
            const lastPassSec = simRef.current.lastPassCommentaryTime ?? -999;
            if (simRef.current.elapsedSeconds - lastPassSec > 6.0 || simRef.current.elapsedSeconds < lastPassSec) {
              simRef.current.lastPassCommentaryTime = simRef.current.elapsedSeconds;
              const firstEvt = passReactionEvents[0];
              const reactors = passReactionEvents
                .map((e) => e.reactorName.split(' ').slice(-1)[0])
                .slice(0, 2);
              const attackerRider = groupLookup.riderById.get(firstEvt.attackerId);
              pushSimCommentary({
                id: `pass-react-${firstEvt.attackerId}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                timestampSec: simRef.current.elapsedSeconds,
                distanceKm: (attackerRider?.distance ?? riders[0].distance) / 1000,
                message: firstEvt.isDangerous
                  ? `🎯 ${reactors.join(' & ')} ${reactors.length > 1 ? 'react' : 'reacts'} as ${firstEvt.attackerName} surges past!`
                  : `⚡ ${reactors.join(' & ')} ${reactors.length > 1 ? 'jump' : 'jumps'} across as ${firstEvt.attackerName} rides past!`,
                importance: 'attack',
              });
            }
          }
          simRef.current.groups = groups;

          // Check for collapsed group harmony (<= 5 pts) in multi-rider group and announce commentary alert
          const activePlayerForHarmony = riders.find((r) => r.isPlayer);
          const playerGroupIdx = activePlayerForHarmony
            ? groupLookup.groupIdxByRiderId.get(activePlayerForHarmony.id)
            : undefined;
          const playerGroup = playerGroupIdx !== undefined ? groups[playerGroupIdx] : undefined;
          if (!isNeutralizedNow && !isGroupRideNow && playerGroup && playerGroup.riderIds.length > 2 && (playerGroup.harmony ?? 100) <= 5) {
            if (simRef.current.elapsedSeconds - (simRef.current.lastHarmonyZeroTime ?? -999) > 25.0) {
              simRef.current.lastHarmonyZeroTime = simRef.current.elapsedSeconds;
              soundManager.playWarningBeep();
              pushSimCommentary({
                id: `harmony-collapse-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                timestampSec: simRef.current.elapsedSeconds,
                distanceKm: riders[0].distance / 1000,
                message: '⚠️ Group harmony has collapsed to 0%! Working riders are furious and looking to attack!',
                importance: 'warning',
              });
            }
          }

          // 2A. Snapshot distances and compute Smart Trainer / AI tactical power & role decisions
          // (All riders observe consistent pre-step distances before physics integration in 2B)
          const prevDistances: Record<string, number> = {};
          const riderSectors = new Array<ReturnType<typeof getSectorAtDistance>>(riders.length);
          for (let rIdx = 0; rIdx < riders.length; rIdx++) {
            const r = riders[rIdx];
            prevDistances[r.id] = r.distance;
            riderSectors[rIdx] = getSectorAtDistance(r.distance);
          }

          // Evaluate coupled racing-line effective curvature, physics-based corner speed limits,
          // longitudinal pack accordion braking, and progressive feathered brake deceleration.
          if (!corneringSolverRef.current) {
            corneringSolverRef.current = new CorneringPhysicsSolver();
          }
          const corneringSolver = corneringSolverRef.current;
          const active3DRenderer = threeRendererRef.current;
          const activeCourseSpline = active3DRenderer?.getCourseSpline() ?? null;
          if (active3DRenderer && activeCourseSpline) {
            const focusRiderForCorner =
              riders.find((r) => r.id === selectedRiderIdRef.current) ??
              riders.find((r) => r.isPlayer);
            corneringSolver.evaluateRiders({
              riders,
              spline: activeCourseSpline,
              getRoadTypeAtDistance: (dM) => getSectorAtDistance(dM).roadType,
              isWetRoad: active3DRenderer.isRoadWet(),
              focusDistM: focusRiderForCorner?.distance,
              lowQuality: active3DRenderer.getGraphicsPreset() === 'low',
              dtSeconds: simDt,
            });
          } else {
            corneringSolver.clearRiders(riders);
          }

          // Merge hold-B progressive feathered manual braking with automatic corner braking
          let manualPlayerBrakeDecelMps2 = 0;
          for (let rIdx = 0; rIdx < riders.length; rIdx++) {
            const r = riders[rIdx];
            if (r.isPlayer) {
              const manualBrake = stepManualFeatheredBrake(
                manualBrakeStateRef.current,
                simDt,
                r.speed,
                Boolean(r.hasFinished)
              );
              const mergedBrake = mergeManualAndCornerBrake({
                cornerDecelMps2: corneringSolver.getBrakeDecelAt(rIdx),
                cornerIntensity: r.brakeIntensity ?? 0,
                cornerIsBraking: Boolean(r.isBraking),
                manualBrake,
              });
              r.isBraking = mergedBrake.isBraking;
              r.brakeIntensity = mergedBrake.brakeIntensity;
              r.isManualBraking = manualBrake.isActive;
              r.manualBrakeLevel = manualBrake.normalizedLevel;
              manualPlayerBrakeDecelMps2 = manualBrake.decelMps2;
            } else if (r.isManualBraking) {
              r.isManualBraking = false;
              r.manualBrakeLevel = 0;
            }
          }

          // Evaluate symmetric rear-of-pack Accordion Tax (with recent corner-braking double-penalty guard)
          updatePelotonAccordionTax(riders, simDt);

          for (let rIdx = 0; rIdx < riders.length; rIdx++) {
            const rider = riders[rIdx];
            const currentSector = riderSectors[rIdx];
            rider.currentGradient = getGradientAtDistance(rider.distance);
            rider.currentCrr = getCrrForRoadType(currentSector.roadType);

            if (rider.isPlayer && simRef.current.activeSectorId !== currentSector.id) {
              simRef.current.activeSectorId = currentSector.id;
            }

            const isTrainerRiderNow = Boolean(rider.isPlayer && isTrainerConnectedNow);

            if (rider.hasFinished) {
              // Post-finish smooth rollout: coast down calmly from finish speed without re-triggering
              // AI final-km sprint logic or abrupt stop-and-restart spikes.
              rider.sprintElapsedSeconds = 0;
              rider.isMovingUp = false;
              rider.posture = 'hoods';
              rider.targetRole = 'recover';
              rider.targetPower =
                rider.currentGradient < -0.015 || rider.speed > 10.5 ? 0 : 85;
              const finishRamp =
                (rider.targetPower - rider.power) * Math.min(1.0, 3.5 * simDt);
              rider.power =
                rider.targetPower === 0 && rider.power < 4
                  ? 0
                  : Math.max(0, rider.power + finishRamp);
            } else if (isTrainerRiderNow) {
              const trainerProfile = userPowerProfileRef.current;
              const liveBle = bleStateRef.current;

              rider.isTrainerControlled = true;
              const rawInputWatts = Math.max(0, Math.round(liveBle.rawPowerWatts));

              const sampleNowMs = performance.now();
              powerSamplesRef.current.push({ timestampMs: sampleNowMs, watts: rawInputWatts });
              if (powerSamplesRef.current.length > 240) {
                const cutoffMs = sampleNowMs - 4500;
                powerSamplesRef.current = powerSamplesRef.current.filter(
                  (s) => s.timestampMs >= cutoffMs
                );
              }

              // Instantaneous trainer watts drive physics, scaling, drafting & attacks with zero delay
              rider.realTrainerWatts = rawInputWatts;

              const scaledProWatts = scaleRealWattsToPro(rawInputWatts, trainerProfile, {
                criticalPower: rider.criticalPower,
                maxSprintPower: rider.maxSprintPower,
                wPrimeMax: rider.wPrimeMax,
              });

              // Display-only 3s rolling average for HUD readability (never delays physics)
              const hudDisplayRealWatts3s = computeSmoothedPower(
                powerSamplesRef.current,
                sampleNowMs,
                3
              );
              rider.hudRealTrainerWatts3s = hudDisplayRealWatts3s;
              rider.hudProWatts3s = scaleRealWattsToPro(hudDisplayRealWatts3s, trainerProfile, {
                criticalPower: rider.criticalPower,
                maxSprintPower: rider.maxSprintPower,
                wPrimeMax: rider.wPrimeMax,
              });

              const trainerGrpIdx = groupLookup.groupIdxByRiderId.get(rider.id);
              const trainerGrp = trainerGrpIdx !== undefined ? groups[trainerGrpIdx] : undefined;
              const trainerGrpRiders = trainerGrp
                ? riders.filter((r) => !r.hasFinished && trainerGrp.riderIds.includes(r.id))
                : [];
              const hasTrainerGapOffFront = hasPlayerOpenedAttackGapOffFront(
                rider,
                trainerGrpRiders
              );
              const isTrainerSurgingBreakRotate =
                !isGroupRideNow && scaledProWatts >= rider.criticalPower * 1.28;
              const isTrainerAttacking =
                isTrainerSurgingBreakRotate && hasTrainerGapOffFront;
              if (isTrainerSurgingBreakRotate && rider.pacelinePhase === 'rotating-off') {
                clearRotateOffState(rider, 'following');
              }

              const isTrainerRotatingOff =
                rider.pacelinePhase === 'rotating-off' && !isTrainerSurgingBreakRotate;
              const isTrainerMovingUp =
                !isGroupRideNow &&
                !isTrainerRotatingOff &&
                !isTrainerAttacking &&
                scaledProWatts >= rider.criticalPower * PLAYER_MOVING_UP_CP_RATIO;
              rider.isMovingUp = isTrainerMovingUp;

              let effectiveTrainerProWatts = scaledProWatts;
              if (isTrainerRotatingOff) {
                const liveTarget =
                  (rider.rotateOffTargetRiderId
                    ? trainerGrpRiders.find((r) => r.id === rider.rotateOffTargetRiderId)
                    : null) ??
                  findRotateOffSlotTargetRider(rider, trainerGrpRiders, isGroupRideNow).targetRider;
                const grpRefSpeed =
                  trainerGrpRiders.length > 0
                    ? trainerGrpRiders.reduce((s, r) => s + r.speed, 0) / trainerGrpRiders.length
                    : rider.speed;
                const rotPlan = computeRotateOffSpeedPlan(rider, liveTarget, grpRefSpeed);
                effectiveTrainerProWatts = rotPlan.targetWatts;
              }

              rider.targetPower = effectiveTrainerProWatts;
              rider.sprintElapsedSeconds = 0;

              if ((rider.attackCooldown ?? 0) > 0) {
                rider.attackCooldown = Math.max(0, (rider.attackCooldown ?? 0) - simDt);
              }

              if (isTrainerRotatingOff) {
                rider.targetRole = 'draft';
              } else if (isTrainerAttacking) {
                rider.targetRole = 'attack';
                rider.attackReactionTargetId = undefined;
              } else if (
                isTrainerMovingUp ||
                scaledProWatts >= rider.criticalPower * 0.88 ||
                isGroupRideNow
              ) {
                rider.targetRole = 'pull';
              } else {
                rider.targetRole = 'draft';
              }

              const trainerAttackGate = stepPlayerAttackAnnounceGate(
                playerAttackAnnounceGateRef.current,
                {
                  isAttacking: !isGroupRideNow && rider.targetRole === 'attack',
                  dtSeconds: simDt,
                  attackCooldownSec: rider.attackCooldown ?? 0,
                }
              );
              playerAttackAnnounceGateRef.current = trainerAttackGate.nextState;
              if (trainerAttackGate.shouldAnnounce) {
                rider.attackCooldown = 20;
                soundManager.playAttackChime();
                pushSimCommentary({
                  id: `attack-${rider.id}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: rider.distance / 1000,
                  message: `⚡ You surged to ${Math.round(scaledProWatts)}W! Attacking off the front!`,
                  importance: 'attack',
                });
              }

              // Posture driven by instantaneous scaled effort & road gradient
              if (isTrainerRotatingOff) {
                rider.posture = 'hoods';
              } else if (rawInputWatts <= 5 && rider.currentGradient < -0.03) {
                rider.posture = 'super-tuck';
              } else if (
                rider.currentGradient < -0.03 &&
                rider.speed > 13.5 &&
                scaledProWatts <= rider.criticalPower * 0.85
              ) {
                rider.posture = 'aero-tuck';
              } else if (
                rider.currentGradient > 0.08 ||
                scaledProWatts >= rider.maxSprintPower * 0.85
              ) {
                rider.posture = 'standing';
              } else if (scaledProWatts >= rider.criticalPower * 1.15 || rider.speed > 13.0) {
                rider.posture = 'drops';
              } else {
                rider.posture = 'hoods';
              }

              // Apply instantaneous trainer watts directly to rider power (no ramp delay during normal riding)
              if (isTrainerRotatingOff) {
                const powerStep =
                  (effectiveTrainerProWatts - rider.power) * Math.min(1.0, 10.0 * simDt);
                rider.power =
                  effectiveTrainerProWatts === 0 && rider.power < 4
                    ? 0
                    : Math.max(0, rider.power + powerStep);
              } else {
                rider.power = Math.max(0, effectiveTrainerProWatts);
              }

              simRef.current.tacticalStatusText = isTrainerRotatingOff
                ? `Smart Trainer: ROTATING OFF · Auto-slotting (${Math.round(rider.power)}W Pro)`
                : isTrainerAttacking
                ? `Smart Trainer: ATTACKING · ${hudDisplayRealWatts3s}W You → ${Math.round(rider.hudProWatts3s ?? rider.power)}W Pro`
                : isTrainerMovingUp
                ? `Smart Trainer: MOVING UP · ${hudDisplayRealWatts3s}W You → ${Math.round(rider.hudProWatts3s ?? rider.power)}W Pro`
                : `Smart Trainer: ${hudDisplayRealWatts3s}W You → ${Math.round(rider.hudProWatts3s ?? rider.power)}W Pro`;

              // Send live Indoor Bike Simulation (FTMS 0x11 SIM Mode) parameters
              const drivetrain = buildDrivetrainScalingSummary(
                trainerProfile,
                rider,
                liveRoute
              );
              bluetoothCyclingManager.sendSimulationUpdate({
                gradeDecimal: rider.currentGradient,
                crr: getCrrForRoadType(currentSector.roadType),
                cdaBase: rider.cdaBase,
                posture: rider.posture,
                altitudeMeters: getElevationAtDistance(rider.distance, liveRoute),
                draftBenefit: rider.botErgRacePackMode ? 0 : rider.draftBenefit,
                surface: currentSector.roadType || 'tarmac',
                gradeScalePercent: trainerProfile.trainerDifficultyPercent,
                gearScaleFactor: drivetrain.gearScaleFactor,
                proGearingLabel: drivetrain.proGearing.label,
                userGearingLabel: drivetrain.userGearingLabel,
              });
            } else if (rider.isPlayer && simPowerModeRef.current === 'manual') {
              rider.isTrainerControlled = false;
              rider.realTrainerWatts = undefined;
              rider.hudRealTrainerWatts3s = undefined;
              rider.hudProWatts3s = undefined;
              rider.controlMode = 'manual';
              rider.sprintElapsedSeconds = 0;

              if ((rider.attackCooldown ?? 0) > 0) {
                rider.attackCooldown = Math.max(0, (rider.attackCooldown ?? 0) - simDt);
              }

              const manualGrpIdx = groupLookup.groupIdxByRiderId.get(rider.id);
              const manualGrp = manualGrpIdx !== undefined ? groups[manualGrpIdx] : undefined;
              const manualGrpRiders = manualGrp
                ? riders.filter((r) => !r.hasFinished && manualGrp.riderIds.includes(r.id))
                : [];
              const hasManualGapOffFront = hasPlayerOpenedAttackGapOffFront(
                rider,
                manualGrpRiders
              );

              const manualEval = resolveManualSimPower({
                requestedWatts: simTargetWattsRef.current,
                criticalPower: rider.criticalPower,
                maxSprintPower: rider.maxSprintPower,
                wPrimeBal: rider.wPrimeBal,
                glycogenPercent: rider.glycogenPercent,
                isBonked: rider.isBonked,
                gradient: rider.currentGradient,
                speedMps: rider.speed,
                isGroupRide: isGroupRideNow,
                hasGapOffFront: hasManualGapOffFront,
              });

              const isManualSurgingBreakRotate =
                !isGroupRideNow && manualEval.effectiveWatts >= rider.criticalPower * 1.28;
              if (isManualSurgingBreakRotate && rider.pacelinePhase === 'rotating-off') {
                clearRotateOffState(rider, 'following');
              }

              const isManualRotatingOff =
                rider.pacelinePhase === 'rotating-off' && !isManualSurgingBreakRotate;
              let effectiveManualWatts = manualEval.effectiveWatts;
              if (isManualRotatingOff) {
                const liveTarget =
                  (rider.rotateOffTargetRiderId
                    ? manualGrpRiders.find((r) => r.id === rider.rotateOffTargetRiderId)
                    : null) ??
                  findRotateOffSlotTargetRider(rider, manualGrpRiders, isGroupRideNow).targetRider;
                const grpRefSpeed =
                  manualGrpRiders.length > 0
                    ? manualGrpRiders.reduce((s, r) => s + r.speed, 0) / manualGrpRiders.length
                    : rider.speed;
                const rotPlan = computeRotateOffSpeedPlan(rider, liveTarget, grpRefSpeed);
                effectiveManualWatts = rotPlan.targetWatts;
              }

              rider.targetPower = effectiveManualWatts;
              rider.posture = isManualRotatingOff ? 'hoods' : manualEval.posture;

              rider.isMovingUp = !isManualRotatingOff && manualEval.isMovingUp;
              rider.targetRole = isManualRotatingOff ? 'draft' : manualEval.targetRole;
              if (rider.targetRole === 'attack') {
                rider.attackReactionTargetId = undefined;
              }
              const manualAttackGate = stepPlayerAttackAnnounceGate(
                playerAttackAnnounceGateRef.current,
                {
                  isAttacking: !isGroupRideNow && rider.targetRole === 'attack',
                  dtSeconds: simDt,
                  attackCooldownSec: rider.attackCooldown ?? 0,
                }
              );
              playerAttackAnnounceGateRef.current = manualAttackGate.nextState;
              if (manualAttackGate.shouldAnnounce) {
                rider.attackCooldown = 20;
                soundManager.playAttackChime();
                pushSimCommentary({
                  id: `attack-${rider.id}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: rider.distance / 1000,
                  message: `⚡ You surged to ${Math.round(manualEval.effectiveWatts)}W! Attacking off the front!`,
                  importance: 'attack',
                });
              }

              const isExitBoost =
                (rider.cornerExitBoostTimerSec ?? 0) > 0 ||
                (rider.cornerExitSurgeTimerSec ?? 0) > 0;
              const baseUnclampedManualW = Number.isFinite(rider.unclampedPowerWatts)
                ? rider.unclampedPowerWatts!
                : rider.power;
              const manualPowerStep =
                (effectiveManualWatts - baseUnclampedManualW) * Math.min(1.0, (isExitBoost ? 14.0 : 9.0) * simDt);
              const rampedUnclampedManualW =
                effectiveManualWatts === 0 && baseUnclampedManualW < 4
                  ? 0
                  : Math.max(0, baseUnclampedManualW + manualPowerStep);
              const wasManualGovernedOrBraking = Boolean(
                rider.isBlockedPowerGoverned ||
                  rider.isCornerCoasting ||
                  (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.05)
              );
              rider.unclampedPowerWatts = rampedUnclampedManualW;
              if (wasManualGovernedOrBraking) {
                const governedStep =
                  (rampedUnclampedManualW - rider.power) *
                  Math.min(1.0, (isExitBoost ? 14.0 : 9.0) * simDt);
                rider.power = Math.max(0, rider.power + governedStep);
              } else if (rider.power < rampedUnclampedManualW) {
                const recAlpha = 1 - Math.exp(-simDt / 0.25);
                rider.power += (rampedUnclampedManualW - rider.power) * recAlpha;
              } else {
                rider.power = rampedUnclampedManualW;
              }

              simRef.current.tacticalStatusText = isManualRotatingOff
                ? `Manual Sim (${effectiveSimSpeed}x): ROTATING OFF · ${Math.round(rider.power)}W`
                : manualEval.capReason === 'bonked'
                ? `Manual Sim (${effectiveSimSpeed}x): BONKED · ${Math.round(rider.power)}W`
                : manualEval.capReason === 'w-prime'
                ? `Manual Sim (${effectiveSimSpeed}x): W' CAP · ${Math.round(rider.power)}W`
                : rider.targetRole === 'attack'
                ? `Manual Sim (${effectiveSimSpeed}x): ATTACKING · ${Math.round(rider.power)}W`
                : rider.isMovingUp
                ? `Manual Sim (${effectiveSimSpeed}x): MOVING UP · ${Math.round(rider.power)}W`
                : `Manual Sim (${effectiveSimSpeed}x): ${Math.round(rider.power)}W (Tgt ${manualEval.requestedWatts}W)`;
            } else {
              rider.isTrainerControlled = false;
              rider.realTrainerWatts = undefined;
              rider.hudRealTrainerWatts3s = undefined;
              rider.hudProWatts3s = undefined;
              rider.isMovingUp = false;
              if (rider.isPlayer) {
                rider.controlMode = 'tactical';
                playerAttackAnnounceGateRef.current = createPlayerAttackAnnounceTracker();
              }
              const escortTarget = !rider.isPlayer ? escortTargetsById?.get(rider.id) : undefined;
              if (escortTarget) {
                rider.escortLaneTargetM = escortTarget.laneOffsetM;
                rider.chaingangPhase = undefined;
                rider.posture =
                  rider.currentGradient < -0.045 && rider.speed > 15.0
                    ? 'super-tuck'
                    : rider.currentGradient > 0.04
                      ? 'hoods'
                      : escortTarget.longOffsetM > 0
                        ? 'drops'
                        : 'hoods';
                rider.targetRole = escortTarget.longOffsetM > 0 ? 'pull' : 'draft';
                const totalMassKg = (rider.weightKg || 70) + (rider.bikeWeightKg || 8);
                const reqWatts = calculateRequiredPowerForSpeed({
                  currentSpeedMps: rider.speed,
                  targetSpeedMps: escortTarget.targetSpeedMps,
                  totalMassKg,
                  gradient: rider.currentGradient || 0,
                  cdaBase: rider.cdaBase || 0.30,
                  draftReduction: rider.draftBenefit || 0,
                  posture: rider.posture,
                  accelTimeConstantSec: 0.75,
                  maxAccelMps2: 1.4,
                  minAccelMps2: -1.8,
                  desiredAccelMps2Override: escortTarget.appliedAccelMps2,
                });
                const maxEscortWatts = Math.max(
                  rider.maxSprintPower || 1200,
                  Math.round(rider.criticalPower * 1.8)
                );
                rider.targetPower = Math.max(0, Math.min(maxEscortWatts, Math.round(reqWatts)));
                const baseEscortW = Number.isFinite(rider.unclampedPowerWatts)
                  ? rider.unclampedPowerWatts!
                  : rider.power;
                const rampedEscortW = stepAiPowerRamp({
                  currentPowerWatts: baseEscortW,
                  targetPowerWatts: rider.targetPower,
                  dtSeconds: simDt,
                  criticalPowerWatts: rider.criticalPower,
                  maxSprintPowerWatts: maxEscortWatts,
                  targetRole: rider.targetRole,
                  posture: rider.posture,
                  isSprinting: false,
                  isBonked: false,
                });
                const wasEscortGovernedOrBraking = Boolean(
                  rider.isBlockedPowerGoverned ||
                    rider.isCornerCoasting ||
                    (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.05)
                );
                rider.unclampedPowerWatts = rampedEscortW;
                if (wasEscortGovernedOrBraking) {
                  rider.power = stepAiPowerRamp({
                    currentPowerWatts: rider.power,
                    targetPowerWatts: rampedEscortW,
                    dtSeconds: simDt,
                    criticalPowerWatts: rider.criticalPower,
                    maxSprintPowerWatts: maxEscortWatts,
                    targetRole: rider.targetRole,
                    posture: rider.posture,
                    isSprinting: false,
                    isBonked: false,
                  });
                } else if (rider.power < rampedEscortW) {
                  const recAlpha = 1 - Math.exp(-simDt / 0.25);
                  rider.power += (rampedEscortW - rider.power) * recAlpha;
                } else {
                  rider.power = rampedEscortW;
                }
              } else {
                if (rider.escortLaneTargetM !== null) {
                  rider.escortLaneTargetM = null;
                }
                // AI Rider decisions (rivals, AI teammates, AND chosen rider in AI Auto Simulation Mode)
                const prevRole = rider.targetRole;
                const distToGoAi = Math.max(0, routeFinishMeters - rider.distance);
                if (distToGoAi <= 1200 && rider.targetRole === 'attack') {
                  rider.sprintElapsedSeconds = (rider.sprintElapsedSeconds ?? 0) + simDt;
                } else {
                  rider.sprintElapsedSeconds = 0;
                }
                const aiDecision = updateAiRiderDecisions(
                  rider,
                  riders,
                  groups,
                  simDt,
                  playerTeamOrderRef.current,
                  routeBanners,
                  simRef.current.paceCar,
                  aiDrainMultiplier,
                  hasExplicitPlayerTeamOrderRef.current,
                  isSoloRaceNow ? undefined : simRef.current.sprintTrainState,
                  !isGroupRideNow ? teamTacticsContextRef.current : undefined
                );
                rider.targetPower = aiDecision.targetPower;
                rider.posture = aiDecision.posture;
                rider.targetRole = aiDecision.role;

                if (rider.isPlayer) {
                  simRef.current.tacticalStatusText = `AI Simulation Mode (${effectiveSimSpeed}x)`;
                }

                if (aiDecision.role === 'attack' && prevRole !== 'attack' && !rider.attackReactionTargetId) {
                  const nowSec = simRef.current.elapsedSeconds;
                  if (nowSec - (rider.lastAttackAnnounceSec ?? -999) >= 30) {
                    rider.lastAttackAnnounceSec = nowSec;
                    soundManager.playAttackChime();
                    const attackerProgress = Math.max(0, Math.min(1, rider.distance / Math.max(1000, routeFinishMeters)));
                    const attackerIsTop10 = isTopTenRatedInField(rider, riders);
                    const isCalmFirstQuarterBreak =
                      rider.raceMode === 'team' &&
                      liveRoute.totalDistanceKm > 10 &&
                      attackerProgress < 0.25 &&
                      !attackerIsTop10;
                    const message = isCalmFirstQuarterBreak
                      ? `⚡ ${rider.name} attacks for the breakaway! The peloton lets the move go.`
                      : attackerIsTop10 || rider.isRival || rider.teamRole === 'leader'
                      ? `⚡ ${rider.name} launches an attack!`
                      : `⚡ ${rider.name} attacked off the front!`;
                    pushSimCommentary({
                      id: `attack-${rider.id}-${Math.round(nowSec * 1000)}-${sub}`,
                      timestampSec: nowSec,
                      distanceKm: rider.distance / 1000,
                      message,
                      importance: 'attack',
                    });
                  }
                }

                applyAiDecisionEmoji(rider, prevRole, aiDecision.role, aiDecision.triggerEmoji);
                if (aiDecision.speech) {
                  const isHighPriority =
                    aiDecision.speech.includes('dragging') ||
                    aiDecision.speech.includes('sitting in') ||
                    aiDecision.speech.includes('gone') ||
                    aiDecision.speech.includes('Attacking') ||
                    aiDecision.speech.includes('Breaking');
                  if (!rider.recentSpeech || isHighPriority) {
                    rider.recentSpeech = aiDecision.speech;
                    rider.recentSpeechTimer = 2.5;
                  }
                }

                const isCornerExitActive =
                  (rider.cornerExitBoostTimerSec ?? 0) > 0 ||
                  (rider.cornerExitSurgeTimerSec ?? 0) > 0;
                const baseAiW = Number.isFinite(rider.unclampedPowerWatts)
                  ? rider.unclampedPowerWatts!
                  : rider.power;
                const isPilotedLeaderNow = Boolean(rider.pilotedByRiderId && !rider.isBonked);
                const isPacelineFrontPull =
                  rider.raceFormationPhase === 'pulling' || rider.pacelinePhase === 'pulling';
                const rampedAiW = stepAiPowerRamp({
                  currentPowerWatts: baseAiW,
                  targetPowerWatts: rider.targetPower,
                  dtSeconds: simDt,
                  criticalPowerWatts: rider.criticalPower,
                  maxSprintPowerWatts: rider.maxSprintPower,
                  targetRole: rider.targetRole,
                  posture: rider.posture,
                  isSprinting: (rider.sprintElapsedSeconds ?? 0) > 0 || Boolean(rider.contestingBannerId),
                  isBonked: rider.isBonked,
                  isCornerExit: isCornerExitActive,
                  isPiloted: isPilotedLeaderNow,
                  isPacelinePullTransition: isPacelineFrontPull,
                });
                const isActivelyBrakingOrCoasting = Boolean(
                  rider.isCornerCoasting ||
                    (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.05)
                );
                const wasAiGovernedOrBraking = Boolean(
                  rider.isBlockedPowerGoverned || isActivelyBrakingOrCoasting
                );
                rider.unclampedPowerWatts = rampedAiW;
                if (
                  isCornerExitActive &&
                  !rider.isBlockedPowerGoverned &&
                  !isActivelyBrakingOrCoasting
                ) {
                  rider.power = stepAiPowerRamp({
                    currentPowerWatts: rider.power,
                    targetPowerWatts: rider.targetPower,
                    dtSeconds: simDt,
                    criticalPowerWatts: rider.criticalPower,
                    maxSprintPowerWatts: rider.maxSprintPower,
                    targetRole: rider.targetRole,
                    posture: rider.posture,
                    isSprinting:
                      (rider.sprintElapsedSeconds ?? 0) > 0 || Boolean(rider.contestingBannerId),
                    isBonked: rider.isBonked,
                    isCornerExit: true,
                    isPiloted: isPilotedLeaderNow,
                    isPacelinePullTransition: isPacelineFrontPull,
                  });
                  rider.unclampedPowerWatts = Math.max(rampedAiW, rider.power);
                } else if (wasAiGovernedOrBraking) {
                  rider.power = stepAiPowerRamp({
                    currentPowerWatts: rider.power,
                    targetPowerWatts: rampedAiW,
                    dtSeconds: simDt,
                    criticalPowerWatts: rider.criticalPower,
                    maxSprintPowerWatts: rider.maxSprintPower,
                    targetRole: rider.targetRole,
                    posture: rider.posture,
                    isSprinting: (rider.sprintElapsedSeconds ?? 0) > 0 || Boolean(rider.contestingBannerId),
                    isBonked: rider.isBonked,
                    isCornerExit: isCornerExitActive,
                    isPiloted: isPilotedLeaderNow,
                    isPacelinePullTransition: isPacelineFrontPull,
                  });
                } else if (rider.power < rampedAiW) {
                  const recAlpha = 1 - Math.exp(-simDt / (isPilotedLeaderNow ? 0.14 : 0.25));
                  rider.power += (rampedAiW - rider.power) * recAlpha;
                } else {
                  rider.power = rampedAiW;
                }
              }
            }

            // Preserve pre-governed desired power before any braking cutoff or blocked-power governance.
            rider.desiredPowerWatts = rider.targetPower;

            // Tight-cornering animation power cutoff & feathered corner braking drive cutoff:
            // - While cranks are parked in corner tuck, cut both AI and human power to 0W and arm the exit boost.
            // - When cranks unpark on exit, decay cornerExitBoostTimerSec while powering out of the turn.
            if (rider.isCornerCoasting && !rider.hasFinished) {
              const prevUnclamped = Number.isFinite(rider.unclampedPowerWatts)
                ? rider.unclampedPowerWatts!
                : rider.power;
              rider.targetPower = 0;
              rider.power = 0;
              rider.desiredPowerWatts = 0;
              rider.unclampedPowerWatts = Math.max(0, prevUnclamped * Math.exp(-simDt / 0.45));
              rider.cornerExitBoostTimerSec = 1.6;
              if (rider.isPlayer && isTrainerRiderNow) {
                simRef.current.tacticalStatusText = 'Smart Trainer: CORNERING · 0W (Coasting)';
              } else if (rider.isPlayer && simPowerModeRef.current === 'manual') {
                simRef.current.tacticalStatusText = `Manual Sim (${effectiveSimSpeed}x): CORNERING · 0W`;
              }
            } else {
              if (rider.cornerExitBoostTimerSec && rider.cornerExitBoostTimerSec > 0) {
                rider.cornerExitBoostTimerSec = Math.max(0, rider.cornerExitBoostTimerSec - simDt);
              }
              if (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.05 && !rider.hasFinished) {
                if (!rider.isPlayer || (!isTrainerRiderNow && simPowerModeRef.current !== 'manual')) {
                  const prevUnclamped = Number.isFinite(rider.unclampedPowerWatts)
                    ? rider.unclampedPowerWatts!
                    : rider.power;
                  rider.targetPower = 0;
                  rider.power = 0;
                  rider.desiredPowerWatts = 0;
                  rider.unclampedPowerWatts = Math.max(0, prevUnclamped * Math.exp(-simDt / 0.45));
                } else if (isTrainerRiderNow) {
                  simRef.current.tacticalStatusText = `Smart Trainer: BRAKING · ${rider.realTrainerWatts ?? 0}W Scrubbed`;
                } else if (simPowerModeRef.current === 'manual') {
                  simRef.current.tacticalStatusText = `Manual Sim (${effectiveSimSpeed}x): BRAKING · 0W Drive`;
                }
              }
            }
          }

          // Blocked Power Governor (Zero W' in the Wheels) + Pass-First Positioning:
          // Pre-governed desiredPowerWatts is already preserved above before clamping applied/physiological wattage.
          applyBlockedPowerGovernor(riders, {
            dtSeconds: simDt,
            teamOrder: playerTeamOrderRef.current,
            getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM).roadType),
            playerAutoBrakeFeathering: autoBrakeFeatheringRef.current,
          });

          // 2B & 3 & 4. Update Physiology, Pull Timers, and Mechanical Physics for all riders
          for (let rIdx = 0; rIdx < riders.length; rIdx++) {
            const rider = riders[rIdx];
            const currentSector = riderSectors[rIdx];
            const isTrainerRiderNow = Boolean(rider.isPlayer && isTrainerConnectedNow);
            const isManualSimPlayerNow = Boolean(
              rider.isPlayer && !isTrainerConnectedNow && simPowerModeRef.current === 'manual'
            );

            const cornerBrakeDecel = corneringSolver.getBrakeDecelAt(rIdx);
            const featherBrakeDecel =
              isTrainerRiderNow && !autoBrakeFeatheringRef.current
                ? 0
                : (rider.packFeatherBrakeDecelMps2 ?? 0);
            const isAttackingOrMovingUp = Boolean(
              rider.isMovingUp ||
                rider.targetRole === 'attack' ||
                (rider.sprintElapsedSeconds ?? 0) > 0 ||
                (rider.surgeSlipTimerSec ?? 0) > 0
            );
            const basePropWatts = Math.max(0, rider.power - (rider.trafficPushTaxWatts ?? 0));
            const airMod = computePackAirBrakeModulation({
              featherDecelMps2: featherBrakeDecel,
              zipperEaseMps: 0,
              speedMps: rider.speed,
              gradient: rider.currentGradient,
              powerWatts: basePropWatts,
              isAttackingOrMovingUp,
              totalMassKg: rider.weightKg + rider.bikeWeightKg,
              cdaBase: rider.cdaBase,
              draftReduction: rider.botErgRacePackMode ? 0 : rider.draftBenefit,
              posture: rider.posture,
              crr: getCrrForRoadType(currentSector.roadType),
              leaderSpeedMps: rider.wheelLockLeaderId
                ? groupLookup.riderById.get(rider.wheelLockLeaderId)?.speed
                : undefined,
            });
            rider.packAirBrakeIntensity =
              !isAttackingOrMovingUp && rider.speed > 4.0 && airMod.airBrakeCdaMult > 1.01
                ? Math.min(1, (airMod.airBrakeCdaMult - 1.0) / 0.35)
                : 0;
            const rawPhysioWatts =
              typeof rider.physioPowerWatts === 'number' && Number.isFinite(rider.physioPowerWatts)
                ? rider.physioPowerWatts
                : rider.power;
            const effectivePhysioWatts =
              airMod.airBrakeCdaMult > 1.0
                ? Math.min(rawPhysioWatts, airMod.propulsiveWatts)
                : rawPhysioWatts;

            if (isTrainerRiderNow) {
              rider.isBonked = false;
              rider.bonkTimer = 0;

              if (!rider.hasFinished) {
                const prevWPrime = rider.wPrimeBal;
                const wResult = updateWPrimeBalance({
                  currentWPrime: rider.wPrimeBal,
                  wPrimeMax: rider.wPrimeMax,
                  criticalPower: rider.criticalPower,
                  powerWatts: effectivePhysioWatts,
                  dtSeconds: simDt,
                  glycogenPercent: 100,
                  drainMultiplier: 1.0,
                });
                rider.wPrimeBal = wResult.newWPrime;
                const wBurnedTick = Math.max(0, prevWPrime - wResult.newWPrime);
                if (wBurnedTick > 0) {
                  rider.totalWPrimeBurned = (rider.totalWPrimeBurned ?? 0) + wBurnedTick;
                }

                const metab = updateMetabolism({
                  powerWatts: effectivePhysioWatts,
                  dtSeconds: simDt,
                  currentGlycogenPercent: rider.glycogenPercent,
                  weightKg: rider.weightKg,
                  glycogenMultiplier: rider.glycogenMultiplier,
                  drainMultiplier: 1.0,
                });
                rider.glycogenPercent = metab.nextGlycogenPercent;

                stepGelAbsorption(rider, simDt);

                if (rider.gelCooldown > 0) rider.gelCooldown = Math.max(0, rider.gelCooldown - simDt);
                const distToGoTrainer = Math.max(0, routeFinishMeters - rider.distance);
                const upcomingGradTrainer = getGradientAtDistance(
                  Math.min(routeFinishMeters, rider.distance + 1200)
                );
                tryConsumeAiGel(rider, distToGoTrainer, {
                  allowHumanAutoFuel: true,
                  feedStationsMeters: simRef.current.feedStationsMeters,
                  upcomingClimbGradient: upcomingGradTrainer,
                });

                const realW = rider.realTrainerWatts ?? 0;
                const preGovProW = Math.max(0, rider.desiredPowerWatts ?? rider.targetPower ?? 0);
                const governedScale =
                  preGovProW > 1 && effectivePhysioWatts < preGovProW
                    ? Math.max(0, Math.min(1, effectivePhysioWatts / preGovProW))
                    : 1;
                const physioRealW = realW * governedScale;
                const uCp = userPowerProfileRef.current.userCpWatts;
                rider.aboveCpKjBurned =
                  (rider.aboveCpKjBurned ?? 0) + (Math.max(0, physioRealW - uCp) * simDt) / 1000;
              }
            } else {
              const effectiveDrainMultiplier = isManualSimPlayerNow ? 1.0 : aiDrainMultiplier;
              const isAiBotErgPacer = isBotErgAiPacer(rider);

              if (isAiBotErgPacer && rider.isBonked) {
                rider.isBonked = false;
                rider.bonkTimer = 0;
              }

              if (rider.isBonked) {
                rider.bonkTimer -= simDt;
                rider.power = Math.min(rider.power, rider.criticalPower * 0.65);
                const canClearBonk =
                  rider.bonkTimer <= 0 &&
                  rider.wPrimeBal > rider.wPrimeMax * 0.25 &&
                  (!isManualSimPlayerNow || rider.glycogenPercent > 0);
                if (canClearBonk) {
                  rider.isBonked = false;
                  rider.statusEmoji = null;
                }
              }

              if (!rider.hasFinished) {
                const prevWPrime = rider.wPrimeBal;
                const nonTrainerPhysioWatts = rider.isBonked
                  ? Math.min(effectivePhysioWatts, rider.power)
                  : effectivePhysioWatts;
                const wResult = updateWPrimeBalance({
                  currentWPrime: rider.wPrimeBal,
                  wPrimeMax: rider.wPrimeMax,
                  criticalPower: rider.criticalPower,
                  powerWatts: nonTrainerPhysioWatts,
                  dtSeconds: simDt,
                  glycogenPercent: isAiBotErgPacer ? 100 : rider.glycogenPercent,
                  drainMultiplier: effectiveDrainMultiplier,
                });

                const pacerGuard = resolveBotErgAiPacerWPrime({
                  isPlayer: rider.isPlayer,
                  botErgRacePackMode: rider.botErgRacePackMode,
                  wPrimeMax: rider.wPrimeMax,
                  nextWPrime: wResult.newWPrime,
                  isDepleted: wResult.isDepleted,
                });
                rider.wPrimeBal = pacerGuard.wPrimeBal;
                const wBurnedTick = Math.max(0, prevWPrime - pacerGuard.wPrimeBal);
                if (wBurnedTick > 0) {
                  rider.totalWPrimeBurned = (rider.totalWPrimeBurned ?? 0) + wBurnedTick;
                }

                if (isManualSimPlayerNow) {
                  // Manual AI Sim: hitting 0 W' caps output at Critical Power until recharged below 97% CP
                  if (rider.wPrimeBal <= 0 && rider.power > rider.criticalPower) {
                    rider.power = rider.criticalPower;
                  }
                } else if (!pacerGuard.suppressBonk && pacerGuard.isDepleted && !rider.isBonked) {
                  rider.isBonked = true;
                  rider.bonkTimer = 20.0;
                  rider.statusEmoji = null;
                  tryApplyDirectStatusEmoji(rider, '💧', 2.2, 30.0);
                  rider.lastBadgeRole = 'recover';
                  rider.lastBadgeEmoji = '💧';
                }

                const metab = updateMetabolism({
                  powerWatts: nonTrainerPhysioWatts,
                  dtSeconds: simDt,
                  currentGlycogenPercent: rider.glycogenPercent,
                  weightKg: rider.weightKg,
                  glycogenMultiplier: rider.glycogenMultiplier,
                  drainMultiplier: effectiveDrainMultiplier,
                });
                rider.glycogenPercent = metab.nextGlycogenPercent;

                stepGelAbsorption(rider, simDt);

                if (isManualSimPlayerNow && rider.glycogenPercent <= 0) {
                  if (!rider.isBonked) {
                    rider.isBonked = true;
                    rider.bonkTimer = 20.0;
                    tryApplyDirectStatusEmoji(rider, '💧', 2.2, 30.0);
                    if (simRef.current.elapsedSeconds - lastManualBonkWarnSecRef.current >= 25) {
                      lastManualBonkWarnSecRef.current = simRef.current.elapsedSeconds;
                      soundManager.playWarningBeep();
                      pushSimCommentary({
                        id: `manual-bonk-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                        timestampSec: simRef.current.elapsedSeconds,
                        distanceKm: rider.distance / 1000,
                        message:
                          '⚠️ Hunger knock! Glycogen hit 0% — power capped at 65% CP. Take a gel [G] or hit a Feed Station!',
                        importance: 'warning',
                      });
                    }
                  }
                  rider.power = Math.min(rider.power, rider.criticalPower * 0.65);
                }

                if (rider.gelCooldown > 0) rider.gelCooldown = Math.max(0, rider.gelCooldown - simDt);
                if (!isManualSimPlayerNow) {
                  const distToGoAi = Math.max(0, routeFinishMeters - rider.distance);
                  const upcomingGradAi = getGradientAtDistance(
                    Math.min(routeFinishMeters, rider.distance + 1200)
                  );
                  tryConsumeAiGel(rider, distToGoAi, {
                    feedStationsMeters: simRef.current.feedStationsMeters,
                    upcomingClimbGradient: upcomingGradAi,
                  });
                }
              }
            }

            // Heart Rate (use real BLE HRM when connected for the player rider)
            const liveBleHr = bleStateRef.current.heartRateBpm;
            if (
              rider.isPlayer &&
              liveBleHr !== null &&
              liveBleHr > 0 &&
              (bleStateRef.current.hrStatus === 'connected' ||
                bleStateRef.current.trainerStatus === 'connected')
            ) {
              rider.heartRate = liveBleHr;
            } else {
              rider.heartRate = estimateHeartRate({
                powerWatts: effectivePhysioWatts,
                criticalPower: rider.criticalPower,
                wPrimePercent: (rider.wPrimeBal / rider.wPrimeMax) * 100,
                currentHr: rider.heartRate,
                dtSeconds: simDt,
              });
            }

            tickRiderEmojiCooldowns(rider, simDt);
            if (rider.statusEmojiTimer > 0) {
              rider.statusEmojiTimer -= simDt;
              if (rider.statusEmojiTimer <= 0) rider.statusEmoji = null;
            }
            if (rider.recentSpeechTimer > 0) {
              rider.recentSpeechTimer -= simDt;
              if (rider.recentSpeechTimer <= 0) rider.recentSpeech = null;
            }

            // Group pull timer (O(1) lookup)
            const myGroupIdx = groupLookup.groupIdxByRiderId.get(rider.id);
            const myGroup = myGroupIdx !== undefined ? groups[myGroupIdx] : undefined;
            if (myGroup && myGroup.leaderId === rider.id && myGroup.riderIds.length > 1) {
              rider.pullTimer += simDt;
            } else {
              rider.pullTimer = 0;
            }

            // 4. Step Mechanical Physics (Acceleration, Speed, Distance)
            // When pushing through a tight peloton seam, full `rider.power` was charged to W' & metabolism,
            // while `trafficPushTaxWatts` represents the extra aero/filtering drag sacrificed to pass.
            const isHairpin = currentSector.id === 's4' && rider.distance >= 30000 && rider.distance <= 31500;
            const roadCrr = getCrrForRoadType(currentSector.roadType);
            const effectiveBrakeDecel = rider.isPlayer
              ? Math.max(cornerBrakeDecel, manualPlayerBrakeDecelMps2)
              : cornerBrakeDecel;
            const physStep = stepPhysics({
              speedMps: rider.speed,
              powerWatts: airMod.propulsiveWatts,
              totalMassKg: rider.weightKg + rider.bikeWeightKg,
              gradient: rider.currentGradient,
              cdaBase: rider.cdaBase,
              draftReduction: rider.botErgRacePackMode ? 0 : rider.draftBenefit,
              posture: rider.posture,
              dtSeconds: simDt,
              crr: roadCrr,
              brakeDecelMps2: effectiveBrakeDecel,
              softBrakeDecelMps2: airMod.softBrakeDecelMps2,
              accordionDragMultiplier: rider.accordionSurgeDragMultiplier,
              airBrakeCdaMultiplier: airMod.airBrakeCdaMult,
            });

            const roadCurvForArc = activeCourseSpline
              ? activeCourseSpline.sampleRoadCurvature(rider.distance)
              : 0;
            const laneForArc =
              typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM)
                ? rider.lane3dM
                : 0;
            const stationDeltaM =
              physStep.distanceTraveledMeters / computeLaneArcScale(roadCurvForArc, laneForArc);
            rider.lastAccelMps2 = physStep.acceleration;
            rider.speed = physStep.nextSpeedMps;
            rider.distance += stationDeltaM;

            // Check Feed Zone musette pickup (+1 Gel refill up to 2/2 maxGels when effort <= 125% CP)
            if (simRef.current.feedStationsMeters.length > 0) {
              const pickup = checkRiderFeedStationPickup(
                rider,
                simRef.current.feedStationsMeters
              );
              if (pickup.collectedCount > 0) {
                const lastKm = pickup.collectedKm[pickup.collectedKm.length - 1];
                if (!simRef.current.announcedFeedStations.has(lastKm)) {
                  simRef.current.announcedFeedStations.add(lastKm);
                  pushSimCommentary({
                    id: `fz-ai-${lastKm}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                    timestampSec: simRef.current.elapsedSeconds,
                    distanceKm: lastKm,
                    message: `Feed Zone (${lastKm.toFixed(1)}km): ${rider.name} & peloton collect musettes (+1 Gel, max 2/2).`,
                    importance: 'normal',
                  });
                }
              } else if (pickup.missedCount > 0 && rider.isPlayer && !isTrainerRiderNow) {
                const missedKm = pickup.missedKm[pickup.missedKm.length - 1];
                pushSimCommentary({
                  id: `fz-miss-${missedKm}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: missedKm,
                  message: `⚠️ Feed Zone (${missedKm.toFixed(1)}km): Surging above 125% CP — missed the musette pickup!`,
                  importance: 'warning',
                });
              }
            }

            // Cadence & pedal animation (uses real BLE cadence if available when trainer connected)
            if (rider.isCornerCoasting || ((rider.brakeIntensity ?? 0) > 0.05 && !isTrainerRiderNow)) {
              rider.cadence = 0;
            } else if (isTrainerRiderNow) {
              const bleCad = bleStateRef.current.cadenceRpm;
              if (bleCad !== null) {
                rider.cadence = bleCad;
              } else if ((rider.realTrainerWatts ?? 0) <= 2 || rider.power <= 2) {
                rider.cadence = 0;
              } else {
                rider.cadence = Math.min(125, Math.max(65, (rider.speed / 10.0) * 90));
              }
            } else if (rider.power <= 2) {
              rider.cadence = 0;
            } else {
              rider.cadence = Math.min(125, Math.max(65, (rider.speed / 10.0) * 90));
            }
            const pedalRps = rider.cadence / 60;
            rider.pedalAngle = (rider.pedalAngle + pedalRps * 2 * Math.PI * simDt) % (2 * Math.PI);

            if (rider.isPlayer || rider.playerLaneSide) {
              stepPlayerLaneSideTimer(rider, simDt);
            }

            // Fallback lateral steering in meters only when 3D spatial solver is not mounted
            if (!threeRendererRef.current) {
              const targetLaneM = rider.pacelineLaneTargetM ?? 0;
              const laneDeltaM = (targetLaneM - rider.lane3dM) * Math.min(1.0, 3.5 * simDt);
              rider.lane3dM += laneDeltaM;
            }

            // 1Hz FIT Activity Telemetry Recording (continuous through active cooldown & prompt)
            const canRecordFitNow =
              isTrainerRiderNow &&
              fitRecorderRef.current.isActive() &&
              (!rider.hasFinished || cooldownStateRef.current.phase !== 'none');
            if (canRecordFitNow) {
              fitRecorderRef.current.syncSensors(bleStateRef.current);
              const hasConnectedHrm =
                bleStateRef.current.hrStatus === 'connected' ||
                (bleStateRef.current.heartRateBpm !== null &&
                  bleStateRef.current.heartRateBpm > 0);
              const rawBleWatts = Math.max(0, Math.round(bleStateRef.current.rawPowerWatts));
              const fitCourseDistMeters =
                cooldownStateRef.current.phase === 'active'
                  ? cooldownStateRef.current.mode === 'reverse-course'
                    ? cooldownFitDistanceBaseRef.current + Math.max(0, rider.distance)
                    : cooldownFitDistanceBaseRef.current +
                      Math.max(0, rider.distance - cooldownForwardStartDistMRef.current)
                  : workoutTurnaroundDistBaseRef.current + rider.distance;
              const recorded = fitRecorderRef.current.stepAndMaybeRecord({
                elapsedSimSeconds: simRef.current.elapsedSeconds,
                distanceMeters: fitCourseDistMeters,
                speedMps: rider.speed,
                powerWatts: rawBleWatts,
                cadenceRpm:
                  bleStateRef.current.cadenceRpm !== null
                    ? bleStateRef.current.cadenceRpm
                    : rawBleWatts <= 2
                    ? 0
                    : rider.cadence,
                heartRateBpm:
                  hasConnectedHrm && bleStateRef.current.heartRateBpm !== null
                    ? bleStateRef.current.heartRateBpm
                    : undefined,
                fallbackAltitudeMeters: getElevationAtDistance(rider.distance, liveRoute),
                gradePercent: rider.currentGradient * 100,
              });
              if (
                recorded &&
                simRef.current.elapsedSeconds - lastFitBackupFlushSecRef.current >= 5
              ) {
                lastFitBackupFlushSecRef.current = simRef.current.elapsedSeconds;
                flushFitBackupToStorage();
              }
            }
          }

          // 4b. Smooth compression & wheel-spacing regulation + pace car bumper ceiling during neutralized start
          const livePlayerForTension = riders.find((r) => r.isPlayer);
          const liveTension = livePlayerForTension
            ? computeRacePhaseTension({
                distanceM: livePlayerForTension.distance,
                courseLengthM: liveRoute.totalDistanceKm * 1000,
                avgSpeedMps: livePlayerForTension.speed,
                isNeutralized: isNeutralizedNow,
                distanceToChokeM: findDistanceToNextChokeM(
                  liveRoute,
                  livePlayerForTension.distance
                ),
                currentGradient: livePlayerForTension.currentGradient,
              })
            : 0;
          apply3DSoftWheelLockAndBlocking(riders, simDt, {
            raceTension: liveTension,
            getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM).roadType),
            playerAutoBrakeFeathering: autoBrakeFeatheringRef.current,
          });
          enforceNeutralPaceCarCeiling(riders, simRef.current.paceCar);

          // 4c. Record Virtual Timing Mats (10m spatial checkpoints) & update exact live rider time gaps
          let currLeadDistance = prevLeadDistance;
          for (let i = 0; i < riders.length; i++) {
            if (riders[i].distance > currLeadDistance) currLeadDistance = riders[i].distance;
          }
          recordLeaderTimingMats(
            simRef.current.timingState,
            prevLeadDistance,
            currLeadDistance,
            tickStartTime,
            tickEndTime
          );
          updateRidersLiveTimeGaps(
            simRef.current.timingState,
            riders,
            simRef.current.winnerFinishTime
          );

          // 5. KOM & Intermediate Sprint Banner Crossings + Commentary checks (race modes only)
          const bannerEvents = isGroupRideNow
            ? []
            : evaluateBannerCrossings(
                routeBanners,
                prevDistances,
                riders,
                simRef.current.bannerCrossings
              );
          for (const evt of bannerEvents) {
            if (evt.firstCrossedByBanner) {
              if (evt.bannerType === 'kom') {
                simRef.current.lastKomAnnounced = true;
                soundManager.playCowBell();
                const catLabel = KOM_CATEGORY_LABELS[evt.category || 'cat3'];
                const topSummary = evt.awards
                  .slice(0, 3)
                  .map((a) => `#${a.position} ${getRiderLastName(a.riderName)} (${a.points}pts)`)
                  .join(', ');
                pushSimCommentary({
                  id: `kom-${evt.bannerId}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: evt.distanceKm,
                  message: `🔴 KOM (${catLabel} · ${evt.bannerName}) at ${evt.distanceKm.toFixed(1)}km: ${topSummary || 'Crested!'}`,
                  importance: 'climb',
                });
              } else {
                soundManager.playAttackChime();
                const topSummary = evt.awards
                  .slice(0, 3)
                  .map(
                    (a) =>
                      `#${a.position} ${getRiderLastName(a.riderName)} (${a.points}pts${
                        a.bonusSeconds > 0 ? `/-${a.bonusSeconds}s` : ''
                      })`
                  )
                  .join(', ');
                pushSimCommentary({
                  id: `sprint-${evt.bannerId}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                  timestampSec: simRef.current.elapsedSeconds,
                  distanceKm: evt.distanceKm,
                  message: `🟢 SPRINT (${evt.bannerName}) at ${evt.distanceKm.toFixed(1)}km: ${topSummary || 'Crossed!'}`,
                  importance: 'attack',
                });
              }
            }
          }

          // 5b. Sub-Frame Finish Line Crossing Evaluation & UCI Same-Time Classification
          // (or seamless auto-reverse turnaround when riding an unfinished training workout)
          const activeCareerForTurnaround = activeCareerSessionRef.current;
          const canAutoReverseWorkout = Boolean(
            isGroupRideNow &&
              shouldAutoReverseUnfinishedWorkout({
                cooldownPhase: cooldownStateRef.current.phase,
                sessionKind:
                  activeCareerForTurnaround?.kind === 'team_shootout'
                    ? null
                    : activeCareerForTurnaround?.kind ?? null,
                hasStructuredWorkout: Boolean(
                  activeCareerForTurnaround?.kind === 'training' &&
                    activeCareerForTurnaround.structuredWorkout
                ),
                workoutSampleIsComplete: careerWorkoutSampleRef.current?.isComplete,
                workoutCompletedTriggered: cooldownWorkoutCompletedTriggeredRef.current,
                trackerElapsedSec: careerTrainingTrackerRef.current?.elapsedSeconds,
                workoutTotalDurationSec:
                  activeCareerForTurnaround?.kind === 'training'
                    ? activeCareerForTurnaround.structuredWorkout?.totalDurationSec
                    : undefined,
                trackerActiveSeconds: careerTrainingTrackerRef.current?.activeSeconds,
                trackerTargetDurationSec: careerTrainingTrackerRef.current?.targetDurationSec,
              })
          );

          let shouldTriggerWorkoutTurnaround = false;
          const crossingCandidates: Array<{ rider: RiderState; exactFinishTime: number }> = [];
          for (const rider of riders) {
            if (canAutoReverseWorkout) {
              if (rider.isPlayer && rider.distance >= routeFinishMeters) {
                shouldTriggerWorkoutTurnaround = true;
              } else if (!rider.isPlayer && rider.distance > routeFinishMeters + 40) {
                rider.distance = routeFinishMeters + 40;
              }
              continue;
            }

            if (rider.distance >= routeFinishMeters && !rider.hasFinished) {
              const prevDist = prevDistances[rider.id] ?? rider.distance;
              const exactFinishTime = interpolateFinishTime(
                prevDist,
                rider.distance,
                routeFinishMeters,
                tickStartTime,
                tickEndTime
              );
              crossingCandidates.push({ rider, exactFinishTime });
            }

            // Once finished, keep target effort capped to gentle rollout
            if (rider.hasFinished) {
              rider.targetPower = Math.min(rider.targetPower, 85);
            }
          }

          if (shouldTriggerWorkoutTurnaround) {
            const pRider = riders.find((r) => r.isPlayer);
            const prevPlayerDist = pRider ? pRider.distance : routeFinishMeters;
            const turnedRoute = buildReversedCourseRoute(liveRoute, routeFinishMeters);
            const completedLegM = repositionRidersForWorkoutTurnaround(
              riders,
              prevPlayerDist,
              routeFinishMeters
            );
            workoutTurnaroundDistBaseRef.current += completedLegM;
            workoutTurnaroundCountRef.current += 1;

            setActiveRoute(turnedRoute);
            setActiveRouteState(turnedRoute);
            threeRendererRef.current?.setCourse(turnedRoute, turnedRoute.theme);
            liveRoute = turnedRoute;
            routeFinishMeters = turnedRoute.totalDistanceKm * 1000;
            routeBanners = resolveRouteBanners(turnedRoute);

            simRef.current.finishers = [];
            simRef.current.winnerFinishTime = null;
            simRef.current.allFinishedAnnounced = false;
            const nextTiming = createRaceTimingState();
            seedRaceTimingFromRiders(nextTiming, riders, simRef.current.elapsedSeconds);
            simRef.current.timingState = nextTiming;

            const turnNum = workoutTurnaroundCountRef.current;
            showHudActionToast(`Turnaround #${turnNum} · Reversing course for workout`, 2400);
            pushSimCommentary({
              id: `workout-turnaround-${turnNum}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
              timestampSec: simRef.current.elapsedSeconds,
              distanceKm: 0,
              message: `🔄 Course end reached — reversing onto ${turnedRoute.name} to continue your workout!`,
              importance: 'normal',
            });
          } else {
            // Sort sub-frame crossings chronologically for accurate photo finishes
            crossingCandidates.sort((a, b) => a.exactFinishTime - b.exactFinishTime);

            const newlyFinishedInTick: RiderState[] = [];
            for (const { rider, exactFinishTime } of crossingCandidates) {
              rider.hasFinished = true;
              rider.finishTime = exactFinishTime;
              // Anti-cheese rule: discard any unabsorbed gel remaining in the gut at the finish line
              rider.activeGelRemaining = 0;
              rider.manualOrderTimer = 0;
              rider.manualOrderArmed = false;
              rider.targetPower = Math.min(rider.targetPower, 160);

              if (isGroupRideNow) {
                simRef.current.finishers.push({
                  rank: simRef.current.finishers.length + 1,
                  riderId: rider.id,
                  name: rider.name,
                  lastName: getRiderLastName(rider.name),
                  team: rider.team || 'WorldTour',
                  nationality: rider.nationality || 'FRA',
                  jerseyColor: rider.jerseyColor,
                  isPlayer: rider.isPlayer,
                  isUserTeam: rider.isUserTeam,
                  finishTimeSec: exactFinishTime,
                  officialGCTime: exactFinishTime,
                  gcFinishTimeSec: exactFinishTime,
                  deltaSeconds: 0,
                  deltaText: 'Finished',
                  phenotype: rider.phenotype,
                });
                newlyFinishedInTick.push(rider);
              } else {
                const rank = simRef.current.finishers.length + 1;
                rider.finishRank = rank;

                let deltaSec = 0;
                let deltaText = 'Winner';
                if (simRef.current.winnerFinishTime === null) {
                  simRef.current.winnerFinishTime = exactFinishTime;
                  simRef.current.lastFinishAnnounced = true;
                  soundManager.playVictoryFanfare();
                } else {
                  deltaSec = Math.max(0, exactFinishTime - simRef.current.winnerFinishTime);
                  deltaText = `+${deltaSec.toFixed(1)}`;
                  soundManager.playFinishBell();
                }

                rider.finishDeltaText = deltaText;
                simRef.current.finishers.push({
                  rank,
                  riderId: rider.id,
                  name: rider.name,
                  lastName: getRiderLastName(rider.name),
                  team: rider.team || 'WorldTour',
                  nationality: rider.nationality || 'FRA',
                  jerseyColor: rider.jerseyColor,
                  isPlayer: rider.isPlayer,
                  isUserTeam: rider.isUserTeam,
                  finishTimeSec: exactFinishTime,
                  deltaSeconds: deltaSec,
                  deltaText,
                  phenotype: rider.phenotype,
                });
                newlyFinishedInTick.push(rider);
              }
            }

            if (newlyFinishedInTick.some((r) => r.isPlayer)) {
              if (cooldownStateRef.current.phase === 'active') {
                // Endless cooldown turnaround loop so long spin-downs never hit a dead end
                const pRider = riders.find((r) => r.isPlayer);
                if (pRider) {
                  cooldownFitDistanceBaseRef.current += Math.max(
                    0,
                    cooldownStateRef.current.mode === 'reverse-course'
                      ? pRider.distance
                      : pRider.distance - cooldownForwardStartDistMRef.current
                  );
                  cooldownForwardStartDistMRef.current = 0;
                  const turnedRoute = buildReversedCourseRoute(liveRoute, routeFinishMeters);
                  setActiveRoute(turnedRoute);
                  setActiveRouteState(turnedRoute);
                  threeRendererRef.current?.setCourse(turnedRoute, turnedRoute.theme);
                  liveRoute = turnedRoute;
                  routeFinishMeters = turnedRoute.totalDistanceKm * 1000;
                  routeBanners = resolveRouteBanners(turnedRoute);
                  pRider.distance = 0;
                  pRider.hasFinished = false;
                  pRider.finishTime = undefined;
                  simRef.current.finishers = [];
                  cooldownStateRef.current = {
                    ...cooldownStateRef.current,
                    mode: 'reverse-course',
                    turnaroundCount: cooldownStateRef.current.turnaroundCount + 1,
                  };
                  setCooldownState({ ...cooldownStateRef.current });
                  showHudActionToast('Turnaround · Continuing Cooldown', 2200);
                }
              } else {
                finishLineLookBackActiveRef.current = true;
                threeRendererRef.current?.setLookBack(true);

                if (!cooldownPromptShownRef.current && cooldownStateRef.current.phase === 'none') {
                  const pFinRider = newlyFinishedInTick.find((r) => r.isPlayer);
                  const pFinRecord = simRef.current.finishers.find((f) => f.isPlayer);
                  const isTrainingFinish =
                    isGroupRideNow || activeCareerSessionRef.current?.kind === 'training';
                  openCooldownPrompt({
                    origin: isTrainingFinish ? 'training' : 'race',
                    routeName: liveRoute.name,
                    stageDistanceKm: liveRoute.totalDistanceKm,
                    finishRank: isTrainingFinish
                      ? undefined
                      : pFinRecord?.rank ?? pFinRider?.finishRank ?? 1,
                    totalRiders: isTrainingFinish ? undefined : riders.length,
                    finishTimeSec: pFinRider?.finishTime ?? simRef.current.elapsedSeconds,
                    deltaText: isTrainingFinish
                      ? undefined
                      : pFinRecord?.deltaText ?? pFinRider?.finishDeltaText,
                    workoutTitle:
                      activeCareerSessionRef.current?.kind === 'training'
                        ? activeCareerSessionRef.current.structuredWorkout?.name
                        : undefined,
                    remainingCourseMeters: 0,
                    isGroupRide: isGroupRideNow,
                  });
                }
              }
            }

            if (!isGroupRideNow && newlyFinishedInTick.length > 0) {
              const stageFinishMeta = resolveStageFinishPoints(liveRoute);
              const isFlatSprint = isDesignatedFlatSprintStage(
                liveRoute,
                stageFinishMeta.finishPointsType
              );
              const uciFinishers = computeOfficialUciGCTimes(simRef.current.finishers, {
                isFlatSprintStage: isFlatSprint,
              });
              simRef.current.finishers = uciFinishers;
              if (uciFinishers.length > 0) {
                simRef.current.winnerFinishTime = uciFinishers[0].finishTimeSec;
              }
              const uciMap = new Map(uciFinishers.map((f) => [f.riderId, f]));
              for (const r of riders) {
                const uciFin = uciMap.get(r.id);
                if (uciFin) {
                  r.finishRank = uciFin.rank;
                  r.finishDeltaText = uciFin.deltaText;
                  r.officialGCTime = uciFin.officialGCTime ?? uciFin.gcFinishTimeSec;
                }
              }
              updateRidersLiveTimeGaps(
                simRef.current.timingState,
                riders,
                simRef.current.winnerFinishTime
              );

              const currentTour = activeTourSaveRef.current;
              const activeStageLabel = currentTour
                ? `Stage ${currentTour.currentStageIndex + 1}`
                : 'the race';

              for (const finRider of newlyFinishedInTick) {
                const uciFin = uciMap.get(finRider.id);
                const rank = uciFin?.rank || finRider.finishRank || 1;
                const gapLabel = uciFin?.deltaText || finRider.finishDeltaText || 's.t.';
                if (rank === 1) {
                  pushSimCommentary({
                    id: `finish-win-${finRider.id}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                    timestampSec: simRef.current.elapsedSeconds,
                    distanceKm: routeFinishMeters / 1000,
                    message: currentTour
                      ? `🏆 STAGE WINNER! ${finRider.name} powers across the line to win ${activeStageLabel}!`
                      : `🏆 RACE WINNER! ${finRider.name} powers across the line to win ${activeStageLabel}!`,
                    importance: 'finish',
                  });
                } else {
                  pushSimCommentary({
                    id: `finish-${finRider.id}-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
                    timestampSec: simRef.current.elapsedSeconds,
                    distanceKm: routeFinishMeters / 1000,
                    message: `${rank === 2 ? '🥈' : rank === 3 ? '🥉' : '🏁'} #${rank} ${finRider.name} crosses the line (${gapLabel})`,
                    importance: rank <= 3 ? 'finish' : 'normal',
                  });
                }
              }
            }
          }

          // When all riders finish, announce completion and open summary / podium modal (unless cooldown flow is active)
          if (
            simRef.current.finishers.length >= riders.length &&
            !simRef.current.allFinishedAnnounced &&
            cooldownStateRef.current.phase === 'none'
          ) {
            simRef.current.allFinishedAnnounced = true;
            if (postFinishAutoFastForwardActiveRef.current) {
              postFinishAutoFastForwardActiveRef.current = false;
              setPostFinishAutoFastForwardActive(false);
            }
            pushSimCommentary({
              id: `all-finished-${Math.round(simRef.current.elapsedSeconds * 1000)}-${sub}`,
              timestampSec: simRef.current.elapsedSeconds,
              distanceKm: routeFinishMeters / 1000,
              message: isGroupRideNow
                ? `🤝 Team Group Ride complete! All ${riders.length} teammates finished ${liveRoute.name}.`
                : '🏁 All riders have crossed the finish line! Official stage classification finalized.',
              importance: 'finish',
            });
            const playerDone = riders.find((r) => r.isPlayer);
            if (playerDone) setPlayerState({ ...playerDone });
            setAllRidersState([...riders]);
            setGroupsState([...groups]);
            setCommentaryState([...simRef.current.commentary]);
            setActiveRadioState([...simRef.current.activeRadioAnnouncements]);
            setFinishersState([...simRef.current.finishers]);
            setElapsedSecondsState(simRef.current.elapsedSeconds);
            if (activeTourSaveRef.current) {
              handleFinalizeCurrentTourStage();
            } else {
              handleFinalizeCurrentSingleRace();
            }
            break;
          }
        }

        // 6. Throttled React HUD state snapshots (~11.1 Hz / 90 ms normal, ~8.3 Hz at 4x–8x, ~2.5 Hz when hidden) while WebGL & projected HUD stay at 60fps
        throttledUiTimerRef.current += rawDt;
        const uiSyncInterval = !hudVisibleRef.current
          ? HUD_SYNC_HIDDEN_INTERVAL_SEC
          : effectiveSimSpeed >= 4
          ? HUD_SYNC_FAST_FWD_INTERVAL_SEC
          : HUD_SYNC_INTERVAL_SEC;
        if (throttledUiTimerRef.current >= uiSyncInterval) {
          syncHudSnapshotFromSim();
        }
        // Throttled Career Mode HUD snapshots (~4.5 Hz / 220 ms) to keep Three.js at 60 FPS
        if (activeCareerSessionRef.current) {
          careerHudTimerRef.current += rawDt;
          if (careerHudTimerRef.current >= CAREER_HUD_SYNC_INTERVAL_SEC) {
            careerHudTimerRef.current = 0;
            if (
              activeCareerSessionRef.current.kind === 'training' &&
              careerTrainingTrackerRef.current
            ) {
              setCareerTrainingHudSnapshot(
                getTrainingHudSnapshot(careerTrainingTrackerRef.current)
              );
              if (activeCareerSessionRef.current.structuredWorkout) {
                setCareerWorkoutHudSample(careerWorkoutSampleRef.current);
                setWorkoutElapsedHudSec(
                  Math.max(
                    0,
                    careerTrainingTrackerRef.current.elapsedSeconds +
                      workoutTimelineOffsetSecRef.current
                  )
                );
              }
              if (activeCareerSessionRef.current.type === 'recon') {
                setCareerReconStepHud(careerReconStepRef.current);
              }
              const isBotErgHudActiveNow = Boolean(
                activeCareerSessionRef.current.useBotErgRacePack &&
                  careerBotErgStateRef.current &&
                  (trainingControlModeRef.current === 'bot_erg' ||
                    activeCareerSessionRef.current.type === 'z2_group' ||
                    activeCareerSessionRef.current.type === 'recon')
              );
              setCareerBotErgHudSnapshot(
                isBotErgHudActiveNow && careerBotErgStateRef.current
                  ? getBotErgHudSnapshot(careerBotErgStateRef.current)
                  : null
              );
              setCareerEscortHudMode(
                trainingControlModeRef.current === 'bot_erg'
                  ? null
                  : careerEscortModeRef.current
              );
              if (
                careerWorkoutErgEnabledRef.current &&
                bleStateRef.current.trainerStatus !== 'connected'
              ) {
                setSimTargetWatts(simTargetWattsRef.current);
              }
            } else if (activeCareerSessionRef.current.kind === 'team_shootout') {
              const sSess = activeCareerSessionRef.current;
              const sorted = [...simRef.current.riders].sort((a, b) => b.distance - a.distance);
              const playerIdx = sorted.findIndex((r) => r.isPlayer);
              const pFin = simRef.current.finishers.find((f) => f.isPlayer);
              const liveRank = pFin
                ? pFin.rank
                : playerIdx >= 0
                ? playerIdx + 1
                : sSess.playerExpectedRank;
              const pDist = sorted.find((r) => r.isPlayer)?.distance ?? 0;
              setTeamShootoutHudSnapshot({
                routeName: sSess.routeName,
                archetypeLabel: sSess.archetypeLabel,
                liveRank,
                expectedRank: sSess.playerExpectedRank,
                playerBibLabel: sSess.playerBibLabel,
                teamSize: sSess.teamSize,
                distanceRemainingKm: Math.max(0, sSess.distanceKm - pDist / 1000),
                baseXp: sSess.baseXp,
              });
            } else if (
              activeCareerSessionRef.current.kind === 'race' &&
              careerDsTrackerRef.current
            ) {
              setCareerDsHudSnapshot(
                buildCareerDsHudSnapshot(careerDsTrackerRef.current)
              );
            }
          }
        }
        // Throttled Race Formation HUD snapshot (~4.5 Hz / 220 ms) ready for Phase 4 overlay badge
        raceFormationHudTimerRef.current += rawDt;
        if (raceFormationHudTimerRef.current >= CAREER_HUD_SYNC_INTERVAL_SEC) {
          raceFormationHudTimerRef.current = 0;
          const isGroupRideHud = isGroupRideField(simRef.current.riders);
          const isEscortHud = Boolean(
            isGroupRideHud &&
              activeCareerSessionRef.current?.kind === 'training' &&
              activeCareerSessionRef.current.useCompanionEscort &&
              careerEscortStateRef.current
          );
          const isBotErgHud = Boolean(
            isGroupRideHud &&
              activeCareerSessionRef.current?.kind === 'training' &&
              activeCareerSessionRef.current.useBotErgRacePack &&
              careerBotErgStateRef.current
          );
          let nextRaceFormationHud: RaceFormationHudSummary | null = null;
          if (!isGroupRideHud && !isEscortHud && !isBotErgHud) {
            const focusedHudPlayer = simRef.current.riders.find((r) => r.isPlayer);
            if (focusedHudPlayer) {
              const playerGrp = simRef.current.groups.find((g) =>
                g.riderIds.includes(focusedHudPlayer.id)
              );
              const candidateHud = playerGrp?.raceFormationHud;
              if (
                candidateHud &&
                (candidateHud.mode === 'RACE_PACELINE' || candidateHud.mode === 'RACE_CHAINGANG')
              ) {
                nextRaceFormationHud = candidateHud;
              }
            }
          }
          setRaceFormationHudState((prev) => {
            if (!nextRaceFormationHud) return prev ? null : prev;
            if (
              prev &&
              prev.mode === nextRaceFormationHud.mode &&
              prev.workingCount === nextRaceFormationHud.workingCount &&
              prev.tailPocketCount === nextRaceFormationHud.tailPocketCount &&
              prev.activePullerId === nextRaceFormationHud.activePullerId &&
              prev.playerCue === nextRaceFormationHud.playerCue &&
              Math.ceil(prev.pullRemainingSec) === Math.ceil(nextRaceFormationHud.pullRemainingSec) &&
              Math.round(prev.pullDurationSec) === Math.round(nextRaceFormationHud.pullDurationSec)
            ) {
              return prev;
            }
            return { ...nextRaceFormationHud };
          });
        }
      }

      // 7. Render 3D WebGL Scene every frame
      const activeRider =
        simRef.current.riders.find((r) => r.id === selectedRiderId) ||
        simRef.current.riders.find((r) => r.isPlayer) ||
        simRef.current.riders[0];
      const liveRoute = getActiveRoute();
      const finishMeters = liveRoute.totalDistanceKm * 1000 || TRACK_TOTAL_DISTANCE_METERS;
      const cameraDistance = computeRaceCameraDistance(activeRider, finishMeters);

      const renderer3D = threeRendererRef.current;
      if (renderer3D && activeRider) {
        renderer3D.setCourse(liveRoute, liveRoute.theme);
        renderer3D.render({
          riders: simRef.current.riders,
          groups: simRef.current.groups,
          cameraDistanceMeters: cameraDistance,
          selectedRiderId,
          zoom,
          dtSeconds: frameVisualDt,
          simElapsedSeconds: simRef.current.elapsedSeconds,
          simSpeed: frameSimSpeed,
          isPaused: gameState !== 'playing',
          paceCar: simRef.current.paceCar,
          isNeutralized: simRef.current.paceCar.active,
          teamBusCooldown:
            cooldownStateRef.current.phase === 'active' &&
            cooldownStateRef.current.mode === 'team-bus-erg'
              ? {
                  active: true,
                  cameraPreset: cooldownStateRef.current.cameraPreset,
                  playerCadenceRpm: activeRider.cadence,
                  playerPowerWatts: activeRider.realTrainerWatts ?? activeRider.power,
                }
              : null,
        });
      }

      if (gameState === 'playing') {
        animId = requestAnimationFrame(loop);
      }
    };

    if (gameState === 'playing') {
      animId = requestAnimationFrame(loop);
    } else {
      const activeRider =
        simRef.current.riders.find((r) => r.id === selectedRiderId) ||
        simRef.current.riders.find((r) => r.isPlayer) ||
        simRef.current.riders[0];
      if (activeRider) {
        const liveRoute = getActiveRoute();
        const finishMeters = liveRoute.totalDistanceKm * 1000 || TRACK_TOTAL_DISTANCE_METERS;
        const cameraDistance = computeRaceCameraDistance(activeRider, finishMeters);

        const renderer3D = threeRendererRef.current;
        if (renderer3D) {
          renderer3D.setCourse(liveRoute, liveRoute.theme);
          renderer3D.render({
            riders: simRef.current.riders,
            groups: simRef.current.groups,
            cameraDistanceMeters: cameraDistance,
            selectedRiderId,
            zoom,
            dtSeconds: 0,
            simElapsedSeconds: simRef.current.elapsedSeconds,
            simSpeed: simSpeedRef.current,
            isPaused: true,
            paceCar: simRef.current.paceCar,
            isNeutralized: simRef.current.paceCar.active,
            teamBusCooldown:
              cooldownStateRef.current.phase === 'active' &&
              cooldownStateRef.current.mode === 'team-bus-erg'
                ? {
                    active: true,
                    cameraPreset: cooldownStateRef.current.cameraPreset,
                    playerCadenceRpm: activeRider.cadence,
                    playerPowerWatts: activeRider.realTrainerWatts ?? activeRider.power,
                  }
                : null,
          });
        }
      }
    }
    return () => {
      if (animId) cancelAnimationFrame(animId);
    };
  }, [
    gameState,
    selectedRiderId,
    zoom,
    bleState.trainerStatus,
    is3DRendererReady,
    activeRoute,
    syncHudSnapshotFromSim,
  ]);

  // Initialize and synchronize the 3D Three.js renderer
  useEffect(() => {
    try {
      const canvas3D = canvas3DRef.current;
      if (!canvas3D) return;

      if (!threeRendererRef.current) {
        const renderer3D = new ThreeSceneRenderer();
        renderer3D.mount(canvas3D, graphicsPresetRef.current);
        threeRendererRef.current = renderer3D;
      }

      const renderer3D = threeRendererRef.current;
      if (!renderer3D) return;

      renderer3D.mountOverlay(canvas3DOverlayRef.current);
      const stage = stageRef.current ?? canvas3D.parentElement;
      if (stage && stage.clientWidth > 0 && stage.clientHeight > 0) {
        renderer3D.resize(stage.clientWidth, stage.clientHeight);
      }
      renderer3D.setGraphicsPreset(graphicsPresetRef.current);
      renderer3D.setEnhancedSceneryV1(enhancedSceneryV1Ref.current);
      renderer3D.setEnhancedSceneryV2(enhancedSceneryV2Ref.current);
      renderer3D.setTerrainColorMode(renderer3D.getTerrainColorMode());
      renderer3D.setWeatherMode(weather3DModeRef.current);
      renderer3D.setHudVisible(hudVisibleRef.current && gameStateRef.current !== 'title');
      renderer3D.setOverlayTagsVisible(show3DNameTagsRef.current);
      renderer3D.setCameraMode(camera3DModeRef.current);
      finishLineLookBackActiveRef.current = false;
      renderer3D.setLookBack(false);
      renderer3D.setDraftVisualizerEnabled(show3DDraftConeRef.current);
      renderer3D.setPacelineDebugEnabled(pacelineDebugEnabledRef.current);
      renderer3D.setProfilerEnabled(showPerfProfilerRef.current);
      renderer3D.setRacingLineDebugMode(racingLineDebugModeRef.current);
      renderer3D.setPackSolver(packSolverRef.current);
      const liveRoute = getActiveRoute();
      renderer3D.setCourse(liveRoute, liveRoute.theme);
      setIs3DRendererReady(true);

      const activeRider =
        simRef.current.riders.find((r) => r.id === selectedRiderIdRef.current) ||
        simRef.current.riders.find((r) => r.isPlayer) ||
        simRef.current.riders[0];
      if (activeRider) {
        const finishMeters = liveRoute.totalDistanceKm * 1000 || TRACK_TOTAL_DISTANCE_METERS;
        renderer3D.render({
          riders: simRef.current.riders,
          cameraDistanceMeters: computeRaceCameraDistance(activeRider, finishMeters),
          selectedRiderId: selectedRiderIdRef.current,
          zoom: zoomRef.current,
          dtSeconds: 0,
          simElapsedSeconds: simRef.current.elapsedSeconds,
          simSpeed: simSpeedRef.current,
          isPaused: true,
          paceCar: simRef.current.paceCar,
          isNeutralized: simRef.current.paceCar.active,
        });
      }
    } catch (err) {
      console.error('[Render3D] Failed to initialize 3D WebGL renderer:', err);
      setIs3DRendererReady(false);
      if (hudToastTimerRef.current !== null) {
        window.clearTimeout(hudToastTimerRef.current);
      }
      setHudToast('WebGL 3D renderer unavailable');
      hudToastTimerRef.current = window.setTimeout(() => {
        setHudToast(null);
        hudToastTimerRef.current = null;
      }, 3200);
    }
  }, [activeRoute, render3DAntialiasEnabled]);

  // Keep 3D projected rider tags hidden on the title screen backdrop and synced with [H] HUD toggle
  useEffect(() => {
    threeRendererRef.current?.setHudVisible(hudVisible && gameState !== 'title');
  }, [hudVisible, gameState, is3DRendererReady]);

  // Dispose WebGL 3D renderer cleanly on unmount
  useEffect(() => {
    return () => {
      threeRendererRef.current?.dispose();
      threeRendererRef.current = null;
    };
  }, []);

  // Full-Viewport ResizeObserver driving 3D WebGL and projected tag overlay canvases
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const handleResize = () => {
      const nextW = stage.clientWidth;
      const nextH = stage.clientHeight;
      if (nextW <= 0 || nextH <= 0) return;

      const renderer3D = threeRendererRef.current;
      if (renderer3D) {
        renderer3D.resize(nextW, nextH);
      }

      const activeRider =
        simRef.current.riders.find((r) => r.id === selectedRiderIdRef.current) ||
        simRef.current.riders.find((r) => r.isPlayer) ||
        simRef.current.riders[0];
      if (!activeRider || !renderer3D) return;

      const liveRoute = getActiveRoute();
      const finishMeters = liveRoute.totalDistanceKm * 1000 || TRACK_TOTAL_DISTANCE_METERS;
      const cameraDistance = computeRaceCameraDistance(activeRider, finishMeters);

      renderer3D.setCourse(liveRoute, liveRoute.theme);
      renderer3D.render({
        riders: simRef.current.riders,
        cameraDistanceMeters: cameraDistance,
        selectedRiderId: selectedRiderIdRef.current,
        zoom: zoomRef.current,
        dtSeconds: 0,
        simElapsedSeconds: simRef.current.elapsedSeconds,
        simSpeed: simSpeedRef.current,
        isPaused: true,
        paceCar: simRef.current.paceCar,
        isNeutralized: simRef.current.paceCar.active,
      });
    };

    const ro = new ResizeObserver(() => {
      handleResize();
    });
    ro.observe(stage);
    handleResize();

    window.addEventListener('resize', handleResize);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', handleResize);
      if (hudToastTimerRef.current !== null) {
        window.clearTimeout(hudToastTimerRef.current);
      }
      if (hudHiddenToastFadeTimerRef.current !== null) {
        window.clearTimeout(hudHiddenToastFadeTimerRef.current);
      }
      if (hudHiddenToastClearTimerRef.current !== null) {
        window.clearTimeout(hudHiddenToastClearTimerRef.current);
      }
    };
  }, []);

  const activeSector = getSectorAtDistance(playerState.distance);

  return (
    <div className="fixed inset-0 w-screen h-screen overflow-hidden bg-slate-950 text-slate-100 select-none font-sans">
      {/* Full-Viewport Live Race Stage (100vw x 100vh) */}
      <div
        ref={stageRef}
        data-testid="race-screen-viewport"
        className="relative w-full h-full bg-slate-950 overflow-hidden"
      >
        <canvas
          key={render3DAntialiasEnabled ? 'canvas-3d-aa-on' : 'canvas-3d-aa-off'}
          ref={canvas3DRef}
          data-testid="race-canvas-3d"
          className="absolute inset-0 w-full h-full block"
        />
        <canvas
          ref={canvas3DOverlayRef}
          data-testid="race-canvas-3d-overlay"
          className={`pointer-events-none absolute inset-0 w-full h-full block z-[5] ${
            gameState !== 'title' ? '' : 'hidden'
          }`}
        />

        {/* Unified Floating HUD Layer (toggled cleanly by global [H] hotkey) */}
        {gameState !== 'title' && (
          <div
            data-testid="race-hud-layer"
            aria-hidden={!hudVisible}
            className={`absolute inset-0 z-10 pointer-events-none transition-opacity duration-150 ${
              hudVisible ? 'opacity-100' : 'opacity-0 hud-layer-hidden'
            }`}
          >
            {/* Unified 3-Region Floating HUD: Flex Left Column | High-Contrast Top-Center | Flex Right Column */}
            {(() => {
              const distToGoMeters = Math.max(0, activeRoute.totalDistanceKm * 1000 - playerState.distance);
              const toGoLabel =
                distToGoMeters <= 600
                  ? `${Math.round(distToGoMeters)} m`
                  : `${(distToGoMeters / 1000).toFixed(1)} km`;

              const sortedStandings = [...allRidersState].sort((a, b) => {
                if (a.hasFinished && b.hasFinished) {
                  return (a.finishRank || 999) - (b.finishRank || 999);
                }
                if (a.hasFinished) return -1;
                if (b.hasFinished) return 1;
                return b.distance - a.distance;
              });
              const playerRank = Math.max(1, sortedStandings.findIndex((r) => r.id === playerState.id) + 1);
              const totalField = allRidersState.length || 1;

              const isBleTrainerLive = bleState.trainerStatus === 'connected';
              const isStartCountdownBlockingHud = isStartCountdownBlocking(startCountdownHud);
              const isStartCountdownHoldingHud =
                isStartCountdownBlockingHud && startCountdownHud.preserveStandingZero !== false;
              const speedKph = isStartCountdownHoldingHud ? 0 : Math.round(mpsToKph(playerState.speed));
              const rideTelemetry = computeRideTelemetryReadout({
                distanceMeters: playerState.distance,
                elapsedSeconds: elapsedSecondsState,
                isStandingZero: isStartCountdownHoldingHud,
              });
              const displayProWattsRaw = isStartCountdownHoldingHud
                ? 0
                : isBleTrainerLive &&
                  playerState.isTrainerControlled &&
                  typeof playerState.hudProWatts3s === 'number'
                ? playerState.hudProWatts3s
                : playerState.power;
              const proWatts = Math.round(displayProWattsRaw);
              const proWkg = (displayProWattsRaw / Math.max(40, playerState.weightKg)).toFixed(1);
              const isPlayerBoxedIn = Boolean(playerState.isBoxedIn && !playerState.hasFinished);
              const isPlayerInOutsideWind = Boolean(
                playerState.isInOutsideWind &&
                  !isPlayerBoxedIn &&
                  !playerState.tetheredTeammateId &&
                  !playerState.hasFinished
              );
              const isPlayerManualBraking = Boolean(
                playerState.isManualBraking && !playerState.hasFinished
              );
              const isPlayerHudBraking = isPlayerActivelyBraking({
                isBraking: playerState.isBraking,
                brakeIntensity: playerState.brakeIntensity,
                isManualBraking: playerState.isManualBraking,
                packFeatherBrakeDecelMps2: playerState.packFeatherBrakeDecelMps2,
                isTrainerControlled: playerState.isTrainerControlled,
                autoBrakeFeathering,
                hasFinished: playerState.hasFinished,
                isStartCountdownHolding: isStartCountdownBlockingHud,
              });
              const manualBrakeLevel = Math.max(
                0,
                Math.min(1, playerState.manualBrakeLevel ?? 0)
              );
              const boxedGovernedWatts = Math.round(
                typeof playerState.physioPowerWatts === 'number' &&
                  Number.isFinite(playerState.physioPowerWatts)
                  ? playerState.physioPowerWatts
                  : playerState.power
              );
              const realWatts = isStartCountdownHoldingHud
                ? 0
                : Math.round(playerState.hudRealTrainerWatts3s ?? playerState.realTrainerWatts ?? 0);
              const hudPowerMetrics = computePlayerHudPowerMetrics({
                isBleTrainerLive,
                realWatts,
                proWatts: displayProWattsRaw,
                proWeightKg: playerState.weightKg,
                boxedGovernedProWatts: boxedGovernedWatts,
                userProfile: userPowerProfile,
                proTarget: {
                  criticalPower: playerState.criticalPower,
                  maxSprintPower: playerState.maxSprintPower,
                  wPrimeMax: playerState.wPrimeMax,
                },
              });
              const playerWPrimePct = Math.max(
                0,
                Math.min(
                  100,
                  Math.round(
                    ((playerState.wPrimeBal ?? 0) / Math.max(1, playerState.wPrimeMax || 1)) * 100
                  )
                )
              );
              const hrBpm = Math.round(playerState.heartRate);
              const cadRpm = isStartCountdownHoldingHud ? 0 : Math.round(playerState.cadence);
              const draftPct = playerState.botErgRacePackMode
                ? 0
                : Math.round((playerState.draftBenefit ?? 0) * 100);
              const surfaceName = getRoadSurfaceLabel(activeSector.roadType);

              const isGroupRideHud = isGroupRideRider(playerState);
              const routeBanners = isGroupRideHud ? [] : resolveRouteBanners(activeRoute);
              const nextBanner = routeBanners.find(
                (b) => b.distanceKm * 1000 > playerState.distance
              );
              const formatBannerDist = (meters: number) =>
                meters < 1000
                  ? `${Math.max(0, Math.round(meters))} m`
                  : `${(meters / 1000).toFixed(1)} km`;

              const milestone = getNextMilestoneInfo({
                nextBanner,
                route: activeRoute,
                playerDistanceMeters: playerState.distance,
                hasFinished: playerState.hasFinished,
                isStageRace: Boolean(activeTourSave),
              });

              const nextBadgeColor =
                milestone.kind === 'kom'
                  ? 'text-rose-400'
                  : milestone.kind === 'sprint'
                  ? 'text-emerald-400'
                  : 'text-amber-300';
              const nextDistText =
                milestone.kind === 'finished'
                  ? 'Complete'
                  : formatBannerDist(milestone.remainingMeters);
              const nextPointsBadgeClass =
                milestone.pointsCategory === 'kom'
                  ? 'bg-rose-950/90 text-rose-200 border-rose-700/80'
                  : milestone.pointsCategory === 'sprint'
                  ? 'bg-emerald-950/90 text-emerald-200 border-emerald-700/80'
                  : 'bg-stone-800/90 text-stone-300 border-stone-600/80';

              const activeCareerSession = activeCareerSessionRef.current;
              const isCareerTrainingActive = activeCareerSession?.kind === 'training';
              const isTeamShootoutActive = activeCareerSession?.kind === 'team_shootout';
              const isCareerBotErgPackHud = Boolean(
                isCareerTrainingActive &&
                  (trainingControlMode === 'bot_erg' ||
                    activeCareerSession.useBotErgRacePack ||
                    playerState.botErgRacePackMode)
              );
              const isCareerCompanionEscortHud = Boolean(
                isCareerTrainingActive &&
                  trainingControlMode !== 'bot_erg' &&
                  activeCareerSession.useCompanionEscort
              );
              const isCareerAdaptiveTrainingHud = Boolean(
                isCareerTrainingActive && (isCareerBotErgPackHud || isCareerCompanionEscortHud)
              );
              const isIntervalWorkoutHud = Boolean(
                isCareerTrainingActive &&
                  cooldownState.phase !== 'active' &&
                  activeCareerSession.structuredWorkout
              );

              const komDisplayLabel = milestone.labelType.replace(/^KOM\s+(.+)$/i, '$1 KOM');
              const showNextCheckpointPill =
                !isCareerTrainingActive &&
                !isGroupRideHud &&
                (milestone.kind === 'kom' ||
                  milestone.kind === 'sprint' ||
                  (milestone.kind === 'finish' &&
                    milestone.pointsCategory !== 'none' &&
                    milestone.maxPoints > 0));

              const rawRouteName = (activeRoute.name || '').trim();
              const strippedStageRouteName =
                rawRouteName.replace(/^(?:\s*Stage\s+\d+\s*[·:\-–—]\s*)+/i, '').trim() ||
                rawRouteName;
              const dedupedSingleRouteName = rawRouteName.replace(
                /^(\s*Stage\s+\d+\s*[·:\-–—]\s*)+/i,
                (match) => {
                  const first = match.match(/Stage\s+\d+/i)?.[0];
                  return first ? `${first} · ` : '';
                }
              );
              const compactStageLabel = activeTourSave
                ? `Stage ${Math.min(
                    activeTourSave.currentStageIndex + 1,
                    activeTourSave.tour.stages.length
                  )} · ${strippedStageRouteName}`
                : `${dedupedSingleRouteName} · ${activeRoute.totalDistanceKm}km`;

              const cycleLiveSimSpeed = () => {
                const idx = SIM_SPEED_OPTIONS.indexOf(simSpeed);
                const nextSpd = SIM_SPEED_OPTIONS[(idx + 1) % SIM_SPEED_OPTIONS.length];
                handleSetSimSpeed(nextSpd);
              };

              const userSquadRiders = allRidersState.filter(
                (r) =>
                  r.isUserTeam ||
                  ((Boolean(activeTourSave) ||
                    competitorMakeup === 'team' ||
                    competitorMakeup === 'world-championships') &&
                    Boolean(playerState.team) &&
                    r.team === playerState.team)
              );
              const squadList =
                userSquadRiders.length > 0
                  ? userSquadRiders
                  : allRidersState.filter((r) => r.isPlayer);
              const hasDomestiques = squadList.some(
                (r) => !r.isPlayer && r.teamRole === 'domestique'
              );
              const activePlayerRider =
                allRidersState.find((r) => r.isPlayer) || playerState;
              const domestiqueDsOrder =
                activePlayerRider.teamRole === 'domestique' &&
                !isGroupRideRider(activePlayerRider)
                  ? evaluatePlayerDomestiqueDsOrder({
                      player: activePlayerRider,
                      allRiders: allRidersState,
                      groups: groupsState,
                      playerTeamOrder,
                      teamTacticsContext: teamTacticsContextRef.current,
                      totalDistanceKm: activeRoute.totalDistanceKm,
                      stageProfile: analyzeStageProfile(activeRoute),
                      routeBanners: resolveRouteBanners(activeRoute),
                      isNeutralized: paceCarState.active,
                      neutralPaceCarWatts: paceCarState.powerWatts,
                      neutralRemainingKm: Math.max(
                        0,
                        (paceCarState.neutralEndMeters - activePlayerRider.distance) / 1000
                      ),
                      previousOrderId: activePlayerRider.activeDomestiqueDsOrderId ?? null,
                    })
                  : null;
              const domestiqueLeaderProximity =
                activePlayerRider.teamRole === 'domestique' &&
                !isGroupRideRider(activePlayerRider) &&
                cooldownState.phase !== 'active'
                  ? buildProtectedLeaderProximity({
                      player: activePlayerRider,
                      allRiders: allRidersState,
                      groups: groupsState,
                      stageJob:
                        activeCareerSession?.kind === 'race' && careerDsHudSnapshot
                          ? careerDsHudSnapshot.stageJob
                          : activePlayerRider.stageJob,
                      protectedLeaderId:
                        careerDsTrackerRef.current?.protectedLeaderId ??
                        activePlayerRider.careerProtectedLeaderId,
                      gradePct: (activePlayerRider.currentGradient ?? 0) * 100,
                    })
                  : null;
              const meterSmootherForOverlay = targetMeterSmootherRef.current;
              const pullMeterState = evaluatePlayerPullAndMeterState({
                player: activePlayerRider,
                allRiders: allRidersState,
                groups: groupsState,
                teamOrder: playerTeamOrder,
                userPowerProfile,
                domestiqueDsOrder,
                isNeutralized: !isGroupRideRider(activePlayerRider) && paceCarState.active,
                fallbackRealWatts:
                  bleState.trainerStatus === 'connected'
                    ? isStartCountdownHoldingHud
                      ? 0
                      : bleState.rawPowerWatts
                    : undefined,
                smoothedLiveRealWatts: meterSmootherForOverlay.latestLiveReal5s ?? undefined,
                smoothedTargetProWatts:
                  meterSmootherForOverlay.wasVisible &&
                  meterSmootherForOverlay.smoothedTargetProWatts !== null
                    ? meterSmootherForOverlay.smoothedTargetProWatts
                    : undefined,
              });

              const showBreakawayCoopLeft = Boolean(
                breakawayCoopSession.inSmallGroup && breakawayCoopSession.bannerVisible
              );
              const showChasseLeft = Boolean(chassePatateSession.visible);
              const showBaroudeurLeft = Boolean(baroudeurSession.visible);
              const hasLeftContextual =
                showBreakawayCoopLeft || showChasseLeft || showBaroudeurLeft;

              const effectiveProfileHeightPx = smallScreenHud
                ? Math.min(profileHeightPx, SMALL_SCREEN_PROFILE_HEIGHT_PX)
                : profileHeightPx;
              const columnHeightStyle = {
                height: `calc(100% - ${effectiveProfileHeightPx + 26}px)`,
              };

              return (
                <>
                  {/* LEFT FLEX COLUMN: Stage/Cam/Zoom -> Groups & Gaps -> Contextual Widgets -> Team Roster (mt-auto) */}
                  <div
                    style={columnHeightStyle}
                    className={`pointer-events-none absolute top-2 left-3 z-20 ${
                      smallScreenHud ? 'w-[228px] sm:w-[244px]' : 'w-[250px] sm:w-[268px]'
                    } flex flex-col gap-2`}
                  >
                    {/* 1. Compact Stage / Cam / Zoom bar */}
                    <div className="shrink-0 flex flex-col items-start gap-1.5 w-full">
                      {isTopLeftHudCollapsed ? (
                        <button
                          type="button"
                          data-testid="hud-stage-compact-strip"
                          aria-expanded={false}
                          title={`${activeRoute.name} — Click to expand Stage, Camera & Zoom controls`}
                          onClick={() => setIsTopLeftHudCollapsed(false)}
                          className={`pointer-events-auto w-full bg-slate-950/84 hover:bg-slate-900/92 border border-white/15 hover:border-[#00E5FF]/75 rounded font-mono text-slate-100 shadow-sm cursor-pointer flex items-center justify-between gap-1.5 text-left transition-colors ${
                            smallScreenHud ? 'px-2.5 py-1.5 text-[13px]' : 'px-2 py-1 text-[11px]'
                          }`}
                        >
                          <span className="flex items-center gap-1 min-w-0">
                            <span className="text-slate-400 shrink-0" aria-hidden="true">▸</span>
                            <span data-testid="hud-stage-label" className="truncate font-semibold">
                              {compactStageLabel}
                            </span>
                          </span>
                          <span
                            className={`${
                              smallScreenHud ? 'text-[12.5px]' : 'text-[10.5px]'
                            } text-[#00E5FF] font-bold tabular-nums shrink-0`}
                          >
                            {Math.round(zoom * 100)}%
                          </span>
                        </button>
                      ) : (
                        <>
                          <div className="w-full flex items-center gap-1 bg-slate-950/78 border border-white/15 rounded px-2 py-0.5 text-[11px] font-mono text-slate-100 shadow-sm pointer-events-auto">
                            <button
                              type="button"
                              data-testid="hud-stage-collapse-btn"
                              aria-expanded={true}
                              title="Collapse Stage, Camera & Zoom into compact strip"
                              onClick={() => setIsTopLeftHudCollapsed(true)}
                              className="text-slate-400 hover:text-white shrink-0 cursor-pointer leading-none px-0.5"
                            >
                              ▾
                            </button>
                            <div
                              data-testid="hud-stage-label"
                              title={`${activeRoute.name} (${activeRoute.totalDistanceKm}km · ${activeRoute.totalAscentMeters}m D+)`}
                              className="min-w-0 flex-1 truncate"
                            >
                              {compactStageLabel}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 w-full">
                            <div className="flex-1 min-w-0 bg-slate-950/78 text-[#FFD700] text-[11px] font-mono px-2 py-1 border border-white/15 rounded flex items-center gap-1">
                              <span className="truncate">
                                CAM:{' '}
                                <b className="text-white">
                                  {allRidersState.find((r) => r.id === selectedRiderId)?.name || playerState.name}
                                </b>
                              </span>
                              {selectedRiderId !== playerState.id && (
                                <span className="text-[#00E5FF] font-bold shrink-0">(Spec)</span>
                              )}
                            </div>
                            <div className="shrink-0 bg-slate-950/78 text-[#FFD700] text-[11px] font-mono px-1.5 py-0.5 border border-white/15 rounded flex items-center gap-1 shadow-md pointer-events-auto">
                              <span className="text-[10px] text-[#FFD700] font-pixel mr-0.5">ZOOM</span>
                              <button
                                onClick={handleZoomOut}
                                aria-label="Zoom Out"
                                title="Zoom Out (Mouse Wheel Down, '-' or 'X')"
                                className="w-[20px] h-[20px] flex items-center justify-center bg-slate-900/75 hover:bg-[#FF8C00] hover:text-[#121824] active:bg-[#FFD700] text-white font-bold border border-white/15 rounded-sm select-none cursor-pointer"
                              >
                                -
                              </button>
                              <button
                                onClick={handleResetZoom}
                                aria-label="Reset Zoom"
                                title="Reset Zoom to 100% ('0')"
                                className="px-1 h-[20px] flex items-center justify-center bg-slate-900/75 hover:bg-slate-800/80 text-[#00E5FF] font-bold border border-white/15 rounded-sm select-none text-[10.5px] cursor-pointer tabular-nums"
                              >
                                {Math.round(zoom * 100)}%
                              </button>
                              <button
                                onClick={handleZoomIn}
                                aria-label="Zoom In"
                                title="Zoom In (Mouse Wheel Up, '+' or 'Z')"
                                className="w-[20px] h-[20px] flex items-center justify-center bg-slate-900/75 hover:bg-[#FF8C00] hover:text-[#121824] active:bg-[#FFD700] text-white font-bold border border-white/15 rounded-sm select-none cursor-pointer"
                              >
                                +
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {/* 1b. Human Trainer Telemetry Card (Avg Pwr, NP, TSS; expands in workout mode to include Elapsed, kcal, Avg Lap) */}
                    {(() => {
                      const isExpandedWorkoutCard =
                        isIntervalWorkoutHud || isCareerAdaptiveTrainingHud;
                      const fallbackElapsed = isIntervalWorkoutHud
                        ? workoutElapsedHudSec
                        : simRef.current.elapsedSeconds;
                      const trainerStats = formatHumanTrainerSessionStats(
                        fitSummary,
                        isExpandedWorkoutCard ? fallbackElapsed : undefined
                      );
                      const cellLabelCls = smallScreenHud ? 'text-[10.5px]' : 'text-[9.5px]';
                      const cellValueCls = smallScreenHud ? 'text-[14px]' : 'text-[12.5px]';
                      return (
                        <div
                          data-testid="hud-trainer-power-stats"
                          title={
                            trainerStats.hasData
                              ? `Human Trainer Session (${fitSummary.sampleCount}s · CP ${userPowerProfile.userCpWatts}W): Avg ${trainerStats.avgPowerLabel} · NP ${trainerStats.normalizedPowerLabel} · TSS ${trainerStats.tssLabel} · Elapsed ${trainerStats.elapsedLabel} · ${trainerStats.caloriesLabel} kcal · Lap ${trainerStats.currentLapNumber} Avg ${trainerStats.avgLapPowerLabel}`
                              : `Human Trainer Stats (CP ${userPowerProfile.userCpWatts}W) — pair a smart trainer to record Average Power, Normalized Power, TSS, kcal, and Avg Lap Power`
                          }
                          className={`shrink-0 w-full bg-slate-950/78 border border-white/15 rounded font-mono text-slate-100 shadow-sm tabular-nums select-none ${
                            isExpandedWorkoutCard ? 'divide-y divide-white/10' : ''
                          }`}
                        >
                          <div
                            className={`grid grid-cols-3 divide-x divide-white/10 ${
                              smallScreenHud ? 'px-1.5 py-1.5' : 'px-1.5 py-1'
                            }`}
                          >
                            <div className="flex flex-col items-center justify-center px-1 min-w-0">
                              <span className={`${cellLabelCls} text-slate-400 leading-none whitespace-nowrap`}>
                                Avg Pwr
                              </span>
                              <span
                                data-testid="hud-trainer-avg-power"
                                className={`${cellValueCls} font-bold leading-tight mt-0.5 ${
                                  trainerStats.hasData ? 'text-[#00E5FF]' : 'text-slate-500'
                                }`}
                              >
                                {trainerStats.avgPowerLabel}
                              </span>
                            </div>
                            <div className="flex flex-col items-center justify-center px-1 min-w-0">
                              <span className={`${cellLabelCls} text-slate-400 leading-none whitespace-nowrap`}>
                                NP
                              </span>
                              <span
                                data-testid="hud-trainer-normalized-power"
                                className={`${cellValueCls} font-bold leading-tight mt-0.5 ${
                                  trainerStats.hasData ? 'text-[#FFD700]' : 'text-slate-500'
                                }`}
                              >
                                {trainerStats.normalizedPowerLabel}
                              </span>
                            </div>
                            <div className="flex flex-col items-center justify-center px-1 min-w-0">
                              <span className={`${cellLabelCls} text-slate-400 leading-none whitespace-nowrap`}>
                                TSS
                              </span>
                              <span
                                data-testid="hud-trainer-tss"
                                className={`${cellValueCls} font-bold leading-tight mt-0.5 ${
                                  trainerStats.hasData ? 'text-emerald-300' : 'text-slate-500'
                                }`}
                              >
                                {trainerStats.tssLabel}
                              </span>
                            </div>
                          </div>
                          {isExpandedWorkoutCard && (
                            <div
                              data-testid="hud-trainer-workout-extra-row"
                              className={`grid grid-cols-3 divide-x divide-white/10 ${
                                smallScreenHud ? 'px-1.5 py-1.5' : 'px-1.5 py-1'
                              }`}
                            >
                              <div className="flex flex-col items-center justify-center px-1 min-w-0">
                                <span className={`${cellLabelCls} text-slate-400 leading-none whitespace-nowrap`}>
                                  Elapsed
                                </span>
                                <span
                                  data-testid="hud-trainer-elapsed"
                                  className={`${cellValueCls} font-bold leading-tight mt-0.5 text-slate-100`}
                                >
                                  {trainerStats.elapsedLabel}
                                </span>
                              </div>
                              <div className="flex flex-col items-center justify-center px-1 min-w-0">
                                <span className={`${cellLabelCls} text-slate-400 leading-none whitespace-nowrap`}>
                                  kcal
                                </span>
                                <span
                                  data-testid="hud-trainer-kcal"
                                  className={`${cellValueCls} font-bold leading-tight mt-0.5 ${
                                    trainerStats.hasData ? 'text-orange-300' : 'text-slate-500'
                                  }`}
                                >
                                  {trainerStats.caloriesLabel}
                                </span>
                              </div>
                              <div className="flex flex-col items-center justify-center px-1 min-w-0">
                                <span
                                  className={`${cellLabelCls} text-slate-400 leading-none whitespace-nowrap`}
                                  title={`Current Lap ${trainerStats.currentLapNumber} Average Power`}
                                >
                                  Avg Lap
                                </span>
                                <span
                                  data-testid="hud-trainer-avg-lap-power"
                                  className={`${cellValueCls} font-bold leading-tight mt-0.5 ${
                                    trainerStats.avgLapPowerLabel !== '--'
                                      ? 'text-sky-300'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {trainerStats.avgLapPowerLabel}
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* 2. Groups & Gaps (hidden during adaptive training & interval workouts) */}
                    {!isCareerAdaptiveTrainingHud && !isIntervalWorkoutHud && (
                      <HudGroupGapsPanel
                        player={playerState}
                        groups={groupsState}
                        elapsedSeconds={elapsedSecondsState}
                        groupRidePullDurationSec={groupRidePullDurationSec}
                        totalActiveRiders={allRidersState.filter((r) => !r.hasFinished).length}
                        chaingangState={chaingangHudState}
                        onSwitchTrainingStyle={handleSwitchTrainingStyle}
                        onSelectRiderCamera={handleFocusRiderCamera}
                        raceFormationHud={raceFormationHudState}
                        isCareerEscortActive={isCareerCompanionEscortHud}
                        isBotErgRacePackActive={isCareerBotErgPackHud}
                        smallScreenMode={smallScreenHud}
                      />
                    )}

                    {/* 3. Contextual Left Slot (Breakaway Coop, Chasse Patate, Baroudeur) */}
                    {hasLeftContextual && (
                      <div className="shrink-0 flex flex-col gap-1.5 w-full">
                        <BreakawayCoopBanner
                          session={breakawayCoopSession}
                          onChoose={handleSelectBreakawayCoopChoice}
                          onDismiss={handleDismissBreakawayCoopBanner}
                        />

                        {chassePatateSession.visible && chassePatateSession.phase === 'active' ? (
                          <ChassePatateMeterHud session={chassePatateSession} />
                        ) : baroudeurSession.visible && baroudeurSession.phase === 'active' ? (
                          <BaroudeurMeterHud session={baroudeurSession} />
                        ) : baroudeurSession.visible ? (
                          <BaroudeurMeterHud session={baroudeurSession} />
                        ) : chassePatateSession.visible ? (
                          <ChassePatateMeterHud session={chassePatateSession} />
                        ) : null}
                      </div>
                    )}

                    {/* 4. Team Roster (hidden during interval workouts and Team Shootout) */}
                    {!isIntervalWorkoutHud && !isTeamShootoutActive && (
                      <TeamControlSidebar
                        embedded
                        smallScreenMode={smallScreenHud}
                        riders={allRidersState}
                        teamRiders={squadList}
                        activeRiderId={selectedRiderId}
                        fallbackRealWatts={
                          bleState.trainerStatus === 'connected'
                            ? isStartCountdownHoldingHud
                              ? 0
                              : bleState.rawPowerWatts
                            : 0
                        }
                        pullDurationSec={groupRidePullDurationSec}
                        pullMeterState={pullMeterState}
                        chaingangState={chaingangHudState}
                        careerAdaptiveMode={
                          isCareerBotErgPackHud
                            ? 'bot-erg'
                            : isCareerCompanionEscortHud
                            ? 'companion-escort'
                            : null
                        }
                        escortFormationMode={careerEscortHudMode}
                        onSelectControlRider={handleFocusRiderCamera}
                      />
                    )}
                  </div>

                  {/* TOP-CENTER TRAINER TELEMETRY + FLANKING STATUS CARDS + BANNERS + RADIO */}
                  <div
                    className={`pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1 ${
                      smallScreenHud
                        ? 'max-w-[calc(100vw-300px)] sm:max-w-[calc(100vw-340px)]'
                        : 'max-w-[calc(100vw-562px)] sm:max-w-[calc(100vw-612px)]'
                    }`}
                  >
                    <div className="relative flex items-center justify-center">
                      {/* Left Flanking Card: Exposed Outside Wind (zero-shift outside center HUD) */}
                      {isPlayerInOutsideWind && (
                        <div
                          data-testid="hud-outside-wind-badge"
                          title="Riding in the exposed outside passing lane — paying wind drag to filter or move up"
                          className="absolute right-full mr-2 top-1/2 -translate-y-1/2 bg-slate-950/92 border border-sky-400/75 rounded-lg px-2.5 py-1.5 shadow-xl flex flex-col items-center justify-center leading-tight whitespace-nowrap tabular-nums"
                        >
                          <span className="text-[10px] font-pixel text-sky-300 tracking-wide">
                            WIND
                          </span>
                          <span className="text-[10px] font-mono font-semibold text-sky-100/90 mt-0.5">
                            EXPOSED
                          </span>
                        </div>
                      )}

                      <div
                        data-testid="hud-player-telemetry"
                        data-small-screen={smallScreenHud ? 'true' : 'false'}
                        data-braking={isPlayerHudBraking ? 'true' : 'false'}
                        className={`${
                          isPlayerHudBraking
                            ? 'hud-braking-pulse border-rose-400'
                            : 'bg-slate-950/92 border-[#FFD700]/80'
                        } text-white font-mono border rounded-lg flex flex-col items-center shadow-xl whitespace-nowrap tabular-nums transition-colors duration-150 ${
                          smallScreenHud ? 'px-4 py-2 gap-1.5' : 'px-3.5 py-1.5 gap-1'
                        }`}
                      >
                        {/* Row 1: Rider Output (SPD, PWR [or PRO + W' in sim], HR, CAD) */}
                        <div
                          data-testid="hud-telemetry-row-1"
                          className={`flex items-center justify-center border-b border-white/15 w-full ${
                            smallScreenHud ? 'gap-2.5 sm:gap-3.5 pb-1.5' : 'gap-2 sm:gap-2.5 pb-1'
                          }`}
                        >
                          <div className="flex items-baseline gap-1">
                            <span
                              className={`${
                                smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                              } text-[#FFD700] font-pixel`}
                            >
                              SPD
                            </span>
                            <span
                              className={`${
                                smallScreenHud
                                  ? 'text-[22px] sm:text-[26px] font-extrabold'
                                  : 'text-[15px] lg:text-[17px] font-bold'
                              } text-white leading-none`}
                            >
                              {speedKph}
                            </span>
                            <span
                              className={`${
                                smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                              } text-slate-300`}
                            >
                              km/h
                            </span>
                          </div>
                          <span className="text-white/25">|</span>
                          <div
                            data-testid="hud-player-avg-speed"
                            title={`Average speed: ${rideTelemetry.avgSpeedLabel} km/h`}
                            className="flex items-baseline gap-1"
                          >
                            <span
                              className={`${
                                smallScreenHud ? 'text-[11px]' : 'text-[10px]'
                              } text-slate-400 font-pixel`}
                            >
                              AVG
                            </span>
                            <span
                              className={`${
                                smallScreenHud
                                  ? 'text-[19px] sm:text-[22px] font-extrabold'
                                  : 'text-[14px] lg:text-[16px] font-bold'
                              } text-slate-100 leading-none`}
                            >
                              {rideTelemetry.avgSpeedLabel}
                            </span>
                            {!smallScreenHud && (
                              <span className="hidden xl:inline text-[10px] text-slate-400">
                                km/h
                              </span>
                            )}
                          </div>
                          <span className="text-white/25">|</span>
                          {hudPowerMetrics.showPlayerOnly ? (
                            <div
                              data-testid="hud-player-power"
                              className="flex items-baseline gap-1"
                            >
                              <span
                                className={`${
                                  smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                                } text-[#00E5FF] font-pixel`}
                              >
                                PWR
                              </span>
                              <span
                                className={`${
                                  smallScreenHud
                                    ? 'text-[23px] sm:text-[27px]'
                                    : 'text-[16px] lg:text-[19px]'
                                } font-extrabold text-[#00E5FF] leading-none tracking-tight`}
                              >
                                {hudPowerMetrics.displayWatts}W
                              </span>
                              <span
                                className={`${
                                  smallScreenHud ? 'text-[13px]' : 'text-[11px]'
                                } text-slate-200 font-semibold`}
                              >
                                ({hudPowerMetrics.displayWkg})
                              </span>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-baseline gap-1">
                                <span
                                  className={`${
                                    smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                                  } text-[#FFD700] font-pixel`}
                                >
                                  PRO
                                </span>
                                <span
                                  className={`${
                                    smallScreenHud
                                      ? 'text-[23px] sm:text-[27px]'
                                      : 'text-[16px] lg:text-[19px]'
                                  } font-extrabold text-[#FFD700] leading-none tracking-tight`}
                                >
                                  {proWatts}W
                                </span>
                                <span
                                  className={`${
                                    smallScreenHud ? 'text-[13px]' : 'text-[11px]'
                                  } text-slate-200 font-semibold`}
                                >
                                  ({proWkg})
                                </span>
                              </div>
                              <span className="text-white/25">|</span>
                              <div className="flex items-baseline gap-1" data-testid="hud-player-wprime">
                                <span
                                  className={`${
                                    smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                                  } text-[#00E5FF] font-pixel`}
                                >
                                  W&apos;
                                </span>
                                <span
                                  className={`${
                                    smallScreenHud
                                      ? 'text-[23px] sm:text-[27px]'
                                      : 'text-[16px] lg:text-[19px]'
                                  } font-extrabold leading-none tracking-tight ${
                                    playerWPrimePct <= 15
                                      ? 'text-rose-400'
                                      : playerWPrimePct <= 40
                                      ? 'text-[#FFD700]'
                                      : 'text-[#00E5FF]'
                                  }`}
                                >
                                  {playerWPrimePct}%
                                </span>
                              </div>
                            </>
                          )}
                          <span className="text-white/25">|</span>
                          <div className="flex items-baseline gap-1">
                            <span
                              className={`${
                                smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                              } text-rose-400 font-pixel`}
                            >
                              HR
                            </span>
                            <span
                              className={`${
                                smallScreenHud
                                  ? 'text-[22px] sm:text-[26px] font-extrabold'
                                  : 'text-[15px] lg:text-[17px] font-bold'
                              } text-rose-300 leading-none`}
                            >
                              {hrBpm}
                            </span>
                          </div>
                          <span className="text-white/25">|</span>
                          <div className="flex items-baseline gap-1">
                            <span
                              className={`${
                                smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                              } text-slate-300 font-pixel`}
                            >
                              CAD
                            </span>
                            <span
                              className={`${
                                smallScreenHud
                                  ? 'text-[22px] sm:text-[26px] font-extrabold'
                                  : 'text-[15px] lg:text-[17px] font-bold'
                              } text-slate-100 leading-none`}
                            >
                              {cadRpm}
                            </span>
                          </div>
                        </div>

                        {/* Row 2: Race & Course Info (DRAFT, GRADE, TO GO, LAP, POS) */}
                        <div
                          data-testid="hud-telemetry-row-2"
                          className={`flex items-center justify-center pt-0.5 w-full ${
                            smallScreenHud ? 'gap-2.5 sm:gap-3.5' : 'gap-2 sm:gap-2.5'
                          }`}
                        >
                          <div className="flex items-baseline gap-1">
                            {isCareerBotErgPackHud ? (
                              <span
                                className={`${
                                  smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                                } text-slate-400 font-pixel`}
                              >
                                NO DRAFT
                              </span>
                            ) : (
                              <>
                                <span
                                  className={`${
                                    smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                                  } text-emerald-400 font-pixel`}
                                >
                                  DRAFT
                                </span>
                                <span
                                  className={`${
                                    smallScreenHud
                                      ? 'text-[19px] sm:text-[22px] font-extrabold'
                                      : 'text-[15px] lg:text-[16px] font-bold'
                                  } leading-none ${
                                    draftPct > 5 ? 'text-emerald-300' : 'text-slate-300'
                                  }`}
                                >
                                  -{draftPct}%
                                </span>
                              </>
                            )}
                          </div>
                        <span className="text-white/25">|</span>
                        <div className="flex items-baseline gap-1">
                          <span
                            className={`${
                              smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                            } text-amber-400 font-pixel`}
                          >
                            GRADE
                          </span>
                          <span
                            className={`${
                              smallScreenHud
                                ? 'text-[20px] sm:text-[24px]'
                                : 'text-[16px] lg:text-[19px]'
                            } font-extrabold leading-none tracking-tight ${
                              playerState.currentGradient >= 0.06
                                ? 'text-rose-400'
                                : playerState.currentGradient >= 0.02
                                ? 'text-amber-300'
                                : playerState.currentGradient <= -0.02
                                ? 'text-sky-400'
                                : 'text-emerald-400'
                            }`}
                          >
                            {playerState.currentGradient >= 0 ? '+' : ''}
                            {(playerState.currentGradient * 100).toFixed(1)}%
                          </span>
                          {!smallScreenHud && (
                            <span className="hidden lg:inline text-[10.5px] text-slate-300">
                              · {surfaceName}
                            </span>
                          )}
                        </div>
                        <span className="text-white/25">|</span>
                        <div
                          data-testid="hud-player-dist-ridden"
                          title={`Distance ridden: ${rideTelemetry.distanceRiddenLabel}`}
                          className="flex items-baseline gap-1"
                        >
                          <span
                            className={`${
                              smallScreenHud ? 'text-[11px]' : 'text-[10px]'
                            } text-sky-400 font-pixel`}
                          >
                            DIST
                          </span>
                          <span
                            className={`${
                              smallScreenHud
                                ? 'text-[18px] sm:text-[21px] font-extrabold'
                                : 'text-[14px] lg:text-[16px] font-bold'
                            } text-slate-100 leading-none`}
                          >
                            {rideTelemetry.distanceRiddenLabel}
                          </span>
                        </div>
                        <span className="text-white/25">|</span>
                        <div className="flex items-baseline gap-1">
                          <span
                            className={`${
                              smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                            } text-amber-400 font-pixel`}
                          >
                            TO GO
                          </span>
                          <span
                            className={`${
                              smallScreenHud
                                ? 'text-[20px] sm:text-[24px]'
                                : 'text-[16px] lg:text-[19px]'
                            } font-extrabold text-white leading-none tracking-tight`}
                          >
                            {toGoLabel}
                          </span>
                        </div>
                        {(() => {
                          const lapInfo = getActiveLapNumber(playerState.distance, activeRoute);
                          if (!lapInfo) return null;
                          return (
                            <>
                              <span className="text-white/25">|</span>
                              <div data-testid="hud-active-lap" className="flex items-baseline gap-1">
                                <span
                                  className={`${
                                    smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                                  } text-sky-400 font-pixel`}
                                >
                                  LAP
                                </span>
                                <span
                                  className={`${
                                    smallScreenHud
                                      ? 'text-[19px] sm:text-[22px] font-extrabold'
                                      : 'text-[15px] lg:text-[17px] font-bold'
                                  } text-sky-200 leading-none`}
                                >
                                  {lapInfo.currentLap}/{lapInfo.totalLaps}
                                </span>
                              </div>
                            </>
                          );
                        })()}
                        {!isCareerAdaptiveTrainingHud && (
                          <>
                            <span className="text-white/25">|</span>
                            <div className="flex items-baseline gap-1">
                              <span
                                className={`${
                                  smallScreenHud ? 'text-[11.5px]' : 'text-[10.5px]'
                                } text-amber-400 font-pixel`}
                              >
                                {isGroupRideHud ? 'ZONE' : 'POS'}
                              </span>
                              <span
                                data-testid={isGroupRideHud ? 'hud-group-ride-zone' : 'hud-race-pos'}
                                className={`${
                                  smallScreenHud
                                    ? 'text-[20px] sm:text-[24px]'
                                    : 'text-[16px] lg:text-[19px]'
                                } font-extrabold leading-none tracking-tight ${
                                  isGroupRideHud && playerState.groupRideRegroupActive
                                    ? 'text-amber-300'
                                    : 'text-white'
                                }`}
                              >
                                {isGroupRideHud
                                  ? isChaingangField(allRidersState) && !isTrainingPacelineState(chaingangHudState)
                                    ? isChaingangRegroupMode(chaingangHudState)
                                      ? 'REGROUP · 60%'
                                      : chaingangHudState?.regroupActive
                                      ? 'REGROUP'
                                      : getChaingangIntensityMeta(chaingangIntensity).shortLabel
                                    : playerState.groupRideRegroupActive
                                    ? `REGROUP · ${
                                        (groupsState.findIndex((g) => g.riderIds.includes(playerState.id)) ?? 0) === 0
                                          ? 'Z1'
                                          : 'Z4'
                                      }`
                                    : getGroupRideOrderMeta(playerTeamOrder).hudZoneBadge
                                  : `${playerRank}/${totalField}`}
                              </span>
                            </div>
                          </>
                        )}
                        </div>
                      </div>

                      {/* Right Flanking Cards: Live Bike Gearing (Stages SB200 / OpenBikeControl), Boxed In & Active Feathered Brake */}
                      {(() => {
                        const bikeGearLabel = formatBikeGearLabel(bleState.bikeGear);
                        const showBikeGearBadge =
                          bleState.controllerStatus === 'connected' || bikeGearLabel !== null;
                        if (!showBikeGearBadge && !isPlayerBoxedIn && !isPlayerManualBraking) {
                          return null;
                        }
                        const isNonBotErg =
                          (cooldownState.phase === 'active' &&
                            (cooldownState.mode === 'team-bus-erg' ||
                              trainingControlMode === 'erg')) ||
                          (cooldownState.phase !== 'active' &&
                            trainingControlMode !== 'bot_erg' &&
                            (trainingControlMode === 'erg' || careerWorkoutErgEnabled));
                        const buttonHint = isNonBotErg
                          ? 'Shifters ±1% ERG · L/R steer'
                          : 'L/R buttons steer lanes';
                        const gearTitle = bleState.bikeGear
                          ? bleState.bikeGear.mode === 'chainring-cassette' &&
                            bleState.bikeGear.frontGear !== null &&
                            bleState.bikeGear.rearGear !== null
                            ? `${bleState.controllerName ?? 'Smart Bike'} · Chainring ${bleState.bikeGear.frontGear}, Cassette ${bleState.bikeGear.rearGear} (${buttonHint})`
                            : `${bleState.controllerName ?? 'Smart Bike'} · Virtual Gear ${bikeGearLabel ?? '--'} (${buttonHint})`
                          : `${bleState.controllerName ?? 'OpenBikeControl'} connected · Shift to display live gear (${buttonHint})`;
                        return (
                          <div className="absolute left-full ml-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                            {showBikeGearBadge && (
                              <div
                                data-testid="hud-bike-gear-badge"
                                title={gearTitle}
                                className={`bg-slate-950/92 border border-[#00E5FF]/75 rounded-lg shadow-xl flex flex-col items-center justify-center leading-tight whitespace-nowrap tabular-nums ${
                                  smallScreenHud ? 'px-3 py-2' : 'px-2.5 py-1.5'
                                }`}
                              >
                                <span
                                  className={`${
                                    smallScreenHud ? 'text-[11px]' : 'text-[10px]'
                                  } font-pixel text-[#00E5FF] tracking-wide`}
                                >
                                  GEAR
                                </span>
                                <span
                                  data-testid="hud-bike-gear-value"
                                  className={`${
                                    smallScreenHud
                                      ? 'text-[22px] sm:text-[26px]'
                                      : 'text-[16px] lg:text-[18px]'
                                  } font-extrabold font-mono text-white leading-none mt-0.5 tracking-tight`}
                                >
                                  {bikeGearLabel ?? '--'}
                                </span>
                              </div>
                            )}
                            {isPlayerBoxedIn && (
                              <div
                                data-testid="hud-boxed-in-badge"
                                title={`Boxed in behind slower traffic — physiological W' burn governed to ${hudPowerMetrics.boxedCapWatts}W until lane opens`}
                                className="bg-slate-950/92 border border-amber-400/75 rounded-lg px-2.5 py-1.5 shadow-xl flex flex-col items-center justify-center leading-tight whitespace-nowrap tabular-nums"
                              >
                                <span className="text-[10px] font-pixel text-amber-300 tracking-wide">
                                  BOXED IN
                                </span>
                                <span
                                  className={`${
                                    smallScreenHud ? 'text-[14px]' : 'text-[11px]'
                                  } font-mono font-bold text-amber-100 mt-0.5`}
                                >
                                  {hudPowerMetrics.boxedCapWatts}W
                                </span>
                              </div>
                            )}
                            {isPlayerManualBraking && (
                              <div
                                data-testid="hud-manual-brake-badge"
                                title="Feathered brakes active (Hold B to ramp braking pressure, release to let off)"
                                className="bg-slate-950/92 border border-rose-400/80 rounded-lg px-2.5 py-1.5 shadow-xl flex flex-col items-center justify-center leading-tight whitespace-nowrap tabular-nums"
                              >
                                <span className="text-[10px] font-pixel text-rose-300 tracking-wide">
                                  BRAKE
                                </span>
                                <div className="flex items-center gap-0.5 mt-1" aria-hidden="true">
                                  {[0.15, 0.35, 0.55, 0.75, 0.92].map((threshold, segIdx) => (
                                    <span
                                      key={segIdx}
                                      className={`w-2 h-1.5 rounded-[2px] transition-colors duration-75 ${
                                        manualBrakeLevel >= threshold
                                          ? 'bg-rose-400'
                                          : 'bg-rose-950/90 border border-rose-400/25'
                                      }`}
                                    />
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>

                    {isPlayerHudBraking && cooldownState.phase !== 'active' && (
                      <div
                        data-testid="hud-braking-indicator"
                        role="status"
                        aria-live="polite"
                        className={`pointer-events-none select-none font-pixel font-extrabold tracking-[0.22em] uppercase text-rose-400 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] leading-none -mt-0.5 ${
                          smallScreenHud ? 'text-[11px]' : 'text-[10px]'
                        }`}
                      >
                        BRAKING
                      </div>
                    )}

                    {cooldownState.phase === 'active' && cooldownState.mode && (
                      <CooldownTopEndRideBar
                        mode={cooldownState.mode}
                        elapsedSec={cooldownState.elapsedSec}
                        onEndRide={handleEndCooldownRide}
                      />
                    )}

                    {isGroupRideHud &&
                      chaingangHudState &&
                      isChaingangField(allRidersState) &&
                      !isTrainingPacelineState(chaingangHudState) && (
                      <ChaingangHudBanner
                        chaingangState={chaingangHudState}
                        onChangeIntensity={handleChangeChaingangIntensity}
                        onRoll={handleChaingangRoll}
                      />
                    )}

                    {paceCarState.active && (() => {
                      const metersToKm0 = Math.max(
                        0,
                        paceCarState.neutralEndMeters - playerState.distance
                      );
                      const km0DistLabel =
                        metersToKm0 < 1000
                          ? `${Math.round(metersToKm0)}m`
                          : `${(metersToKm0 / 1000).toFixed(2)}km`;
                      return (
                        <div
                          data-testid="neutralized-hud-banner"
                          className="flex items-center gap-2 bg-rose-950/85 border border-amber-400/80 rounded px-3 py-0.5 text-amber-100 shadow-md whitespace-nowrap"
                        >
                          <span className="font-pixel text-[10px] text-amber-300">
                            NEUTRALIZED
                          </span>
                          <span className="text-stone-400 text-[11px] font-mono">·</span>
                          <span className="font-mono text-[11px] font-bold text-white tabular-nums">
                            KM 0 in {km0DistLabel}
                          </span>
                          <span className="text-stone-400 text-[11px] font-mono">·</span>
                          <span className="font-mono text-[11px] text-amber-200 tabular-nums">
                            {Math.round(paceCarState.powerWatts)}W ({Math.round(mpsToKph(paceCarState.speed))} km/h)
                          </span>
                        </div>
                      );
                    })()}

                    {/* Start-Line 5-Second Countdown & GO Broadcast Gantry Overlay */}
                    {(startCountdownHud.phase === 'counting' ||
                      startCountdownHud.phase === 'go-flash') && (() => {
                      const isGo = startCountdownHud.phase === 'go-flash';
                      const isResumedRide = startCountdownHud.preserveStandingZero === false;
                      const sec = startCountdownHud.displaySecond;
                      const isFinalTwo = !isGo && sec <= 2;
                      const litLights = isGo ? 5 : Math.max(1, Math.min(5, 6 - sec));
                      const borderTone = isGo
                        ? 'border-emerald-400/85 shadow-emerald-950/70'
                        : isFinalTwo
                        ? 'border-amber-400/80 shadow-amber-950/60'
                        : 'border-white/20 shadow-black/70';
                      const numTone = isGo
                        ? 'text-emerald-300'
                        : isFinalTwo
                        ? 'text-amber-300'
                        : 'text-white';
                      const kickerText = isGo
                        ? isResumedRide
                          ? 'RIDE LIVE'
                          : startCountdownHud.mode === 'race'
                          ? 'PACE CAR ROLLING'
                          : 'WATTS LIVE'
                        : isResumedRide
                        ? 'RESUMING RIDE'
                        : startCountdownHud.mode === 'race'
                        ? 'STANDING RACE START'
                        : 'STANDING RIDE START';
                      const detailText = isGo
                        ? isResumedRide
                          ? 'BACK IN THE PELOTON'
                          : startCountdownHud.mode === 'race'
                          ? 'NEUTRALIZED ROLLOUT BEGINS'
                          : 'ROLL OUT FROM START LINE'
                        : isResumedRide
                        ? 'GET READY · RIDE RESUMES ON GO'
                        : startCountdownHud.mode === 'race'
                        ? 'HOLD AT START LINE · 0W · PACE CAR LAUNCHES ON GO'
                        : startCountdownHud.hasStructuredErgHold
                        ? 'HOLD AT START LINE · 0W · WATTS & ERG ENABLE ON GO'
                        : 'HOLD AT START LINE · 0W · WATTS ENABLE ON GO';

                      return (
                        <div
                          data-testid="start-countdown-overlay"
                          data-countdown-phase={startCountdownHud.phase}
                          role="status"
                          aria-live="assertive"
                          className={`pointer-events-none select-none mt-2 bg-slate-950/92 border ${borderTone} rounded-xl px-5 py-3 shadow-2xl flex flex-col items-center gap-1.5 transition-all duration-200 ${
                            isGo && startCountdownHud.goFlashRemainingSec < 0.35
                              ? 'opacity-40 scale-95'
                              : 'opacity-100 scale-100'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[10px] font-pixel tracking-[0.16em] uppercase ${
                                isGo
                                  ? 'text-emerald-300'
                                  : isFinalTwo
                                  ? 'text-amber-300'
                                  : 'text-slate-300'
                              }`}
                            >
                              {kickerText}
                            </span>
                          </div>

                          <div className="flex items-center gap-2" aria-hidden="true">
                            {[1, 2, 3, 4, 5].map((idx) => {
                              const lit = idx <= litLights;
                              const lightColor = isGo
                                ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]'
                                : lit
                                ? isFinalTwo
                                  ? 'bg-amber-400 shadow-[0_0_9px_rgba(251,191,36,0.85)]'
                                  : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)]'
                                : 'bg-slate-800/90 border border-white/10';
                              return (
                                <span
                                  key={idx}
                                  className={`w-3.5 h-3.5 rounded-full transition-all duration-150 ${lightColor}`}
                                />
                              );
                            })}
                          </div>

                          <div
                            data-testid="start-countdown-value"
                            className={`font-mono text-5xl font-black leading-none tracking-tight tabular-nums ${numTone}`}
                          >
                            {isGo ? 'GO!' : sec}
                          </div>

                          <div className="text-[10.5px] font-mono font-semibold tracking-wide text-slate-300 whitespace-nowrap">
                            {detailText}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Live Finishers Banner & Controls */}
                    {cooldownState.phase !== 'active' &&
                      finishersState.length > 0 &&
                      !isGroupRideRider(playerState) && (
                      <div className="pointer-events-auto flex items-center gap-1.5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-2 border-[#070B14] rounded px-2.5 py-0.5 text-[#121824] shadow-md whitespace-nowrap">
                        <span className="font-mono text-[11px] font-bold tabular-nums">
                          FINISH: {finishersState.length}/{allRidersState.length} OVER LINE
                        </span>
                        {postFinishAutoFastForwardActive && (
                          <span
                            data-testid="post-finish-auto-8x-badge"
                            role="status"
                            aria-live="polite"
                            title="Automatically fast-forwarding at 8x until all riders finish"
                            className="pointer-events-none select-none bg-[#121824] border border-[#070B14] px-1.5 py-0.5 text-[10px] font-mono font-bold text-[#00E5FF] tabular-nums whitespace-nowrap"
                          >
                            8x
                          </span>
                        )}
                        <button
                          onClick={() => setShowLiveFinishersOverlay((prev) => !prev)}
                          className="pixel-btn bg-[#121824] text-[#00E5FF] hover:text-white px-1.5 py-0.5 text-[10px] font-mono cursor-pointer whitespace-nowrap"
                        >
                          {showLiveFinishersOverlay ? 'HIDE LIST' : 'VIEW LIST'}
                        </button>
                        <button
                          onClick={() => {
                            if (activeTourSaveRef.current) {
                              handleFinalizeCurrentTourStage();
                            } else {
                              handleFinalizeCurrentSingleRace();
                            }
                          }}
                          className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] px-1.5 py-0.5 text-[10px] font-mono font-bold cursor-pointer whitespace-nowrap"
                        >
                          PODIUM
                        </button>
                      </div>
                    )}
                    {cooldownState.phase !== 'active' &&
                      finishersState.length > 0 &&
                      isGroupRideRider(playerState) &&
                      playerState.hasFinished && (
                      <div className="pointer-events-auto flex items-center gap-2 bg-emerald-700/92 border-2 border-[#070B14] rounded px-3 py-0.5 text-white shadow-md whitespace-nowrap">
                        <span className="font-pixel text-[11px]">TRAINING ROUTE COMPLETE</span>
                        {postFinishAutoFastForwardActive && (
                          <span
                            data-testid="post-finish-auto-8x-badge"
                            role="status"
                            aria-live="polite"
                            title="Automatically fast-forwarding at 8x until all teammates finish"
                            className="pointer-events-none select-none bg-[#121824] border border-[#070B14] px-1.5 py-0.5 text-[10px] font-mono font-bold text-[#00E5FF] tabular-nums whitespace-nowrap"
                          >
                            8x
                          </span>
                        )}
                        <button
                          onClick={() => {
                            handleFinalizeCurrentSingleRace();
                          }}
                          className="pixel-btn bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] px-2 py-0.5 text-[10px] font-mono font-bold cursor-pointer whitespace-nowrap"
                        >
                          VIEW SUMMARY
                        </button>
                      </div>
                    )}

                    {/* Center Radio Announcements Stack (below top center HUD, 10s independent countdowns) */}
                    {activeRadioState.length > 0 && (
                      <div
                        data-testid="hud-radio-announcements"
                        className="flex flex-col items-center gap-1 mt-0.5 max-w-[460px] w-full pointer-events-none"
                      >
                        {activeRadioState.map((item) => {
                          const accentClass =
                            item.importance === 'warning'
                              ? 'bg-rose-950/78 border-[#E52521] text-rose-100'
                              : item.importance === 'finish'
                              ? 'bg-slate-950/78 border-[#FFD700] text-[#FFD700] font-bold'
                              : item.importance === 'climb'
                              ? 'bg-slate-950/78 border-rose-400 text-slate-100'
                              : item.importance === 'attack' || item.importance === 'breakaway'
                              ? 'bg-slate-950/78 border-[#00E5FF] text-[#00E5FF]'
                              : 'bg-slate-950/75 border-white/15 text-slate-200';
                          return (
                            <div
                              key={item.id}
                              data-testid="hud-radio-announcement-item"
                              data-remaining-sec={item.remainingSec.toFixed(1)}
                              className={`px-2.5 py-1 border rounded font-mono text-[11px] leading-snug shadow-lg text-center ${accentClass}`}
                            >
                              <span>{item.message}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* RIGHT FLEX COLUMN: Speed/Pause + Clean Next Checkpoint + Side-Docked Career Objectives -> Paceline Rotation / Orders Dock */}
                  <div
                    style={columnHeightStyle}
                    className={`pointer-events-none absolute top-2 right-3 z-20 ${
                      smallScreenHud ? 'w-[254px] sm:w-[272px]' : 'w-[288px] sm:w-[304px]'
                    } flex flex-col items-end gap-2`}
                  >
                    {/* Top-Right: Sim Speed & Pause + Clean Checkpoint */}
                    <div className="shrink-0 flex flex-col items-end gap-1.5 w-full">
                      <div className="pointer-events-auto flex items-center gap-1.5">
                        {cooldownState.mode !== 'team-bus-erg' && (
                          <button
                            type="button"
                            data-testid="live-minimap-toggle-btn"
                            aria-pressed={miniMapVisible}
                            onClick={handleToggleMiniMapVisible}
                            title={
                              miniMapVisible
                                ? 'Hide Satellite Mini-Map [G]'
                                : 'Show Satellite Mini-Map [G]'
                            }
                            className={`bg-slate-950/78 hover:bg-slate-900/90 border rounded px-2 py-0.5 text-[11px] font-mono font-bold cursor-pointer shadow-sm transition-colors whitespace-nowrap ${
                              miniMapVisible
                                ? 'border-[#00E5FF]/65 text-[#00E5FF]'
                                : 'border-white/15 hover:border-[#00E5FF]/70 text-slate-300 hover:text-white'
                            }`}
                          >
                            MAP [G]
                          </button>
                        )}
                        {!isBleTrainerLive && (
                          <button
                            type="button"
                            data-testid="live-sim-speed-cycle-btn"
                            onClick={cycleLiveSimSpeed}
                            title="Cycle simulation speed (1x / 2x / 4x / 8x) — full speed selector in Pause Menu [P]"
                            className="bg-slate-950/78 hover:bg-slate-900/90 border border-white/15 hover:border-[#00E5FF] rounded px-2.5 py-0.5 text-[11px] font-mono font-bold text-[#00E5FF] cursor-pointer tabular-nums shadow-sm transition-colors"
                          >
                            {simSpeed}x
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="live-pause-btn"
                          onClick={() => {
                            soundManager.playClick();
                            pauseGame();
                          }}
                          title="Pause Race & Open Menu [P or Esc]"
                          className="bg-slate-950/78 hover:bg-slate-900/90 border border-white/15 hover:border-[#FFD700] rounded px-2.5 py-0.5 text-[11px] font-mono font-bold text-[#FFD700] cursor-pointer shadow-sm transition-colors whitespace-nowrap"
                        >
                          {gameState === 'paused' ? '▶ [P]' : '|| [P]'}
                        </button>
                      </div>

                      {showNextCheckpointPill && (
                        <div
                          data-testid="hud-next-checkpoint"
                          title={milestone.name || milestone.labelType}
                          className="bg-slate-950/78 text-slate-200 text-[11px] font-mono px-2.5 py-1 border border-white/15 rounded flex items-center gap-1.5 whitespace-nowrap max-w-full shadow-sm tabular-nums"
                        >
                          {milestone.kind === 'finish' ? (
                            <>
                              <span className="text-[#FFD700] font-bold shrink-0">FINISH</span>
                              <span className="text-white/25 shrink-0">·</span>
                              <span
                                className={`px-1 py-0 border text-[10px] font-bold shrink-0 ${nextPointsBadgeClass}`}
                              >
                                {milestone.pointsBadgeText}
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="text-[#FFD700] shrink-0">NEXT:</span>
                              <span className={`font-bold shrink-0 ${nextBadgeColor}`}>
                                {milestone.kind === 'kom' ? komDisplayLabel : 'SPRINT'}
                              </span>
                              {milestone.maxPoints > 0 && (
                                <>
                                  <span className="text-white/25 shrink-0">·</span>
                                  <span className="text-slate-200 font-semibold shrink-0">
                                    {milestone.maxPoints} pts
                                  </span>
                                </>
                              )}
                              <span className="text-white/25 shrink-0">·</span>
                              <b className="text-[#00E5FF] shrink-0">{nextDistText}</b>
                            </>
                          )}
                        </div>
                      )}
                      {isCareerTrainingActive &&
                        !isIntervalWorkoutHud &&
                        cooldownState.phase !== 'active' &&
                        activeCareerSession &&
                        careerTrainingHudSnapshot && (() => {
                          const liveTargetBand = resolveDynamicTrainingTarget({
                            type: activeCareerSession.type,
                            referenceCpWatts: activeCareerSession.referenceCpWatts,
                            controlMode: trainingControlMode,
                            manualErgWatts,
                            botErgTargetWatts: careerBotErgHudSnapshot?.targetWatts ?? null,
                            botErgWorkoutOffsetWatts,
                            workoutSample: careerWorkoutHudSample,
                          });
                          const isReconHud = activeCareerSession.type === 'recon' && Boolean(careerReconStepHud);
                          return (
                          <CareerTrainingHud
                            snapshot={careerTrainingHudSnapshot}
                            sessionType={activeCareerSession.type}
                            targetWattsMin={
                              isReconHud && careerReconStepHud
                                ? careerReconStepHud.minWatts
                                : liveTargetBand
                                  ? liveTargetBand.minWatts
                                  : activeCareerSession.targetMinW
                            }
                            targetWattsMax={
                              isReconHud && careerReconStepHud
                                ? careerReconStepHud.maxWatts
                                : liveTargetBand
                                  ? liveTargetBand.maxWatts
                                  : activeCareerSession.targetMaxW
                            }
                            targetDurationMin={activeCareerSession.targetDurationMin}
                            workout={activeCareerSession.structuredWorkout ?? null}
                            workoutSample={careerWorkoutHudSample}
                            reconStep={careerReconStepHud}
                            referenceCpWatts={activeCareerSession.referenceCpWatts}
                            trainerConnected={bleState.trainerStatus === 'connected'}
                            supportsFtmsControl={bleState.supportsSimControl}
                            controlMode={trainingControlMode}
                            manualErgWatts={manualErgWatts}
                            botErgWorkoutOffsetWatts={botErgWorkoutOffsetWatts}
                            onSelectControlMode={(mode) => handleSetTrainingControlMode(mode)}
                            onAdjustManualErgWatts={handleAdjustManualErgWatts}
                            onAdjustBotErgTargetWatts={handleAdjustBotErgTargetWatts}
                            ergModeEnabled={careerWorkoutErgEnabled}
                            intensityBiasPct={careerWorkoutBiasPct}
                            botErgSnapshot={careerBotErgHudSnapshot}
                            onToggleBotErg={handleToggleCareerBotErg}
                            escortFormationMode={careerEscortHudMode}
                            onToggleErgMode={handleToggleCareerWorkoutErg}
                            onAdjustIntensityBias={handleAdjustCareerWorkoutBias}
                            onFinishTrainingEarly={handleFinalizeCurrentSingleRace}
                            onExitTrainingWithoutSaving={handleExitCareerTrainingWithoutSaving}
                            isStandalone={Boolean(activeCareerSession.standalone)}
                          />
                          );
                        })()}

                      {((activeCareerSession?.kind === 'race' && careerDsHudSnapshot) ||
                        (!isGroupRideHud &&
                          cooldownState.phase !== 'active' &&
                          (domestiqueDsOrder || domestiqueLeaderProximity))) && (
                        <CareerDsHud
                          snapshot={
                            activeCareerSession?.kind === 'race' ? careerDsHudSnapshot : null
                          }
                          dsOrder={
                            !isGroupRideHud && cooldownState.phase !== 'active'
                              ? domestiqueDsOrder
                              : null
                          }
                          leaderProximity={domestiqueLeaderProximity}
                          smallScreenMode={smallScreenHud}
                        />
                      )}

                      {isTeamShootoutActive && teamShootoutHudSnapshot && (
                        <TeamShootoutHud
                          snapshot={teamShootoutHudSnapshot}
                          smallScreenMode={smallScreenHud}
                        />
                      )}
                    </div>

                    {/* Bottom-Right Active Controls Stack: PACELINE ROTATION directly above ORDERS */}
                    {cooldownState.phase !== 'active' && (
                    <div className="mt-auto min-h-0 flex-1 flex flex-col justify-end items-end gap-2 w-full overflow-y-auto cp-scrollbar">
                      {!isCareerAdaptiveTrainingHud && (
                        <TargetWattageMeterHud
                          meter={pullMeterState}
                          onRotateOff={handleTriggerPlayerRotateOff}
                          isBleTrainerConnected={isBleTrainerLive}
                          smallScreenMode={smallScreenHud}
                        />
                      )}
                      <RaceHudOverlays
                        embedded
                        smallScreenMode={smallScreenHud}
                        player={playerState}
                        focusedRiderId={selectedRiderId}
                        groups={groupsState}
                        commentary={commentaryState}
                        teamOrder={playerTeamOrder}
                        hasDomestiques={hasDomestiques}
                        isDomestiqueMode={isPlayerDomestiqueMode(activePlayerRider)}
                        yellCooldownSec={yellCooldownSec}
                        bleState={bleState}
                        trainerProfile={userPowerProfile}
                        activeRoute={activeRoute}
                        currentRoadType={activeSector.roadType || 'tarmac'}
                        altitudeMeters={getElevationAtDistance(playerState.distance, activeRoute)}
                        onSelectRiderCamera={handleFocusRiderCamera}
                        onSetTeamOrder={handleSetTeamOrder}
                        onYellAtGroup={handleYellToPull}
                        onOpenTrainerModal={() => setIsTrainerSetupOpen(true)}
                        fitLapCount={fitSummary.lapCount}
                        elapsedSeconds={elapsedSecondsState}
                        groupRidePullDurationSec={groupRidePullDurationSec}
                        onChangeGroupRidePullDuration={handleChangeGroupRidePullDuration}
                        chaingangState={chaingangHudState}
                        onChangeChaingangIntensity={handleChangeChaingangIntensity}
                        onChaingangRegroup={handleChaingangRegroup}
                        onChaingangRoll={handleChaingangRoll}
                        pullMeterState={pullMeterState}
                        onRotateOff={handleTriggerPlayerRotateOff}
                        onSetPlayerLaneSide={handleSetPlayerLaneSide}
                        sprintTrainHud={getPlayerSprintTrainHudStatus(
                          simRef.current.sprintTrainState,
                          allRidersState,
                          Math.max(1000, activeRoute.totalDistanceKm * 1000),
                          teamTacticsContextRef.current.trainContextMode,
                          resolveRouteBanners(activeRoute)
                        )}
                        teamTacticsHud={extractTeamTacticsHudSnapshot(
                          teamTacticsContextRef.current
                        )}
                        onFormSprintTrain={handleFormSprintTrain}
                        onFullGasSprintTrain={handleFullGasSprintTrain}
                        domestiquePilotHud={buildDomestiquePilotHudStatus({
                          state: domestiquePilotStateRef.current,
                          player: activePlayerRider,
                          allRiders: allRidersState,
                          groups: groupsState,
                          isGroupRide: isGroupRideField(allRidersState),
                          isChaingang: isChaingangField(allRidersState),
                          isSoloRace:
                            isSoloRaceMode(activeRideMakeupRef.current) ||
                            isSoloRaceMode(activePlayerRider?.raceMode),
                        })}
                        onToggleDomestiquePilot={handleToggleDomestiquePilot}
                        onTriggerLap={
                          bleState.trainerStatus === 'connected' ? handleTriggerManualLap : undefined
                        }
                        simPowerMode={simPowerMode}
                        simTargetWatts={simTargetWatts}
                        onSetSimPowerMode={handleSetSimPowerMode}
                        onSetSimTargetWatts={handleSetSimTargetWatts}
                        onTakeGel={
                          bleState.trainerStatus === 'connected' ? undefined : handlePlayerTakeGel
                        }
                        breakawayCoopSession={breakawayCoopSession}
                        onSelectBreakawayCoopChoice={handleSelectBreakawayCoopChoice}
                        pacelineDebugEnabled={pacelineDebugEnabled}
                        onTogglePacelineDebug={handleTogglePacelineDebug}
                        isCareerAdaptiveTrainingHud={isCareerAdaptiveTrainingHud}
                        isCareerCompanionEscortHud={isCareerCompanionEscortHud}
                        hideTeamControls={isTeamShootoutActive}
                      />
                    </div>
                    )}
                  </div>
                </>
              );
            })()}

            {/* Slide-out Live Finishers Drawer */}
            {showLiveFinishersOverlay && finishersState.length > 0 && (
              <div className="pointer-events-auto absolute top-[6.75rem] left-1/2 -translate-x-1/2 w-72 max-h-[60%] bg-slate-950/88 border border-[#FFD700]/80 rounded-lg p-2 overflow-y-auto cp-scrollbar text-slate-100 font-mono text-[11px] z-30 shadow-lg">
                <div className="flex items-center justify-between border-b border-white/10 pb-1 mb-1.5">
                  <span className="font-pixel text-[11px] text-[#FFD700]">STAGE FINISHERS</span>
                  <button
                    onClick={() => setShowLiveFinishersOverlay(false)}
                    className="text-slate-400 hover:text-white text-sm px-1 cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
                <div className="space-y-1">
                  {finishersState.map((f) => (
                    <div
                      key={f.riderId}
                      className={`flex items-center justify-between px-1.5 py-0.5 rounded ${
                        f.isPlayer
                          ? 'bg-slate-900/80 text-[#FFD700] font-bold border border-[#FFD700]'
                          : 'bg-slate-900/50'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 truncate">
                        <span className="w-5 text-right font-bold text-[#FFD700] tabular-nums shrink-0">
                          {f.rank}.
                        </span>
                        <span
                          className="w-2.5 h-2.5 inline-block border border-black/40 flex-shrink-0"
                          style={{ backgroundColor: f.jerseyColor }}
                        />
                        <span className="truncate">{f.lastName || f.name}</span>
                      </div>
                      <span className="font-mono text-[11px] text-[#00E5FF] ml-1 flex-shrink-0 tabular-nums">
                        {f.deltaText}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Bottom Dock: Prominent Intervals Graph Banner (interval workouts) OR Course Elevation Profile */}
            {cooldownState.mode !== 'team-bus-erg' && (() => {
              const activeCareerSession = activeCareerSessionRef.current;
              const isIntervalWorkoutHud = Boolean(
                activeCareerSession?.kind === 'training' &&
                  cooldownState.phase !== 'active' &&
                  activeCareerSession.structuredWorkout
              );
              return (
              <div
                data-testid={
                  isIntervalWorkoutHud
                    ? 'interval-workout-dock-viewport'
                    : 'elevation-profile-viewport'
                }
                className="pointer-events-auto absolute bottom-2 left-3 right-3 z-20"
                style={{
                  height: `${
                    isIntervalWorkoutHud
                      ? smallScreenHud
                        ? Math.max(152, Math.min(profileHeightPx, 172))
                        : Math.max(176, profileHeightPx)
                      : smallScreenHud
                      ? Math.min(profileHeightPx, SMALL_SCREEN_PROFILE_HEIGHT_PX)
                      : profileHeightPx
                  }px`,
                }}
              >
                <div
                  data-testid="elevation-profile-resize-handle"
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label={
                    isIntervalWorkoutHud
                      ? 'Resize intervals graph height'
                      : 'Resize elevation profile height'
                  }
                  title={
                    isIntervalWorkoutHud
                      ? 'Drag up/down to resize intervals graph'
                      : 'Drag up/down to resize elevation profile · Double-click to reset (124px)'
                  }
                  onPointerDown={handleProfileResizePointerDown}
                  onDoubleClick={handleProfileResizeDoubleClick}
                  className="group absolute -top-[5px] left-0 right-0 h-[10px] z-30 flex items-center justify-center cursor-ns-resize touch-none select-none"
                >
                  <span
                    className={`w-12 h-[3px] rounded-full transition-colors duration-150 ${
                      isDraggingProfileHeight
                        ? 'bg-[#00E5FF] shadow-[0_0_8px_rgba(0,229,255,0.75)]'
                        : 'bg-white/30 group-hover:bg-white/75'
                    }`}
                  />
                </div>
                <div className="flex items-stretch gap-2.5 w-full h-full">
                  <div className="flex-1 min-w-0 h-full">
                    {isIntervalWorkoutHud &&
                    activeCareerSession?.kind === 'training' &&
                    activeCareerSession.structuredWorkout &&
                    careerWorkoutHudSample ? (
                      <IntervalWorkoutBottomHud
                        snapshot={careerTrainingHudSnapshot}
                        sessionType={activeCareerSession.type}
                        workout={activeCareerSession.structuredWorkout}
                        workoutSample={careerWorkoutHudSample}
                        referenceCpWatts={activeCareerSession.referenceCpWatts}
                        livePowerWatts={
                          bleState.trainerStatus === 'connected'
                            ? Math.max(0, bleState.rawPowerWatts || 0)
                            : Math.round(playerState.power || 0)
                        }
                        targetOffsetWatts={workoutTargetOffsetWatts}
                        intensityBiasPct={careerWorkoutBiasPct}
                        biasPulseKey={workoutBiasPulseKey}
                        workoutElapsedSec={workoutElapsedHudSec}
                        trainerConnected={bleState.trainerStatus === 'connected'}
                        supportsFtmsControl={bleState.supportsSimControl}
                        controlMode={trainingControlMode}
                        botErgSnapshot={careerBotErgHudSnapshot}
                        onSelectControlMode={(mode) => handleSetTrainingControlMode(mode)}
                        onAdjustTargetWatts={handleAdjustIntervalTargetWatts}
                        onSeekInterval={handleSeekWorkoutInterval}
                        onFinishTrainingEarly={handleFinalizeCurrentSingleRace}
                        onExitTrainingWithoutSaving={handleExitCareerTrainingWithoutSaving}
                        isStandalone={Boolean(activeCareerSession.standalone)}
                      />
                    ) : (
                      <InteractiveElevationMap
                        route={activeRoute}
                        playerRider={playerState}
                        allRiders={allRidersState}
                        groups={groupsState}
                        activeSector={activeSector}
                      />
                    )}
                  </div>
                  {miniMapVisible && (
                    <div
                      data-testid="hud-minimap-dock"
                      className={`shrink-0 h-full ${
                        smallScreenHud
                          ? 'w-[254px] sm:w-[272px]'
                          : 'w-[288px] sm:w-[304px]'
                      }`}
                    >
                      <SatelliteMiniMap
                        route={activeRoute}
                        spline={threeRendererRef.current?.getCourseSpline() ?? null}
                        player={playerState}
                        allRiders={allRidersState}
                        groups={groupsState}
                        protectedLeaderId={
                          careerDsTrackerRef.current?.protectedLeaderId ??
                          playerState.careerProtectedLeaderId ??
                          null
                        }
                        orientation={miniMapOrientation}
                        zoomMode={miniMapZoomMode}
                        smallScreenMode={smallScreenHud}
                        onToggleOrientation={handleToggleMiniMapOrientation}
                        onToggleZoom={handleToggleMiniMapZoom}
                        onHide={handleHideMiniMap}
                      />
                    </div>
                  )}
                </div>
              </div>
              );
            })()}

            {cooldownState.phase === 'active' && (
              <CooldownBottomDock
                cooldown={cooldownState}
                trainingControlMode={trainingControlMode}
                activeTargetWatts={
                  cooldownState.mode === 'team-bus-erg'
                    ? cooldownState.ergTargetWatts
                    : trainingControlMode === 'bot_erg' && careerBotErgHudSnapshot
                    ? careerBotErgHudSnapshot.targetWatts
                    : manualErgWatts
                }
                onAdjustErgWatts={handleAdjustCooldownErgWatts}
                onSetErgPctCp={handleSetCooldownErgPctCp}
                onCycleTeamBusCamera={handleCycleTeamBusCamera}
                onSelectTrainingControlMode={handleSelectCooldownTrainingMode}
              />
            )}
          </div>
        )}

        {gameState === 'playing' &&
          startCountdownHud.phase === 'ready' &&
          !briefingContext &&
          !hasSecondaryRaceModalOpen && (
            <div
              data-testid="start-ride-ready-overlay"
              className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center px-4"
            >
              <div className="pointer-events-auto flex flex-col items-center gap-2.5 bg-slate-950/88 border border-[#FFD700]/75 rounded-xl px-6 py-5 shadow-[0_16px_44px_rgba(0,0,0,0.75)] backdrop-blur-sm">
                <span className="text-[10.5px] font-pixel tracking-[0.18em] uppercase text-[#FFD700]">
                  {startCountdownHud.preserveStandingZero === false
                    ? 'READY TO RESUME'
                    : startCountdownHud.mode === 'race'
                    ? 'READY ON START LINE'
                    : 'READY TO ROLL OUT'}
                </span>
                <button
                  type="button"
                  data-testid="start-ride-button"
                  onClick={handleBeginStartCountdown}
                  className="pixel-btn cursor-pointer px-8 py-3.5 rounded-lg bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#070B14] font-pixel text-base sm:text-lg font-extrabold tracking-wider uppercase flex items-center gap-2.5 shadow-xl"
                >
                  <span aria-hidden="true" className="text-sm leading-none">
                    ▶
                  </span>
                  <span>
                    {startCountdownHud.preserveStandingZero === false
                      ? 'START RESUME'
                      : startCountdownHud.mode === 'race'
                      ? 'START RACE'
                      : 'START RIDE'}
                  </span>
                </button>
                <span className="text-[11px] font-mono text-slate-300 tracking-wide">
                  Begins 5-second start countdown
                </span>
              </div>
            </div>
          )}

        {hudToast && (
          <div
            data-testid="hud-action-toast"
            style={
              hudVisible && gameState !== 'title'
                ? {
                    bottom: `${
                      (smallScreenHud
                        ? Math.min(profileHeightPx, SMALL_SCREEN_PROFILE_HEIGHT_PX)
                        : profileHeightPx) + 18
                    }px`,
                  }
                : undefined
            }
            className={`pointer-events-none absolute z-40 px-2.5 py-1 rounded-md bg-slate-950/78 border border-[#FFD700]/75 text-[#FFD700] font-mono text-[11px] font-bold tracking-wide shadow-lg select-none ${
              hudVisible && gameState !== 'title'
                ? 'left-1/2 -translate-x-1/2'
                : 'bottom-3 right-3'
            }`}
          >
            {hudToast}
          </div>
        )}

        {hudHiddenToast && (
          <div
            data-testid="hud-hidden-toast"
            className={`pointer-events-none absolute bottom-3 right-3 z-40 px-2.5 py-1 rounded-md bg-slate-950/78 border border-white/15 text-slate-200 font-mono text-[11px] font-semibold tracking-wide shadow-lg select-none transition-opacity duration-300 ${
              hudHiddenToast.fading ? 'opacity-0' : 'opacity-100'
            }`}
          >
            {hudHiddenToast.text}
          </div>
        )}
      </div>

      {/* Roster & Leaderboard Modal (disabled in non-competitive Group Ride) */}
      {!isGroupRideRider(playerState) && (() => {
        const resolvedFinishPts = resolveStageFinishPoints(activeRoute);
        return (
          <RiderDrawer
            riders={allRidersState}
            selectedRiderId={selectedRiderId}
            onSelectRider={(id) => setSelectedRiderId(id)}
            isOpen={isLeaderboardOpen}
            onClose={() => setIsLeaderboardOpen(false)}
            isStageRace={Boolean(activeTourSave)}
            stageNumber={activeTourSave ? activeTourSave.currentStageIndex + 1 : undefined}
            totalStages={activeTourSave ? activeTourSave.tour.stages.length : undefined}
            tourName={activeTourSave?.tour.name}
            tourStats={activeTourSave?.riderStats}
            bannerCrossings={simRef.current.bannerCrossings}
            finishers={finishersState}
            finishPointsType={resolvedFinishPts.finishPointsType}
            finishKomCategory={resolvedFinishPts.finishKomCategory}
          />
        );
      })()}

      {/* Arcade Title Home Screen (Direct Ride Modes + Garage & Tools Strip) */}
      {gameState === 'title' &&
        wizardStep === 'none' &&
        !briefingContext &&
        !pendingRideLaunch &&
        !isSavedRidesModalOpen &&
        !isSeasonSetupOpen &&
        !isSeasonHubOpen &&
        !isSeasonSquadSelectOpen &&
        !isCareerSetupOpen &&
        !isCareerHubOpen &&
        !isRaceHistoryOpen &&
        !isRouteEditorOpen &&
        !isStandaloneRosterOpen &&
        !isStandaloneRouteSelectOpen &&
        !isTrainingCourseOverrideOpen && (() => {
          const activeSavedToursCount = countActiveStageRaceSlots(savedTourSlots);
          const activeSeasonsCount = countActiveSeasonSlots(seasonSlots);
          const careerSummary = computeCareerPalmares(trainerRaceHistory);
          const careerSlotSummaries = careerSlots.map((slot, idx) =>
            slot ? getCareerSlotSummary(slot, idx as CareerSlotIndex) : null
          );
          return (
            <TitleHomeScreen
              tourDivision={tourDivision}
              onChangeTourDivision={handleChangeTourDivision}
              onStartSingleRace={() => {
                activeSeasonSlotIndexRef.current = null;
                setActiveSeasonSlotIndex(null);
                exitCareerContext({ keepActiveSlot: false });
                setLatestSeasonResultLog(null);
                setWizardFlow('single-race');
                if (competitorMakeup === 'group-ride') {
                  setCompetitorMakeup('team');
                }
                setWizardStep('route');
              }}
              onStartStageRace={() => {
                activeSeasonSlotIndexRef.current = null;
                setActiveSeasonSlotIndex(null);
                exitCareerContext({ keepActiveSlot: false });
                setLatestSeasonResultLog(null);
                setWizardFlow('stage-race');
                setWizardStep('stage-race-stages');
              }}
              onStartSeason={() => {
                exitCareerContext({ keepActiveSlot: false });
                const fresh = loadSeasonSlots();
                seasonSlotsRef.current = fresh;
                setSeasonSlots(fresh);
                setSavedSingleRides(loadSavedSingleRides());
                setIsSeasonSetupOpen(true);
              }}
              activeSeasonsCount={activeSeasonsCount}
              careerSlotSummaries={careerSlotSummaries}
              onOpenCareerHub={handleOpenCareerHub}
              onStartNewCareerInSlot={handleStartNewCareerInSlot}
              onDeleteCareerSlot={handleDeleteCareerSlot}
              onStartTrainingRide={() => {
                activeSeasonSlotIndexRef.current = null;
                setActiveSeasonSlotIndex(null);
                exitCareerContext({ keepActiveSlot: false });
                setLatestSeasonResultLog(null);
                setWizardFlow('training-ride');
                setWizardStep('training-type');
              }}
              onOpenSavedRides={() => {
                exitCareerContext({ keepActiveSlot: false });
                setIsSavedRidesModalOpen(true);
              }}
              savedEventsCount={activeSavedToursCount + activeSeasonsCount + savedSingleRides.length}
              hasUnsavedFitBackup={Boolean(savedFitBackup && savedFitBackup.records.length >= 2)}
              recentFitBackupsCount={fitBackups.length}
              onOpenRoutes={() => setIsStandaloneRouteSelectOpen(true)}
              onOpenRiders={() => setIsStandaloneRosterOpen(true)}
              onOpenRiderDatabase={() => setIsRiderDatabaseModalOpen(true)}
              isCustomRosterActive={isCustomRosterActiveForDivision(tourDivision)}
              selectedPlayerRider={selectedPlayerRider}
              activeRoute={activeRoute}
              userPowerProfile={userPowerProfile}
              bleState={bleState}
              onOpenTrainerSetup={() => setIsTrainerSetupOpen(true)}
              onOpenRaceHistory={() => handleOpenRaceHistory()}
              onOpenPlayerGuide={() => setIsPlayerGuideOpen(true)}
              onOpenPrivacyPolicy={() => setIsPrivacyPolicyOpen(true)}
              onOpenSettings={() => setIsSettingsModalOpen(true)}
              trainerHistoryCount={careerSummary.totalRaces}
              trainerHistoryWins={careerSummary.wins}
              cloudUser={cloudUser}
              cloudSyncStatus={cloudSyncStatus}
              autoBackupEnabled={autoBackupEnabled}
              lastCloudSyncedAt={lastCloudSyncedAt}
              hasPendingLocalChanges={hasPendingLocalChanges}
              showReconnectPrompt={
                Boolean(cloudUser) &&
                cloudSyncStatus === 'needs-token' &&
                autoBackupEnabled &&
                !isReconnectBannerDismissed
              }
              onDismissReconnectPrompt={() => setIsReconnectBannerDismissed(true)}
              onGoogleSignIn={() => {
                void handleGoogleSignIn();
              }}
              onOpenCloudSync={() => setIsCloudSyncModalOpen(true)}
              graphicsPreset={graphicsPreset}
              onChangeGraphicsPreset={handleChangeGraphicsPreset}
            />
          );
        })()}

      {/* Season Mode: 3-Slot Campaign Picker & 2-Step Setup Modal */}
      <SeasonSetupModal
        isOpen={isSeasonSetupOpen}
        tourDivision={tourDivision}
        onChangeTourDivision={handleChangeTourDivision}
        seasonSlots={seasonSlots}
        savedSingleRides={savedSingleRides}
        savedRoutes={savedRoutes}
        savedCustomTours={savedCustomTours}
        defaultDifficulty={difficulty}
        defaultTeamName={stageRaceTeamSelection.teamName}
        onImportStageRaceJson={handleSaveCustomTour}
        onImportRouteJson={handleSaveRouteToLibrary}
        onOpenSeasonHub={handleSelectSeasonSlot}
        onDeleteSeasonSlot={handleDeleteSeasonSlot}
        onStartNewSeason={handleCreateSeasonInSlot}
        onClose={() => setIsSeasonSetupOpen(false)}
      />

      {/* Season Mode: Campaign Headquarters, Persistent Team & Rider Leaderboards, & Fatigue Roster */}
      {isSeasonHubOpen && activeSeasonSlotIndex !== null && seasonSlots[activeSeasonSlotIndex] && (
        <SeasonHubModal
          isOpen={true}
          seasonSave={seasonSlots[activeSeasonSlotIndex]!}
          savedSingleRides={savedSingleRides}
          latestEventResultId={latestSeasonResultLog?.id ?? null}
          onLaunchNextSeasonEvent={handleLaunchNextSeasonEvent}
          onOpenSeasonSlots={() => {
            setIsSeasonHubOpen(false);
            setIsSeasonSetupOpen(true);
          }}
          onReturnToTitle={() => {
            setIsSeasonHubOpen(false);
          }}
        />
      )}

      {/* Career Mode: New Rider Setup & Hub Modals */}
      <CareerSetupModal
        isOpen={isCareerSetupOpen}
        slotIndex={careerSetupSlotIndex}
        initialDivision={tourDivision === 'womens' ? 'women' : 'men'}
        savedRoutes={savedRoutes}
        savedCustomTours={savedCustomTours}
        savedCustomRiders={customRiderProfiles}
        onOpenRiderVault={() => setIsRiderVaultOpen(true)}
        onConfirmNewCareer={handleConfirmNewCareer}
        onClose={() => setIsCareerSetupOpen(false)}
      />

      {isCareerHubOpen && activeCareerSlotIndex !== null && careerSlots[activeCareerSlotIndex] && (
        <CareerHubModal
          isOpen={true}
          career={careerSlots[activeCareerSlotIndex]!}
          savedRoutes={savedRoutes}
          savedCustomTours={savedCustomTours}
          intervalsStatus={intervalsStatus}
          onConnectIntervals={handleConnectIntervals}
          referenceCpWatts={resolveReferenceCpWatts({
            smartTrainerMode: bleState.trainerStatus === 'connected',
            userPowerProfile,
            riderCriticalPower: careerSlots[activeCareerSlotIndex]!.playerStats.criticalPower,
          })}
          onUpdateCareer={handleUpdateCareer}
          onLaunchCareerRace={handleLaunchCareerRace}
          onLaunchCareerTraining={handleLaunchCareerTraining}
          onResumeCareerMidRace={handleResumeCareerMidRace}
          onDiscardCareerMidRace={handleDiscardCareerMidRace}
          onResumeCareerStageRace={handleResumeCareerStageRace}
          onRestartCareerMidStage={handleRestartCareerMidStage}
          onAbandonCareerStageRace={handleAbandonCareerStageRace}
          trainerRaceHistory={trainerRaceHistory}
          onOpenRaceHistoryRecord={(recordId) => {
            setRaceHistoryInitialRecordId(recordId);
            setIsRaceHistoryOpen(true);
          }}
          z2CourseOverride={careerZ2CourseOverride}
          onOpenZ2CoursePicker={(currentRoute, targetEventId) => {
            setCareerZ2CoursePickerTarget({
              eventId: targetEventId,
              route: currentRoute || activeRoute,
            });
          }}
          onResetZ2CourseOverride={() => setCareerZ2CourseOverride(null)}
          shootoutCourseOverride={careerShootoutCourseOverride}
          onOpenShootoutCoursePicker={(currentRoute) => {
            setCareerShootoutCoursePickerTarget({
              route: currentRoute || activeRoute,
            });
          }}
          onOpenRiderVault={() => setIsRiderVaultOpen(true)}
          riderVaultCount={customRiderProfiles.length}
          onReturnToTitle={() => exitCareerContext({ keepActiveSlot: false })}
        />
      )}

      <CustomRiderVaultModal
        isOpen={isRiderVaultOpen}
        profiles={customRiderProfiles}
        activeProfileId={
          activeCareerSlotIndex !== null
            ? careerSlots[activeCareerSlotIndex]?.customRiderProfileId ?? null
            : null
        }
        onRenameProfile={handleRenameCustomRiderProfile}
        onDeleteProfile={handleDeleteCustomRiderProfile}
        onImportProfiles={handleImportCustomRiderProfiles}
        onClose={() => setIsRiderVaultOpen(false)}
      />

      {/* Season Mode: Pre-Event 5-Rider Squad Selection & Competition Multiplier Preview */}
      {isSeasonSquadSelectOpen &&
        activeSeasonSlotIndex !== null &&
        seasonSlots[activeSeasonSlotIndex] && (() => {
          const activeSeason = seasonSlots[activeSeasonSlotIndex]!;
          const currentEv =
            activeSeason.calendar[
              Math.min(activeSeason.currentEventIndex, activeSeason.calendar.length - 1)
            ];
          if (!currentEv) return null;
          return (
            <SeasonSquadSelectModal
              isOpen={true}
              seasonSave={activeSeason}
              event={currentEv}
              teamSelection={seasonSquadSelection}
              onChangeTeamSelection={setSeasonSquadSelection}
              onBackToHub={() => {
                setIsSeasonSquadSelectOpen(false);
                setIsSeasonHubOpen(true);
              }}
              onNextToTactics={handleConfirmSeasonSquad}
            />
          );
        })()}

      {/* In-App How to Play / README Player Guide Modal */}
      <PlayerGuideModal
        isOpen={isPlayerGuideOpen}
        onClose={() => setIsPlayerGuideOpen(false)}
      />

      {/* In-App Privacy Policy Modal */}
      <PrivacyPolicyModal
        isOpen={isPrivacyPolicyOpen}
        onClose={() => setIsPrivacyPolicyOpen(false)}
      />

      {/* Display, Graphics, Audio & HUD Settings Modal */}
      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        smallScreenHud={smallScreenHud}
        onToggleSmallScreenHud={handleToggleSmallScreenHud}
        autoBrakeFeathering={autoBrakeFeathering}
        onToggleAutoBrakeFeathering={handleToggleAutoBrakeFeathering}
        graphicsPreset={graphicsPreset}
        onChangeGraphicsPreset={handleChangeGraphicsPreset}
        enhancedSceneryV1={enhancedSceneryV1}
        onToggleEnhancedSceneryV1={handleToggleEnhancedSceneryV1}
        enhancedSceneryV2={enhancedSceneryV2}
        onToggleEnhancedSceneryV2={handleToggleEnhancedSceneryV2}
        isMuted={isMuted}
        onToggleMute={handleToggleMute}
        showFpsCounter={showFpsCounter}
        onToggleShowFpsCounter={handleSetShowFpsCounter}
        isMidRide={gameState === 'paused' || gameState === 'playing'}
      />

      {/* Google Drive Cloud Save & Conflict Resolution Modal */}
      {isCloudSyncModalOpen && (
        <CloudSyncModal
          isOpen={true}
          onClose={() => setIsCloudSyncModalOpen(false)}
          user={cloudUser}
          syncStatus={cloudSyncStatus}
          statusMessage={cloudStatusMessage}
          localBundle={collectLocalCloudSaveBundle()}
          remoteBundle={remoteCloudBundle}
          remoteFileId={remoteCloudFileId}
          lastSyncedAt={lastCloudSyncedAt}
          autoBackupEnabled={autoBackupEnabled}
          onToggleAutoBackup={handleToggleAutoBackup}
          isBusy={isCloudBusy}
          onSignIn={handleGoogleSignIn}
          onSignOut={handleGoogleSignOut}
          onRefreshFromDrive={handleRefreshCloudFromDrive}
          onUploadLocalToDrive={handleUploadLocalToDrive}
          onRestoreFromDrive={handleRestoreFromDrive}
          onMergeLocalAndDrive={handleMergeLocalAndDrive}
          onDeleteDriveSave={handleDeleteDriveSave}
        />
      )}

      {/* Trainer Race History & Career Palmares Modal */}
      <TrainerRaceHistoryModal
        isOpen={isRaceHistoryOpen}
        records={trainerRaceHistory}
        initialRecordId={raceHistoryInitialRecordId}
        onUpdateNote={handleUpdateRaceHistoryNote}
        onDeleteRecord={handleDeleteRaceHistoryRecord}
        onImportJsonText={handleImportRaceHistoryJson}
        onOpenTrainerSetup={() => setIsTrainerSetupOpen(true)}
        fitBackups={fitBackups}
        intervalsStatus={intervalsStatus}
        uploadingBackupId={uploadingBackupId}
        onDownloadFitBackup={handleDownloadFitBackupById}
        onUploadFitBackup={(id) => {
          void handleUploadFitBackupById(id);
        }}
        onConnectIntervals={() => {
          void handleConnectIntervals();
        }}
        onDeleteFitBackup={handleDeleteFitBackupById}
        stravaStatus={stravaStatus}
        stravaError={stravaFeedback.error}
        uploadingStravaBackupId={uploadingStravaBackupId}
        stravaUploadPhase={stravaUploadPhase}
        onUploadFitBackupToStrava={(id) => {
          void handleUploadFitBackupToStravaById(id);
        }}
        onConnectStrava={() => {
          void handleConnectStrava();
        }}
        onClose={() => {
          setIsRaceHistoryOpen(false);
          setRaceHistoryInitialRecordId(null);
        }}
      />

      {/* Continue Saved Ride & Events Modal */}
      {isSavedRidesModalOpen && (
        <SavedRidesModal
          isOpen={true}
          savedTourSlots={savedTourSlots}
          savedSingleRides={savedSingleRides}
          onResumeStageRace={handleResumeSavedTourSlot}
          onDiscardStageRace={handleDiscardSavedTourSlot}
          onResumeSingleRide={handleResumeSingleRide}
          onDeleteSingleRide={handleDeleteSingleRide}
          savedSeasonSlots={seasonSlots}
          onResumeSeasonSlot={handleSelectSeasonSlot}
          onDiscardSeasonSlot={handleDeleteSeasonSlot}
          recoverableFitRide={
            savedFitBackup && savedFitBackup.records.length >= 2
              ? (() => {
                  try {
                    const stats = computeSummaryFromRecords(savedFitBackup.records, {
                      startDistanceMeters: 0,
                      ftpWatts: savedFitBackup.ftpWatts,
                      totalElapsedSecondsOverride: savedFitBackup.totalElapsedSeconds,
                    });
                    return {
                      routeName: savedFitBackup.routeName,
                      durationSeconds: stats.durationSeconds,
                      distanceMeters: stats.distanceMeters,
                      sampleCount: stats.sampleCount,
                    };
                  } catch {
                    return null;
                  }
                })()
              : null
          }
          onDownloadRecoverableFit={handleDownloadBackupFit}
          onDismissRecoverableFit={handleDismissBackupFit}
          fitBackups={fitBackups}
          intervalsStatus={intervalsStatus}
          uploadingBackupId={uploadingBackupId}
          onDownloadFitBackup={handleDownloadFitBackupById}
          onUploadFitBackup={(id) => {
            void handleUploadFitBackupById(id);
          }}
          onConnectIntervals={() => {
            void handleConnectIntervals();
          }}
          onDeleteFitBackup={handleDeleteFitBackupById}
          stravaStatus={stravaStatus}
          stravaError={stravaFeedback.error}
          uploadingStravaBackupId={uploadingStravaBackupId}
          stravaUploadPhase={stravaUploadPhase}
          onUploadFitBackupToStrava={(id) => {
            void handleUploadFitBackupToStravaById(id);
          }}
          onConnectStrava={() => {
            void handleConnectStrava();
          }}
          cloudUser={cloudUser}
          cloudSyncStatus={cloudSyncStatus}
          autoBackupEnabled={autoBackupEnabled}
          lastCloudSyncedAt={lastCloudSyncedAt}
          onGoogleSignIn={() => {
            void handleGoogleSignIn();
          }}
          onOpenCloudSync={() => setIsCloudSyncModalOpen(true)}
          onStartNewRide={() => {
            setIsSavedRidesModalOpen(false);
            setWizardFlow('single-race');
            if (competitorMakeup === 'group-ride') {
              setCompetitorMakeup('team');
            }
            setWizardStep('route');
          }}
          onClose={() => setIsSavedRidesModalOpen(false)}
        />
      )}

      {/* Full 3-Slot Stage Race Replacement Picker Modal */}
      <StageRaceSlotPickerModal
        isOpen={Boolean(pendingSlotReplacement)}
        mode={pendingSlotReplacement?.mode ?? 'new-tour'}
        incomingSave={pendingSlotReplacement?.saveData ?? null}
        slots={savedTourSlots}
        onConfirmReplace={handleConfirmSlotReplacement}
        onCancel={() => setPendingSlotReplacement(null)}
      />

      {/* Training Ride Step 1 of 3: Dedicated 4-Option Workout Picker */}
      {wizardFlow === 'training-ride' && wizardStep === 'training-type' && (
        <TrainingSetupModal
          isOpen={true}
          initialConfig={standaloneTrainingConfig}
          intervalsStatus={intervalsStatus}
          onConnectIntervals={handleConnectIntervals}
          referenceCpWatts={resolveReferenceCpWatts({
            smartTrainerMode: bleState.trainerStatus === 'connected',
            userPowerProfile,
            riderCriticalPower: selectedPlayerRider.criticalPower,
          })}
          onBack={() => {
            setWizardStep('none');
            setWizardFlow('none');
          }}
          onSelectTraining={(config) => {
            setStandaloneTrainingConfig(config);
            setWizardStep('route');
          }}
        />
      )}

      {/* Single Race Step 1 & Training Ride Step 2: Select Course */}
      {(wizardFlow === 'single-race' || wizardFlow === 'training-ride') && wizardStep === 'route' && (
        <RouteSelectStepModal
          isOpen={true}
          isWizard={true}
          wizardBadgeLabel={
            wizardFlow === 'training-ride'
              ? `★ TRAINING RIDE · STEP 2 OF 3: SELECT COURSE · ${formatStandaloneTrainingSummary(standaloneTrainingConfig).toUpperCase()} ★`
              : '★ SINGLE RACE · STEP 1: SELECT COURSE ★'
          }
          wizardNextLabel={
            wizardFlow === 'training-ride'
              ? 'NEXT: SELECT TEAM & RIDERS'
              : 'NEXT: RACE TYPE & DIFFICULTY'
          }
          backLabel={wizardFlow === 'training-ride' ? 'TRAINING OPTIONS' : 'TITLE MENU'}
          selectedRoute={activeRoute}
          savedRoutes={savedRoutes}
          onSelectRoute={(newRoute) => {
            const compacted = compactRouteForStorage(newRoute);
            setActiveRoute(compacted);
            setActiveRouteState(compacted);
            try {
              appHeavyStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, JSON.stringify(compacted));
            } catch {}
          }}
          onOpenRouteBuilder={() => {
            setRouteToEditInBuilder(null);
            setIsRouteEditorOpen(true);
          }}
          onEditRoute={(route) => {
            setRouteToEditInBuilder(route);
            setIsRouteEditorOpen(true);
          }}
          onDeleteSavedRoute={handleDeleteSavedRoute}
          onBack={() => {
            if (wizardFlow === 'training-ride') {
              setWizardStep('training-type');
              return;
            }
            setWizardStep('none');
            setWizardFlow('none');
          }}
          onNext={() => {
            if (wizardFlow === 'training-ride') {
              let nextGroupSel = groupRideSelection;
              if (groupRideSelection.division !== tourDivision) {
                nextGroupSel = buildDefaultGroupRideSelection(selectedPlayerRiderId, tourDivision);
              }
              const desiredStyle = getDefaultTrainingStyleForType(
                standaloneTrainingConfig.trainingType
              );
              if (nextGroupSel.trainingStyle !== desiredStyle) {
                nextGroupSel = { ...nextGroupSel, trainingStyle: desiredStyle };
              }
              setGroupRideSelection(nextGroupSel);
              try {
                localStorage.setItem(GROUP_RIDE_KEYS[tourDivision], JSON.stringify(nextGroupSel));
              } catch {}
              setWizardStep('none');
              setBriefingContext({
                mode: 'group-ride',
                route: activeRoute,
                difficulty,
                source: 'wizard',
              });
              return;
            }
            if (competitorMakeup === 'group-ride') {
              setCompetitorMakeup('team');
            }
            setWizardStep('conditions');
          }}
        />
      )}

      {/* Single Race Step 2: Select Race Type & Difficulty */}
      {wizardFlow === 'single-race' && wizardStep === 'conditions' && (
        <RaceConditionsModal
          isOpen={true}
          tourDivision={tourDivision}
          stepBadgeLabel="★ SINGLE RACE · STEP 2: RACE TYPE & DIFFICULTY ★"
          selectedPlayerRider={selectedPlayerRider}
          activeRoute={activeRoute}
          pelotonSize={pelotonSize}
          onChangePelotonSize={setPelotonSize}
          teamCount={clampTeamRaceCount(
            stageRaceTeamSelection.teamCount,
            tourDivision,
            getEffectiveSquadSizeForSelection(stageRaceTeamSelection, tourDivision)
          )}
          onChangeTeamCount={(nextCount) => {
            const squadSz = getEffectiveSquadSizeForSelection(stageRaceTeamSelection, tourDivision);
            const clamped = clampTeamRaceCount(nextCount, tourDivision, squadSz);
            setStageRaceTeamSelection((prev) => {
              const updated: StageRaceTeamSelection = {
                ...prev,
                division: tourDivision,
                ridersPerTeam: squadSz,
                teamCount: clamped,
              };
              try {
                localStorage.setItem(STAGE_TEAM_KEYS[tourDivision], JSON.stringify(updated));
              } catch {}
              return updated;
            });
          }}
          ridersPerTeam={getEffectiveSquadSizeForSelection(stageRaceTeamSelection, tourDivision)}
          onChangeRidersPerTeam={(nextSize) => {
            setStageRaceTeamSelection((prev) => {
              const updated = resizeStageRaceTeamSelection(prev, nextSize, tourDivision);
              try {
                localStorage.setItem(STAGE_TEAM_KEYS[tourDivision], JSON.stringify(updated));
              } catch {}
              return updated;
            });
          }}
          makeup={competitorMakeup}
          onChangeMakeup={setCompetitorMakeup}
          difficulty={difficulty}
          onChangeDifficulty={setDifficulty}
          onBack={() => setWizardStep('route')}
          userPowerProfile={userPowerProfile}
          bleState={bleState}
          onOpenTrainerSetup={() => setIsTrainerSetupOpen(true)}
          hideGroupRideOption={true}
          onLaunchRace={() => {
            const nextStep = getSingleRaceNextStepAfterConditions(competitorMakeup);
            if (nextStep === 'briefing') {
              if (competitorMakeup === 'team') {
                if (stageRaceTeamSelection.division !== tourDivision) {
                  const chosenSquadSize = getEffectiveSquadSizeForSelection(
                    stageRaceTeamSelection,
                    tourDivision
                  );
                  const seeded = buildDefaultStageRaceTeamSelection(
                    selectedPlayerRiderId,
                    tourDivision,
                    chosenSquadSize,
                    activeRoute,
                    false
                  );
                  const merged: StageRaceTeamSelection = {
                    ...seeded,
                    ridersPerTeam: chosenSquadSize,
                    teamCount: clampTeamRaceCount(
                      stageRaceTeamSelection.teamCount,
                      tourDivision,
                      chosenSquadSize
                    ),
                    opponentMode: stageRaceTeamSelection.opponentMode || seeded.opponentMode,
                  };
                  setStageRaceTeamSelection(merged);
                }
                setWizardStep('none');
                setBriefingContext({
                  mode: 'single-team',
                  route: activeRoute,
                  difficulty,
                  source: 'wizard',
                });
                return;
              }
              if (competitorMakeup === 'world-championships') {
                const clampedWorldSize = clampWorldChampionshipsPelotonSize(
                  pelotonSize,
                  tourDivision
                );
                const seeded = buildDefaultWorldChampionshipsTeamSelection(
                  selectedPlayerRiderId,
                  tourDivision,
                  clampedWorldSize,
                  activeRoute
                );
                setWorldChampTeamSelection(seeded);
                setPelotonSize(clampedWorldSize);
                setWizardStep('none');
                setBriefingContext({
                  mode: 'world-championships',
                  route: activeRoute,
                  difficulty,
                  pelotonSize: clampedWorldSize,
                  source: 'wizard',
                });
                return;
              }
            }
            setWizardStep('rider');
          }}
        />
      )}

      {/* Single Race Step 3 (Solo Modes): Select Rider */}
      {wizardFlow === 'single-race' && wizardStep === 'rider' && (
        <RiderSelectModal
          isOpen={true}
          tourDivision={tourDivision}
          isWizard={true}
          wizardStepLabel="SINGLE RACE · STEP 3: SELECT YOUR RIDER"
          wizardSubtitle={
            competitorMakeup === 'national-championships'
              ? 'Pick any rider from a nation with 2+ pros to set the National Championships field. Bluetooth pairing follows at the start line.'
              : 'Pick your pro cyclist for this race. Smart Trainer pairing follows at the start line.'
          }
          backLabel="← BACK TO RACE TYPE"
          confirmLabel={
            bleState.trainerStatus === 'connected' ? 'START RACE' : 'TO START LINE'
          }
          requireMinCountryRiders={competitorMakeup === 'national-championships' ? 2 : undefined}
          selectedRiderId={selectedPlayerRiderId}
          onConfirmRider={(id) => {
            setSelectedPlayerRiderId(id);
            try {
              localStorage.setItem(PLAYER_RIDER_KEYS[tourDivision], id);
            } catch {}
            const soloMakeup =
              competitorMakeup === 'team' ||
              competitorMakeup === 'world-championships' ||
              competitorMakeup === 'group-ride'
                ? 'grand-tour'
                : competitorMakeup;
            requestRideLaunch({
              kind: 'single-individual',
              playerRiderId: id,
              route: activeRoute,
              pelotonSize,
              makeup: soloMakeup,
              difficulty,
              division: tourDivision,
              returnTo: 'single-rider',
            });
          }}
          onClose={() => {
            setWizardStep('none');
            setWizardFlow('none');
          }}
          onBackToHome={() => {
            setWizardStep('conditions');
          }}
          userPowerProfile={userPowerProfile}
          bleState={bleState}
          onOpenRiderDatabase={() => setIsRiderDatabaseModalOpen(true)}
          isCustomRosterActive={isCustomRosterActiveForDivision(tourDivision)}
          rosterVersion={rosterVersion}
        />
      )}

      {/* Stage Race Step 1: Select Stage Race & Banners */}
      <StageRaceEditorModal
        isOpen={wizardFlow === 'stage-race' && wizardStep === 'stage-race-stages' && !isRouteEditorOpen}
        tourDivision={tourDivision}
        initialTour={tourDraft}
        savedRoutes={savedRoutes}
        savedCustomTours={savedCustomTours}
        onSaveCustomTour={handleSaveCustomTour}
        onDeleteCustomTour={handleDeleteCustomTour}
        backLabel="← TITLE MENU"
        onOpenStageRouteEditor={(stageId, route) => {
          setEditingTourStageId(stageId);
          setRouteToEditInBuilder(route);
          setWizardStep('none');
          setIsRouteEditorOpen(true);
        }}
        onUpdateTour={setTourDraft}
        onNextToTeamSelect={(updatedTour) => {
          setTourDraft(updatedTour);
          setWizardStep('stage-race-team');
        }}
        onClose={() => {
          setWizardStep('none');
          setWizardFlow('none');
        }}
      />

      {/* Stage Race Step 2: Dedicated Team & Rider Select Page */}
      <StageRaceTeamSelectModal
        isOpen={wizardFlow === 'stage-race' && wizardStep === 'stage-race-team'}
        tourDivision={tourDivision}
        tour={tourDraft}
        teamSelection={stageRaceTeamSelection}
        onChangeTeamSelection={(nextSel) => {
          const withDiv = { ...nextSel, division: tourDivision };
          setStageRaceTeamSelection(withDiv);
          try {
            localStorage.setItem(STAGE_TEAM_KEYS[tourDivision], JSON.stringify(withDiv));
          } catch {}
        }}
        difficulty={difficulty}
        onChangeDifficulty={setDifficulty}
        onBack={() => setWizardStep('stage-race-stages')}
        onNextToTactics={(finalTeamSel) => {
          handleLaunchNewTour(tourDraft, finalTeamSel);
        }}
      />

      {/* Stage Race Step 3 (Team Tactics) / Single Team Race Step 3 / Training Ride Step 2 */}
      {briefingContext && (() => {
        const isCareerSingleDayBriefing = briefingContext.mode === 'career-single-day';
        const isCareerStageBriefing =
          briefingContext.mode === 'stage-race' &&
          activeCareerSessionRef.current?.kind === 'race' &&
          activeCareerSessionRef.current.isStageRace;
        const isCareerBriefing = isCareerStageBriefing || isCareerSingleDayBriefing;
        const careerBriefingRole = isCareerSingleDayBriefing
          ? briefingContext.scheduleItem.assignedRole
          : isCareerStageBriefing && activeCareerSessionRef.current?.kind === 'race'
          ? activeCareerSessionRef.current.scheduleItem.assignedRole
          : null;
        const careerEventName = isCareerSingleDayBriefing
          ? briefingContext.scheduleItem.eventName
          : isCareerStageBriefing && activeCareerSessionRef.current?.kind === 'race'
          ? activeCareerSessionRef.current.scheduleItem.eventName
          : undefined;
        const careerEventKind = isCareerSingleDayBriefing
          ? briefingContext.eventKind
          : isCareerStageBriefing && activeCareerSessionRef.current?.kind === 'race'
          ? activeCareerSessionRef.current.scheduleItem.kind
          : undefined;
        const careerExpectedRank = isCareerSingleDayBriefing
          ? briefingContext.expectedRank
          : isCareerStageBriefing && activeCareerSessionRef.current?.kind === 'race'
          ? activeCareerSessionRef.current.expectedRank
          : undefined;
        const careerFieldSize = isCareerSingleDayBriefing
          ? briefingContext.fieldSize
          : isCareerStageBriefing && activeCareerSessionRef.current?.kind === 'race'
          ? activeCareerSessionRef.current.fieldSize
          : undefined;
        const modalMode: 'stage-race' | 'single-team' | 'group-ride' | 'world-championships' =
          briefingContext.mode === 'career-single-day'
            ? briefingContext.makeup === 'world-championships'
              ? 'world-championships'
              : 'single-team'
            : briefingContext.mode;
        return (
        <TeamBriefingModal
          isOpen={true}
          mode={modalMode}
          careerAssignedRole={careerBriefingRole}
          careerLockedSquad={isCareerBriefing}
          careerReadOnlyJobs={Boolean(
            isCareerBriefing &&
              careerBriefingRole === 'domestique' &&
              careerEventKind !== 'nationals'
          )}
          careerEventName={careerEventName}
          careerEventKind={careerEventKind}
          careerExpectedRank={careerExpectedRank}
          careerFieldSize={careerFieldSize}
          tourDivision={
            briefingContext.mode === 'stage-race'
              ? inferTourDivision(briefingContext.saveData)
              : briefingContext.mode === 'career-single-day'
              ? briefingContext.division
              : tourDivision
          }
          route={briefingContext.route}
          stageNumber={
            briefingContext.mode === 'stage-race'
              ? Math.min(
                  briefingContext.saveData.currentStageIndex + 1,
                  briefingContext.saveData.tour.stages.length
                )
              : undefined
          }
          totalStages={
            briefingContext.mode === 'stage-race'
              ? briefingContext.saveData.tour.stages.length
              : undefined
          }
          tourName={
            briefingContext.mode === 'stage-race'
              ? briefingContext.saveData.tour.name
              : undefined
          }
          tourSaveData={
            briefingContext.mode === 'stage-race' ? briefingContext.saveData : null
          }
          seasonSaveData={
            briefingContext.mode === 'stage-race' &&
            briefingContext.saveData.seasonSlotIndex !== undefined
              ? seasonSlots[briefingContext.saveData.seasonSlotIndex]
              : briefingContext.mode === 'single-team' &&
                briefingContext.source === 'season' &&
                activeSeasonSlotIndex !== null
              ? seasonSlots[activeSeasonSlotIndex]
              : null
          }
          teamSelection={
            briefingContext.mode === 'career-single-day'
              ? briefingContext.teamSelection
              : briefingContext.mode === 'stage-race' && briefingContext.saveData.teamSelection
              ? briefingContext.saveData.teamSelection
              : briefingContext.mode === 'world-championships'
              ? worldChampTeamSelection
              : stageRaceTeamSelection
          }
          worldChampPelotonSize={
            briefingContext.mode === 'world-championships'
              ? briefingContext.pelotonSize
              : briefingContext.mode === 'career-single-day' &&
                briefingContext.makeup === 'world-championships'
              ? briefingContext.pelotonSize
              : undefined
          }
          onChangeWorldChampPelotonSize={
            briefingContext.mode === 'world-championships'
              ? (nextSize) => {
                  const clamped = clampWorldChampionshipsPelotonSize(nextSize, tourDivision);
                  setPelotonSize(clamped);
                  setBriefingContext((prev) =>
                    prev && prev.mode === 'world-championships'
                      ? { ...prev, pelotonSize: clamped }
                      : prev
                  );
                }
              : undefined
          }
          onChangeTeamSelection={(nextSel) => {
            if (briefingContext.mode === 'career-single-day') {
              const withDiv = { ...nextSel, division: briefingContext.division };
              setBriefingContext((prev) =>
                prev && prev.mode === 'career-single-day'
                  ? { ...prev, teamSelection: withDiv }
                  : prev
              );
              return;
            }
            const activeDiv =
              briefingContext.mode === 'stage-race'
                ? inferTourDivision(briefingContext.saveData)
                : tourDivision;
            const withDiv = { ...nextSel, division: activeDiv };
            if (briefingContext.mode === 'world-championships') {
              setWorldChampTeamSelection(withDiv);
              return;
            }
            setStageRaceTeamSelection(withDiv);
            try {
              localStorage.setItem(STAGE_TEAM_KEYS[activeDiv], JSON.stringify(withDiv));
            } catch {}
            if (briefingContext.mode === 'stage-race') {
              const syncedSave = syncStageRaceSaveWithTeamSelection(
                briefingContext.saveData,
                withDiv
              );
              setBriefingContext((prev) =>
                prev && prev.mode === 'stage-race'
                  ? { ...prev, saveData: syncedSave }
                  : prev
              );
            }
          }}
          groupRideSelection={groupRideSelection}
          userCpWatts={userPowerProfile.userCpWatts}
          onChangeGroupRideSelection={(nextSel) => {
            const withDiv = { ...nextSel, division: tourDivision };
            setGroupRideSelection(withDiv);
            try {
              localStorage.setItem(GROUP_RIDE_KEYS[tourDivision], JSON.stringify(withDiv));
            } catch {}
          }}
          initialJobs={
            briefingContext.mode === 'career-single-day'
              ? briefingContext.initialJobs
              : briefingContext.mode === 'stage-race'
              ? briefingContext.saveData.pendingStageJobs
              : briefingContext.mode === 'world-championships'
              ? worldChampJobsRef.current
              : singleTeamJobsRef.current
          }
          stepBadgeLabel={
            briefingContext.mode === 'career-single-day'
              ? briefingContext.eventKind === 'worlds'
                ? '★ CAREER MODE · WORLD CHAMPIONSHIPS · PRE-RACE BRIEFING ★'
                : briefingContext.eventKind === 'nationals'
                ? '★ CAREER MODE · NATIONAL CHAMPIONSHIPS · PRE-RACE BRIEFING ★'
                : '★ CAREER MODE · PRE-RACE BRIEFING ★'
              : briefingContext.mode === 'stage-race' && briefingContext.source === 'new-tour'
              ? `★ STAGE RACE · STEP 3 OF 3: TEAM TACTICS · STAGE ${
                  Math.min(
                    briefingContext.saveData.currentStageIndex + 1,
                    briefingContext.saveData.tour.stages.length
                  )
                }/${briefingContext.saveData.tour.stages.length} ★`
              : briefingContext.mode === 'single-team'
              ? '★ SINGLE RACE · STEP 3: SELECT TEAM & TACTICS ★'
              : briefingContext.mode === 'world-championships'
              ? '★ WORLD CHAMPIONSHIPS · STEP 3: NATIONAL SQUAD & TACTICS ★'
              : briefingContext.mode === 'group-ride'
              ? `★ TRAINING RIDE · STEP 3 OF 3: SELECT TEAM & RIDERS · ${formatStandaloneTrainingSummary(standaloneTrainingConfig).toUpperCase()} ★`
              : undefined
          }
          backLabel={
            isCareerBriefing
              ? '← BACK TO CAREER HUB'
              : briefingContext.mode === 'stage-race'
              ? briefingContext.saveData.seasonSlotIndex !== undefined
                ? '← BACK TO SQUAD SELECT'
                : briefingContext.source === 'new-tour'
                ? '← BACK TO TEAM SELECT'
                : '← BACK'
              : briefingContext.mode === 'single-team' && briefingContext.source === 'season'
              ? '← BACK TO SQUAD SELECT'
              : briefingContext.mode === 'group-ride'
              ? '← BACK TO COURSE'
              : '← BACK TO RACE TYPE'
          }
          onChangeRoute={
            briefingContext.mode === 'group-ride'
              ? () => setIsTrainingCourseOverrideOpen(true)
              : undefined
          }
          onBack={() => {
            const ctx = briefingContext;
            setBriefingContext(null);
            setIsTrainingCourseOverrideOpen(false);
            if (isCareerSingleDayBriefing) {
              setIsCareerHubOpen(true);
              return;
            }
            if (isCareerStageBriefing && ctx.mode === 'stage-race') {
              const slotIdx = activeCareerSlotIndexRef.current;
              if (slotIdx !== null && ctx.saveData.completedStages.length === 0) {
                const cSlot = careerSlotsRef.current[slotIdx];
                if (cSlot && cSlot.activeCareerStageRace) {
                  const nextSlots = saveCareerSlot(slotIdx, {
                    ...cSlot,
                    activeCareerStageRace: null,
                    updatedAt: Date.now(),
                  });
                  careerSlotsRef.current = nextSlots;
                  setCareerSlots(nextSlots);
                  void flushAppStorageWrites();
                }
              }
              exitCareerContext({ keepActiveSlot: true });
              setIsCareerHubOpen(true);
              return;
            }
            if (ctx.mode === 'single-team' && ctx.source === 'season') {
              setIsSeasonSquadSelectOpen(true);
              return;
            }
            if (ctx.mode === 'stage-race' && ctx.saveData.seasonSlotIndex !== undefined) {
              if (ctx.saveData.completedStages.length === 0) {
                setIsSeasonSquadSelectOpen(true);
              } else {
                setIsSeasonHubOpen(true);
              }
              return;
            }
            if (ctx.mode === 'single-team' || ctx.mode === 'world-championships') {
              if (ctx.source === 'wizard') {
                setWizardFlow('single-race');
                setWizardStep('conditions');
              }
            } else if (ctx.mode === 'group-ride') {
              if (ctx.source === 'wizard') {
                setWizardFlow('training-ride');
                setWizardStep('route');
              }
            } else if (ctx.mode === 'stage-race') {
              if (ctx.source === 'new-tour') {
                setWizardFlow('stage-race');
                setWizardStep('stage-race-team');
              }
            }
          }}
          onLaunch={(finalSelection, assignedJobs) => {
            const ctx = briefingContext;
            if (ctx.mode === 'career-single-day') {
              const finalPlayerJob: StageJob =
                assignedJobs[ctx.playerRiderId] ??
                (ctx.scheduleItem.assignedRole === 'domestique'
                  ? 'protect-leader'
                  : 'win-stage');
              const resolvedProtectedLeaderId =
                finalSelection.riderIds[0] && finalSelection.riderIds[0] !== ctx.playerRiderId
                  ? finalSelection.riderIds[0]
                  : ctx.protectedLeaderId;
              requestRideLaunch(
                {
                  kind: 'career-single-day-race',
                  slotIndex: ctx.slotIndex,
                  scheduleItem: ctx.scheduleItem,
                  playerRiderId: ctx.playerRiderId,
                  route: ctx.route,
                  pelotonSize: ctx.pelotonSize,
                  makeup: ctx.makeup,
                  difficulty: ctx.difficulty,
                  division: ctx.division,
                  customTeamSelection:
                    ctx.makeup === 'national-championships' ? undefined : finalSelection,
                  stageJobs:
                    ctx.makeup === 'national-championships' ? undefined : assignedJobs,
                  competitionMultiplier: ctx.competitionMultiplier,
                  preRaceRatingRank: ctx.preRaceRatingRank,
                  fieldSize: ctx.fieldSize,
                  expectedRank: ctx.expectedRank,
                  stageJob: finalPlayerJob,
                  protectedLeaderId: resolvedProtectedLeaderId,
                  referenceCpWatts: ctx.referenceCpWatts,
                  referenceMaxSprintWatts: ctx.referenceMaxSprintWatts,
                  reconBuffActive: ctx.reconBuffActive,
                  returnTo: 'briefing',
                },
                { ...ctx, teamSelection: finalSelection, initialJobs: assignedJobs }
              );
            } else if (ctx.mode === 'single-team') {
              const withDiv = { ...finalSelection, division: tourDivision };
              singleTeamSelectionRef.current = withDiv;
              singleTeamJobsRef.current = assignedJobs;
              setStageRaceTeamSelection(withDiv);
              try {
                localStorage.setItem(STAGE_TEAM_KEYS[tourDivision], JSON.stringify(withDiv));
              } catch {}
              const resolvedPlayerId =
                getResolvedPlayerRiderIdInSelection(withDiv) ||
                withDiv.riderIds[0] ||
                selectedPlayerRiderId;
              const launchSquadSize = getEffectiveSquadSizeForSelection(withDiv, tourDivision);
              requestRideLaunch(
                {
                  kind: 'single-team',
                  playerRiderId: resolvedPlayerId,
                  route: ctx.route,
                  pelotonSize:
                    clampTeamRaceCount(withDiv.teamCount, tourDivision, launchSquadSize) *
                    launchSquadSize,
                  difficulty: ctx.difficulty,
                  division: tourDivision,
                  customTeamSelection: withDiv,
                  stageJobs: assignedJobs,
                  returnTo: 'briefing',
                },
                ctx
              );
            } else if (ctx.mode === 'world-championships') {
              const clampedWorldSize = clampWorldChampionshipsPelotonSize(
                finalSelection.worldChampPelotonSize ?? ctx.pelotonSize,
                tourDivision
              );
              const withDiv: StageRaceTeamSelection = {
                ...finalSelection,
                division: tourDivision,
                worldChampPelotonSize: clampedWorldSize,
              };
              worldChampSelectionRef.current = withDiv;
              worldChampJobsRef.current = assignedJobs;
              setWorldChampTeamSelection(withDiv);
              setPelotonSize(clampedWorldSize);
              const resolvedPlayerId =
                getResolvedPlayerRiderIdInSelection(withDiv) ||
                withDiv.riderIds[0] ||
                selectedPlayerRiderId;
              requestRideLaunch(
                {
                  kind: 'world-championships',
                  playerRiderId: resolvedPlayerId,
                  route: ctx.route,
                  pelotonSize: clampedWorldSize,
                  difficulty: ctx.difficulty,
                  division: tourDivision,
                  customTeamSelection: withDiv,
                  stageJobs: assignedJobs,
                  returnTo: 'briefing',
                },
                ctx
              );
            } else if (ctx.mode === 'stage-race') {
              const syncedSave = syncStageRaceSaveWithTeamSelection(
                ctx.saveData,
                finalSelection
              );
              requestRideLaunch(
                {
                  kind: 'stage-race-stage',
                  saveData: syncedSave,
                  route: ctx.route,
                  division: inferTourDivision(syncedSave),
                  stageJobs: assignedJobs,
                  source: ctx.source,
                  returnTo: 'briefing',
                },
                { ...ctx, saveData: syncedSave }
              );
            }
          }}
          onLaunchGroupRide={(finalGroupSel) => {
            const ctx = briefingContext;
            const withDiv: GroupRideSelection = {
              ...finalGroupSel,
              division: tourDivision,
            };
            groupRideSelectionRef.current = withDiv;
            setGroupRideSelection(withDiv);
            try {
              localStorage.setItem(GROUP_RIDE_KEYS[tourDivision], JSON.stringify(withDiv));
            } catch {}
            requestRideLaunch(
              {
                kind: 'group-ride',
                playerRiderId:
                  withDiv.playerRiderId || withDiv.riderIds[0] || selectedPlayerRiderId,
                route: ctx.route,
                pelotonSize: withDiv.riderIds.length,
                difficulty: ctx.mode === 'stage-race' ? difficulty : ctx.difficulty,
                division: tourDivision,
                groupRideSelection: withDiv,
                trainingConfig: standaloneTrainingConfig,
                returnTo: 'briefing',
              },
              ctx
            );
          }}
        />
        );
      })()}

      {/* Final Pre-Ride Step: Start-Line Bluetooth Pairing Modal (Auto-skipped when Trainer Connected) */}
      {pendingRideLaunch && (() => {
        const launchSummary = resolvePendingLaunchSummary(pendingRideLaunch);
        const launchRider =
          findProRiderById(launchSummary.playerRiderId, launchSummary.division) ||
          selectedPlayerRider;
        const launchSeasonSlotIdx =
          pendingRideLaunch.kind === 'stage-race-stage' &&
          pendingRideLaunch.saveData.seasonSlotIndex !== undefined
            ? pendingRideLaunch.saveData.seasonSlotIndex
            : activeSeasonSlotIndex;
        const launchSeason =
          launchSeasonSlotIdx !== null && launchSeasonSlotIdx !== undefined
            ? seasonSlots[launchSeasonSlotIdx]
            : null;
        const launchFatigueState = (() => {
          const careerRaceSlotIdx =
            activeCareerSessionRef.current?.kind === 'race'
              ? activeCareerSessionRef.current.slotIndex
              : pendingRideLaunch.kind === 'career-single-day-race'
                ? pendingRideLaunch.slotIndex
                : null;
          if (careerRaceSlotIdx !== null) {
            const cSlot =
              careerSlotsRef.current[careerRaceSlotIdx] ?? careerSlots[careerRaceSlotIdx];
            if (cSlot) {
              return {
                fatigue: cSlot.playerFatigue,
                startingGlycogenPct:
                  (cSlot.activeCareerStageRace?.overnightGlycogenPct ?? 100) / 100,
                isSeasonContext: false,
              };
            }
          }
          if (launchSeason) {
            const st = getRiderSeasonFatigueState(launchSeason.fatiguedRiderIds, launchRider.id);
            return {
              fatigue: st.fatigue,
              startingGlycogenPct: st.startingGlycogenPct,
              isSeasonContext: true,
            };
          }
          if (
            pendingRideLaunch.kind === 'stage-race-stage' &&
            pendingRideLaunch.saveData.completedStages.length > 0
          ) {
            const stat =
              pendingRideLaunch.saveData.riderStats[launchRider.id] ||
              Object.values(pendingRideLaunch.saveData.riderStats).find(
                (s) => s.proId === launchRider.id || s.riderId === launchRider.id
              );
            const startPct =
              typeof stat?.startingGlycogenPct === 'number'
                ? stat.startingGlycogenPct
                : typeof stat?.currentGlycogenPercent === 'number'
                ? stat.currentGlycogenPercent / 100
                : 1.0;
            return {
              fatigue: stat?.seasonFatigue ?? 0,
              startingGlycogenPct: startPct,
              isSeasonContext: false,
            };
          }
          return null;
        })();
        return (
          <StartLinePairingModal
            isOpen={true}
            pendingLaunch={pendingRideLaunch}
            rider={launchRider}
            seasonFatigueState={launchFatigueState}
            profile={userPowerProfile}
            onChangeProfile={handleUpdateUserPowerProfile}
            bleState={bleState}
            onConnectTrainer={() => {
              void bluetoothCyclingManager.connectTrainer();
            }}
            onDisconnectTrainer={() => {
              bluetoothCyclingManager.disconnectTrainer();
            }}
            onConnectHr={() => {
              void bluetoothCyclingManager.connectHeartRateMonitor();
            }}
            onDisconnectHr={() => {
              bluetoothCyclingManager.disconnectHeartRateMonitor();
            }}
            onConnectController={() => {
              void bluetoothCyclingManager.connectBikeController();
            }}
            onDisconnectController={() => {
              bluetoothCyclingManager.disconnectBikeController();
            }}
            onOpenFullTrainerSetup={() => setIsTrainerSetupOpen(true)}
            onStartRide={() => {
              void executePendingRideLaunch(pendingRideLaunch);
            }}
            onBack={handleBackFromStartLinePairing}
            graphicsPreset={graphicsPreset}
            onChangeGraphicsPreset={handleChangeGraphicsPreset}
          />
        );
      })()}

      {/* Brief Pre-Race Route Elevation Sync Banner (only shown when network DEM tiles are fetching) */}
      {routeDemSyncState && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/70">
          <div className="w-full max-w-sm rounded-xl border border-sky-400/40 bg-slate-950/95 px-6 py-5 shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs font-bold uppercase tracking-wider text-sky-300">
                Syncing route elevation with terrain...
              </div>
              <div className="font-mono text-xs font-semibold text-slate-300">
                {Math.min(100, Math.max(0, Math.round(routeDemSyncState.progressPct)))}%
              </div>
            </div>
            <div className="mt-1.5 truncate text-xs text-slate-400">
              {routeDemSyncState.courseName}
            </div>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-sky-400 transition-all duration-150"
                style={{
                  width: `${Math.min(100, Math.max(6, Math.round(routeDemSyncState.progressPct)))}%`,
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Training Ride Course Swap Modal (opened from Training Ride Team Select "Change Course") */}
      <RouteSelectStepModal
        isOpen={isTrainingCourseOverrideOpen && !isRouteEditorOpen}
        isWizard={false}
        wizardBadgeLabel="★ TRAINING RIDE · CHANGE COURSE ★"
        selectedRoute={
          briefingContext?.mode === 'group-ride' ? briefingContext.route : activeRoute
        }
        savedRoutes={savedRoutes}
        onSelectRoute={(newRoute) => {
          const compacted = compactRouteForStorage(newRoute);
          setActiveRoute(compacted);
          setActiveRouteState(compacted);
          try {
            appHeavyStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, JSON.stringify(compacted));
          } catch {}
          setBriefingContext((prev) =>
            prev && prev.mode === 'group-ride' ? { ...prev, route: compacted } : prev
          );
          setIsTrainingCourseOverrideOpen(false);
        }}
        onOpenRouteBuilder={() => {
          setRouteToEditInBuilder(null);
          setIsRouteEditorOpen(true);
        }}
        onEditRoute={(route) => {
          setRouteToEditInBuilder(route);
          setIsRouteEditorOpen(true);
        }}
        onDeleteSavedRoute={handleDeleteSavedRoute}
        onBack={() => setIsTrainingCourseOverrideOpen(false)}
        onNext={() => setIsTrainingCourseOverrideOpen(false)}
      />

      {/* Career Mode Z2 Coffee Ride Course Swap Modal (opened from Career Hub "Change Course") */}
      <RouteSelectStepModal
        isOpen={Boolean(careerZ2CoursePickerTarget) && !isRouteEditorOpen}
        isWizard={false}
        wizardBadgeLabel="★ CAREER Z2 COFFEE RIDE · CHANGE COURSE ★"
        selectedRoute={careerZ2CoursePickerTarget?.route ?? activeRoute}
        savedRoutes={savedRoutes}
        onSelectRoute={(newRoute) => {
          if (careerZ2CoursePickerTarget) {
            setCareerZ2CourseOverride({
              eventId: careerZ2CoursePickerTarget.eventId,
              route: compactRouteForStorage(newRoute),
            });
          }
          setCareerZ2CoursePickerTarget(null);
        }}
        onOpenRouteBuilder={() => {
          setRouteToEditInBuilder(null);
          setIsRouteEditorOpen(true);
        }}
        onEditRoute={(route) => {
          setRouteToEditInBuilder(route);
          setIsRouteEditorOpen(true);
        }}
        onDeleteSavedRoute={handleDeleteSavedRoute}
        onBack={() => setCareerZ2CoursePickerTarget(null)}
        onNext={() => setCareerZ2CoursePickerTarget(null)}
      />

      {/* Career Mode Team Shootout Full Route Library Picker */}
      <RouteSelectStepModal
        isOpen={Boolean(careerShootoutCoursePickerTarget) && !isRouteEditorOpen}
        isWizard={false}
        wizardBadgeLabel="★ TEAM SHOOTOUT · CHOOSE COURSE ★"
        selectedRoute={careerShootoutCoursePickerTarget?.route ?? activeRoute}
        savedRoutes={savedRoutes}
        onSelectRoute={(newRoute) => {
          setCareerShootoutCourseOverride(compactRouteForStorage(newRoute));
          setCareerShootoutCoursePickerTarget(null);
        }}
        onOpenRouteBuilder={() => {
          setRouteToEditInBuilder(null);
          setIsRouteEditorOpen(true);
        }}
        onEditRoute={(route) => {
          setRouteToEditInBuilder(route);
          setIsRouteEditorOpen(true);
        }}
        onDeleteSavedRoute={handleDeleteSavedRoute}
        onBack={() => setCareerShootoutCoursePickerTarget(null)}
        onNext={() => setCareerShootoutCoursePickerTarget(null)}
      />

      {/* Standalone Pro Riders Directory Modal */}
      <RiderSelectModal
        isOpen={isStandaloneRosterOpen}
        tourDivision={tourDivision}
        isWizard={false}
        selectedRiderId={selectedPlayerRiderId}
        onConfirmRider={(id) => {
          setSelectedPlayerRiderId(id);
          try {
            localStorage.setItem(PLAYER_RIDER_KEYS[tourDivision], id);
          } catch {}
          setIsStandaloneRosterOpen(false);
        }}
        onClose={() => setIsStandaloneRosterOpen(false)}
        userPowerProfile={userPowerProfile}
        bleState={bleState}
        onOpenTrainerSetup={() => setIsTrainerSetupOpen(true)}
        onOpenRiderDatabase={() => setIsRiderDatabaseModalOpen(true)}
        isCustomRosterActive={isCustomRosterActiveForDivision(tourDivision)}
        rosterVersion={rosterVersion}
      />

      {/* Rider Database CSV Import/Export, Team Kit Colors & Phenotype Reference Guide Modal */}
      <RiderDatabaseModal
        isOpen={isRiderDatabaseModalOpen}
        onClose={() => setIsRiderDatabaseModalOpen(false)}
        initialDivision={tourDivision}
        onDatabaseUpdated={handleRiderDatabaseUpdated}
      />

      {/* Smart Trainer, BLE HRM & Pro Power Curve Scaling Modal */}
      <TrainerSetupModal
        isOpen={isTrainerSetupOpen}
        onClose={() => setIsTrainerSetupOpen(false)}
        tourDivision={
          pendingRideLaunch
            ? resolvePendingLaunchSummary(pendingRideLaunch).division
            : tourDivision
        }
        selectedPlayerRider={
          pendingRideLaunch
            ? (() => {
                const summary = resolvePendingLaunchSummary(pendingRideLaunch);
                return (
                  findProRiderById(summary.playerRiderId, summary.division) ||
                  selectedPlayerRider
                );
              })()
            : gameState !== 'title'
            ? findProRiderById(playerState.id, tourDivision) || {
                ...selectedPlayerRider,
                name: playerState.name,
                team: playerState.team || selectedPlayerRider.team,
                nationality: playerState.nationality || selectedPlayerRider.nationality,
                phenotype: playerState.phenotype || selectedPlayerRider.phenotype,
                criticalPower: playerState.baseCriticalPower ?? playerState.criticalPower,
                weightKg: playerState.weightKg,
              }
            : selectedPlayerRider
        }
        seasonFatigueState={
          pendingRideLaunch
            ? (() => {
                const summary = resolvePendingLaunchSummary(pendingRideLaunch);
                const riderId = summary.playerRiderId || selectedPlayerRider.id;
                const sIdx =
                  pendingRideLaunch.kind === 'stage-race-stage' &&
                  pendingRideLaunch.saveData.seasonSlotIndex !== undefined
                    ? pendingRideLaunch.saveData.seasonSlotIndex
                    : activeSeasonSlotIndex;
                const season = sIdx !== null && sIdx !== undefined ? seasonSlots[sIdx] : null;
                if (season) {
                  const st = getRiderSeasonFatigueState(season.fatiguedRiderIds, riderId);
                  return {
                    fatigue: st.fatigue,
                    startingGlycogenPct: st.startingGlycogenPct,
                    isSeasonContext: true,
                  };
                }
                if (
                  pendingRideLaunch.kind === 'stage-race-stage' &&
                  pendingRideLaunch.saveData.completedStages.length > 0
                ) {
                  const stat =
                    pendingRideLaunch.saveData.riderStats[riderId] ||
                    Object.values(pendingRideLaunch.saveData.riderStats).find(
                      (s) => s.proId === riderId || s.riderId === riderId
                    );
                  const startPct =
                    typeof stat?.startingGlycogenPct === 'number'
                      ? stat.startingGlycogenPct
                      : typeof stat?.currentGlycogenPercent === 'number'
                      ? stat.currentGlycogenPercent / 100
                      : 1.0;
                  return {
                    fatigue: stat?.seasonFatigue ?? 0,
                    startingGlycogenPct: startPct,
                    isSeasonContext: false,
                  };
                }
                return null;
              })()
            : gameState !== 'title'
            ? activeSeasonSlotIndex !== null ||
              (playerState.seasonFatigue ?? 0) > 0 ||
              (playerState.startingGlycogenPct ?? 1.0) < 1.0
              ? {
                  fatigue: playerState.seasonFatigue ?? 0,
                  startingGlycogenPct: playerState.startingGlycogenPct ?? 1.0,
                  isSeasonContext: activeSeasonSlotIndex !== null,
                }
              : null
            : activeSeasonSlotIndex !== null && seasonSlots[activeSeasonSlotIndex]
            ? (() => {
                const st = getRiderSeasonFatigueState(
                  seasonSlots[activeSeasonSlotIndex]!.fatiguedRiderIds,
                  selectedPlayerRider.id
                );
                return {
                  fatigue: st.fatigue,
                  startingGlycogenPct: st.startingGlycogenPct,
                  isSeasonContext: true,
                };
              })()
            : null
        }
        activeRoute={pendingRideLaunch ? pendingRideLaunch.route : activeRoute}
        profile={userPowerProfile}
        onChangeProfile={handleUpdateUserPowerProfile}
        bleState={bleState}
        onConnectTrainer={() => {
          void bluetoothCyclingManager.connectTrainer();
        }}
        onDisconnectTrainer={() => {
          bluetoothCyclingManager.disconnectTrainer();
        }}
        onConnectHr={() => {
          void bluetoothCyclingManager.connectHeartRateMonitor();
        }}
        onDisconnectHr={() => {
          bluetoothCyclingManager.disconnectHeartRateMonitor();
        }}
        onConnectController={() => {
          void bluetoothCyclingManager.connectBikeController();
        }}
        onDisconnectController={() => {
          bluetoothCyclingManager.disconnectBikeController();
        }}
        onOpenRiderPicker={
          gameState === 'title' && !pendingRideLaunch
            ? () => {
                setIsTrainerSetupOpen(false);
                setIsStandaloneRosterOpen(true);
              }
            : undefined
        }
        virtualTrainerWatts={virtualTrainerWatts}
        onChangeVirtualTrainerWatts={handleChangeVirtualTrainerWatts}
        intervalsStatus={intervalsStatus}
        isSyncingIntervals={isSyncingIntervals}
        intervalsFeedback={intervalsFeedback}
        onConnectIntervals={handleConnectIntervals}
        onDisconnectIntervals={handleDisconnectIntervals}
        onSyncIntervalsEstimates={handleSyncIntervalsEstimates}
        stravaStatus={stravaStatus}
        stravaFeedback={stravaFeedback}
        onConnectStrava={handleConnectStrava}
        onDisconnectStrava={handleDisconnectStrava}
      />

      {/* Standalone Routes Directory & Preview Modal */}
      <RouteSelectStepModal
        isOpen={isStandaloneRouteSelectOpen}
        isWizard={false}
        selectedRoute={activeRoute}
        savedRoutes={savedRoutes}
        onSelectRoute={(newRoute) => {
          const compacted = compactRouteForStorage(newRoute);
          setActiveRoute(compacted);
          setActiveRouteState(compacted);
          try {
            appHeavyStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, JSON.stringify(compacted));
          } catch {}
          setIsStandaloneRouteSelectOpen(false);
        }}
        onOpenRouteBuilder={() => {
          setRouteToEditInBuilder(null);
          setIsRouteEditorOpen(true);
        }}
        onEditRoute={(route) => {
          setRouteToEditInBuilder(route);
          setIsRouteEditorOpen(true);
        }}
        onDeleteSavedRoute={handleDeleteSavedRoute}
        onBack={() => setIsStandaloneRouteSelectOpen(false)}
        onNext={() => setIsStandaloneRouteSelectOpen(false)}
      />

      {/* GPX Route Studio & Segment Customizer Modal */}
      <RouteEditorModal
        isOpen={isRouteEditorOpen}
        onClose={() => {
          setIsRouteEditorOpen(false);
          setRouteToEditInBuilder(null);
          if (editingTourStageId) {
            setEditingTourStageId(null);
            setWizardFlow('stage-race');
            setWizardStep('stage-race-stages');
          }
        }}
        routeToEdit={routeToEditInBuilder}
        savedRoutes={savedRoutes}
        onSaveToLibrary={handleSaveRouteToLibrary}
        onApplyAndRace={handleApplyRoute}
      />

      {/* Post-Race / Post-Training Immediate Cooldown Choice Modal */}
      {gameState === 'playing' &&
        cooldownState.phase === 'prompt' &&
        !briefingContext &&
        !hasSecondaryRaceModalOpen && (
          <PostFinishCooldownModal
            cooldown={cooldownState}
            defaultTeamBusErgWatts={cooldownState.ergTargetWatts}
            onStartTeamBusErg={handleStartTeamBusErgCooldown}
            onStartReverseCourse={handleStartReverseCourseCooldown}
            onStartContinueForward={handleStartContinueForwardCooldown}
            onFinishNow={handleFinishImmediatelyFromCooldownPrompt}
          />
        )}

      {/* Pause Screen Overlay */}
      {gameState === 'paused' && !briefingContext && !hasSecondaryRaceModalOpen && (
        <PauseModal
          isCooldownActive={cooldownState.phase === 'active'}
          onEndCooldownRide={handleEndCooldownRide}
          onResume={pauseGame}
          onRestart={() => {
            if (activeTourSave) {
              openTourStageBriefing(activeTourSave, 'restart-stage');
            } else {
              const restartMakeup: PelotonMakeup = isGroupRideRider(playerState)
                ? 'group-ride'
                : activeRideMakeupRef.current || competitorMakeup;
              startGame({
                playerRiderId: selectedPlayerRiderId,
                route: activeRoute,
                pelotonSize,
                makeup: restartMakeup,
                difficulty,
                customTeamSelection:
                  restartMakeup === 'team'
                    ? singleTeamSelectionRef.current || stageRaceTeamSelection
                    : restartMakeup === 'world-championships'
                    ? worldChampSelectionRef.current || worldChampTeamSelection
                    : undefined,
                groupRideSelection:
                  restartMakeup === 'group-ride'
                    ? groupRideSelectionRef.current || groupRideSelection
                    : undefined,
                stageJobs:
                  restartMakeup === 'team'
                    ? singleTeamJobsRef.current
                    : restartMakeup === 'world-championships'
                    ? worldChampJobsRef.current
                    : undefined,
              });
            }
          }}
          onOpenLeaderboard={() => setIsLeaderboardOpen(true)}
          isStageRace={Boolean(activeTourSave)}
          isGroupRide={isGroupRideRider(playerState)}
          routeName={activeRoute.name}
          routeDistanceKm={activeRoute.totalDistanceKm}
          routeAscentMeters={activeRoute.totalAscentMeters}
          stageBadgeText={
            activeTourSave
              ? `${getTourBadgeEmoji(activeTourSave.tour)} STAGE ${Math.min(
                  activeTourSave.currentStageIndex + 1,
                  activeTourSave.tour.stages.length
                )}/${activeTourSave.tour.stages.length} · ${activeTourSave.tour.name}`
              : null
          }
          onOpenRoutes={() => setIsStandaloneRouteSelectOpen(true)}
          onOpenTrainerSetup={() => setIsTrainerSetupOpen(true)}
          onOpenRiders={() => setIsStandaloneRosterOpen(true)}
          onOpenPlayerGuide={() => setIsPlayerGuideOpen(true)}
          onOpenSettings={() => setIsSettingsModalOpen(true)}
          isBleTrainerConnected={bleState.trainerStatus === 'connected'}
          difficulty={difficulty}
          onChangeDifficulty={(nextDiff) => {
            setDifficulty(nextDiff);
            if (simRef.current) {
              simRef.current.difficulty = nextDiff;
            }
          }}
          simSpeed={simSpeed}
          showSimSpeedControls={bleState.trainerStatus !== 'connected'}
          onSetSimSpeed={handleSetSimSpeed}
          hudVisible={hudVisible}
          onToggleHudVisible={toggleHudVisibility}
          isMuted={isMuted}
          onToggleMute={handleToggleMute}
          graphicsPreset={graphicsPreset}
          onChangeGraphicsPreset={handleChangeGraphicsPreset}
          onSaveAndExitTour={handleSaveAndExitTour}
          onSaveAndExitRide={
            !activeTourSave &&
            !isGroupRideRider(playerState) &&
            activeCareerSessionRef.current?.kind !== 'team_shootout'
              ? handleSaveAndExitSingleRide
              : undefined
          }
          onExitCareerTraining={
            activeCareerSessionRef.current?.kind === 'training' ||
            activeCareerSessionRef.current?.kind === 'team_shootout'
              ? () => {
                  resetCooldownSession();
                  handleExitCareerTrainingWithoutSaving();
                }
              : undefined
          }
          fitSummary={fitSummary}
          onDownloadFit={handleDownloadActiveFit}
          intervalsStatus={intervalsStatus}
          activeFitBackup={activeFitBackupRecord}
          isUploadingFitToIntervals={Boolean(
            uploadingBackupId && activeFitBackupId && uploadingBackupId === activeFitBackupId
          )}
          onUploadActiveFitToIntervals={handleUploadActiveFitToIntervals}
          onConnectIntervals={() => {
            void handleConnectIntervals();
          }}
          stravaStatus={stravaStatus}
          stravaError={stravaFeedback.error}
          isUploadingFitToStrava={Boolean(
            uploadingStravaBackupId && activeFitBackupId && uploadingStravaBackupId === activeFitBackupId
          )}
          stravaUploadPhase={stravaUploadPhase}
          onUploadActiveFitToStrava={handleUploadActiveFitToStrava}
          onConnectStrava={() => {
            void handleConnectStrava();
          }}
          onReturnToTitle={() => {
            resetCooldownSession();
            flushFitBackupToStorage();
            exitCareerContext({ keepActiveSlot: false });
            activeTourSaveRef.current = null;
            activeSavedSingleRideIdRef.current = null;
            setActiveTourSave(null);
            setPendingTourStageResult(null);
            setGameState('title');
            setWizardFlow('none');
            setWizardStep('none');
          }}
        />
      )}

      {/* Stage Race Results / Final Tour Podium OR Single Race Victory Modal */}
      {gameState === 'gameover' && !briefingContext && activeTourSave && pendingTourStageResult && (
        <TourResultsModal
          saveData={activeTourSave}
          stageResult={pendingTourStageResult}
          isFinalTourStage={activeTourSave.currentStageIndex >= activeTourSave.tour.stages.length}
          onStartNextStage={handleStartNextTourStage}
          onSaveAndExitToTitle={handleSaveAndExitTour}
          seasonResultLog={latestSeasonResultLog}
          onReturnToSeasonHub={
            activeTourSave.seasonSlotIndex !== undefined ||
            activeSeasonSlotIndex !== null
              ? handleReturnToSeasonHub
              : undefined
          }
          careerRaceDebrief={latestCareerRaceDebrief}
          onReturnToCareerHub={
            activeCareerSessionRef.current ? handleReturnToCareerHub : undefined
          }
          fitSummary={fitSummary}
          onDownloadFit={handleDownloadActiveFit}
          intervalsStatus={intervalsStatus}
          activeFitBackup={activeFitBackupRecord}
          isUploadingFitToIntervals={Boolean(
            uploadingBackupId && activeFitBackupId && uploadingBackupId === activeFitBackupId
          )}
          onUploadActiveFitToIntervals={handleUploadActiveFitToIntervals}
          onConnectIntervals={() => {
            void handleConnectIntervals();
          }}
          stravaStatus={stravaStatus}
          stravaError={stravaFeedback.error}
          isUploadingFitToStrava={Boolean(
            uploadingStravaBackupId && activeFitBackupId && uploadingStravaBackupId === activeFitBackupId
          )}
          stravaUploadPhase={stravaUploadPhase}
          onUploadActiveFitToStrava={handleUploadActiveFitToStrava}
          onConnectStrava={() => {
            void handleConnectStrava();
          }}
          trainerHistoryReceipt={latestHistoryReceipt}
          onOpenRaceHistory={handleOpenRaceHistory}
          onOpenStageRaceEditor={() => {
            exitCareerContext({ keepActiveSlot: false });
            activeTourSaveRef.current = null;
            setActiveTourSave(null);
            setPendingTourStageResult(null);
            setGameState('title');
            setWizardFlow('stage-race');
            setWizardStep('stage-race-stages');
          }}
        />
      )}

      {gameState === 'gameover' && !briefingContext && (!activeTourSave || !pendingTourStageResult) && (
        <VictoryModal
          player={playerState}
          allRiders={allRidersState}
          elapsedSeconds={simRef.current.elapsedSeconds}
          chaingangSmoothnessScore={
            isChaingangField(allRidersState) && !isTrainingPacelineState(chaingangHudState)
              ? simRef.current.chaingangState?.smoothnessScore ?? chaingangHudState?.smoothnessScore ?? null
              : null
          }
          chaingangIntensity={
            isChaingangField(allRidersState) && !isTrainingPacelineState(chaingangHudState)
              ? chaingangIntensity
              : undefined
          }
          seasonResultLog={latestSeasonResultLog}
          onReturnToSeasonHub={
            activeSeasonSlotIndex !== null ? handleReturnToSeasonHub : undefined
          }
          careerTrainingDebrief={latestCareerTrainingDebrief}
          careerRaceDebrief={latestCareerRaceDebrief}
          onReturnToCareerHub={
            activeCareerSessionRef.current ? handleReturnToCareerHub : undefined
          }
          onRestartRace={() => {
            const restartMakeup: PelotonMakeup = isGroupRideRider(playerState)
              ? 'group-ride'
              : activeRideMakeupRef.current || competitorMakeup;
            startGame({
              playerRiderId: selectedPlayerRiderId,
              route: activeRoute,
              pelotonSize,
              makeup: restartMakeup,
              difficulty,
              customTeamSelection:
                restartMakeup === 'team'
                  ? singleTeamSelectionRef.current || stageRaceTeamSelection
                  : restartMakeup === 'world-championships'
                  ? worldChampSelectionRef.current || worldChampTeamSelection
                  : undefined,
              groupRideSelection:
                restartMakeup === 'group-ride'
                  ? groupRideSelectionRef.current || groupRideSelection
                  : undefined,
              stageJobs:
                restartMakeup === 'team'
                  ? singleTeamJobsRef.current
                  : restartMakeup === 'world-championships'
                  ? worldChampJobsRef.current
                  : undefined,
            });
          }}
          activeRouteName={activeRoute.name}
          stageDistanceKm={activeRoute.totalDistanceKm}
          finishers={finishersState}
          fitSummary={fitSummary}
          onDownloadFit={handleDownloadActiveFit}
          intervalsStatus={intervalsStatus}
          activeFitBackup={activeFitBackupRecord}
          isUploadingFitToIntervals={Boolean(
            uploadingBackupId && activeFitBackupId && uploadingBackupId === activeFitBackupId
          )}
          onUploadActiveFitToIntervals={handleUploadActiveFitToIntervals}
          onConnectIntervals={() => {
            void handleConnectIntervals();
          }}
          stravaStatus={stravaStatus}
          stravaError={stravaFeedback.error}
          isUploadingFitToStrava={Boolean(
            uploadingStravaBackupId && activeFitBackupId && uploadingStravaBackupId === activeFitBackupId
          )}
          stravaUploadPhase={stravaUploadPhase}
          onUploadActiveFitToStrava={handleUploadActiveFitToStrava}
          onConnectStrava={() => {
            void handleConnectStrava();
          }}
          trainerHistoryReceipt={latestHistoryReceipt}
          onOpenRaceHistory={handleOpenRaceHistory}
          onClose={() => setGameState('playing')}
          onReturnToTitle={() => {
            exitCareerContext({ keepActiveSlot: false });
            setLatestSeasonResultLog(null);
            setGameState('title');
            setWizardFlow('none');
            setWizardStep('none');
          }}
        />
      )}

      <PerfProfiler3DOverlay
        visible={showPerfProfiler}
        getSnapshot={getPerfProfilerSnapshot}
      />
      <RacingLineDebugOverlay
        mode={racingLineDebugMode}
        getTelemetry={getRacingLineDebugTelemetry}
        packSolver={packSolver}
        onTogglePackSolver={handleTogglePackSolver}
      />
      <FpsCounter visible={showFpsCounter} />
    </div>
  );
}

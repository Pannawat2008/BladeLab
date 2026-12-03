// Real-time BladeLab CAD & BEM Telemetry Workbench:
// - Layer 1 rotor & distribution controls (Linear / Schmitz) + direct Blade Length & Pitch Axis
// - Layer 2 interactive Bézier curve editor, Formula inputs & live 2D Airfoil Section SVG
// - Value scrubbing (Shift 10× / Alt 0.1×), station locking & taper binding
// - Layer 3 per-station override table
// - Undo / Redo history stack (buttons + Ctrl+Z / Ctrl+Y)
// - Full 3D Rotor Assembly view (B blades + hub) + Global IBL & 3-point Studio Illumination
// - One-click STL, 3MF, STEP, and JSON export + Phase 3 BEM telemetry & experimental data fit

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import wasmUrl from "../pkg/blade_wasm_bg.wasm?url";
import manifoldWasmUrl from "manifold-3d/manifold.wasm?url";
import init, {
  build_mesh,
  build_support_fins,
  export_3mf_bytes,
  export_fabricated_3mf_bytes,
  export_fabricated_step,
  export_fabricated_stl_bytes,
  export_part_3mf_bytes,
  export_part_step,
  export_part_stl_bytes,
  export_step,
  export_stl_bytes,
  fabrication_report,
  optimize_blade_wasm,
  simulate_aero,
} from "../pkg/blade_wasm.js";
import designJson from "./designs/naca4412-linear.json?raw";
import {
  type AeroSimulationBundle,
  AUTOSAVE_STORAGE_KEY,
  applyBezierCurve,
  applyBladeWindPreset,
  BLADE_WIND_PRESETS,
  type BladeWindPresetKey,
  buildCosinePlateauExpr,
  planformZones,
  parseCosinePlateauExpr,
  applySectionAirfoils,
  airfoilShapeParams,
  readSections,
  renderSectionStackSvgMarkup,
  type SectionKey,
  applyBoundRootChord,
  applyFormulaCurve,
  applyLinearLayer1,
  applySchmitzLayer1,
  applyScrubDelta,
  clearAllOverrides,
  clearStationOverride,
  cloneDesign,
  compareABSimulation,
  computeVertexHeatmapColors,
  createWorkbenchSnapshot,
  defaultFabricationSnapshot,
  defaultWorkbenchUiSnapshot,
  evalChordCurve,
  defaultChordBezierPoints,
  defaultTwistBezierPoints,
  DesignHistory,
  type DrivetrainMaxOutReport,
  evalBezierPoints,
  evaluateExperimentalFit,
  evaluatePrinterBuildFit,
  evaluateStructuralMechanics,
  evaluateWindSpeedCurveAndAep,
  type FabricationSnapshot,
  buildGearboxMeshes,
  computeGearboxMetrics,
  defaultGearboxConfig,
  defaultGearCalcQuery,
  exportGearStlBytes,
  getGearboxPreset,
  type GearCalcQuery,
  type GearCalcResult,
  type GearCalcSortBy,
  type GearCenterDistanceMode,
  type GearExportTarget,
  type GearEngraveFace,
  type GearEngraveLabelStyle,
  type GearEngraveMode,
  type GearboxConfig,
  type GearboxCutoutStyle,
  type GearboxLayoutMode,
  type GearboxPresetKey,
  type GearboxStageMode,
  type GearShiftMode,
  type TwoStageGearCandidate,
  applyGearCandidateToConfig,
  matchesGearCandidateConfig,
  solveGearTeethForTargetRatio,
  solveTwoStageGearSystems,
  defaultRulesetForGeneratorPreset,
  GENERATOR_PRESETS,
  type GeneratorPresetKey,
  type HeatmapMode,
  inspectCpTsrAtSvgX,
  inspectWindPowerAtSvgX,
  isKidwindGeneratorPreset,
  KIDWIND_ASIA_2026_RULES,
  KIDWIND_OFFICIAL_RULES,
  type KidwindRulesetKey,
  optimizeGeneratorAndGearbox,
  parseExperimentalDataLog,
  parseLoadedProjectJson,
  preserveLockedStations,
  PRINTER_PRESETS,
  type PrinterPresetKey,
  RATIO_EPS,
  remapSpanRatio,
  removeSavedSlot,
  renderAirfoilSectionSvgMarkup,
  renderCpTsrSvgMarkup,
  renderWindPowerCurveSvgMarkup,
  resolveStationsPreview,
  SAVED_SLOTS_STORAGE_KEY,
  type SavedSlotEntry,
  scaleAllChords,
  setStationOverride,
  shiftAllChordsMm,
  snapSpanRatioToGrid,
  type StructuralMaterialKey,
  type StructuralMechanicsReport,
  UI_STYLE_STORAGE_KEY,
  type UiStyleMode,
  updateBezierControlPoint,
  updateBladeLengthMm,
  updateMinTrailingEdgeMm,
  updatePitchAxisRatio,
  updatePrimaryAirfoil,
  updateRotorField,
  upsertSavedSlot,
  type WindPowerAepReport,
  type WingletConfig,
  applyWingletToBladeGeometry,
  exportBufferGeometryStlBytes,
  expandIndexedMeshToFlatPositions,
  type SupportFinMode,
  defaultNoseConeConfig,
  initNoseConeKernel,
  computeNoseConeMetrics,
  buildNoseConeMeshes,
  exportNoseConeStlBytes,
  drawNoseConeBlueprint2D,
  type NoseConeConfig,
  type NoseConeAeroProfile,
  type NoseConeWrapStyle,
  type NoseConeFairingStyle,
  type NoseConeHubFitMode,
  type NoseConeViewMode,
  type NoseBladeMeshInput,
  type NoseConeBladeContext,
  type NoseConeMetrics,
  type NoseConeSubMesh,
  type WorkbenchSnapshot,
  type WorkbenchUiSnapshot,
} from "./state";
import {
  getStoredGitHubToken,
  setStoredGitHubToken,
  verifyGitHubUser,
  GitHubAuthError,
  listBladeLabGists,
  saveBladeLabGist,
  fetchBladeLabGist,
  deleteBladeLabGist,
  buildGistShareUrl,
  extractGistId,
  type BladeLabGistSummary,
} from "./gist";
import type { AirfoilSpec, BezierControlPoint, Design } from "./types/blade-model";

// ---- wasm bootstrap ----
await Promise.all([init(wasmUrl), initNoseConeKernel(manifoldWasmUrl)]);
const initialDesign: Design = JSON.parse(designJson) as Design;
const history = new DesignHistory(initialDesign);
let workingDesign: Design = history.current();

// ---- scene ----
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x090b10);

const camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 1, 10000);
camera.position.set(420, 320, 820);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.35;
document.getElementById("app")!.appendChild(renderer.domElement);

// Global Image-Based Lighting (IBL) via PMREM RoomEnvironment
const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();
const roomEnv = new RoomEnvironment();
const envRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04);
scene.environment = envRenderTarget.texture;
scene.environmentIntensity = 0.85;
roomEnv.dispose();
pmremGenerator.dispose();

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 120);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.update();

// Omnidirectional global + 3-point studio light rig (zero dark sides when orbiting)
const ambientLight = new THREE.AmbientLight(0xffffff, 0.9);
scene.add(ambientLight);

const hemiLight = new THREE.HemisphereLight(0xeef4ff, 0x384152, 1.35);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
keyLight.position.set(220, 340, 380);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xdbeafe, 1.2);
fillLight.position.set(-240, -190, -260);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xfef3c7, 0.95);
rimLight.position.set(-160, 240, -360);
scene.add(rimLight);

function setGlobalIlluminationScale(scale: number) {
  const s = Math.max(0.1, scale);
  renderer.toneMappingExposure = 1.05 * s;
  scene.environmentIntensity = 0.65 * s;
  ambientLight.intensity = 0.7 * s;
  hemiLight.intensity = 1.0 * s;
  keyLight.intensity = 1.4 * s;
  fillLight.intensity = 0.9 * s;
  rimLight.intensity = 0.7 * s;
}
setGlobalIlluminationScale(1.35);

let grid: THREE.GridHelper = new THREE.GridHelper(1800, 36, 0x93c5fd, 0xd8d3c6);
grid.position.y = -120;
scene.add(grid);

let activeUiStyle: UiStyleMode =
  typeof localStorage !== "undefined" && localStorage.getItem(UI_STYLE_STORAGE_KEY) === "dark"
    ? "dark"
    : "atelier";
let atelierStep: 1 | 2 | 3 | 4 = 1;
let atelierSheetHidden = false;
let lastShapeSectionId = "layer1-distributions";

function applySceneTheme(style: UiStyleMode) {
  const isAtelier = style === "atelier";
  scene.background = new THREE.Color(isAtelier ? 0xf4f2ec : 0x090b10);
  scene.remove(grid);
  grid.geometry.dispose();
  if (Array.isArray(grid.material)) {
    grid.material.forEach((m) => m.dispose());
  } else {
    grid.material.dispose();
  }
  grid = new THREE.GridHelper(
    1800,
    36,
    isAtelier ? 0x93c5fd : 0x2c3648,
    isAtelier ? 0xd8d3c6 : 0x181f2b,
  );
  grid.position.y = -120;
  scene.add(grid);
}

function updateCameraViewportOffset() {
  if (innerWidth > 1180) {
    if (studioMode === "nose") {
      if (noseconeInspector?.classList.contains("open")) {
        const offsetX =
          activeUiStyle === "atelier"
            ? Math.round((392 + 10) / 2)
            : -Math.round((384 + 10) / 2);
        camera.setViewOffset(innerWidth, innerHeight, offsetX, 0, innerWidth, innerHeight);
      } else {
        camera.clearViewOffset();
      }
      return;
    }
    if (
      activeUiStyle === "atelier" &&
      studioMode === "blade" &&
      document.body.getAttribute("data-studio-mode") !== "gearbox" &&
      !document.body.classList.contains("studio-gearbox-mode") &&
      !atelierSheetHidden
    ) {
      const railW = innerWidth <= 1359 ? 344 : 376;
      const offsetX = Math.round((railW + 10) / 2);
      camera.setViewOffset(innerWidth, innerHeight, offsetX, 0, innerWidth, innerHeight);
      return;
    }
  }
  camera.clearViewOffset();
}

// ---- DOM elements ----
const btnUndo = document.getElementById("btn-undo") as HTMLButtonElement;
const btnRedo = document.getElementById("btn-redo") as HTMLButtonElement;
const btnReset = document.getElementById("btn-reset") as HTMLButtonElement;
const btnClearOverrides = document.getElementById("btn-clear-overrides") as HTMLButtonElement;

const btnViewSingle = document.getElementById("btn-view-single") as HTMLButtonElement;
const btnViewRotor = document.getElementById("btn-view-rotor") as HTMLButtonElement;
const btnViewGearbox = document.getElementById("btn-view-gearbox") as HTMLButtonElement | null;
const btnViewWireframe = document.getElementById("btn-view-wireframe") as HTMLButtonElement;
const btnViewSpin = document.getElementById("btn-view-spin") as HTMLButtonElement;
const btnCamIso = document.getElementById("btn-cam-iso") as HTMLButtonElement;
const btnCamTop = document.getElementById("btn-cam-top") as HTMLButtonElement;
const btnCamTip = document.getElementById("btn-cam-tip") as HTMLButtonElement;

const btnExportMain = document.getElementById("btn-export-main") as HTMLButtonElement | null;
const btnStyleAtelier = document.getElementById("btn-style-atelier") as HTMLButtonElement | null;
const btnStyleDark = document.getElementById("btn-style-dark") as HTMLButtonElement | null;
const atelierHudSpec = document.getElementById("atelier-hud-spec");
const atelierHudCp = document.getElementById("atelier-hud-cp");
const atelierHudPower = document.getElementById("atelier-hud-power");
const atelierHudMs = document.getElementById("atelier-hud-ms");
const atelierWizardHeader = document.getElementById("atelier-wizard-header");
const atelierWizardFooter = document.getElementById("atelier-wizard-footer");
const atelierStepTitle = document.getElementById("atelier-step-title");
const atelierWizardProgress = document.getElementById("atelier-wizard-progress");
const btnWizardPrev = document.getElementById("btn-wizard-prev") as HTMLButtonElement | null;
const btnWizardNext = document.getElementById("btn-wizard-next") as HTMLButtonElement | null;
const wizardStepButtons = document.querySelectorAll<HTMLButtonElement>(
  "#atelier-wizard-steps button[data-wizard-step]",
);
const exportDropdownMenu = document.getElementById("export-dropdown-menu");
const selectExportPart = document.getElementById("export-part") as HTMLSelectElement;
const btnExportStl = document.getElementById("btn-export-stl") as HTMLButtonElement;
const btnExport3mf = document.getElementById("btn-export-3mf") as HTMLButtonElement;
const btnExportSplitStlMenu = document.getElementById(
  "btn-export-split-stl-menu",
) as HTMLButtonElement | null;
const btnExportSplit3mfMenu = document.getElementById(
  "btn-export-split-3mf-menu",
) as HTMLButtonElement | null;
const btnExportStep = document.getElementById("btn-export-step") as HTMLButtonElement;
const btnExportSplitStep = document.getElementById("btn-export-split-step") as HTMLButtonElement | null;
const btnExportSplitFabStep = document.getElementById("btn-export-split-fab-step") as HTMLButtonElement | null;
const exportStlSub = document.getElementById("export-stl-sub");
const export3mfSub = document.getElementById("export-3mf-sub");
const exportSplitFabStepSub = document.getElementById("export-split-fab-step-sub");
const btnExportJson = document.getElementById("btn-export-json") as HTMLButtonElement;
const btnLoadJson = document.getElementById("btn-load-json") as HTMLButtonElement;
const inputLoadJsonFile = document.getElementById("input-load-json-file") as HTMLInputElement;
const autosaveBadge = document.getElementById("autosave-badge")!;
const exportStatus = document.getElementById("export-status")!;

const btnToggleProjects = document.getElementById("btn-toggle-projects") as HTMLButtonElement;
const projectsDrawer = document.getElementById("projects-drawer")!;
const savedSlotsCount = document.getElementById("saved-slots-count")!;
const autosaveDetail = document.getElementById("autosave-detail")!;
const slotNameInput = document.getElementById("slot-name-input") as HTMLInputElement;
const btnSaveSlot = document.getElementById("btn-save-slot") as HTMLButtonElement;
const btnDrawerLoadJson = document.getElementById("btn-drawer-load-json") as HTMLButtonElement;
const btnDrawerSaveJson = document.getElementById("btn-drawer-save-json") as HTMLButtonElement;
const savedSlotsList = document.getElementById("saved-slots-list")!;

const rotorSummary = document.getElementById("rotor-summary")!;
const inputRadius = document.getElementById("rotor-radius") as HTMLInputElement;
const inputHubRadius = document.getElementById("rotor-hub-radius") as HTMLInputElement;
const inputBlades = document.getElementById("rotor-blades") as HTMLInputElement;
const sliderRotorRadius = document.getElementById("rotor-radius-slider") as HTMLInputElement | null;
const sliderRotorHub = document.getElementById("rotor-hub-slider") as HTMLInputElement | null;
const sliderRotorBlades = document.getElementById("rotor-blades-slider") as HTMLInputElement | null;
const inputTsr = document.getElementById("rotor-tsr") as HTMLInputElement;
const inputWind = document.getElementById("rotor-wind") as HTMLInputElement;
const inputStations = document.getElementById("rotor-stations") as HTMLInputElement;
const inputBladeLength = document.getElementById("rotor-blade-length") as HTMLInputElement;
const inputPitchAxis = document.getElementById("rotor-pitch-axis") as HTMLInputElement;
const sliderBladeLength = document.getElementById("rotor-length-slider") as HTMLInputElement;
const bladeLengthVal = document.getElementById("blade-length-val")!;
const hudMeshMs = document.getElementById("hud-mesh-ms");
const sliderChordOffsetX = document.getElementById("chord-offset-x") as HTMLInputElement;
const chordOffsetXVal = document.getElementById("chord-offset-x-val")!;
const sliderChordOffsetY = document.getElementById("chord-offset-y") as HTMLInputElement;
const chordOffsetYVal = document.getElementById("chord-offset-y-val")!;
const sliderGlobalLight = document.getElementById("global-light-intensity") as HTMLInputElement;
const globalLightVal = document.getElementById("global-light-val")!;

// ---- Collective Pitch & Feathering Controls ----
const inputTbCollectivePitch = document.getElementById("tb-collective-pitch") as HTMLInputElement | null;
const tbPitchVal = document.getElementById("tb-pitch-val");
const btnPitchFeather = document.getElementById("btn-pitch-feather") as HTMLButtonElement | null;
const inputRotorCollectivePitch = document.getElementById("rotor-collective-pitch") as HTMLInputElement | null;
const rotorCollectivePitchVal = document.getElementById("rotor-collective-pitch-val");
const collectivePitchBadge = document.getElementById("collective-pitch-badge");
const btnPitchRun = document.getElementById("btn-pitch-run") as HTMLButtonElement | null;
const btnPitchStart = document.getElementById("btn-pitch-start") as HTMLButtonElement | null;
const btnPitchFeatherPanel = document.getElementById("btn-pitch-feather-panel") as HTMLButtonElement | null;
const btnFlipBlade = document.getElementById("btn-flip-blade") as HTMLButtonElement | null;
const btnFlipBladePanel = document.getElementById("btn-flip-blade-panel") as HTMLButtonElement | null;
let collectivePitchDeg = 0.0;
let bladeFlipped = true;

// ---- Parametric Winglet / Up-Turned Tip Controls ----
const inputWingletEnabled = document.getElementById("winglet-enabled") as HTMLInputElement | null;
const wingletControlsSubbox = document.getElementById("winglet-controls-subbox");
const inputWingletCant = document.getElementById("winglet-cant") as HTMLInputElement | null;
const inputWingletHeight = document.getElementById("winglet-height") as HTMLInputElement | null;
const inputWingletSweep = document.getElementById("winglet-sweep") as HTMLInputElement | null;
const inputWingletRadius = document.getElementById("winglet-radius") as HTMLInputElement | null;

const btnChordMinus = document.getElementById("btn-chord-minus") as HTMLButtonElement;
const btnChordPlus = document.getElementById("btn-chord-plus") as HTMLButtonElement;
const btnChordNarrow = document.getElementById("btn-chord-narrow") as HTMLButtonElement;
const btnChordWiden = document.getElementById("btn-chord-widen") as HTMLButtonElement;

const selectAirfoilFamily = document.getElementById("airfoil-family") as HTMLSelectElement;
const naca4Controls = document.getElementById("naca4-controls")!;
const inputAirfoilThickness = document.getElementById("airfoil-thickness") as HTMLInputElement;
const inputAirfoilCamber = document.getElementById("airfoil-camber") as HTMLInputElement;
const airfoilPreviewSvg = document.getElementById("airfoil-preview-svg") as unknown as SVGSVGElement;

const btnPlanformLinear = document.getElementById("planform-linear") as HTMLButtonElement;
const btnPlanformCosine = document.getElementById("planform-cosine") as HTMLButtonElement;
const sliderPlanformCenter = document.getElementById("planform-center") as HTMLInputElement;
const sliderPlanformWidth = document.getElementById("planform-width") as HTMLInputElement;
const planformCenterVal = document.getElementById("planform-center-val")!;
const planformWidthVal = document.getElementById("planform-width-val")!;
const planformBadge = document.getElementById("planform-badge")!;
const planformCard = document.querySelector(".planform-card") as HTMLElement;
const planformZoneBar = document.getElementById("planform-zone-bar")!;
const planformZoneRanges = document.getElementById("planform-zone-ranges")!;
const planformPin = document.getElementById("planform-pin")!;
const planformPinText = document.getElementById("planform-pin-text")!;
const btnPlanformUnpin = document.getElementById("btn-planform-unpin") as HTMLButtonElement;
const secTabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".sec-tab"));
const secRole = document.getElementById("sec-role")!;
const secAirfoil = document.getElementById("sec-airfoil") as HTMLSelectElement;
const secChord = document.getElementById("sec-chord") as HTMLInputElement;
const secChordNum = document.getElementById("sec-chord-num") as HTMLInputElement;
const secTwist = document.getElementById("sec-twist") as HTMLInputElement;
const secTwistNum = document.getElementById("sec-twist-num") as HTMLInputElement;
const secThick = document.getElementById("sec-thick") as HTMLInputElement;
const secThickNum = document.getElementById("sec-thick-num") as HTMLInputElement;
const secNote = document.getElementById("sec-note")!;
const secStack = document.getElementById("sec-stack") as unknown as SVGSVGElement;
const btnModeLinear = document.getElementById("mode-linear") as HTMLButtonElement;
const btnModeSchmitz = document.getElementById("mode-schmitz") as HTMLButtonElement;
const btnModeBezier = document.getElementById("mode-bezier") as HTMLButtonElement;
const btnModeFormula = document.getElementById("mode-formula") as HTMLButtonElement;

const controlsLinear = document.getElementById("controls-linear")!;
const controlsSchmitz = document.getElementById("controls-schmitz")!;
const controlsBezier = document.getElementById("controls-bezier")!;
const controlsFormula = document.getElementById("controls-formula")!;

const inputBindTaper = document.getElementById("bind-taper") as HTMLInputElement;
const inputTaperRatio = document.getElementById("taper-ratio") as HTMLInputElement;

const inputRootChord = document.getElementById("root-chord") as HTMLInputElement;
const inputRootTwist = document.getElementById("root-twist") as HTMLInputElement;
const twistSlider = document.getElementById("twist") as HTMLInputElement;
const chordSlider = document.getElementById("chord") as HTMLInputElement;
const twistVal = document.getElementById("twist-val")!;
const chordVal = document.getElementById("chord-val")!;

const inputSchmitzCl = document.getElementById("schmitz-cl") as HTMLInputElement;
const inputSchmitzAlpha = document.getElementById("schmitz-alpha") as HTMLInputElement;

const btnBezierTargetChord = document.getElementById("bezier-target-chord") as HTMLButtonElement;
const btnBezierTargetTwist = document.getElementById("bezier-target-twist") as HTMLButtonElement;
const bezierSvg = document.getElementById("bezier-svg") as unknown as SVGSVGElement;
const bezierPointsBody = document.getElementById("bezier-points-body")!;

const inputFormulaChord = document.getElementById("formula-chord") as HTMLInputElement;
const inputFormulaTwist = document.getElementById("formula-twist") as HTMLInputElement;

const fabSummary = document.getElementById("fab-summary")!;
const inputSparHoleEnabled = document.getElementById("spar-hole-enabled") as HTMLInputElement;
const inputSparShowRod = document.getElementById("spar-show-rod") as HTMLInputElement;
const btnCf4 = document.getElementById("btn-cf-4") as HTMLButtonElement;
const btnCf5 = document.getElementById("btn-cf-5") as HTMLButtonElement;
const btnCf6 = document.getElementById("btn-cf-6") as HTMLButtonElement;
const btnCf8 = document.getElementById("btn-cf-8") as HTMLButtonElement;
const btnSparFullSpan = document.getElementById("btn-spar-full-span") as HTMLButtonElement;
const inputSparHoleDiameter = document.getElementById("spar-hole-diameter") as HTMLInputElement;
const inputSparHoleDepth = document.getElementById("spar-hole-depth") as HTMLInputElement;
const inputSparHoleOffsetX = document.getElementById("spar-hole-offset-x") as HTMLInputElement;
const inputSparHoleOffsetY = document.getElementById("spar-hole-offset-y") as HTMLInputElement;
const sliderSparHoleDepth = document.getElementById("spar-hole-depth-slider") as HTMLInputElement;
const sparHoleDepthVal = document.getElementById("spar-hole-depth-val")!;
const sparHoleStatus = document.getElementById("spar-hole-status")!;
const selectSplitParts = document.getElementById("split-parts") as HTMLSelectElement;
const selectSplitActivePart = document.getElementById("split-active-part") as HTMLSelectElement;
const sliderSplitRatio = document.getElementById("split-ratio-slider") as HTMLInputElement;
const splitRatioVal = document.getElementById("split-ratio-val")!;
const sliderSplitExplodeGap = document.getElementById("split-explode-gap") as HTMLInputElement;
const splitExplodeVal = document.getElementById("split-explode-val")!;
const btnExportSplitAll = document.getElementById("btn-export-split-all") as HTMLButtonElement;
const btnExportSplitAll3mf = document.getElementById(
  "btn-export-split-all-3mf",
) as HTMLButtonElement | null;
const btnExportSplitAllStep = document.getElementById("btn-export-split-all-step") as HTMLButtonElement | null;
const btnExportSplitAllFabStep = document.getElementById("btn-export-split-all-fab-step") as HTMLButtonElement | null;
const inputSparHoleTolerance = document.getElementById("spar-hole-tolerance") as HTMLInputElement;
const selectAlignShape = document.getElementById("align-shape") as HTMLSelectElement;
const selectAlignCount = document.getElementById("align-count") as HTMLSelectElement;
const inputAlignSize = document.getElementById("align-size") as HTMLInputElement;
const inputAlignKeyLength = document.getElementById("align-key-length") as HTMLInputElement;
const inputAlignHeight = document.getElementById("align-height") as HTMLInputElement;
const inputAlignSpacing = document.getElementById("align-spacing") as HTMLInputElement;
const inputAlignClearance = document.getElementById("align-clearance") as HTMLInputElement;
const inputAlignDepthClearance = document.getElementById(
  "align-depth-clearance",
) as HTMLInputElement;
const inputAlignMinWall = document.getElementById("align-min-wall") as HTMLInputElement;
const btnFitTight = document.getElementById("btn-fit-tight") as HTMLButtonElement;
const btnFitStandard = document.getElementById("btn-fit-standard") as HTMLButtonElement;
const btnFitLoose = document.getElementById("btn-fit-loose") as HTMLButtonElement;
const alignStatus = document.getElementById("align-status")!;
const selectPrinterPreset = document.getElementById("printer-preset") as HTMLSelectElement;
const inputPrinterMaxZ = document.getElementById("printer-max-z") as HTMLInputElement;
const inputMfgMinTe = document.getElementById("mfg-min-te") as HTMLInputElement | null;
const btnAutoFitPrinter = document.getElementById("btn-auto-fit-printer") as HTMLButtonElement;
const printerFitStatus = document.getElementById("printer-fit-status")!;

const inputSupportFinsEnabled = document.getElementById("support-fins-enabled") as HTMLInputElement;
const inputSupportFinsShow3d = document.getElementById("support-fins-show-3d") as HTMLInputElement;
const btnFinBoth = document.getElementById("btn-fin-both") as HTMLButtonElement;
const btnFinEdges = document.getElementById("btn-fin-edges") as HTMLButtonElement;
const btnFinFaces = document.getElementById("btn-fin-faces") as HTMLButtonElement;
const selectSupportFinMode = document.getElementById("support-fin-mode") as HTMLSelectElement;
const inputSupportFinLayerHeight = document.getElementById(
  "support-fin-layer-height",
) as HTMLInputElement;
const inputSupportFinGap = document.getElementById("support-fin-gap") as HTMLInputElement;
const inputSupportFinTineSpacing = document.getElementById(
  "support-fin-tine-spacing",
) as HTMLInputElement;
const inputSupportFinTineWidth = document.getElementById(
  "support-fin-tine-width",
) as HTMLInputElement;
const inputSupportFinDepthPct = document.getElementById("support-fin-depth-pct") as HTMLInputElement;
const inputSupportFinRibThickness = document.getElementById(
  "support-fin-rib-thickness",
) as HTMLInputElement;
const inputSupportFinFootHeight = document.getElementById(
  "support-fin-foot-height",
) as HTMLInputElement;
const inputSupportFinTFlange = document.getElementById("support-fin-t-flange") as HTMLInputElement;
const supportFinsStatus = document.getElementById("support-fins-status")!;
const btnExportFinsStl = document.getElementById("btn-export-fins-stl") as HTMLButtonElement | null;
const btnExportFins3mf = document.getElementById("btn-export-fins-3mf") as HTMLButtonElement | null;

const selectHeatmapMode = document.getElementById("heatmap-mode") as HTMLSelectElement;
const viewportHeatmapLegend = document.getElementById("viewport-heatmap-legend")!;
const heatmapLegendTitle = document.getElementById("heatmap-legend-title")!;
const heatmapLegendMin = document.getElementById("heatmap-legend-min")!;
const heatmapLegendBar = document.getElementById("heatmap-legend-bar") as HTMLElement;
const heatmapLegendMax = document.getElementById("heatmap-legend-max")!;

const stationTableBody = document.getElementById("station-table-body")!;
const errorBanner = document.getElementById("error-banner")!;

const aeroSummary = document.getElementById("aero-summary")!;
const kpiCp = document.getElementById("kpi-cp")!;
const kpiBetzPct = document.getElementById("kpi-betz-pct");
const kpiBetzBar = document.getElementById("kpi-betz-bar") as HTMLElement | null;
const kpiPeakCp = document.getElementById("kpi-peak-cp")!;
const kpiPower = document.getElementById("kpi-power")!;
const kpiGenElec = document.getElementById("kpi-gen-elec")!;
const hudRotorSpec = document.getElementById("hud-rotor-spec");
const cpTsrSvg = document.getElementById("cp-tsr-svg") as unknown as SVGSVGElement;
const cpTsrHoverReadout = document.getElementById("cp-tsr-hover-readout");
const bemSecMeta = document.getElementById("bem-sec-meta");
const selectOptObjective = document.getElementById("opt-objective") as HTMLSelectElement;
const btnAutoOptimize = document.getElementById("btn-auto-optimize") as HTMLButtonElement;
const optStatusEl = document.getElementById("opt-status")!;
const btnSnapshotA = document.getElementById("btn-snapshot-a") as HTMLButtonElement;
const btnClearA = document.getElementById("btn-clear-a") as HTMLButtonElement;
const abDeltaSummary = document.getElementById("ab-delta-summary")!;
const btnPresetAsia2026 = document.getElementById("btn-preset-asia-2026") as HTMLButtonElement | null;
const btnPresetLowWind = document.getElementById("btn-preset-low-wind") as HTMLButtonElement | null;
const btnPresetKidwind = document.getElementById("btn-preset-kidwind") as HTMLButtonElement | null;
const btnPresetScimitar = document.getElementById("btn-preset-scimitar") as HTMLButtonElement | null;
const btnPresetHighWind = document.getElementById("btn-preset-high-wind") as HTMLButtonElement | null;
const btnPresetRef = document.getElementById("btn-preset-ref") as HTMLButtonElement | null;
const bladePresetDesc = document.getElementById("blade-preset-desc");

const selectGenPreset = document.getElementById("gen-preset") as HTMLSelectElement;
const inputGenKidwindRules = document.getElementById("gen-kidwind-rules") as HTMLInputElement | null;
const labelGenKidwindRules = document.getElementById("gen-kidwind-rules-label") as HTMLSpanElement | null;
const selectGenKidwindRuleSet = document.getElementById("gen-kidwind-rule-set") as HTMLSelectElement | null;
const inputGenKv = document.getElementById("gen-kv") as HTMLInputElement;
const inputGenRInt = document.getElementById("gen-r-int") as HTMLInputElement;
const inputGenGearRatio = document.getElementById("gen-gear-ratio") as HTMLInputElement;
const inputGenRLoad = document.getElementById("gen-r-load") as HTMLInputElement;
const btnGear1 = document.getElementById("btn-gear-1") as HTMLButtonElement | null;
const btnGear2 = document.getElementById("btn-gear-2") as HTMLButtonElement | null;
const btnGear3 = document.getElementById("btn-gear-3") as HTMLButtonElement | null;
const btnGear4 = document.getElementById("btn-gear-4") as HTMLButtonElement | null;
const btnGear8 = document.getElementById("btn-gear-8") as HTMLButtonElement | null;
const btnGear12 = document.getElementById("btn-gear-12") as HTMLButtonElement | null;
const btnGear25 = document.getElementById("btn-gear-25") as HTMLButtonElement | null;
const genSummary = document.getElementById("gen-summary")!;
const genOptTarget = document.getElementById("gen-opt-target");
const genRegimeBadge = document.getElementById("gen-regime-badge");
const btnMaxOutDrivetrain = document.getElementById("btn-max-out-drivetrain") as HTMLButtonElement | null;
const btnMatchLoadOnly = document.getElementById("btn-match-load-only") as HTMLButtonElement | null;
const genMaxoutGuide = document.getElementById("gen-maxout-guide");
const inputSiteAvgWind = document.getElementById("site-avg-wind") as HTMLInputElement;
const aepCutinBadge = document.getElementById("aep-cutin-badge")!;
const kpiAepKwh = document.getElementById("kpi-aep-kwh")!;
const windPowerSvg = document.getElementById("wind-power-svg") as unknown as SVGSVGElement;
const windPowerHoverReadout = document.getElementById("wind-power-hover-readout");
const aepSummary = document.getElementById("aep-summary")!;
const selectStructMaterial = document.getElementById("struct-material") as HTMLSelectElement;
const structSecMeta = document.getElementById("struct-sec-meta");
const structRootMoment = document.getElementById("struct-root-moment")!;
const structTipDefl = document.getElementById("struct-tip-defl")!;
const structSf = document.getElementById("struct-sf")!;
const structMassPull = document.getElementById("struct-mass-pull")!;
const structStatus = document.getElementById("struct-status")!;
const inputExpData = document.getElementById("exp-data-input") as HTMLTextAreaElement;
const expFitSummary = document.getElementById("exp-fit-summary")!;
const expSecMeta = document.getElementById("exp-sec-meta");
const sectionsSummary = document.getElementById("sections-summary");

let bezierTarget: "chord_mm" | "twist_deg" = "chord_mm";
let planformCosine = false;
let activeSection: SectionKey = "root";
let activeBladePreset: BladeWindPresetKey = "schmitz_600";
const lockedSpanRatios: number[] = [];
let baselineBundleA: AeroSimulationBundle | null = null;
let latestBundleB: AeroSimulationBundle | null = null;
let latestStructuralReport: StructuralMechanicsReport | null = null;
let latestAepReport: WindPowerAepReport | null = null;
let latestMaxOutReport: DrivetrainMaxOutReport | null = null;

let viewMode: "single" | "rotor" | "gearbox" = "rotor";
let studioMode: "blade" | "nose" | "gearbox" = "blade";
let selectedGearIndex: 1 | 2 | 3 | null = null;
let hoveredGearIndex: number | null = null;
let wireframeMode = false;
let spinRotorMode = false;
let gearSpinAngleRad = 0;

// ---- Nose Cone Studio State & DOM Elements ----
let activeNoseProfile: NoseConeAeroProfile = "adaptive";
let activeNoseWrap: NoseConeWrapStyle = "saddle";
let activeNoseFairing: NoseConeFairingStyle = "delta";
let activeNoseView: NoseConeViewMode = "mounted";
let noseCutawayMode = false;
let noseBlueprintPhase = 0;
let latestRawBladeMesh: {
  positions: Float32Array;
  indices: Uint32Array;
  pivotShift: number;
  rotZRad: number;
  hubYOffset: number;
} | null = null;
let latestNoseBladeMeshInput: NoseBladeMeshInput | undefined = undefined;
let latestNoseCfgCache: NoseConeConfig = defaultNoseConeConfig();
let latestNoseBladeCtxCache: NoseConeBladeContext = {
  blade_count: 3,
  hub_diameter_mm: 60,
  hub_length_mm: 20,
  hub_bore_mm: 5.3,
  root_chord_mm: 70,
  root_twist_deg: 20,
  collective_pitch_deg: 0,
};

const tabStudioBlade = document.getElementById("tab-studio-blade") as HTMLButtonElement | null;
const tabStudioNose = document.getElementById("tab-studio-nose") as HTMLButtonElement | null;
const tabStudioGearbox = document.getElementById("tab-studio-gearbox") as HTMLButtonElement | null;

const noseconeInspector = document.getElementById("nosecone-inspector");
const btnCloseNoseInspector = document.getElementById("btn-close-nose-inspector") as HTMLButtonElement | null;
const btnToggleNoseInspector = document.getElementById("btn-toggle-nose-inspector") as HTMLButtonElement | null;
const noseSummary = document.getElementById("nose-summary");
const nosePreviewCanvas = document.getElementById("nose-preview-canvas") as HTMLCanvasElement | null;
const inputNoseEnabled = document.getElementById("nose-enabled") as HTMLInputElement | null;
const selectNoseHubFit = document.getElementById("nose-hub-fit") as HTMLSelectElement | null;
const noseProfileTabs = document.getElementById("nose-profile-tabs");
const noseWrapTabs = document.getElementById("nose-wrap-tabs");
const noseFairingTabs = document.getElementById("nose-fairing-tabs");
const sliderNoseSlide = document.getElementById("nose-slide") as HTMLInputElement | null;
const noseSlideLabel = document.getElementById("nose-slide-label");
const noseSlideVal = document.getElementById("nose-slide-val");
const noseFairingSpanRow = document.getElementById("nose-fairing-span-row");
const sliderNoseFairingSpan = document.getElementById("nose-fairing-span") as HTMLInputElement | null;
const noseFairingSpanVal = document.getElementById("nose-fairing-span-val");
const noseFairingBlendRow = document.getElementById("nose-fairing-blend-row");
const sliderNoseFairingBlend = document.getElementById("nose-fairing-blend") as HTMLInputElement | null;
const noseFairingBlendVal = document.getElementById("nose-fairing-blend-val");
const sliderNoseLength = document.getElementById("nose-length") as HTMLInputElement | null;
const noseLengthVal = document.getElementById("nose-length-val");
const sliderNoseSkirt = document.getElementById("nose-skirt") as HTMLInputElement | null;
const noseSkirtVal = document.getElementById("nose-skirt-val");
const sliderNoseWall = document.getElementById("nose-wall") as HTMLInputElement | null;
const noseWallVal = document.getElementById("nose-wall-val");
const sliderNoseGap = document.getElementById("nose-gap") as HTMLInputElement | null;
const noseGapVal = document.getElementById("nose-gap-val");
const sliderNoseTrefoilTol = document.getElementById("nose-trefoil-tol") as HTMLInputElement | null;
const noseTrefoilTolVal = document.getElementById("nose-trefoil-tol-val");
const noseKpiCd = document.getElementById("nose-kpi-cd");
const noseKpiBoost = document.getElementById("nose-kpi-boost");
const noseKpiMass = document.getElementById("nose-kpi-mass");
const noseKpiHardware = document.getElementById("nose-kpi-hardware");
const noseFitNote = document.getElementById("nose-fit-note");
const btnNoseViewMounted = document.getElementById("btn-nose-view-mounted") as HTMLButtonElement | null;
const btnNoseViewOnly = document.getElementById("btn-nose-view-only") as HTMLButtonElement | null;
const btnNoseViewRear = document.getElementById("btn-nose-view-rear") as HTMLButtonElement | null;
const btnNoseCutaway = document.getElementById("btn-nose-cutaway") as HTMLButtonElement | null;
const btnTbNoseSpin = document.getElementById("btn-tb-nose-spin") as HTMLButtonElement | null;
const btnTbNoseExport = document.getElementById("btn-tb-nose-export") as HTMLButtonElement | null;
const btnExportNoseStl = document.getElementById("btn-export-nose-stl") as HTMLButtonElement | null;
const btnExportNoseCuffStl = document.getElementById("btn-export-nose-cuff-stl") as HTMLButtonElement | null;
const btnExportNoseMenu = document.getElementById("btn-export-nose-menu") as HTMLButtonElement | null;
const gearboxInspector = document.getElementById("gearbox-inspector");
const btnCloseGearboxInspector = document.getElementById("btn-close-gearbox-inspector") as HTMLButtonElement | null;
const btnToggleGearboxInspector = document.getElementById("btn-toggle-gearbox-inspector") as HTMLButtonElement | null;
const gearInspectorActiveBadge = document.getElementById("gear-inspector-active-badge");

const btnSelectGearCalc = document.getElementById("btn-select-gear-calc") as HTMLButtonElement | null;
const btnSelectGearTrain = document.getElementById("btn-select-gear-train") as HTMLButtonElement | null;
const btnSelectGearG1 = document.getElementById("btn-select-gear-g1") as HTMLButtonElement | null;
const btnSelectGearG2 = document.getElementById("btn-select-gear-g2") as HTMLButtonElement | null;
const btnSelectGearG3 = document.getElementById("btn-select-gear-g3") as HTMLButtonElement | null;

// ---- 2-Stage Gear Ratio Calculator DOM Elements ----
const btnOpenGearCalcFromAero = document.getElementById("btn-open-gear-calc-from-aero") as HTMLButtonElement | null;
const gearCalcCard = document.getElementById("gear-calc-card");
const gearCalcCountBadge = document.getElementById("gear-calc-count-badge");
const btnGearCalcExpand = document.getElementById("btn-gear-calc-expand") as HTMLButtonElement | null;
const inputGearCalcTarget = document.getElementById("gear-calc-target") as HTMLInputElement | null;
const btnGearCalcAeroOpt = document.getElementById("btn-gear-calc-aero-opt") as HTMLButtonElement | null;
const btnGearCalcShowAll = document.getElementById("btn-gear-calc-show-all") as HTMLButtonElement | null;
const inputGearCalcCenter = document.getElementById("gear-calc-center") as HTMLInputElement | null;
const inputGearCalcGap = document.getElementById("gear-calc-gap") as HTMLInputElement | null;
const inputGearCalcTol = document.getElementById("gear-calc-tol") as HTMLInputElement | null;
const inputGearCalcMinPinion = document.getElementById("gear-calc-min-pinion") as HTMLInputElement | null;
const selectGearCalcCenterMode = document.getElementById("gear-calc-center-mode") as HTMLSelectElement | null;
const selectGearCalcShiftMode = document.getElementById("gear-calc-shift-mode") as HTMLSelectElement | null;
const btnCalcFilterSym = document.getElementById("btn-calc-filter-sym") as HTMLButtonElement | null;
const btnCalcFilterZ17 = document.getElementById("btn-calc-filter-z17") as HTMLButtonElement | null;
const btnCalcFilterPm1 = document.getElementById("btn-calc-filter-pm1") as HTMLButtonElement | null;
const btnCalcFilterHunt = document.getElementById("btn-calc-filter-hunt") as HTMLButtonElement | null;
const btnCalcSwapStages = document.getElementById("btn-calc-swap-stages") as HTMLButtonElement | null;
const selectGearCalcSort = document.getElementById("gear-calc-sort") as HTMLSelectElement | null;
const inputGearCalcAutoSyncAero = document.getElementById("gear-calc-auto-sync-aero") as HTMLInputElement | null;
const gearCalcList = document.getElementById("gear-calc-list");

const gearCalcModal = document.getElementById("gear-calc-modal");
const gearCalcModalSummary = document.getElementById("gear-calc-modal-summary");
const btnCloseGearCalcModal = document.getElementById("btn-close-gear-calc-modal") as HTMLButtonElement | null;
const btnModalCalcShowAll = document.getElementById("modal-calc-show-all") as HTMLButtonElement | null;
const inputModalCalcTarget = document.getElementById("modal-calc-target") as HTMLInputElement | null;
const inputModalCalcCenter = document.getElementById("modal-calc-center") as HTMLInputElement | null;
const inputModalCalcGap = document.getElementById("modal-calc-gap") as HTMLInputElement | null;
const inputModalCalcTol = document.getElementById("modal-calc-tol") as HTMLInputElement | null;
const inputModalCalcMinPinion = document.getElementById("modal-calc-min-pinion") as HTMLInputElement | null;
const selectModalCalcCenterMode = document.getElementById("modal-calc-center-mode") as HTMLSelectElement | null;
const selectModalCalcShiftMode = document.getElementById("modal-calc-shift-mode") as HTMLSelectElement | null;
const btnModalCalcFilterPm1 = document.getElementById("modal-calc-filter-pm1") as HTMLButtonElement | null;
const btnModalCalcFilterSym = document.getElementById("modal-calc-filter-sym") as HTMLButtonElement | null;
const btnModalCalcFilterZ17 = document.getElementById("modal-calc-filter-z17") as HTMLButtonElement | null;
const btnModalCalcSwapStages = document.getElementById("modal-calc-swap-stages") as HTMLButtonElement | null;
const gearCalcModalTable = document.getElementById("gear-calc-modal-table");
const gearCalcModalTbody = document.getElementById("gear-calc-modal-tbody");

const btnTbGearLayoutSide = document.getElementById("btn-tb-gear-layout-side") as HTMLButtonElement | null;
const btnTbGearLayoutMesh = document.getElementById("btn-tb-gear-layout-mesh") as HTMLButtonElement | null;
const btnTbGearSpin = document.getElementById("btn-tb-gear-spin") as HTMLButtonElement | null;
const btnTbGearExportAll = document.getElementById("btn-tb-gear-export-all") as HTMLButtonElement | null;

// ---- Gearbox Prototype DOM Elements ----
const gearboxSummary = document.getElementById("gearbox-summary");
const btnGearbox3dView = document.getElementById("btn-gearbox-3d-view") as HTMLButtonElement | null;
const btnGearLayoutSide = document.getElementById("btn-gear-layout-side") as HTMLButtonElement | null;
const btnGearLayoutMesh = document.getElementById("btn-gear-layout-mesh") as HTMLButtonElement | null;
const btnGearPresetGear425 = document.getElementById("btn-gear-preset-gear4-25") as HTMLButtonElement | null;
const btnGearPresetGear45 = document.getElementById("btn-gear-preset-gear4-5") as HTMLButtonElement | null;
const btnGearPresetComp11 = document.getElementById("btn-gear-preset-comp-11") as HTMLButtonElement | null;
const gearToothBadge = document.getElementById("gear-tooth-badge");
const selectGearStageMode = document.getElementById("gear-stage-mode") as HTMLSelectElement | null;
const inputGearModule = document.getElementById("gear-module") as HTMLInputElement | null;
const inputGearHelix = document.getElementById("gear-helix") as HTMLInputElement | null;
const inputGearPressure = document.getElementById("gear-pressure") as HTMLInputElement | null;
const inputGearBacklash = document.getElementById("gear-backlash") as HTMLInputElement | null;
const btnGearSolveRatio = document.getElementById("btn-gear-solve-ratio") as HTMLButtonElement | null;
const btnGearSyncAero = document.getElementById("btn-gear-sync-aero") as HTMLButtonElement | null;
const gearCutoutBadge = document.getElementById("gear-cutout-badge");
const selectGearCutoutStyle = document.getElementById("gear-cutout-style") as HTMLSelectElement | null;
const inputGearHoleDia = document.getElementById("gear-hole-dia") as HTMLInputElement | null;
const inputGearSpokeWidth = document.getElementById("gear-spoke-width") as HTMLInputElement | null;
const inputGearRimWall = document.getElementById("gear-rim-wall") as HTMLInputElement | null;
const inputGearHubRing = document.getElementById("gear-hub-ring") as HTMLInputElement | null;
const gearEngraveBadge = document.getElementById("gear-engrave-badge");
const selectGearEngraveMode = document.getElementById("gear-engrave-mode") as HTMLSelectElement | null;
const selectGearEngraveFace = document.getElementById("gear-engrave-face") as HTMLSelectElement | null;
const inputGearEngraveDepth = document.getElementById("gear-engrave-depth") as HTMLInputElement | null;
const inputGearEngraveSize = document.getElementById("gear-engrave-size") as HTMLInputElement | null;
const selectGearEngraveLabel = document.getElementById("gear-engrave-label") as HTMLSelectElement | null;

const g1DiaBadge = document.getElementById("g1-dia-badge");
const inputG1Teeth = document.getElementById("g1-teeth") as HTMLInputElement | null;
const inputG1Face = document.getElementById("g1-face") as HTMLInputElement | null;
const selectG1Spokes = document.getElementById("g1-spokes") as HTMLSelectElement | null;
const inputG1Bore = document.getElementById("g1-bore") as HTMLInputElement | null;
const inputG1DFlat = document.getElementById("g1-dflat") as HTMLInputElement | null;
const inputG1HubDia = document.getElementById("g1-hub-dia") as HTMLInputElement | null;
const inputG1HubH = document.getElementById("g1-hub-h") as HTMLInputElement | null;
const selectG1HelixHand = document.getElementById("g1-helix-hand") as HTMLSelectElement | null;

const gear2Card = document.getElementById("gear2-card");
const g2DiaBadge = document.getElementById("g2-dia-badge");
const inputG2WheelTeeth = document.getElementById("g2-wheel-teeth") as HTMLInputElement | null;
const inputG2WheelFace = document.getElementById("g2-wheel-face") as HTMLInputElement | null;
const selectG2Spokes = document.getElementById("g2-spokes") as HTMLSelectElement | null;
const inputG2PinionTeeth = document.getElementById("g2-pinion-teeth") as HTMLInputElement | null;
const inputG2PinionFace = document.getElementById("g2-pinion-face") as HTMLInputElement | null;
const inputG2Bore = document.getElementById("g2-bore") as HTMLInputElement | null;
const inputG2DFlat = document.getElementById("g2-dflat") as HTMLInputElement | null;

const g3DiaBadge = document.getElementById("g3-dia-badge");
const inputG3Teeth = document.getElementById("g3-teeth") as HTMLInputElement | null;
const inputG3Face = document.getElementById("g3-face") as HTMLInputElement | null;
const inputG3Bore = document.getElementById("g3-bore") as HTMLInputElement | null;
const inputG3DFlat = document.getElementById("g3-dflat") as HTMLInputElement | null;
const inputG3BossH = document.getElementById("g3-boss-h") as HTMLInputElement | null;
const selectG3HelixHand = document.getElementById("g3-helix-hand") as HTMLSelectElement | null;

const gearboxMetricsReadout = document.getElementById("gearbox-metrics-readout");
const btnExportGearsAll = document.getElementById("btn-export-gears-all") as HTMLButtonElement | null;
const btnExportGear1 = document.getElementById("btn-export-gear1") as HTMLButtonElement | null;
const btnExportGear2 = document.getElementById("btn-export-gear2") as HTMLButtonElement | null;
const btnExportGear3 = document.getElementById("btn-export-gear3") as HTMLButtonElement | null;
let activeGearLayoutMode: GearboxLayoutMode = defaultGearboxConfig().layout_mode;
let activeGearExtraSpec: Partial<GearboxConfig> = { ...defaultGearboxConfig() };
let gearCalcState: GearCalcQuery = defaultGearCalcQuery();
let latestGearCalcResult: GearCalcResult | null = null;
let gearCalcAutoSyncAero = true;

function isStationLocked(spanRatio: number): boolean {
  return lockedSpanRatios.some((r) => Math.abs(r - spanRatio) <= RATIO_EPS);
}

function toggleStationLock(spanRatio: number): void {
  const idx = lockedSpanRatios.findIndex((r) => Math.abs(r - spanRatio) <= RATIO_EPS);
  if (idx >= 0) {
    lockedSpanRatios.splice(idx, 1);
  } else {
    lockedSpanRatios.push(spanRatio);
  }
}

// ---- Collective Pitch & Winglet Helpers ----
function parseFiniteInput(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readCurrentWingletConfig(): WingletConfig {
  return {
    enabled: Boolean(inputWingletEnabled?.checked),
    cant_angle_deg: Math.max(15, Math.min(75, parseFiniteInput(inputWingletCant?.value, 50))),
    height_mm: Math.max(5, Math.min(50, parseFiniteInput(inputWingletHeight?.value, 22))),
    sweep_angle_deg: Math.max(0, Math.min(25, parseFiniteInput(inputWingletSweep?.value, 10))),
    blend_radius_mm: Math.max(5, Math.min(40, parseFiniteInput(inputWingletRadius?.value, 15))),
  };
}

function applyWingletConfigToDom(cfg?: WingletConfig) {
  const c = cfg || {
    enabled: false,
    cant_angle_deg: 50,
    height_mm: 22,
    sweep_angle_deg: 10,
    blend_radius_mm: 15,
  };
  if (inputWingletEnabled) inputWingletEnabled.checked = c.enabled;
  if (wingletControlsSubbox) {
    wingletControlsSubbox.style.display = c.enabled ? "block" : "none";
  }
  if (inputWingletCant) inputWingletCant.value = String(c.cant_angle_deg);
  if (inputWingletHeight) inputWingletHeight.value = String(c.height_mm);
  if (inputWingletSweep) inputWingletSweep.value = String(c.sweep_angle_deg);
  if (inputWingletRadius) inputWingletRadius.value = String(c.blend_radius_mm);
}

function setCollectivePitch(deg: number, triggerRebuild = true) {
  collectivePitchDeg = Math.max(-10, Math.min(35, Math.round(deg * 2) / 2));
  const valStr = `${collectivePitchDeg >= 0 ? "+" : ""}${collectivePitchDeg.toFixed(1)}°`;
  if (inputRotorCollectivePitch) {
    inputRotorCollectivePitch.value = String(collectivePitchDeg);
    setRangeFill(inputRotorCollectivePitch);
  }
  if (inputTbCollectivePitch) {
    inputTbCollectivePitch.value = String(collectivePitchDeg);
    setRangeFill(inputTbCollectivePitch);
  }
  if (rotorCollectivePitchVal) rotorCollectivePitchVal.textContent = valStr;
  if (collectivePitchBadge) collectivePitchBadge.textContent = valStr;
  if (tbPitchVal) tbPitchVal.textContent = valStr;

  if (btnPitchRun) btnPitchRun.classList.toggle("active", Math.abs(collectivePitchDeg - 0) < 0.2);
  if (btnPitchStart) btnPitchStart.classList.toggle("active", Math.abs(collectivePitchDeg - 4) < 0.2);
  if (btnPitchFeatherPanel)
    btnPitchFeatherPanel.classList.toggle("active", Math.abs(collectivePitchDeg - 30) < 0.2);
  if (btnPitchFeather)
    btnPitchFeather.classList.toggle("active", Math.abs(collectivePitchDeg - 30) < 0.2);

  if (triggerRebuild) {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  }
}

function setBladeFlipped(flipped: boolean, triggerRebuild = true) {
  bladeFlipped = flipped;
  if (btnFlipBlade) {
    btnFlipBlade.classList.toggle("active", bladeFlipped);
    btnFlipBlade.setAttribute("aria-pressed", String(bladeFlipped));
  }
  if (btnFlipBladePanel) {
    btnFlipBladePanel.classList.toggle("active", bladeFlipped);
    btnFlipBladePanel.setAttribute("aria-pressed", String(bladeFlipped));
  }
  if (triggerRebuild) {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  }
}

// ---- 3D mesh & rotor assembly rebuild ----
let rotorGroup: THREE.Group | null = null;

function applyMeshChordOffset() {
  const ox = sliderChordOffsetX ? sliderChordOffsetX.valueAsNumber || 0 : 0;
  const oy = sliderChordOffsetY ? sliderChordOffsetY.valueAsNumber || 0 : 0;
  if (!rotorGroup) return;
  rotorGroup.children.forEach((child) => {
    if (child.userData.isBladeBranch) {
      const inner = child.children[0];
      if (inner) {
        inner.position.set(ox, oy, 0);
      }
    }
  });
}

function getActiveSupportFinMode(): SupportFinMode {
  if (!inputSupportFinsEnabled.checked) return "off";
  const raw = selectSupportFinMode.value;
  if (raw === "edges" || raw === "faces" || raw === "both") return raw;
  return "both";
}

function syncSupportFinButtons() {
  const activeMode = getActiveSupportFinMode();
  const pairs: Array<[HTMLButtonElement, SupportFinMode]> = [
    [btnFinBoth, "both"],
    [btnFinEdges, "edges"],
    [btnFinFaces, "faces"],
  ];
  for (const [btn, mode] of pairs) {
    const isActive = activeMode === mode;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", isActive ? "true" : "false");
  }
}

function hasActiveBladeFabrication(): boolean {
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  return (
    getActiveSupportFinMode() !== "off" ||
    splitParts > 1 ||
    selectAlignShape.value !== "none" ||
    inputSparHoleEnabled.checked
  );
}

function syncExportMenuLabels() {
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const finMode = getActiveSupportFinMode();
  const features: string[] = [];
  if (splitParts > 1) features.push(`${splitParts}-part`);
  if (splitParts > 1 && selectAlignShape.value !== "none") features.push("joints");
  if (inputSparHoleEnabled.checked) features.push("CF bore");
  if (finMode !== "off") features.push("support fins");

  const part = selectExportPart.value;
  if (part === "blade" && features.length > 0) {
    const summary = features.join(" + ");
    if (exportStlSub) exportStlSub.textContent = `Blade (${summary}) binary STL`;
    if (export3mfSub) export3mfSub.textContent = `Multi-object Blade (${summary}) 3MF`;
  } else if (part === "hub") {
    if (exportStlSub) exportStlSub.textContent = "Hub Only watertight binary STL";
    if (export3mfSub) export3mfSub.textContent = "Hub Only 3MF package";
  } else {
    if (exportStlSub) exportStlSub.textContent = "Watertight binary triangle mesh (Blade + Hub)";
    if (export3mfSub) export3mfSub.textContent = "Bambu Lab / PrusaSlicer color package (Blade + Hub)";
  }

  if (exportSplitFabStepSub) {
    exportSplitFabStepSub.textContent =
      finMode !== "off"
        ? "Split solids with spar tube bore, alignment joints & support fins"
        : "Split solids with spar tube bore & alignment joints";
  }
}

function ensureBladeExportTarget() {
  if (hasActiveBladeFabrication() && selectExportPart.value === "assembly") {
    selectExportPart.value = "blade";
  }
  syncExportMenuLabels();
}

function buildFabricationOverridesJson(
  overrideActivePart?: number | null,
  stepMode?: "smooth" | "features",
): string {
  const holeEnabled = inputSparHoleEnabled.checked;
  const holeDiameter = Math.max(0.5, Number.parseFloat(inputSparHoleDiameter.value) || 5.0);
  const holeDepth = Math.max(5, Number.parseFloat(inputSparHoleDepth.value) || 240);
  const holeOffsetX = Number.parseFloat(inputSparHoleOffsetX.value) || 0;
  const holeOffsetY = Number.parseFloat(inputSparHoleOffsetY.value) || 0;

  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const splitRatio = Math.max(0.12, Math.min(0.88, (sliderSplitRatio.valueAsNumber || 50) / 100));
  const explodeGap = sliderSplitExplodeGap.valueAsNumber || 0;

  let activePart: number | undefined;
  if (overrideActivePart !== undefined) {
    activePart = overrideActivePart === null ? undefined : overrideActivePart;
  } else if (selectSplitActivePart.value !== "all") {
    const idx = Number.parseInt(selectSplitActivePart.value, 10);
    if (Number.isFinite(idx) && idx >= 0 && idx < splitParts) {
      activePart = idx;
    }
  }

  const dto: Record<string, unknown> = {};
  if (stepMode) {
    dto.step_mode = stepMode;
  }
  if (holeEnabled) {
    dto.spar_hole_diameter_mm = holeDiameter;
    dto.spar_hole_depth_mm = holeDepth;
    dto.spar_hole_offset_x_mm = holeOffsetX;
    dto.spar_hole_offset_y_mm = holeOffsetY;
    dto.spar_hole_tolerance_mm = Math.max(0, Number.parseFloat(inputSparHoleTolerance.value) || 0);
  }
  if (splitParts > 1) {
    dto.split_parts = splitParts;
    dto.split_ratio = splitRatio;
    if (activePart !== undefined) {
      dto.active_part = activePart;
    } else if (explodeGap > 0) {
      dto.explode_gap_mm = explodeGap;
    }
    if (selectAlignShape.value !== "none") {
      dto.align_shape = selectAlignShape.value;
      dto.align_count = Number.parseInt(selectAlignCount.value, 10) || 2;
      dto.align_size_mm = Math.max(1, Number.parseFloat(inputAlignSize.value) || 3);
      dto.align_key_length_mm = Math.max(2, Number.parseFloat(inputAlignKeyLength.value) || 6);
      dto.align_height_mm = Math.max(1, Number.parseFloat(inputAlignHeight.value) || 6);
      dto.align_spacing_mm = Math.max(0, Number.parseFloat(inputAlignSpacing.value) || 0);
      dto.align_clearance_mm = Math.max(0, Number.parseFloat(inputAlignClearance.value) || 0);
      dto.align_depth_clearance_mm = Math.max(
        0,
        Number.parseFloat(inputAlignDepthClearance.value) || 0,
      );
      dto.align_min_wall_mm = Math.max(0.4, Number.parseFloat(inputAlignMinWall.value) || 0.8);
    }
  }
  const finMode = getActiveSupportFinMode();
  if (finMode !== "off" && stepMode !== "smooth") {
    dto.support_fin_mode = finMode;
    dto.support_fin_gap_mm = Math.max(
      0.08,
      Math.min(0.8, Number.parseFloat(inputSupportFinGap.value) || 0.2),
    );
    dto.support_fin_layer_height_mm = Math.max(
      0.08,
      Math.min(0.6, Number.parseFloat(inputSupportFinLayerHeight.value) || 0.2),
    );
    dto.support_fin_tine_width_mm = Math.max(
      0.35,
      Math.min(1.5, Number.parseFloat(inputSupportFinTineWidth.value) || 0.6),
    );
    dto.support_fin_tine_spacing_mm = Math.max(
      2.5,
      Math.min(30, Number.parseFloat(inputSupportFinTineSpacing.value) || 6.0),
    );
    dto.support_fin_depth_ratio = Math.max(
      0.06,
      Math.min(0.45, (Number.parseFloat(inputSupportFinDepthPct.value) || 15) / 100),
    );
    dto.support_fin_rib_thickness_mm = Math.max(
      0,
      Math.min(4, Number.parseFloat(inputSupportFinRibThickness.value) || 0),
    );
    dto.support_fin_foot_height_mm = Math.max(
      0.4,
      Math.min(2, Number.parseFloat(inputSupportFinFootHeight.value) || 0.8),
    );
    dto.support_fin_outer_t_flange = inputSupportFinTFlange.checked;
    const winglet = readCurrentWingletConfig();
    if (winglet.enabled) {
      dto.support_fin_max_z_mm = workingDesign.rotor.radius_mm - winglet.blend_radius_mm - 1.0;
    }
  }
  return JSON.stringify(dto);
}

interface AlignmentPlaneReport {
  span_mm: number;
  requested: number;
  placed: number;
  pin_height_mm: number;
  socket_depth_mm: number;
}

function updateAlignmentStatus(design: Design) {
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const shape = selectAlignShape.value;
  const isContour = shape === "contour";
  const usesLength =
    shape === "key" || shape === "dovetail" || shape === "cruciform" || shape === "tapered";
  inputAlignKeyLength.disabled = !usesLength;
  selectAlignCount.disabled = isContour;
  inputAlignSize.disabled = isContour;
  inputAlignSpacing.disabled = isContour;
  if (shape === "none") {
    alignStatus.textContent = "Alignment / interlocking joints off";
    alignStatus.classList.remove("warn");
    return;
  }
  if (splitParts < 2) {
    alignStatus.textContent = "Choose 2+ split parts (or click a Joint Preset) to place interlocking joints";
    return;
  }
  try {
    const rows = JSON.parse(
      fabrication_report(JSON.stringify(design), buildFabricationOverridesJson(null)),
    ) as AlignmentPlaneReport[];
    const short = rows.filter((r) => r.placed < r.requested);
    const placedTotal = rows.reduce((n, r) => n + r.placed, 0);
    const requestedTotal = rows.reduce((n, r) => n + r.requested, 0);
    const labelMap: Record<string, string> = {
      contour: "airfoil contour lip sleeves",
      dovetail: "dovetail interlocks",
      cruciform: "cruciform (+) interlocks",
      snaplock: "3D snap-lock joints",
      tapered: "tapered wedge locks",
      key: "keys",
      round: "dowel pins",
    };
    const label = labelMap[shape] ?? "joints";
    const first = rows[0];
    const dims = first
      ? ` / height ${first.pin_height_mm.toFixed(1)} mm, socket depth ${first.socket_depth_mm.toFixed(1)} mm`
      : "";
    if (short.length > 0) {
      const where = short.map((r) => `r=${r.span_mm.toFixed(0)} mm`).join(", ");
      alignStatus.textContent = `Warning: only ${placedTotal}/${requestedTotal} ${label} fit (${where}). Reduce size, clearance or min wall${dims}`;
    } else {
      alignStatus.textContent = `${placedTotal}/${requestedTotal} ${label} placed on ${rows.length} split face(s)${dims}`;
    }
    alignStatus.classList.toggle("warn", short.length > 0);
  } catch (err) {
    alignStatus.textContent = `Alignment plan error: ${String(err)}`;
  }
}

function updateFabricationStatus(design: Design) {
  const rows = resolveStationsPreview(design);
  const rootChord = rows[0]?.effective_chord_mm ?? 70;
  const primary = design.airfoils[0]?.airfoil;
  let tRatio = 0.12;
  if (primary) {
    if (primary.type === "naca4") {
      tRatio = primary.thickness_ratio;
    } else if (primary.name === "SG6043") {
      tRatio = 0.1;
    } else if (primary.name === "SD7062") {
      tRatio = 0.14;
    } else if (primary.name === "E387") {
      tRatio = 0.091;
    } else if (primary.name === "S833") {
      tRatio = 0.18;
    }
  }
  const rootThickMm = rootChord * tRatio;
  const maxSafeDiaMm = 2 * 0.38 * rootThickMm;

  const holeEnabled = inputSparHoleEnabled.checked;
  const reqDia = Number.parseFloat(inputSparHoleDiameter.value) || 5.0;
  const effDia = Math.min(reqDia, maxSafeDiaMm);
  const depth = Number.parseFloat(inputSparHoleDepth.value) || 240;
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const splitRatio = (sliderSplitRatio.valueAsNumber || 50) / 100;
  const splitRadiusMm =
    design.rotor.hub_radius_mm +
    splitRatio * (design.rotor.radius_mm - design.rotor.hub_radius_mm);

  splitRatioVal.textContent = `${Math.round(splitRatio * 100)}% (r=${splitRadiusMm.toFixed(0)} mm)`;
  splitExplodeVal.textContent = `${sliderSplitExplodeGap.valueAsNumber || 0} mm`;
  sparHoleDepthVal.textContent = `${depth.toFixed(0)} mm`;

  if (holeEnabled) {
    const clampedNote =
      reqDia > maxSafeDiaMm + 0.05 ? ` (clamped to safe Ø${effDia.toFixed(1)} mm)` : "";
    sparHoleStatus.textContent = `Root thickness ${rootThickMm.toFixed(
      1,
    )} mm (max safe Ø${maxSafeDiaMm.toFixed(1)} mm) / Bore Ø${effDia.toFixed(
      1,
    )} × ${depth.toFixed(0)} mm${clampedNote}`;
  } else {
    sparHoleStatus.textContent = `Root thickness ${rootThickMm.toFixed(
      1,
    )} mm (max safe Ø${maxSafeDiaMm.toFixed(1)} mm) / Base hole off`;
  }

  const holeTag = holeEnabled ? `CF Ø${effDia.toFixed(1)}×${depth.toFixed(0)}mm` : "Solid";
  const splitTag = splitParts > 1 ? `${splitParts} Parts` : "1 Part";
  const tagMap: Record<string, string> = {
    contour: " / Contour Lip",
    dovetail: " / Dovetail Lock",
    cruciform: " / Cruciform +",
    snaplock: " / 3D Snap-Lock",
    tapered: " / Taper Wedge",
    key: " / Keys",
    round: " / Pins",
  };
  const alignTag =
    splitParts > 1 && selectAlignShape.value !== "none"
      ? (tagMap[selectAlignShape.value] ?? " / Joint")
      : "";
  const finMode = getActiveSupportFinMode();
  const finTag =
    finMode === "both"
      ? " / 4-Fin"
      : finMode === "edges"
        ? " / LE+TE Fins"
        : finMode === "faces"
          ? " / Face Fins"
          : "";
  fabSummary.textContent = `${holeTag} / ${splitTag}${alignTag}${finTag}`;
  syncSupportFinButtons();
  updateAlignmentStatus(design);
  updatePrinterFitStatus(design);

  const jointActive = splitParts > 1 && selectAlignShape.value !== "none";
  airfoilPreviewSvg.innerHTML = renderAirfoilSectionSvgMarkup(
    design,
    holeEnabled || jointActive
      ? {
          diameterMm: holeEnabled ? reqDia : 0,
          offsetXMm: Number.parseFloat(inputSparHoleOffsetX.value) || 0,
          offsetYMm: Number.parseFloat(inputSparHoleOffsetY.value) || 0,
          jointShape: jointActive ? selectAlignShape.value : "none",
          jointCount: Number.parseInt(selectAlignCount.value, 10) || 2,
          jointSizeMm: Number.parseFloat(inputAlignSize.value) || 3.0,
          jointLengthMm: Number.parseFloat(inputAlignKeyLength.value) || 6.0,
        }
      : undefined,
    activeUiStyle,
  );
}

function updatePrinterFitStatus(design: Design) {
  const preset = (selectPrinterPreset.value || "bambu_256") as PrinterPresetKey;
  if (preset !== "custom") {
    const presetSpec = PRINTER_PRESETS[preset];
    if (presetSpec) {
      inputPrinterMaxZ.value = String(presetSpec.max_z_mm);
    }
  }
  const customZ = Number.parseFloat(inputPrinterMaxZ.value) || 256;
  const fit = evaluatePrinterBuildFit(
    design,
    readCurrentFabricationSnapshot(),
    preset,
    customZ,
  );
  const minTe = design.manufacturing?.min_trailing_edge_mm ?? 0.8;
  const teTag = minTe >= 0.4 ? ` · TE ≥ ${minTe.toFixed(2)} mm` : ` · TE ${minTe.toFixed(2)} mm (thin)`;
  printerFitStatus.textContent = `${fit.summary}${teTag}`;
  printerFitStatus.classList.toggle("ok", fit.all_fit && minTe >= 0.4);
  printerFitStatus.classList.toggle("warn", !fit.all_fit || minTe < 0.4);
  btnAutoFitPrinter.disabled = fit.all_fit;
}

/**
 * Builds a clean, CAD-shaded Three.js `BufferGeometry` from the indexed WASM mesh:
 * Computes 32° crease-angle normals so curved airfoil surfaces are silky-smooth
 * while flat root/tip caps, split faces, interlocking tenons/sockets, bore rims,
 * and finite trailing edges remain 100% flat and free of dark shading smears.
 */
function buildCleanBladeGeometry(
  pos: Float32Array,
  indices: Uint32Array,
  creaseAngleDeg = 32,
): THREE.BufferGeometry {
  const vCount = (pos.length / 3) | 0;
  const triCount = (indices.length / 3) | 0;
  const faceUnitNormals = new Float32Array(triCount * 3);
  const faceWeightedNormals = new Float32Array(triCount * 3);
  const vertTris: number[][] = Array.from({ length: vCount }, () => []);

  for (let t = 0; t < triCount; t++) {
    const ia = indices[3 * t]!;
    const ib = indices[3 * t + 1]!;
    const ic = indices[3 * t + 2]!;
    vertTris[ia]?.push(t);
    vertTris[ib]?.push(t);
    vertTris[ic]?.push(t);

    const ax = pos[3 * ia]!,
      ay = pos[3 * ia + 1]!,
      az = pos[3 * ia + 2]!;
    const bx = pos[3 * ib]!,
      by = pos[3 * ib + 1]!,
      bz = pos[3 * ib + 2]!;
    const cx = pos[3 * ic]!,
      cy = pos[3 * ic + 1]!,
      cz = pos[3 * ic + 2]!;

    const abx = bx - ax,
      aby = by - ay,
      abz = bz - az;
    const acx = cx - ax,
      acy = cy - ay,
      acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);

    faceWeightedNormals[3 * t] = nx;
    faceWeightedNormals[3 * t + 1] = ny;
    faceWeightedNormals[3 * t + 2] = nz;
    if (len > 1e-12) {
      faceUnitNormals[3 * t] = nx / len;
      faceUnitNormals[3 * t + 1] = ny / len;
      faceUnitNormals[3 * t + 2] = nz / len;
    }
  }

  const cosThresh = Math.cos((creaseAngleDeg * Math.PI) / 180);
  const outPositions = new Float32Array(triCount * 9);
  const outNormals = new Float32Array(triCount * 9);

  for (let t = 0; t < triCount; t++) {
    const ux = faceUnitNormals[3 * t]!;
    const uy = faceUnitNormals[3 * t + 1]!;
    const uz = faceUnitNormals[3 * t + 2]!;

    for (let k = 0; k < 3; k++) {
      const vi = indices[3 * t + k]!;
      const outBase = 9 * t + 3 * k;
      outPositions[outBase] = pos[3 * vi]!;
      outPositions[outBase + 1] = pos[3 * vi + 1]!;
      outPositions[outBase + 2] = pos[3 * vi + 2]!;

      let sx = 0,
        sy = 0,
        sz = 0;
      const adj = vertTris[vi]!;
      for (let j = 0; j < adj.length; j++) {
        const tj = adj[j]!;
        const vx = faceUnitNormals[3 * tj]!;
        const vy = faceUnitNormals[3 * tj + 1]!;
        const vz = faceUnitNormals[3 * tj + 2]!;
        if (ux * vx + uy * vy + uz * vz >= cosThresh) {
          sx += faceWeightedNormals[3 * tj]!;
          sy += faceWeightedNormals[3 * tj + 1]!;
          sz += faceWeightedNormals[3 * tj + 2]!;
        }
      }
      const slen = Math.hypot(sx, sy, sz);
      if (slen > 1e-12) {
        outNormals[outBase] = sx / slen;
        outNormals[outBase + 1] = sy / slen;
        outNormals[outBase + 2] = sz / slen;
      } else {
        const ulen = Math.hypot(ux, uy, uz);
        if (ulen > 1e-12) {
          outNormals[outBase] = ux / ulen;
          outNormals[outBase + 1] = uy / ulen;
          outNormals[outBase + 2] = uz / ulen;
        } else {
          outNormals[outBase] = 0;
          outNormals[outBase + 1] = 1;
          outNormals[outBase + 2] = 0;
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(outPositions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(outNormals, 3));
  return geo;
}

function syncGearPresetButtons(cfg: GearboxConfig) {
  const matchPreset = (key: GearboxPresetKey): boolean => {
    const p = getGearboxPreset(key);
    return (
      cfg.stage_mode === p.stage_mode &&
      cfg.g1_teeth === p.g1_teeth &&
      cfg.g2_wheel_teeth === p.g2_wheel_teeth &&
      cfg.g2_pinion_teeth === p.g2_pinion_teeth &&
      cfg.g3_teeth === p.g3_teeth &&
      (cfg.cutout_style ?? "circular_holes") === (p.cutout_style ?? "circular_holes") &&
      Math.abs(cfg.helix_angle_deg - p.helix_angle_deg) < 0.25 &&
      (cfg.g1_helix_hand ?? -1) === (p.g1_helix_hand ?? -1)
    );
  };
  btnGearPresetGear425?.classList.toggle("active", matchPreset("gear4_25"));
  btnGearPresetGear45?.classList.toggle("active", matchPreset("gear4_5_direct"));
  btnGearPresetComp11?.classList.toggle("active", matchPreset("comp_11_2"));
}

function readCurrentGearboxConfig(): GearboxConfig {
  const def = defaultGearboxConfig();
  const cutoutStyle: GearboxCutoutStyle =
    selectGearCutoutStyle?.value === "spokes" ? "spokes" : "circular_holes";
  const holeDia = Math.max(
    4,
    Math.min(36, Number.parseFloat(inputGearHoleDia?.value || "") || (def.g1_hole_dia_mm ?? 20.0)),
  );
  const baseG1Hole = activeGearExtraSpec.g1_hole_dia_mm ?? def.g1_hole_dia_mm ?? 20.0;
  const g2HoleDia =
    activeGearExtraSpec.g2_hole_dia_mm !== undefined && Math.abs(holeDia - baseG1Hole) < 0.05
      ? activeGearExtraSpec.g2_hole_dia_mm
      : holeDia;

  return {
    stage_mode: (selectGearStageMode?.value as GearboxStageMode) || def.stage_mode,
    layout_mode: activeGearLayoutMode,
    module_mm: Math.max(0.4, Number.parseFloat(inputGearModule?.value || "") || def.module_mm),
    pressure_angle_deg: Math.max(
      14.5,
      Math.min(25, Number.parseFloat(inputGearPressure?.value || "") || def.pressure_angle_deg),
    ),
    helix_angle_deg: Math.max(
      0,
      Math.min(35, Number.parseFloat(inputGearHelix?.value || "0") || 0),
    ),
    backlash_mm: Math.max(
      0,
      Math.min(0.6, Number.parseFloat(inputGearBacklash?.value || "0") || 0),
    ),
    cutout_style: cutoutStyle,
    spoke_width_pct: Math.max(
      10,
      Math.min(65, Number.parseFloat(inputGearSpokeWidth?.value || "") || def.spoke_width_pct),
    ),
    rim_wall_mm: Math.max(
      1.5,
      Math.min(12, Number.parseFloat(inputGearRimWall?.value || "") || def.rim_wall_mm),
    ),
    hub_ring_mm: Math.max(
      1.0,
      Math.min(12, Number.parseFloat(inputGearHubRing?.value || "") || def.hub_ring_mm),
    ),

    g1_teeth: Math.max(10, Math.round(Number.parseFloat(inputG1Teeth?.value || "") || def.g1_teeth)),
    g1_face_width_mm: Math.max(
      2,
      Number.parseFloat(inputG1Face?.value || "") || def.g1_face_width_mm,
    ),
    g1_spokes: Number.parseInt(selectG1Spokes?.value ?? String(def.g1_spokes), 10) || 0,
    g1_bore_mm: Math.max(1.5, Number.parseFloat(inputG1Bore?.value || "") || def.g1_bore_mm),
    g1_d_flat_mm: Math.max(0, Number.parseFloat(inputG1DFlat?.value || "0") || 0),
    g1_hub_diameter_mm: Math.max(
      8,
      Number.parseFloat(inputG1HubDia?.value || "") || def.g1_hub_diameter_mm,
    ),
    g1_hub_height_mm: Math.max(0, Number.parseFloat(inputG1HubH?.value || "0") || 0),
    g1_helix_hand: selectG1HelixHand?.value === "1" ? 1 : -1,
    g1_hole_dia_mm: holeDia,
    g1_hole_bcd_radius_mm: activeGearExtraSpec.g1_hole_bcd_radius_mm ?? def.g1_hole_bcd_radius_mm,

    g2_wheel_teeth: Math.max(
      10,
      Math.round(Number.parseFloat(inputG2WheelTeeth?.value || "") || def.g2_wheel_teeth),
    ),
    g2_wheel_face_mm: Math.max(
      2,
      Number.parseFloat(inputG2WheelFace?.value || "") || def.g2_wheel_face_mm,
    ),
    g2_spokes: Number.parseInt(selectG2Spokes?.value ?? String(def.g2_spokes), 10) || 0,
    g2_pinion_teeth: Math.max(
      8,
      Math.round(Number.parseFloat(inputG2PinionTeeth?.value || "") || def.g2_pinion_teeth),
    ),
    g2_pinion_face_mm: Math.max(
      2,
      Number.parseFloat(inputG2PinionFace?.value || "") || def.g2_pinion_face_mm,
    ),
    g2_bore_mm: Math.max(1.5, Number.parseFloat(inputG2Bore?.value || "") || def.g2_bore_mm),
    g2_d_flat_mm: Math.max(0, Number.parseFloat(inputG2DFlat?.value || "0") || 0),
    g2_hole_dia_mm: g2HoleDia,
    g2_hole_bcd_radius_mm: activeGearExtraSpec.g2_hole_bcd_radius_mm ?? def.g2_hole_bcd_radius_mm,
    g2_collar_height_mm: activeGearExtraSpec.g2_collar_height_mm ?? def.g2_collar_height_mm,
    g2_collar_dia_mm: activeGearExtraSpec.g2_collar_dia_mm ?? def.g2_collar_dia_mm,

    g3_teeth: Math.max(8, Math.round(Number.parseFloat(inputG3Teeth?.value || "") || def.g3_teeth)),
    g3_face_width_mm: Math.max(
      2,
      Number.parseFloat(inputG3Face?.value || "") || def.g3_face_width_mm,
    ),
    g3_bore_mm: Math.max(1.2, Number.parseFloat(inputG3Bore?.value || "") || def.g3_bore_mm),
    g3_d_flat_mm: Math.max(0, Number.parseFloat(inputG3DFlat?.value || "0") || 0),
    g3_boss_height_mm: Math.max(0, Number.parseFloat(inputG3BossH?.value || "0") || 0),
    g3_boss_diameter_mm: activeGearExtraSpec.g3_boss_diameter_mm ?? def.g3_boss_diameter_mm,
    g3_helix_hand: selectG3HelixHand?.value === "1" ? 1 : -1,

    engrave_mode:
      selectGearEngraveMode?.value === "off"
        ? "off"
        : selectGearEngraveMode?.value === "emboss"
          ? "emboss"
          : "engrave",
    engrave_face:
      selectGearEngraveFace?.value === "bottom"
        ? "bottom"
        : selectGearEngraveFace?.value === "both"
          ? "both"
          : "top",
    engrave_depth_mm: Math.max(
      0.2,
      Math.min(2.0, Number.parseFloat(inputGearEngraveDepth?.value || "") || (def.engrave_depth_mm ?? 0.6)),
    ),
    engrave_font_size_mm: Math.max(
      2.5,
      Math.min(12.0, Number.parseFloat(inputGearEngraveSize?.value || "") || (def.engrave_font_size_mm ?? 5.5)),
    ),
    engrave_label_style:
      selectGearEngraveLabel?.value === "number"
        ? "number"
        : selectGearEngraveLabel?.value === "teeth_module"
          ? "teeth_module"
          : "teeth_t",
    center_distance_gap_mm: activeGearExtraSpec.center_distance_gap_mm,
    stage1_center_offset_mm: activeGearExtraSpec.stage1_center_offset_mm,
    stage2_center_offset_mm: activeGearExtraSpec.stage2_center_offset_mm,
    g1_profile_shift: activeGearExtraSpec.g1_profile_shift,
    g2_pinion_profile_shift: activeGearExtraSpec.g2_pinion_profile_shift,
    g2_wheel_profile_shift: activeGearExtraSpec.g2_wheel_profile_shift,
    g3_profile_shift: activeGearExtraSpec.g3_profile_shift,
    stage1_tip_shortening_k: activeGearExtraSpec.stage1_tip_shortening_k,
    stage2_tip_shortening_k: activeGearExtraSpec.stage2_tip_shortening_k,
  };
}

function applyGearboxConfigToDom(cfg: GearboxConfig) {
  const def = defaultGearboxConfig();
  const inferredCutoutStyle: GearboxCutoutStyle =
    cfg.cutout_style ?? (cfg.g2_wheel_teeth === 56 && cfg.g3_teeth === 20 ? "spokes" : "circular_holes");
  const inferredG1Hand: 1 | -1 =
    cfg.g1_helix_hand ?? (cfg.g2_wheel_teeth === 56 && cfg.g3_teeth === 20 ? 1 : -1);

  activeGearLayoutMode = cfg.layout_mode || def.layout_mode;
  activeGearExtraSpec = {
    g1_hole_dia_mm: cfg.g1_hole_dia_mm ?? def.g1_hole_dia_mm,
    g1_hole_bcd_radius_mm:
      cfg.g1_hole_bcd_radius_mm ?? (cfg.g1_teeth === 60 ? def.g1_hole_bcd_radius_mm : undefined),
    g2_hole_dia_mm: cfg.g2_hole_dia_mm ?? def.g2_hole_dia_mm,
    g2_hole_bcd_radius_mm:
      cfg.g2_hole_bcd_radius_mm ??
      (cfg.g2_wheel_teeth === 60 ? def.g2_hole_bcd_radius_mm : undefined),
    g2_collar_height_mm: cfg.g2_collar_height_mm ?? def.g2_collar_height_mm,
    g2_collar_dia_mm: cfg.g2_collar_dia_mm ?? def.g2_collar_dia_mm,
    g3_boss_diameter_mm:
      cfg.g3_boss_diameter_mm ?? (cfg.g3_teeth >= 18 ? Math.max(cfg.g3_bore_mm + 3.2, 10.5) : def.g3_boss_diameter_mm),
    center_distance_gap_mm: cfg.center_distance_gap_mm,
    stage1_center_offset_mm: cfg.stage1_center_offset_mm,
    stage2_center_offset_mm: cfg.stage2_center_offset_mm,
    g1_profile_shift: cfg.g1_profile_shift,
    g2_pinion_profile_shift: cfg.g2_pinion_profile_shift,
    g2_wheel_profile_shift: cfg.g2_wheel_profile_shift,
    g3_profile_shift: cfg.g3_profile_shift,
    stage1_tip_shortening_k: cfg.stage1_tip_shortening_k,
    stage2_tip_shortening_k: cfg.stage2_tip_shortening_k,
  };

  btnGearLayoutSide?.classList.toggle("active", activeGearLayoutMode === "side_by_side");
  btnGearLayoutMesh?.classList.toggle("active", activeGearLayoutMode === "meshed");
  btnTbGearLayoutSide?.classList.toggle("active", activeGearLayoutMode === "side_by_side");
  btnTbGearLayoutMesh?.classList.toggle("active", activeGearLayoutMode === "meshed");
  if (selectGearStageMode) selectGearStageMode.value = cfg.stage_mode;
  if (inputGearModule) inputGearModule.value = String(cfg.module_mm);
  if (inputGearHelix) inputGearHelix.value = String(cfg.helix_angle_deg);
  if (inputGearPressure) inputGearPressure.value = String(cfg.pressure_angle_deg);
  if (inputGearBacklash) inputGearBacklash.value = String(cfg.backlash_mm);
  if (selectGearCutoutStyle) selectGearCutoutStyle.value = inferredCutoutStyle;
  if (inputGearHoleDia) inputGearHoleDia.value = String(cfg.g1_hole_dia_mm ?? def.g1_hole_dia_mm ?? 20);
  if (inputGearSpokeWidth) inputGearSpokeWidth.value = String(cfg.spoke_width_pct ?? def.spoke_width_pct);
  if (inputGearRimWall) inputGearRimWall.value = String(cfg.rim_wall_mm ?? def.rim_wall_mm);
  if (inputGearHubRing) inputGearHubRing.value = String(cfg.hub_ring_mm ?? def.hub_ring_mm);

  if (inputG1Teeth) inputG1Teeth.value = String(cfg.g1_teeth);
  if (inputG1Face) inputG1Face.value = String(cfg.g1_face_width_mm);
  if (selectG1Spokes) selectG1Spokes.value = String(cfg.g1_spokes);
  if (inputG1Bore) inputG1Bore.value = String(cfg.g1_bore_mm);
  if (inputG1DFlat) inputG1DFlat.value = String(cfg.g1_d_flat_mm);
  if (inputG1HubDia) inputG1HubDia.value = String(cfg.g1_hub_diameter_mm);
  if (inputG1HubH) inputG1HubH.value = String(cfg.g1_hub_height_mm);
  if (selectG1HelixHand) selectG1HelixHand.value = String(inferredG1Hand);

  if (inputG2WheelTeeth) inputG2WheelTeeth.value = String(cfg.g2_wheel_teeth);
  if (inputG2WheelFace) inputG2WheelFace.value = String(cfg.g2_wheel_face_mm);
  if (selectG2Spokes) selectG2Spokes.value = String(cfg.g2_spokes ?? 4);
  if (inputG2PinionTeeth) inputG2PinionTeeth.value = String(cfg.g2_pinion_teeth);
  if (inputG2PinionFace) inputG2PinionFace.value = String(cfg.g2_pinion_face_mm);
  if (inputG2Bore) inputG2Bore.value = String(cfg.g2_bore_mm);
  if (inputG2DFlat) inputG2DFlat.value = String(cfg.g2_d_flat_mm);

  if (inputG3Teeth) inputG3Teeth.value = String(cfg.g3_teeth);
  if (inputG3Face) inputG3Face.value = String(cfg.g3_face_width_mm);
  if (inputG3Bore) inputG3Bore.value = String(cfg.g3_bore_mm);
  if (inputG3DFlat) inputG3DFlat.value = String(cfg.g3_d_flat_mm);
  if (inputG3BossH) inputG3BossH.value = String(cfg.g3_boss_height_mm);
  if (selectG3HelixHand) selectG3HelixHand.value = String(cfg.g3_helix_hand ?? def.g3_helix_hand ?? -1);

  const engraveMode: GearEngraveMode = cfg.engrave_mode ?? def.engrave_mode ?? "engrave";
  const engraveFace: GearEngraveFace = cfg.engrave_face ?? def.engrave_face ?? "top";
  const engraveDepth = cfg.engrave_depth_mm ?? def.engrave_depth_mm ?? 0.6;
  const engraveSize = cfg.engrave_font_size_mm ?? def.engrave_font_size_mm ?? 5.5;
  const engraveLabel: GearEngraveLabelStyle = cfg.engrave_label_style ?? def.engrave_label_style ?? "teeth_t";
  if (selectGearEngraveMode) selectGearEngraveMode.value = engraveMode;
  if (selectGearEngraveFace) selectGearEngraveFace.value = engraveFace;
  if (inputGearEngraveDepth) inputGearEngraveDepth.value = String(engraveDepth);
  if (inputGearEngraveSize) inputGearEngraveSize.value = String(engraveSize);
  if (selectGearEngraveLabel) selectGearEngraveLabel.value = engraveLabel;

  syncGearPresetButtons({ ...cfg, cutout_style: inferredCutoutStyle, g1_helix_hand: inferredG1Hand });
}

function updateGearboxPanelUi(): GearboxConfig {
  const cfg = readCurrentGearboxConfig();
  const m = computeGearboxMetrics(cfg);
  syncGearPresetButtons(cfg);

  if (gearboxSummary) {
    gearboxSummary.textContent = `${m.total_ratio.toFixed(2)}:1 · m ${cfg.module_mm}`;
  }
  if (gearToothBadge) {
    gearToothBadge.textContent =
      cfg.helix_angle_deg > 0.1
        ? `Helical ${cfg.helix_angle_deg.toFixed(0)}°`
        : `Spur 0°`;
  }
  if (gearCutoutBadge) {
    if (cfg.g1_spokes < 3 && cfg.g2_spokes < 3) {
      gearCutoutBadge.textContent = "Solid Web";
    } else if ((cfg.cutout_style ?? "circular_holes") === "circular_holes") {
      gearCutoutBadge.textContent = `${cfg.g1_spokes}×Ø${Math.round(cfg.g1_hole_dia_mm ?? 20)} Holes`;
    } else {
      const sw = Math.round(cfg.spoke_width_pct);
      gearCutoutBadge.textContent = `${sw}% Spoke · ${100 - sw}% Window`;
    }
  }
  const eMode = cfg.engrave_mode ?? "engrave";
  const eFace = cfg.engrave_face ?? "top";
  const eDepth = cfg.engrave_depth_mm ?? 0.6;
  if (gearEngraveBadge) {
    gearEngraveBadge.textContent =
      eMode === "off"
        ? "Off (Smooth)"
        : `${eMode === "emboss" ? "Emboss" : "Engrave"} · ${eDepth.toFixed(1)} mm · ${
            eFace === "both" ? "Top & Bot" : eFace === "bottom" ? "Bottom" : "Top"
          }`;
  }
  const engraveDisabled = eMode === "off";
  if (selectGearEngraveFace) selectGearEngraveFace.disabled = engraveDisabled;
  if (inputGearEngraveDepth) inputGearEngraveDepth.disabled = engraveDisabled;
  if (inputGearEngraveSize) inputGearEngraveSize.disabled = engraveDisabled;
  if (selectGearEngraveLabel) selectGearEngraveLabel.disabled = engraveDisabled;
  if (g1DiaBadge) {
    const x1Str =
      Math.abs(cfg.g1_profile_shift ?? 0) > 1e-3
        ? ` · x ${(cfg.g1_profile_shift ?? 0) >= 0 ? "+" : ""}${(cfg.g1_profile_shift ?? 0).toFixed(2)}`
        : "";
    g1DiaBadge.textContent = `Øp ${m.g1_pitch_dia_mm.toFixed(1)} · Øo ${m.g1_outer_dia_mm.toFixed(1)} mm${x1Str}`;
  }
  if (g2DiaBadge) {
    const x2w = cfg.g2_wheel_profile_shift ?? 0;
    const x2p = cfg.g2_pinion_profile_shift ?? 0;
    const x2Str =
      Math.abs(x2w) > 1e-3 || Math.abs(x2p) > 1e-3
        ? ` · x ${x2w >= 0 ? "+" : ""}${x2w.toFixed(2)}/${x2p >= 0 ? "+" : ""}${x2p.toFixed(2)}`
        : "";
    g2DiaBadge.textContent = `Øp ${m.g2_wheel_pitch_dia_mm.toFixed(1)} / ${m.g2_pinion_pitch_dia_mm.toFixed(1)} mm${x2Str}`;
  }
  if (g3DiaBadge) {
    const x3Str =
      Math.abs(cfg.g3_profile_shift ?? 0) > 1e-3
        ? ` · x ${(cfg.g3_profile_shift ?? 0) >= 0 ? "+" : ""}${(cfg.g3_profile_shift ?? 0).toFixed(2)}`
        : "";
    g3DiaBadge.textContent = `Øp ${m.g3_pitch_dia_mm.toFixed(1)} · Øo ${m.g3_outer_dia_mm.toFixed(1)} mm${x3Str}`;
  }
  if (gear2Card) {
    gear2Card.style.display = cfg.stage_mode === "direct_1stage" ? "none" : "block";
  }
  if (btnExportGear2) {
    btnExportGear2.disabled = cfg.stage_mode === "direct_1stage";
  }
  if (btnGearbox3dView) {
    btnGearbox3dView.textContent =
      viewMode === "gearbox" ? "3D: Gearbox (Switch to Rotor)" : "Show Gearbox in 3D";
  }
  if (gearboxMetricsReadout) {
    const centerInfo =
      cfg.stage_mode === "direct_1stage"
        ? `Shaft Center Distance: a₁₃ = ${m.center_distance_12_mm.toFixed(2)} mm`
        : `Shaft Centers: a₁₂ = ${m.center_distance_12_mm.toFixed(2)} mm · a₂₃ = ${m.center_distance_23_mm.toFixed(2)} mm`;
    const hasShift =
      Math.abs(cfg.g1_profile_shift ?? 0) > 1e-3 ||
      Math.abs(cfg.g2_pinion_profile_shift ?? 0) > 1e-3 ||
      Math.abs(cfg.g2_wheel_profile_shift ?? 0) > 1e-3 ||
      Math.abs(cfg.g3_profile_shift ?? 0) > 1e-3;
    const shiftInfo = hasShift ? " · ISO Profile Shift Active" : "";
    gearboxMetricsReadout.textContent = `Total Ratio G = ${m.total_ratio.toFixed(2)}:1 (Stage 1: ${m.stage1_ratio.toFixed(2)}× · Stage 2: ${m.stage2_ratio.toFixed(2)}×) · ${centerInfo}${shiftInfo}`;
  }
  return cfg;
}

function highlightSelectedGearIn3D(gearIdx: number | null) {
  if (!rotorGroup || !rotorGroup.userData.isGearboxGroup) return;
  rotorGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.userData.gearIndex) {
      const mat = obj.material as THREE.MeshStandardMaterial;
      if (gearIdx !== null && obj.userData.gearIndex === gearIdx) {
        mat.emissive.setHex(0x38bdf8);
        mat.emissiveIntensity = 0.45;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }
  });
}

function updateGearboxHud(gearIdx: number | null) {
  if (viewMode !== "gearbox") return;
  const cfg = readCurrentGearboxConfig();
  const m = computeGearboxMetrics(cfg);

  let datumText = "";
  if (gearIdx === 1) {
    datumText = `GEAR 1 · ROTOR BULL GEAR (Z1 = ${cfg.g1_teeth}, Øp ${m.g1_pitch_dia_mm.toFixed(1)} mm, Face ${cfg.g1_face_width_mm} mm)`;
  } else if (gearIdx === 2) {
    datumText = `GEAR 2 · COMPOUND IDLER (Z2w = ${cfg.g2_wheel_teeth}, Z2p = ${cfg.g2_pinion_teeth}, Øp ${m.g2_wheel_pitch_dia_mm.toFixed(1)} / ${m.g2_pinion_pitch_dia_mm.toFixed(1)} mm)`;
  } else if (gearIdx === 3) {
    datumText = `GEAR 3 · GENERATOR PINION (Z3 = ${cfg.g3_teeth}, Øp ${m.g3_pitch_dia_mm.toFixed(1)} mm, Face ${cfg.g3_face_width_mm} mm)`;
  } else {
    datumText = `GEAR TRAIN G = ${m.total_ratio.toFixed(2)}:1 · m ${cfg.module_mm} · CLICK ANY GEAR IN 3D TO EDIT SETTINGS`;
  }

  if (hudRotorSpec) {
    hudRotorSpec.textContent = datumText;
  }
  if (atelierHudSpec) {
    atelierHudSpec.textContent = datumText;
  }
}

function selectGear(gearIdx: 1 | 2 | 3 | null, openInspector: boolean = true) {
  selectedGearIndex = gearIdx;
  highlightSelectedGearIn3D(gearIdx);

  if (openInspector && gearboxInspector) {
    gearboxInspector.classList.add("open");
    btnToggleGearboxInspector?.classList.add("active");
    btnToggleGearboxInspector?.setAttribute("aria-pressed", "true");
  }

  // Update badge in inspector header
  if (gearInspectorActiveBadge) {
    if (gearIdx === 1) {
      gearInspectorActiveBadge.textContent = "G1 · Bull";
      gearInspectorActiveBadge.style.color = "#8fd9b6";
    } else if (gearIdx === 2) {
      gearInspectorActiveBadge.textContent = "G2 · Compound";
      gearInspectorActiveBadge.style.color = "#b84ba1";
    } else if (gearIdx === 3) {
      gearInspectorActiveBadge.textContent = "G3 · Pinion";
      gearInspectorActiveBadge.style.color = "#38bdf8";
    } else {
      gearInspectorActiveBadge.textContent = "All Gears";
      gearInspectorActiveBadge.style.color = "var(--text-secondary)";
    }
  }

  // Update quick-nav buttons
  btnSelectGearCalc?.classList.remove("active");
  btnSelectGearTrain?.classList.toggle("active", gearIdx === null);
  btnSelectGearG1?.classList.toggle("active", gearIdx === 1);
  btnSelectGearG2?.classList.toggle("active", gearIdx === 2);
  btnSelectGearG3?.classList.toggle("active", gearIdx === 3);

  // Update card highlights
  const g1Card = document.getElementById("gear1-card");
  const g2Card = document.getElementById("gear2-card");
  const g3Card = document.getElementById("gear3-card");
  const trainCard = document.getElementById("gear-train-card");
  g1Card?.classList.toggle("card-selected", gearIdx === 1);
  g2Card?.classList.toggle("card-selected", gearIdx === 2);
  g3Card?.classList.toggle("card-selected", gearIdx === 3);

  if (gearIdx !== null) {
    const targetCard = document.getElementById(`gear${gearIdx}-card`);
    targetCard?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } else {
    trainCard?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  updateGearboxHud(gearIdx);
}

function disposeObject3D(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    const meshOrLine = obj as {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (meshOrLine.geometry instanceof THREE.BufferGeometry) {
      geometries.add(meshOrLine.geometry);
    }
    if (Array.isArray(meshOrLine.material)) {
      for (const m of meshOrLine.material) {
        if (m) materials.add(m);
      }
    } else if (meshOrLine.material) {
      materials.add(meshOrLine.material);
    }
  });
  for (const geo of geometries) geo.dispose();
  for (const mat of materials) mat.dispose();
}

function buildNoseBladeMeshInputForConfig(
  design: Design,
  cfg: NoseConeConfig,
): NoseBladeMeshInput | undefined {
  if (!latestRawBladeMesh) return latestNoseBladeMeshInput;
  const effHubLen =
    cfg.hub_fit_mode === "kidwind4_lockrev4"
      ? 20
      : Math.max(10, design.hub.length_mm);
  const effRadialFit =
    cfg.hub_fit_mode === "kidwind4_lockrev4"
      ? Math.min(0, cfg.hub_diameter_mm * 0.5 - design.rotor.hub_radius_mm)
      : 0;
  return {
    positions: latestRawBladeMesh.positions,
    indices: latestRawBladeMesh.indices,
    pivot_shift_mm: latestRawBladeMesh.pivotShift,
    rot_z_rad: latestRawBladeMesh.rotZRad,
    hub_front_y_mm: effHubLen / 2 + latestRawBladeMesh.hubYOffset,
    radial_shift_mm: effRadialFit,
  };
}

function getNoseConeBladeContext(
  design: Design,
  bladeMeshInput: NoseBladeMeshInput | undefined = latestNoseBladeMeshInput,
): NoseConeBladeContext {
  const rows = resolveStationsPreview(design);
  return {
    blade_count: Math.max(1, design.rotor.blade_count),
    hub_diameter_mm: design.hub.diameter_mm,
    hub_length_mm: design.hub.length_mm,
    hub_bore_mm: design.hub.bore_diameter_mm,
    root_chord_mm: rows[0]?.effective_chord_mm ?? 70,
    root_twist_deg: rows[0]?.effective_twist_deg ?? 20,
    collective_pitch_deg: collectivePitchDeg,
    blade_mesh: bladeMeshInput,
  };
}

function readCurrentNoseConeConfig(): NoseConeConfig {
  const def = defaultNoseConeConfig();
  const hubFitMode = (selectNoseHubFit?.value === "match_design"
    ? "match_design"
    : "kidwind4_lockrev4") as NoseConeHubFitMode;
  return {
    ...def,
    enabled: inputNoseEnabled ? inputNoseEnabled.checked : def.enabled,
    hub_fit_mode: hubFitMode,
    aero_profile: activeNoseProfile,
    wrap_style: activeNoseWrap,
    fairing_style: activeNoseFairing,
    fairing_span_mm: Math.max(10, Math.min(48, Number.parseFloat(sliderNoseFairingSpan?.value || String(def.fairing_span_mm)) || def.fairing_span_mm)),
    fairing_blend_pct: Math.max(0, Math.min(100, Number.parseFloat(sliderNoseFairingBlend?.value || String(def.fairing_blend_pct)) || def.fairing_blend_pct)),
    view_mode: activeNoseView,
    cone_length_mm: Math.max(35, Math.min(150, Number.parseFloat(sliderNoseLength?.value || String(def.cone_length_mm)) || def.cone_length_mm)),
    skirt_length_mm: Math.max(6, Math.min(52, Number.parseFloat(sliderNoseSkirt?.value || String(def.skirt_length_mm)) || def.skirt_length_mm)),
    wall_thickness_mm: Math.max(1.6, Math.min(5.0, Number.parseFloat(sliderNoseWall?.value || String(def.wall_thickness_mm)) || def.wall_thickness_mm)),
    blade_clearance_mm: Math.max(0.2, Math.min(2.5, Number.parseFloat(sliderNoseGap?.value || String(def.blade_clearance_mm)) || def.blade_clearance_mm)),
    trefoil_clearance_mm: Math.max(0.1, Math.min(0.6, Number.parseFloat(sliderNoseTrefoilTol?.value || String(def.trefoil_clearance_mm)) || def.trefoil_clearance_mm)),
    assembly_slide_pct: Math.max(0, Math.min(100, Number.parseFloat(sliderNoseSlide?.value || "0") || 0)),
    cutaway_mode: noseCutawayMode,
  };
}

function applyNoseConeConfigToDom(cfg?: NoseConeConfig) {
  const c = cfg ? { ...defaultNoseConeConfig(), ...cfg } : defaultNoseConeConfig();
  activeNoseProfile = c.aero_profile;
  activeNoseWrap = c.wrap_style;
  activeNoseFairing = c.fairing_style ?? "delta";
  activeNoseView = c.view_mode;
  noseCutawayMode = Boolean(c.cutaway_mode);
  if (inputNoseEnabled) inputNoseEnabled.checked = Boolean(c.enabled);
  if (selectNoseHubFit) selectNoseHubFit.value = c.hub_fit_mode;
  if (sliderNoseSlide) sliderNoseSlide.value = String(c.assembly_slide_pct);
  if (sliderNoseFairingSpan) sliderNoseFairingSpan.value = String(c.fairing_span_mm ?? 26);
  if (sliderNoseFairingBlend) sliderNoseFairingBlend.value = String(c.fairing_blend_pct ?? 35);
  if (sliderNoseLength) sliderNoseLength.value = String(c.cone_length_mm);
  if (sliderNoseSkirt) sliderNoseSkirt.value = String(c.skirt_length_mm);
  if (sliderNoseWall) sliderNoseWall.value = String(c.wall_thickness_mm);
  if (sliderNoseGap) sliderNoseGap.value = String(c.blade_clearance_mm);
  if (sliderNoseTrefoilTol) sliderNoseTrefoilTol.value = String(c.trefoil_clearance_mm);
}

function updateNosePanelUi(design: Design, overrideMetrics?: NoseConeMetrics): NoseConeConfig {
  const cfg = readCurrentNoseConeConfig();
  const bladeCtx = getNoseConeBladeContext(design, buildNoseBladeMeshInputForConfig(design, cfg));
  latestNoseCfgCache = cfg;
  latestNoseBladeCtxCache = bladeCtx;
  const metrics = overrideMetrics ?? computeNoseConeMetrics(cfg, bladeCtx);

  const profileLabels: Record<NoseConeAeroProfile, string> = {
    adaptive: "Adaptive",
    vonkarman: "Von Kármán",
    elliptical: "Elliptical",
    bell: "Bell",
  };
  const wrapLabels: Record<NoseConeWrapStyle, string> = {
    saddle: "Saddle",
    closed: "Window",
    cuff: "Cuff",
    flush: "Flush",
  };

  if (noseProfileTabs) {
    noseProfileTabs.querySelectorAll<HTMLButtonElement>("[data-nose-profile]").forEach((btn) => {
      const act = btn.dataset.noseProfile === cfg.aero_profile;
      btn.classList.toggle("active", act);
      btn.setAttribute("aria-selected", String(act));
    });
  }
  if (noseWrapTabs) {
    noseWrapTabs.querySelectorAll<HTMLButtonElement>("[data-nose-wrap]").forEach((btn) => {
      const act = btn.dataset.noseWrap === cfg.wrap_style;
      btn.classList.toggle("active", act);
      btn.setAttribute("aria-selected", String(act));
    });
  }
  if (noseFairingTabs) {
    noseFairingTabs.querySelectorAll<HTMLButtonElement>("[data-nose-fairing]").forEach((btn) => {
      const act = btn.dataset.noseFairing === cfg.fairing_style;
      btn.classList.toggle("active", act);
      btn.setAttribute("aria-selected", String(act));
    });
  }
  const fairingOff = cfg.fairing_style === "none";
  if (noseFairingSpanRow) noseFairingSpanRow.style.opacity = fairingOff ? "0.45" : "1";
  if (noseFairingBlendRow) noseFairingBlendRow.style.opacity = fairingOff ? "0.45" : "1";
  if (sliderNoseFairingSpan) sliderNoseFairingSpan.disabled = fairingOff;
  if (sliderNoseFairingBlend) sliderNoseFairingBlend.disabled = fairingOff;
  if (noseFairingSpanVal) noseFairingSpanVal.textContent = `${Math.round(cfg.fairing_span_mm)} mm`;
  if (noseFairingBlendVal) noseFairingBlendVal.textContent = `${Math.round(cfg.fairing_blend_pct)}%`;

  for (const [btn, view] of [
    [btnNoseViewMounted, "mounted"],
    [btnNoseViewOnly, "cone_only"],
    [btnNoseViewRear, "rear_fit"],
  ] as const) {
    if (btn) {
      const act = cfg.view_mode === view;
      btn.classList.toggle("active", act);
      btn.setAttribute("aria-pressed", String(act));
    }
  }
  if (btnNoseCutaway) {
    btnNoseCutaway.classList.toggle("active", cfg.cutaway_mode);
    btnNoseCutaway.setAttribute("aria-pressed", String(cfg.cutaway_mode));
  }

  const radialMode = cfg.wrap_style === "closed" || cfg.wrap_style === "cuff";
  if (noseSlideLabel) {
    noseSlideLabel.textContent = radialMode ? "Blade Slide (Radial)" : "Assembly Slide (Axial)";
  }
  if (noseSlideVal) {
    noseSlideVal.textContent = cfg.assembly_slide_pct <= 0 ? "0% Seated" : `${Math.round(cfg.assembly_slide_pct)}% Open`;
  }
  if (noseLengthVal) noseLengthVal.textContent = `${Math.round(cfg.cone_length_mm)} mm`;
  if (noseSkirtVal) noseSkirtVal.textContent = `${Math.round(cfg.skirt_length_mm)} mm`;
  if (noseWallVal) noseWallVal.textContent = `${cfg.wall_thickness_mm.toFixed(1)} mm`;
  if (noseGapVal) noseGapVal.textContent = `${cfg.blade_clearance_mm.toFixed(1)} mm`;
  if (noseTrefoilTolVal) noseTrefoilTolVal.textContent = `${cfg.trefoil_clearance_mm.toFixed(2)} mm`;

  if (noseSummary) {
    noseSummary.textContent = `${profileLabels[cfg.aero_profile]} · ${wrapLabels[cfg.wrap_style]} · Ø${metrics.hub_diameter_mm.toFixed(0)} mm`;
  }
  if (noseKpiCd) noseKpiCd.textContent = metrics.nose_cd.toFixed(2);
  if (noseKpiBoost) noseKpiBoost.textContent = `+${metrics.root_flow_boost_pct}%`;
  if (noseKpiMass) noseKpiMass.textContent = `${metrics.est_mass_g.toFixed(1)} g`;
  if (noseKpiHardware) noseKpiHardware.textContent = metrics.hardware_label;
  if (noseFitNote) noseFitNote.textContent = metrics.fit_note;

  if (btnExportNoseCuffStl) {
    btnExportNoseCuffStl.style.opacity = cfg.wrap_style === "cuff" ? "1" : "0.72";
    btnExportNoseCuffStl.title =
      cfg.wrap_style === "cuff"
        ? `Export ${bladeCtx.blade_count} Rotating Blade Cuffs as STL`
        : "Export B Rotating Blade Cuffs (wrap style option 3)";
  }

  if (studioMode === "nose") {
    const datumText = `NOSE · ${profileLabels[cfg.aero_profile].toUpperCase()} · ${wrapLabels[cfg.wrap_style].toUpperCase()} · Ø${metrics.hub_diameter_mm.toFixed(0)} mm · ${metrics.hardware_label}`;
    if (hudRotorSpec) hudRotorSpec.textContent = datumText;
    if (atelierHudSpec) atelierHudSpec.textContent = datumText;
  }

  return cfg;
}

function frameNoseCamera(view: NoseConeViewMode) {
  if (view === "mounted") {
    camera.position.set(145, 105, 165);
    controls.target.set(0, 18, 0);
  } else if (view === "cone_only") {
    camera.position.set(108, 82, 128);
    controls.target.set(0, 26, 0);
  } else {
    camera.position.set(88, -112, 108);
    controls.target.set(0, 14, 0);
  }
  controls.update();
}

function buildThreeNoseSubMeshGroup(
  submeshes: NoseConeSubMesh[],
  wireframe: boolean,
  opacity = 1.0,
  translatePerIndex?: (idx: number) => [number, number, number],
): THREE.Group {
  const grp = new THREE.Group();
  const edgeMat = wireframe
    ? null
    : new THREE.LineBasicMaterial({
        color: 0x0f172a,
        transparent: true,
        opacity: 0.22,
      });

  submeshes.forEach((sub, idx) => {
    const geo = buildCleanBladeGeometry(sub.positions, sub.indices, 34);

    const isGhostBody = sub.id.startsWith("ghost-hub-body") || sub.id.startsWith("ghost-hub-trefoil");
    const isMainNose = sub.id === "nose-cone-solid";
    const matOpacity = isGhostBody ? opacity : 1.0;

    let colorHex = sub.color_hex;
    if (isMainNose) {
      // High-contrast studio titanium-graphite in Atelier Daylight, Aerospace Cobalt in Dark
      colorHex = activeUiStyle === "atelier" ? 0x263244 : 0x2563eb;
    }

    const mat: THREE.Material = isMainNose
      ? new THREE.MeshPhysicalMaterial({
          color: colorHex,
          metalness: 0.22,
          roughness: 0.28,
          clearcoat: 0.45,
          clearcoatRoughness: 0.22,
          wireframe,
          side: THREE.FrontSide,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        })
      : new THREE.MeshStandardMaterial({
          color: colorHex,
          metalness: sub.id.includes("bolt") ? 0.58 : isGhostBody ? 0.35 : 0.2,
          roughness: sub.id.includes("bolt") ? 0.26 : isGhostBody ? 0.42 : 0.32,
          wireframe,
          transparent: matOpacity < 0.99,
          opacity: matOpacity,
          side: isGhostBody ? THREE.DoubleSide : THREE.FrontSide,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });

    const mesh = new THREE.Mesh(geo, mat);
    if (translatePerIndex) {
      const [dx, dy, dz] = translatePerIndex(idx);
      mesh.position.set(dx, dy, dz);
    }
    grp.add(mesh);

    if (edgeMat && !isGhostBody) {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 36), edgeMat);
      if (translatePerIndex) {
        const [dx, dy, dz] = translatePerIndex(idx);
        edges.position.set(dx, dy, dz);
      }
      grp.add(edges);
    }
  });
  return grp;
}

function wrapAlignedNoseGroup(content: THREE.Object3D): THREE.Group {
  const outer = new THREE.Group();
  outer.rotation.y = -Math.PI / 2;
  const inner = new THREE.Group();
  inner.rotation.x = -Math.PI / 2;
  inner.add(content);
  outer.add(inner);
  return outer;
}

function buildRadialCuffInstances(
  cuffSubmeshes: NoseConeSubMesh[],
  bladeCount: number,
  effHubDia: number,
  effHubLen: number,
  radialSlideMm: number,
  wireframe: boolean,
): THREE.Group {
  const grp = new THREE.Group();
  if (cuffSubmeshes.length === 0) return grp;
  const proto = cuffSubmeshes[0]!;
  const geo = buildCleanBladeGeometry(proto.positions, proto.indices, 34);
  const mat = new THREE.MeshPhysicalMaterial({
    color: proto.color_hex,
    metalness: 0.24,
    roughness: 0.30,
    clearcoat: 0.35,
    clearcoatRoughness: 0.25,
    wireframe,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const edgeGeo = wireframe ? null : new THREE.EdgesGeometry(geo, 36);
  const edgeMat = wireframe
    ? null
    : new THREE.LineBasicMaterial({
        color: 0x0f172a,
        transparent: true,
        opacity: 0.24,
      });

  const zAxis = new THREE.Vector3(0, 0, 1);
  const rBase = effHubDia * 0.5 - 1.2 + radialSlideMm;
  const zSocket = -effHubLen * 0.5;
  const bCount = Math.max(1, bladeCount);
  for (let k = 0; k < bCount; k++) {
    const ang = (k * 2 * Math.PI) / bCount;
    const dir = new THREE.Vector3(Math.cos(ang), Math.sin(ang), 0);
    const holder = new THREE.Group();
    holder.position.set(dir.x * rBase, dir.y * rBase, zSocket);
    holder.quaternion.setFromUnitVectors(zAxis, dir);
    holder.add(new THREE.Mesh(geo, mat));
    if (edgeGeo && edgeMat) {
      holder.add(new THREE.LineSegments(edgeGeo, edgeMat));
    }
    grp.add(holder);
  }
  return grp;
}

function rebuild3D(design: Design) {
  try {
    updateFabricationStatus(design);
    updateAeroPanel(design);
    const gearCfg = updateGearboxPanelUi();
    const noseCfg = updateNosePanelUi(design);

    if (studioMode !== "nose" && viewMode === "gearbox") {
      const start = performance.now();
      const gearBundle = buildGearboxMeshes(gearCfg);
      const elapsed = performance.now() - start;

      errorBanner.style.display = "none";
      errorBanner.textContent = "";
      viewportHeatmapLegend.classList.remove("visible");
      viewportHeatmapLegend.setAttribute("aria-hidden", "true");

      if (rotorGroup !== null) {
        disposeObject3D(rotorGroup);
        scene.remove(rotorGroup);
      }
      rotorGroup = new THREE.Group();
      rotorGroup.userData.isGearboxGroup = true;

      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x0f172a,
        transparent: true,
        opacity: 0.35,
      });

      // Group submeshes by gear_index (1, 2, 3) so each gear spins around its own shaft axis
      const pivots = new Map<number, THREE.Group>();
      for (const sub of gearBundle.submeshes) {
        let pivot = pivots.get(sub.gear_index);
        if (!pivot) {
          pivot = new THREE.Group();
          // Map gear CAD (x, y, z_height) -> Three.js (x, z_height, -y) so shaft axis is +Y
          pivot.position.set(sub.center_x_mm, sub.base_z_mm, -sub.center_y_mm);
          pivot.userData.isGearPivot = true;
          pivot.userData.spinRatio = sub.spin_ratio;
          pivot.userData.meshPhaseRad = sub.mesh_phase_rad;
          pivot.rotation.y = gearSpinAngleRad * sub.spin_ratio + sub.mesh_phase_rad;
          pivots.set(sub.gear_index, pivot);
          rotorGroup.add(pivot);
        }

        const geo = buildCleanBladeGeometry(sub.positions, sub.indices, 32);
        // Rotate gear local Z height axis onto Three.js +Y vertical axis
        geo.rotateX(-Math.PI / 2);

        const mat = new THREE.MeshStandardMaterial({
          color: sub.color_hex,
          metalness: sub.metalness,
          roughness: sub.roughness,
          wireframe: wireframeMode,
          side: THREE.FrontSide,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.userData.gearIndex = sub.gear_index;
        mesh.userData.submeshId = sub.id;
        mesh.userData.submeshName = sub.label;
        mesh.userData.baseColor = sub.color_hex;
        pivot.add(mesh);

        if (!wireframeMode) {
          const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 34), edgeMat);
          pivot.add(edges);
        }
      }

      if (wireframeMode) {
        edgeMat.dispose();
      }
      scene.add(rotorGroup);
      highlightSelectedGearIn3D(selectedGearIndex);
      updateStats(elapsed, {
        triangle_count: gearBundle.total_triangles,
        volume_mm3: 0,
        span_min_mm: 0,
        span_max_mm: gearBundle.metrics.total_span_width_mm,
      });
      return;
    }

    const start = performance.now();
    const overridesJson = buildFabricationOverridesJson();
    const data = build_mesh(JSON.stringify(design), overridesJson);
    const elapsed = performance.now() - start;

    let posCopy: Float32Array;
    let idxCopy: Uint32Array;
    let tubeAxis: Float64Array | null;
    let meshStats: {
      triangle_count: number;
      volume_mm3: number;
      span_min_mm: number;
      span_max_mm: number;
    };
    try {
      posCopy = new Float32Array(data.positions as Float32Array);
      idxCopy = new Uint32Array(data.indices as Uint32Array);
      const rawAxis = data.tube_axis as Float64Array | undefined;
      tubeAxis = rawAxis && rawAxis.length >= 7 ? new Float64Array(rawAxis) : null;
      meshStats = {
        triangle_count: data.triangle_count,
        volume_mm3: data.volume_mm3,
        span_min_mm: data.span_min_mm,
        span_max_mm: data.span_max_mm,
      };
    } finally {
      data.free();
    }

    const stationRows = resolveStationsPreview(design);
    const rootChord = stationRows[0]?.effective_chord_mm ?? 70;
    const pivotX = design.rotor.pitch_axis_ratio * rootChord;
    const pivotShift = -pivotX;
    const baseAngle = bladeFlipped ? Math.PI : 0;
    const rotZRad = baseAngle + (collectivePitchDeg * Math.PI) / 180;
    const rootCoreY = tubeAxis && tubeAxis.length >= 7 ? tubeAxis[1]! : 0;
    const hubYOffset = bladeFlipped ? -rootCoreY : rootCoreY;

    const effNoseHubLen =
      noseCfg.hub_fit_mode === "kidwind4_lockrev4"
        ? 20
        : Math.max(10, design.hub.length_mm);
    latestRawBladeMesh = {
      positions: posCopy,
      indices: idxCopy,
      pivotShift,
      rotZRad,
      hubYOffset,
    };
    latestNoseBladeMeshInput = buildNoseBladeMeshInputForConfig(design, noseCfg);

    if (studioMode === "nose" && noseCfg.view_mode !== "mounted") {
      const csStart = performance.now();
      const bladeCtx = getNoseConeBladeContext(design, latestNoseBladeMeshInput);
      const noseBundle = buildNoseConeMeshes(noseCfg, bladeCtx);
      const totalElapsed = elapsed + (performance.now() - csStart);
      updateNosePanelUi(design, noseBundle.metrics);

      errorBanner.style.display = "none";
      errorBanner.textContent = "";
      viewportHeatmapLegend.classList.remove("visible");
      viewportHeatmapLegend.setAttribute("aria-hidden", "true");

      if (rotorGroup !== null) {
        disposeObject3D(rotorGroup);
        scene.remove(rotorGroup);
      }
      rotorGroup = new THREE.Group();
      rotorGroup.userData.isNoseGroup = true;

      const slideRaw = noseCfg.assembly_slide_pct / 100;
      const slideRear = noseCfg.view_mode === "rear_fit" && slideRaw === 0 ? 0.62 : slideRaw;
      const hubFrontY = effNoseHubLen / 2 + hubYOffset;
      const bCount = Math.max(1, bladeCtx.blade_count);
      const effHubDia =
        noseCfg.hub_fit_mode === "kidwind4_lockrev4"
          ? noseCfg.hub_diameter_mm
          : Math.max(24, design.hub.diameter_mm);
      const cuffSlideMm = slideRaw * 65;

      if (noseCfg.view_mode === "cone_only") {
        const coneGrp = buildThreeNoseSubMeshGroup(noseBundle.submeshes, wireframeMode);
        const alignedCone = wrapAlignedNoseGroup(coneGrp);
        alignedCone.position.y = 0;
        rotorGroup.add(alignedCone);

        if (noseBundle.cuff_submeshes.length > 0) {
          const cuffGrp = buildRadialCuffInstances(
            noseBundle.cuff_submeshes,
            bCount,
            effHubDia,
            effNoseHubLen,
            cuffSlideMm,
            wireframeMode,
          );
          const alignedCuffs = wrapAlignedNoseGroup(cuffGrp);
          alignedCuffs.position.y = 0;
          rotorGroup.add(alignedCuffs);
        }
      } else {
        const hubGrp = buildThreeNoseSubMeshGroup(noseBundle.ghost_hub_submeshes, wireframeMode, 0.45);
        const alignedHub = wrapAlignedNoseGroup(hubGrp);
        alignedHub.position.y = hubFrontY;
        rotorGroup.add(alignedHub);

        const axialSep =
          noseCfg.wrap_style === "closed" || noseCfg.wrap_style === "cuff"
            ? slideRear * 48
            : slideRear * 58;
        const coneGrp = buildThreeNoseSubMeshGroup(noseBundle.submeshes, wireframeMode);
        const alignedCone = wrapAlignedNoseGroup(coneGrp);
        alignedCone.position.y = hubFrontY + axialSep;
        rotorGroup.add(alignedCone);

        if (noseBundle.cuff_submeshes.length > 0) {
          const cuffGrp = buildRadialCuffInstances(
            noseBundle.cuff_submeshes,
            bCount,
            effHubDia,
            effNoseHubLen,
            cuffSlideMm,
            wireframeMode,
          );
          const alignedCuffs = wrapAlignedNoseGroup(cuffGrp);
          alignedCuffs.position.y = hubFrontY + axialSep;
          rotorGroup.add(alignedCuffs);
        }
      }

      scene.add(rotorGroup);
      updateStats(totalElapsed, {
        triangle_count: noseBundle.metrics.total_triangles,
        volume_mm3: Math.round(noseBundle.metrics.volume_cm3 * 1000),
        span_min_mm: -noseBundle.metrics.skirt_length_mm,
        span_max_mm: noseCfg.cone_length_mm,
      });
      return;
    }

    if (rotorGroup !== null) {
      disposeObject3D(rotorGroup);
      scene.remove(rotorGroup);
    }
    rotorGroup = new THREE.Group();

    const bladeGeo = buildCleanBladeGeometry(posCopy, idxCopy, 32);
    const posAttr = bladeGeo.getAttribute("position") as THREE.BufferAttribute;
    const edgeGeo = !wireframeMode ? new THREE.EdgesGeometry(bladeGeo, 32) : null;
    const edgeMat = !wireframeMode
      ? new THREE.LineBasicMaterial({
          color: 0x0f172a,
          transparent: true,
          opacity: activeUiStyle === "atelier" ? 0.36 : 0.30,
        })
      : null;

    const holeEnabled = inputSparHoleEnabled.checked;
    const showRod = holeEnabled && inputSparShowRod.checked;

    const hmMode = (selectHeatmapMode.value || "segment") as HeatmapMode;
    const useHeatmap = hmMode !== "segment";
    if (useHeatmap) {
      const normAttr = bladeGeo.getAttribute("normal") as THREE.BufferAttribute | null;
      const hm = computeVertexHeatmapColors(
        posAttr.array as ArrayLike<number>,
        design,
        latestBundleB,
        latestStructuralReport,
        hmMode,
        normAttr ? normAttr.array : undefined,
        collectivePitchDeg,
      );
      bladeGeo.setAttribute("color", new THREE.BufferAttribute(hm.colors, 3));
      viewportHeatmapLegend.classList.add("visible");
      viewportHeatmapLegend.setAttribute("aria-hidden", "false");
      heatmapLegendTitle.textContent = hm.title;
      heatmapLegendMin.textContent = hm.minLabel;
      heatmapLegendBar.style.background = hm.gradientCss;
      heatmapLegendMax.textContent = hm.maxLabel;
    } else {
      viewportHeatmapLegend.classList.remove("visible");
      viewportHeatmapLegend.setAttribute("aria-hidden", "true");
    }

    const bladeMaterial = new THREE.MeshPhysicalMaterial({
      color: useHeatmap ? 0xffffff : activeUiStyle === "atelier" ? 0x2563eb : 0x60a5fa,
      vertexColors: useHeatmap,
      metalness: 0.18,
      roughness: 0.30,
      clearcoat: 0.38,
      clearcoatRoughness: 0.24,
      wireframe: wireframeMode,
      transparent: showRod,
      opacity: showRod ? 0.86 : 1.0,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    const axisPoints = stationRows.map(
      (r) =>
        new THREE.Vector3(
          design.rotor.pitch_axis_ratio * r.effective_chord_mm,
          0,
          r.radius_mm,
        ),
    );
    const lineGeo = new THREE.BufferGeometry().setFromPoints(axisPoints);
    const lineMat = new THREE.LineBasicMaterial({
      color: activeUiStyle === "atelier" ? 0xe8451e : 0xf59e0b,
    });

    const holeDia = Math.max(0.5, Number.parseFloat(inputSparHoleDiameter.value) || 5.0);
    const holeDepth = Math.max(5, Number.parseFloat(inputSparHoleDepth.value) || 240);
    const holeOx = Number.parseFloat(inputSparHoleOffsetX.value) || 0;
    const holeOy = Number.parseFloat(inputSparHoleOffsetY.value) || 0;

    // Hoist shared spar rod geometry & material outside the per-blade loop
    let sharedRodGeo: THREE.CylinderGeometry | null = null;
    let sharedRodMat: THREE.MeshStandardMaterial | null = null;
    let sharedRodMid: THREE.Vector3 | null = null;
    let sharedRodQuat: THREE.Quaternion | null = null;
    if (showRod) {
      const stubOutMm = 18;
      const startPt =
        tubeAxis && tubeAxis.length >= 7
          ? new THREE.Vector3(tubeAxis[0]! + pivotShift, tubeAxis[1]!, tubeAxis[2]!)
          : new THREE.Vector3(pivotX + holeOx + pivotShift, holeOy, design.rotor.hub_radius_mm);
      const endPt =
        tubeAxis && tubeAxis.length >= 7
          ? new THREE.Vector3(tubeAxis[3]! + pivotShift, tubeAxis[4]!, tubeAxis[5]!)
          : new THREE.Vector3(
              pivotX + holeOx + pivotShift,
              holeOy,
              design.rotor.hub_radius_mm + holeDepth,
            );
      const effRodRadius =
        tubeAxis && tubeAxis.length >= 7
          ? Math.max(0.4, tubeAxis[6]! * 0.94)
          : Math.max(0.5, holeDia * 0.48);

      const dir = new THREE.Vector3().subVectors(endPt, startPt);
      const dirUnit = dir.length() > 1e-6 ? dir.clone().normalize() : new THREE.Vector3(0, 0, 1);
      const rodStart = startPt.clone().addScaledVector(dirUnit, -stubOutMm);
      const totalRodLen = rodStart.distanceTo(endPt);
      sharedRodMid = new THREE.Vector3().addVectors(rodStart, endPt).multiplyScalar(0.5);
      sharedRodQuat = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        dirUnit,
      );
      sharedRodGeo = new THREE.CylinderGeometry(effRodRadius, effRodRadius, totalRodLen, 28);
      sharedRodMat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        metalness: 0.65,
        roughness: 0.25,
      });
    }

    const activeFinMode = getActiveSupportFinMode();
    let sharedFinsGeo: THREE.BufferGeometry | null = null;
    let sharedFinsMat: THREE.MeshStandardMaterial | null = null;
    let sharedFinsEdgeGeo: THREE.EdgesGeometry | null = null;
    let sharedFinsEdgeMat: THREE.LineBasicMaterial | null = null;
    let sharedTinesGeo: THREE.BufferGeometry | null = null;
    let sharedTinesMat: THREE.MeshStandardMaterial | null = null;
    if (activeFinMode !== "off") {
      const finData = build_support_fins(JSON.stringify(design), overridesJson);
      try {
        const finRep = JSON.parse(finData.report_json) as {
          fin_count: number;
          tine_count: number;
          segment_count: number;
          estimated_mass_g: number;
          warnings: string[];
        };
        const modeLabelMap: Record<SupportFinMode, string> = {
          off: "Off",
          both: "Both (4-Fin)",
          edges: "Edges (LE+TE)",
          faces: "Faces",
        };
        const warnNote = finRep.warnings.length > 0 ? ` · ${finRep.warnings[0]}` : "";
        supportFinsStatus.textContent = `${modeLabelMap[activeFinMode]} · ${finRep.fin_count} fins · ${finRep.tine_count} tines · +${finRep.estimated_mass_g.toFixed(1)} g PLA (STL, 3MF & Joint STEP)${warnNote}`;
        supportFinsStatus.classList.toggle("ok", finRep.fin_count > 0 && finRep.warnings.length === 0);
        supportFinsStatus.classList.toggle("warn", finRep.fin_count === 0 || finRep.warnings.length > 0);
        if (viewMode === "single" && inputSupportFinsShow3d.checked) {
          const fPos = new Float32Array(finData.fins_positions as Float32Array);
          const fIdx = new Uint32Array(finData.fins_indices as Uint32Array);
          if (fPos.length > 0 && fIdx.length > 0) {
            sharedFinsGeo = buildCleanBladeGeometry(fPos, fIdx, 32);
            sharedFinsMat = new THREE.MeshStandardMaterial({
              color: activeUiStyle === "atelier" ? 0xd97706 : 0xf59e0b,
              roughness: 0.42,
              metalness: 0.08,
              wireframe: wireframeMode,
              side: THREE.DoubleSide,
            });
            if (!wireframeMode) {
              sharedFinsEdgeGeo = new THREE.EdgesGeometry(sharedFinsGeo, 34);
              sharedFinsEdgeMat = new THREE.LineBasicMaterial({
                color: 0x78350f,
                transparent: true,
                opacity: 0.35,
              });
            }
          }
          const tPos = new Float32Array(finData.tines_positions as Float32Array);
          const tIdx = new Uint32Array(finData.tines_indices as Uint32Array);
          if (tPos.length > 0 && tIdx.length > 0) {
            sharedTinesGeo = buildCleanBladeGeometry(tPos, tIdx, 32);
            sharedTinesMat = new THREE.MeshStandardMaterial({
              color: activeUiStyle === "atelier" ? 0xdc2626 : 0xef4444,
              roughness: 0.35,
              metalness: 0.06,
              wireframe: wireframeMode,
              side: THREE.DoubleSide,
            });
          }
        }
      } finally {
        finData.free();
      }
    } else {
      supportFinsStatus.textContent = "Support fins off — enable for tall upright prints";
      supportFinsStatus.classList.remove("ok", "warn");
    }

    const count = viewMode === "rotor" ? Math.max(1, design.rotor.blade_count) : 1;
    for (let i = 0; i < count; i++) {
      const branch = new THREE.Group();
      branch.userData.isBladeBranch = true;
      const inner = new THREE.Group();
      const baseAngle = bladeFlipped ? Math.PI : 0;
      inner.rotation.z = baseAngle + (collectivePitchDeg * Math.PI) / 180;

      const bladeMesh = new THREE.Mesh(bladeGeo, bladeMaterial);
      bladeMesh.position.x = pivotShift;
      inner.add(bladeMesh);

      if (edgeGeo && edgeMat) {
        const edgeLines = new THREE.LineSegments(edgeGeo, edgeMat);
        edgeLines.position.x = pivotShift;
        inner.add(edgeLines);
      }

      const axisLine = new THREE.Line(lineGeo, lineMat);
      axisLine.position.x = pivotShift;
      inner.add(axisLine);

      if (sharedRodGeo && sharedRodMat && sharedRodMid && sharedRodQuat) {
        const rodMesh = new THREE.Mesh(sharedRodGeo, sharedRodMat);
        rodMesh.position.copy(sharedRodMid);
        rodMesh.quaternion.copy(sharedRodQuat);
        inner.add(rodMesh);
      }

      if (sharedFinsGeo && sharedFinsMat) {
        const finsMesh = new THREE.Mesh(sharedFinsGeo, sharedFinsMat);
        finsMesh.position.x = pivotShift;
        inner.add(finsMesh);
        if (sharedFinsEdgeGeo && sharedFinsEdgeMat) {
          const finEdges = new THREE.LineSegments(sharedFinsEdgeGeo, sharedFinsEdgeMat);
          finEdges.position.x = pivotShift;
          inner.add(finEdges);
        }
      }

      if (sharedTinesGeo && sharedTinesMat) {
        const tinesMesh = new THREE.Mesh(sharedTinesGeo, sharedTinesMat);
        tinesMesh.position.x = pivotShift;
        inner.add(tinesMesh);
      }

      branch.add(inner);

      if (viewMode === "rotor") {
        const angle = (2 * Math.PI * i) / count;
        branch.rotation.y = angle;
        if (studioMode === "nose") {
          const baseRadialFit =
            noseCfg.hub_fit_mode === "kidwind4_lockrev4"
              ? Math.min(0, noseCfg.hub_diameter_mm * 0.5 - design.rotor.hub_radius_mm)
              : 0;
          const radialSlide =
            noseCfg.wrap_style === "closed" || noseCfg.wrap_style === "cuff"
              ? (noseCfg.assembly_slide_pct / 100) * 65
              : 0;
          const rShift = baseRadialFit + radialSlide;
          if (Math.abs(rShift) > 1e-4) {
            branch.position.set(Math.sin(angle) * rShift, 0, Math.cos(angle) * rShift);
          }
        }
      }
      rotorGroup.add(branch);
    }

    if (viewMode === "rotor") {
      const bladeCtx = getNoseConeBladeContext(design, latestNoseBladeMeshInput);

      if (studioMode === "nose") {
        const effHubLen = effNoseHubLen;
        const hubFrontY = effHubLen / 2 + hubYOffset;
        const noseBundle = buildNoseConeMeshes(noseCfg, bladeCtx);
        updateNosePanelUi(design, noseBundle.metrics);

        const ghostGrp = buildThreeNoseSubMeshGroup(noseBundle.ghost_hub_submeshes, wireframeMode, 0.85);
        const alignedGhost = wrapAlignedNoseGroup(ghostGrp);
        alignedGhost.position.y = hubFrontY;
        rotorGroup.add(alignedGhost);

        const slideFrac = noseCfg.assembly_slide_pct / 100;
        const axialSlideMm =
          noseCfg.wrap_style === "saddle" || noseCfg.wrap_style === "flush" ? slideFrac * 58 : 0;
        const radialSlideMm =
          noseCfg.wrap_style === "closed" || noseCfg.wrap_style === "cuff" ? slideFrac * 65 : 0;

        const coneGrp = buildThreeNoseSubMeshGroup(noseBundle.submeshes, wireframeMode);
        const alignedCone = wrapAlignedNoseGroup(coneGrp);
        alignedCone.position.y = hubFrontY + axialSlideMm;
        rotorGroup.add(alignedCone);

        if (noseBundle.cuff_submeshes.length > 0) {
          const bCount = Math.max(1, bladeCtx.blade_count);
          const effHubDia =
            noseCfg.hub_fit_mode === "kidwind4_lockrev4"
              ? noseCfg.hub_diameter_mm
              : design.hub.diameter_mm;
          const cuffGrp = buildRadialCuffInstances(
            noseBundle.cuff_submeshes,
            bCount,
            effHubDia,
            effHubLen,
            radialSlideMm,
            wireframeMode,
          );
          const alignedCuffs = wrapAlignedNoseGroup(cuffGrp);
          alignedCuffs.position.y = hubFrontY;
          rotorGroup.add(alignedCuffs);
        }
        rotorGroup.userData.isNoseGroup = true;
      } else {
        const hubOuterR = Math.max(12, design.hub.diameter_mm / 2);
        const hubInnerR = Math.max(2, Math.min(hubOuterR - 2, design.hub.bore_diameter_mm / 2));
        const hubLen = Math.max(10, design.hub.length_mm);

        const hubShape = new THREE.Shape();
        hubShape.absarc(0, 0, hubOuterR, 0, Math.PI * 2, false);
        const boreHole = new THREE.Path();
        boreHole.absarc(0, 0, hubInnerR, 0, Math.PI * 2, true);
        hubShape.holes.push(boreHole);

        const hubGeo = new THREE.ExtrudeGeometry(hubShape, {
          depth: hubLen,
          bevelEnabled: false,
          curveSegments: 64,
        });
        hubGeo.rotateX(Math.PI / 2);
        hubGeo.translate(0, hubLen / 2 + hubYOffset, 0);

        const hubMat = new THREE.MeshStandardMaterial({
          color: activeUiStyle === "atelier" ? 0x334155 : 0x64748b,
          metalness: 0.45,
          roughness: 0.35,
          wireframe: wireframeMode,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
        const hubMesh = new THREE.Mesh(hubGeo, hubMat);
        rotorGroup.add(hubMesh);
        if (edgeMat) {
          const hubEdges = new THREE.LineSegments(
            new THREE.EdgesGeometry(hubGeo, 32),
            edgeMat,
          );
          rotorGroup.add(hubEdges);
        }

        if (noseCfg.enabled) {
          const autoSkirtMm = Math.max(
            noseCfg.skirt_length_mm,
            Math.min(hubLen, Math.round(hubLen * 0.5 + 14)),
          );
          const rotorMatchedCfg: NoseConeConfig = {
            ...noseCfg,
            hub_fit_mode:
              Math.abs(hubOuterR * 2 - 60) > 1 || Math.abs(hubLen - 20) > 1
                ? "match_design"
                : noseCfg.hub_fit_mode,
            skirt_length_mm: autoSkirtMm,
            cutaway_mode: false,
            assembly_slide_pct: 0,
          };
          const mountedCtx: NoseConeBladeContext = {
            ...getNoseConeBladeContext(design, buildNoseBladeMeshInputForConfig(design, rotorMatchedCfg)),
            hub_diameter_mm: hubOuterR * 2,
          };
          const noseBundle = buildNoseConeMeshes(rotorMatchedCfg, mountedCtx);
          const noseGrp = buildThreeNoseSubMeshGroup(noseBundle.submeshes, wireframeMode);
          const alignedNose = wrapAlignedNoseGroup(noseGrp);
          alignedNose.position.y = hubLen / 2 + hubYOffset;
          rotorGroup.add(alignedNose);

          if (noseBundle.cuff_submeshes.length > 0) {
            const cuffGrp = buildRadialCuffInstances(
              noseBundle.cuff_submeshes,
              mountedCtx.blade_count,
              hubOuterR * 2,
              hubLen,
              0,
              wireframeMode,
            );
            const alignedCuffs = wrapAlignedNoseGroup(cuffGrp);
            alignedCuffs.position.y = hubLen / 2 + hubYOffset;
            rotorGroup.add(alignedCuffs);
          }
        }
      }
    }

    scene.add(rotorGroup);
    applyMeshChordOffset();
    syncExportMenuLabels();

    updateStats(elapsed, meshStats);
  } catch (err) {
    errorBanner.style.display = "block";
    errorBanner.textContent = String(err);
  }
}

function syncGearQuickButtons(gearRatio: number) {
  for (const [btn, val] of [
    [btnGear1, 1.0],
    [btnGear2, 2.0],
    [btnGear3, 3.0],
    [btnGear4, 4.0],
    [btnGear8, 8.0],
    [btnGear12, 12.0],
    [btnGear25, 25.0],
  ] as const) {
    if (btn) {
      btn.classList.toggle("active", Math.abs(gearRatio - val) < 0.04);
    }
  }
}

function getActiveKidwindRuleset(): KidwindRulesetKey {
  return selectGenKidwindRuleSet?.value === "asia_2026_vesvl" ? "asia_2026_vesvl" : "us_30ohm";
}

function syncKidwindRulesUiState() {
  const rulesOn = Boolean(inputGenKidwindRules?.checked);
  const ruleSet = getActiveKidwindRuleset();
  const usFixed = rulesOn && ruleSet === "us_30ohm";
  const asiaVesvl = rulesOn && ruleSet === "asia_2026_vesvl";
  const presetKey = (selectGenPreset?.value || "low_rpm_pmg") as GeneratorPresetKey;
  const lockMotorFields = rulesOn && isKidwindGeneratorPreset(presetKey);
  if (selectGenKidwindRuleSet) {
    selectGenKidwindRuleSet.style.display = rulesOn ? "" : "none";
  }
  if (labelGenKidwindRules) {
    labelGenKidwindRules.textContent = rulesOn ? "KidWind Rules" : "KidWind Rules (US / Asia)";
  }
  if (inputGenRLoad) {
    if (usFixed) {
      inputGenRLoad.value = String(KIDWIND_OFFICIAL_RULES.fixed_load_ohm);
      inputGenRLoad.min = "0.1";
      inputGenRLoad.max = "200";
      inputGenRLoad.step = "0.25";
      inputGenRLoad.disabled = true;
      inputGenRLoad.title =
        "Locked at 30 Ω by US KidWind Generator Division rules (Vernier Go Direct Energy Sensor)";
    } else if (asiaVesvl) {
      inputGenRLoad.disabled = false;
      inputGenRLoad.min = String(KIDWIND_ASIA_2026_RULES.min_load_ohm);
      inputGenRLoad.max = String(KIDWIND_ASIA_2026_RULES.max_load_ohm);
      inputGenRLoad.step = "1";
      const curLoad = Number.parseFloat(inputGenRLoad.value);
      if (
        !Number.isFinite(curLoad) ||
        curLoad < KIDWIND_ASIA_2026_RULES.min_load_ohm ||
        curLoad > KIDWIND_ASIA_2026_RULES.max_load_ohm
      ) {
        inputGenRLoad.value = String(
          Math.min(
            KIDWIND_ASIA_2026_RULES.max_load_ohm,
            Math.max(KIDWIND_ASIA_2026_RULES.min_load_ohm, Number.isFinite(curLoad) ? Math.round(curLoad) : 55),
          ),
        );
      }
      inputGenRLoad.title =
        "Vernier Variable Load VES-VL (2–200 Ω; reset to 2 Ω pre-run, ≤10 V, ≤0.3 A)";
    } else {
      inputGenRLoad.disabled = false;
      inputGenRLoad.min = "0.1";
      inputGenRLoad.max = "200";
      inputGenRLoad.step = "0.25";
      inputGenRLoad.title = "External resistive load in Ohms (Ω)";
    }
  }
  if (inputGenKv) {
    inputGenKv.disabled = lockMotorFields;
    inputGenKv.title = lockMotorFields
      ? asiaVesvl
        ? "Locked to organizer-supplied KidWind Asia 2026 KW-GEN3 Kv (366 RPM/V)"
        : "Locked to stock KidWind generator Kv under KidWind Generator Division rules"
      : "";
  }
  if (inputGenRInt) {
    inputGenRInt.disabled = lockMotorFields;
    inputGenRInt.title = lockMotorFields
      ? asiaVesvl
        ? "Locked to organizer-supplied KidWind Asia 2026 KW-GEN3 R_int (40.1 Ω)"
        : "Locked to stock KidWind generator R_int under KidWind Generator Division rules"
      : "";
  }
  if (btnMaxOutDrivetrain) {
    btnMaxOutDrivetrain.textContent = usFixed
      ? "Max Out Gear (30 Ω)"
      : asiaVesvl
        ? "Max Out (VES-VL)"
        : "Max Out Gear & Load";
  }
  if (btnMatchLoadOnly) {
    btnMatchLoadOnly.disabled = usFixed;
    btnMatchLoadOnly.title = usFixed
      ? "Load R is fixed at 30 Ω under US KidWind Generator Division rules"
      : asiaVesvl
        ? "Optimize VES-VL load resistance (2–200 Ω) within ≤10 V / ≤0.3 A at current gear"
        : "Set Load R to optimal match at current gear ratio";
  }
}

function updateAeroPanel(design: Design) {
  try {
    const kidwindRules = Boolean(inputGenKidwindRules?.checked);
    const ruleSet = getActiveKidwindRuleset();
    const kv = Number.parseFloat(inputGenKv.value) || 35;
    const rInt = Number.parseFloat(inputGenRInt.value) || 0.8;
    const gearRatio = Math.max(0.25, Number.parseFloat(inputGenGearRatio.value) || 1.0);
    const rawRLoad = Math.max(0.1, Number.parseFloat(inputGenRLoad.value) || 5.0);
    const rLoad =
      kidwindRules && ruleSet === "us_30ohm"
        ? KIDWIND_OFFICIAL_RULES.fixed_load_ohm
        : kidwindRules && ruleSet === "asia_2026_vesvl"
          ? Math.min(
              KIDWIND_ASIA_2026_RULES.max_load_ohm,
              Math.max(KIDWIND_ASIA_2026_RULES.min_load_ohm, rawRLoad),
            )
          : rawRLoad;
    const presetKey = (selectGenPreset?.value || "low_rpm_pmg") as GeneratorPresetKey;
    const presetI0 = GENERATOR_PRESETS[presetKey]?.no_load_current_a ?? 0.05;
    syncGearQuickButtons(gearRatio);

    const rawJson = simulate_aero(
      JSON.stringify(design),
      JSON.stringify({
        pitch_deg: collectivePitchDeg,
        tsr_min: 1.5,
        tsr_max: 9.0,
        tsr_steps: 16,
        generator_kv: kv,
        generator_r_int: rInt,
        generator_r_load: rLoad,
        generator_gear_ratio: gearRatio,
        generator_i0: presetI0,
      }),
    );
    const bundle = JSON.parse(rawJson) as AeroSimulationBundle;
    latestBundleB = bundle;

    const betzLimit = 16.0 / 27.0;
    const betzPct = Math.min(100, Math.max(0, (bundle.design_point.cp / betzLimit) * 100));
    aeroSummary.textContent = `Cp ${bundle.design_point.cp.toFixed(3)}  P ${bundle.design_point.power_w.toFixed(0)} W`;
    if (bemSecMeta) {
      bemSecMeta.textContent = `Pk ${bundle.peak_cp.toFixed(3)} @λ${bundle.peak_tsr.toFixed(1)}`;
    }
    kpiCp.textContent = bundle.design_point.cp.toFixed(3);
    if (kpiBetzPct) {
      kpiBetzPct.textContent = `${betzPct.toFixed(0)}% Betz`;
    }
    if (kpiBetzBar) {
      kpiBetzBar.style.width = `${betzPct.toFixed(1)}%`;
    }
    kpiPeakCp.textContent = `${bundle.peak_cp.toFixed(2)} @λ${bundle.peak_tsr.toFixed(1)}`;
    kpiPower.textContent = `${bundle.design_point.power_w.toFixed(1)} W`;
    if (atelierHudCp) {
      atelierHudCp.textContent = bundle.design_point.cp.toFixed(2);
    }
    if (atelierHudPower) {
      atelierHudPower.textContent = `${bundle.design_point.power_w.toFixed(0)} W`;
    }
    if (
      optStatusEl &&
      (!optStatusEl.textContent || optStatusEl.textContent.startsWith("Ready"))
    ) {
      optStatusEl.textContent = `Ready — peak Cp ${bundle.peak_cp.toFixed(3)} @ λ ${bundle.peak_tsr.toFixed(1)}`;
    }

    if (bundle.generator_match) {
      const gm = bundle.generator_match;
      const st = gm.generator;
      const stalled = Boolean(gm.stalled);
      const genRpm = stalled ? 0 : (st.generator_rpm ?? st.rotor_rpm * gearRatio);
      if (stalled) {
        kpiGenElec.textContent = "0.0 W";
        kpiGenElec.title = "Stalled — generator braking torque exceeds rotor torque";
        genSummary.textContent = `STALLED (0 RPM · ${gearRatio.toFixed(2)}:1) / V=0.0 V / I=0.00 A / P=0.0 W — lower gear ratio or raise Load R`;
      } else {
        kpiGenElec.textContent = `${st.electrical_power_w.toFixed(1)} W`;
        kpiGenElec.title = `${st.terminal_voltage_v.toFixed(1)} V · ${st.current_a.toFixed(2)} A · η ${(st.efficiency * 100).toFixed(0)}%`;
        genSummary.textContent = `Rotor ${st.rotor_rpm.toFixed(0)} RPM · Gen ${genRpm.toFixed(0)} RPM (${gearRatio.toFixed(2)}:1, λ=${gm.tip_speed_ratio.toFixed(
          2,
        )}) / V=${st.terminal_voltage_v.toFixed(1)} V / I=${st.current_a.toFixed(
          2,
        )} A / P=${st.electrical_power_w.toFixed(1)} W (η=${(st.efficiency * 100).toFixed(
          0,
        )}%)`;
      }
    } else {
      kpiGenElec.textContent = "–";
      kpiGenElec.title = "";
      genSummary.textContent = "Gen: uncoupled";
    }

    // Drivetrain & Load Max-Out Solver ("How to Max Out")
    const maxOut = optimizeGeneratorAndGearbox(design, bundle, {
      kv,
      r_int: rInt,
      r_load: rLoad,
      gear_ratio: gearRatio,
      i0: presetI0,
      kidwind_rules: kidwindRules,
      kidwind_ruleset: ruleSet,
    });
    latestMaxOutReport = maxOut;
    if (genOptTarget) {
      genOptTarget.textContent = `${maxOut.opt_gear_ratio.toFixed(1)}:1 · ${maxOut.opt_r_load_ohm.toFixed(0)}Ω (${maxOut.opt_elec_power_w.toFixed(1)}W)`;
    }
    if (genRegimeBadge) {
      if (maxOut.current_over_voltage || maxOut.current_over_current || maxOut.current_over_radius) {
        genRegimeBadge.textContent = maxOut.compliance_note;
        genRegimeBadge.classList.toggle("ok", false);
        genRegimeBadge.classList.toggle("warn", false);
        genRegimeBadge.classList.toggle("crit", true);
      } else {
        const gainTag =
          maxOut.gain_power_w >= 0.15
            ? ` — Max-Out adds +${maxOut.gain_power_w.toFixed(1)} W (+${maxOut.gain_pct.toFixed(0)}%)`
            : maxOut.current_stalled
              ? " — Wind too weak or load too heavy to turn"
              : " — Drivetrain at peak output";
        const ruleTag =
          kidwindRules && maxOut.compliance_note ? ` · ${maxOut.compliance_note}` : "";
        genRegimeBadge.textContent = `${maxOut.regime_label}${gainTag}${ruleTag}`;
        genRegimeBadge.classList.toggle("ok", maxOut.regime === "optimal_band");
        genRegimeBadge.classList.toggle("warn", maxOut.regime === "overspeed_underload");
        genRegimeBadge.classList.toggle("crit", maxOut.regime === "stalled_overload");
      }
    }
    if (genMaxoutGuide) {
      genMaxoutGuide.textContent = maxOut.how_to_max_out_steps.join("\n");
    }

    // Feature #4: Multi-Wind-Speed Power Curve (2–18 m/s), Cut-In & Weibull AEP
    const siteAvgWind = Number.parseFloat(inputSiteAvgWind.value) || 5.5;
    const aepReport = evaluateWindSpeedCurveAndAep(
      design,
      bundle,
      { kv, r_int: rInt, r_load: rLoad, gear_ratio: gearRatio },
      siteAvgWind,
    );
    latestAepReport = aepReport;
    aepCutinBadge.textContent = `Cut-in ${aepReport.cut_in_mps.toFixed(1)} m/s`;
    kpiAepKwh.textContent = `${aepReport.aep_kwh_yr.toFixed(0)} kWh/yr`;
    windPowerSvg.innerHTML = renderWindPowerCurveSvgMarkup(aepReport, activeUiStyle);
    aepSummary.textContent = `Rated @12 m/s: ${aepReport.rated_elec_power_w.toFixed(
      0,
    )} W elec (${aepReport.rated_mech_power_w.toFixed(
      0,
    )} W mech) / CF ${aepReport.capacity_factor_pct.toFixed(1)}% @ V_avg=${aepReport.site_avg_wind_mps.toFixed(
      1,
    )} m/s`;

    // Feature #1: Structural & Root-Bending Mechanics + CF Spar Safety Factor
    const matKey = (selectStructMaterial.value || "petg") as StructuralMaterialKey;
    const structReport = evaluateStructuralMechanics(
      design,
      bundle,
      readCurrentFabricationSnapshot(),
      matKey,
    );
    latestStructuralReport = structReport;
    structRootMoment.textContent =
      structReport.split_moment_nm > 0
        ? `${structReport.root_moment_nm.toFixed(2)} / ${structReport.split_moment_nm.toFixed(2)} N·m`
        : `${structReport.root_moment_nm.toFixed(2)} N·m`;
    structTipDefl.textContent = `${structReport.tip_deflection_mm.toFixed(1)} mm (${structReport.tip_deflection_pct.toFixed(1)}%)`;
    const rSfStr =
      structReport.root_safety_factor >= 50
        ? ">50×"
        : `${structReport.root_safety_factor.toFixed(1)}×`;
    const jSfStr =
      structReport.joint_safety_factor >= 50
        ? ">50×"
        : `${structReport.joint_safety_factor.toFixed(1)}×`;
    structSf.textContent = `${rSfStr} / ${jSfStr}`;
    if (structSecMeta) {
      structSecMeta.textContent = `SF ${rSfStr}`;
    }
    structMassPull.textContent = `${structReport.blade_mass_g.toFixed(0)} g / ${structReport.centrifugal_root_n.toFixed(1)} N`;
    structStatus.textContent = `[${structReport.status.toUpperCase()}] Peak shell σ=${structReport.max_shell_stress_mpa.toFixed(
      1,
    )} MPa — ${structReport.recommendation}`;
    structStatus.classList.toggle("ok", structReport.status === "safe");
    structStatus.classList.toggle("warn", structReport.status === "caution");
    structStatus.classList.toggle("crit", structReport.status === "critical");

    const expPoints = parseExperimentalDataLog(
      inputExpData.value,
      design.rotor.radius_mm,
      design.rotor.wind_speed_mps,
    );
    const fit = evaluateExperimentalFit(bundle.sweep, expPoints);
    if (expSecMeta) {
      expSecMeta.textContent = `${fit.count} pts`;
    }
    if (fit.count > 0) {
      expFitSummary.textContent = `Exp log: ${fit.count} pts / RMSE ΔCp=${fit.rmse_cp.toFixed(
        4,
      )} / MAE=${fit.mae_cp.toFixed(4)}`;
    } else {
      expFitSummary.textContent = "Exp log: 0 pts (enter 'tsr, cp' or 'rpm=.., power_w=..')";
    }

    if (baselineBundleA) {
      const ab = compareABSimulation(baselineBundleA, bundle);
      const signCp = ab.delta_design_cp >= 0 ? "+" : "";
      const signPk = ab.delta_peak_cp >= 0 ? "+" : "";
      const signPw = ab.delta_power_w >= 0 ? "+" : "";
      abDeltaSummary.textContent = `B−A: ΔCp=${signCp}${ab.delta_design_cp.toFixed(
        3,
      )} (pk ${signPk}${ab.delta_peak_cp.toFixed(3)}) / ΔP=${signPw}${ab.delta_power_w.toFixed(
        1,
      )} W`;
    } else {
      abDeltaSummary.textContent = "No Baseline A";
    }

    cpTsrSvg.innerHTML = renderCpTsrSvgMarkup(bundle.sweep, {
      baselineASweep: baselineBundleA ? baselineBundleA.sweep : null,
      experimentalPoints: expPoints,
      designTsr: design.rotor.design_tsr,
      theme: activeUiStyle,
    });
  } catch (err) {
    aeroSummary.textContent = `Aero error: ${String(err)}`;
  }
}

function updateStats(
  elapsed: number,
  data: {
    triangle_count: number;
    volume_mm3: number;
    span_min_mm: number;
    span_max_mm: number;
  },
) {
  const ms = document.getElementById("ms")!;
  ms.textContent = `${elapsed.toFixed(1)} ms`;
  ms.className = elapsed < 50 ? "ok" : "slow";
  if (hudMeshMs) {
    hudMeshMs.textContent = `${elapsed.toFixed(1)} ms`;
  }
  if (atelierHudMs) {
    atelierHudMs.textContent = `${elapsed.toFixed(1)} ms`;
  }
  document.getElementById("tris")!.textContent = String(data.triangle_count);
  document.getElementById("vol")!.textContent = data.volume_mm3.toFixed(0);
  document.title = `BladeLab — ${data.span_min_mm.toFixed(0)}–${data.span_max_mm.toFixed(
    0,
  )} mm [${elapsed.toFixed(1)} ms]`;
}

// ---- UI synchronization ----
function activeDistributionMode(design: Design): "linear" | "schmitz" | "bezier" | "formula" {
  const { chord_mm, twist_deg } = design.distributions;
  if (chord_mm.type === "bezier" || twist_deg.type === "bezier") return "bezier";
  if (chord_mm.type === "formula" || twist_deg.type === "formula") return "formula";
  if (chord_mm.type === "schmitz" || twist_deg.type === "schmitz") return "schmitz";
  return "linear";
}

function renderPlanformPanel(design: Design, adoptFromExpr = true) {
  const chord = design.distributions.chord_mm;
  planformCosine = chord.type === "formula" && chord.expr.includes("cos(pi");
  if (adoptFromExpr && chord.type === "formula") {
    const parsed = parseCosinePlateauExpr(chord.expr);
    if (parsed) {
      sliderPlanformCenter.value = String(Math.round(parsed.center * 100));
      sliderPlanformWidth.value = String(Math.round(parsed.width * 100));
    }
  }
  const bladeLenMm = Math.max(0, design.rotor.radius_mm - design.rotor.hub_radius_mm);
  const center = Number.parseFloat(sliderPlanformCenter.value) / 100;
  const width = Number.parseFloat(sliderPlanformWidth.value) / 100;
  const { rootEnd, tipStart } = planformZones(center, width);

  btnPlanformLinear.classList.toggle("active", !planformCosine);
  btnPlanformLinear.setAttribute("aria-selected", String(!planformCosine));
  btnPlanformCosine.classList.toggle("active", planformCosine);
  btnPlanformCosine.setAttribute("aria-selected", String(planformCosine));
  planformCard.classList.toggle("is-linear", !planformCosine);
  planformBadge.textContent = planformCosine ? "Optimized" : "Linear";
  sliderPlanformCenter.disabled = !planformCosine;
  sliderPlanformWidth.disabled = !planformCosine;

  planformCenterVal.textContent = `${Math.round(center * 100)}% of span`;
  planformWidthVal.textContent = `${Math.round(width * 100)}% (${Math.round(width * bladeLenMm)} mm)`;
  sliderPlanformCenter.style.setProperty("--fill", `${((Number(sliderPlanformCenter.value) - 15) / 70) * 100}%`);
  sliderPlanformWidth.style.setProperty("--fill", `${((Number(sliderPlanformWidth.value) - 5) / 55) * 100}%`);

  planformZoneBar.style.setProperty("--z-root", `${rootEnd}fr`);
  planformZoneBar.style.setProperty("--z-mid", `${tipStart - rootEnd}fr`);
  planformZoneBar.style.setProperty("--z-tip", `${1 - tipStart}fr`);
  const m = (frac: number) => ((frac * bladeLenMm) / 1000).toFixed(2);
  planformZoneRanges.textContent =
    `Root 0 – ${m(rootEnd)} m | Mid ${m(rootEnd)} – ${m(tipStart)} m | Tip ${m(tipStart)} – ${m(1)} m`;

  const pinned = design.overrides.filter((ov) => ov.chord_mm !== null && ov.chord_mm !== undefined);
  planformPin.hidden = pinned.length === 0;
  if (pinned.length > 0) {
    const where = pinned.map((ov) => `${Math.round(ov.span_ratio * 100)}%`).join(", ");
    planformPinText.textContent = `Station override pins chord at ${where} of span`;
  }
}

const SECTION_ROLES: Record<SectionKey, string> = {
  root: "Structural and hub attachment",
  mid: "Primary power production",
  tip: "Low drag and vortex relief",
};

function sectionCenterFrac(): number {
  return (Number.parseFloat(sliderPlanformCenter.value) || 45) / 100;
}

function setRangeFill(input: HTMLInputElement) {
  const min = Number(input.min);
  const max = Number(input.max);
  const val = Number(input.value);
  const span = max - min;
  const pct =
    Number.isFinite(span) && span > 0 && Number.isFinite(val)
      ? Math.min(100, Math.max(0, ((val - min) / span) * 100))
      : 0;
  input.style.setProperty("--fill", `${pct.toFixed(1)}%`);
}

function syncAllRangeFills() {
  document.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((el) => {
    setRangeFill(el);
  });
}

function renderSectionsPanel(design: Design) {
  const sections = readSections(design, sectionCenterFrac());
  if (sectionsSummary) {
    sectionsSummary.textContent = `c ${sections.root.chord_mm.toFixed(0)}→${sections.tip.chord_mm.toFixed(0)} mm`;
  }
  for (const tab of secTabs) {
    const key = tab.dataset.sec as SectionKey;
    const on = key === activeSection;
    tab.classList.toggle("active", on);
    tab.setAttribute("aria-selected", String(on));
    const sum = document.getElementById(`sec-sum-${key}`)!;
    sum.textContent = `${sections[key].chord_mm.toFixed(0)} mm / ${sections[key].twist_deg.toFixed(1).replace(/\.0$/, "")}°`;
  }
  secRole.textContent = SECTION_ROLES[activeSection];

  const sec = sections[activeSection];
  const shape = airfoilShapeParams(sec.airfoil);
  secAirfoil.value = sec.airfoil.type === "named" ? sec.airfoil.name : "naca4";
  secChord.value = String(Math.round(sec.chord_mm));
  secChordNum.value = String(Math.round(sec.chord_mm));
  secTwist.value = String(Number(sec.twist_deg.toFixed(1)));
  secTwistNum.value = String(Number(sec.twist_deg.toFixed(1)));
  secThick.value = String(Number((shape.t * 100).toFixed(1)));
  secThickNum.value = String(Number((shape.t * 100).toFixed(1)));
  const fixedProfile = sec.airfoil.type === "named";
  secThick.disabled = fixedProfile;
  secThickNum.disabled = fixedProfile;
  secNote.textContent =
    sec.airfoil.type === "named"
      ? `${sec.airfoil.name} has a fixed profile; t/c is nominal. Switch to NACA to tune thickness.`
      : "";
  for (const r of [secChord, secTwist, secThick]) setRangeFill(r);

  secStack.innerHTML = renderSectionStackSvgMarkup(
    sections,
    activeSection,
    activeUiStyle,
    design.manufacturing?.min_trailing_edge_mm ?? 0.05,
  );
}

function commitSectionAirfoil() {
  const center = sectionCenterFrac();
  const sections = readSections(workingDesign, center);
  const prev = sections[activeSection].airfoil;
  const thickness = (Number.parseFloat(secThickNum.value) || 12) / 100;
  sections[activeSection].airfoil =
    secAirfoil.value === "naca4"
      ? {
          type: "naca4",
          max_camber: prev.type === "naca4" ? prev.max_camber : 0.04,
          camber_position: prev.type === "naca4" ? prev.camber_position : 0.4,
          thickness_ratio: Math.min(0.3, Math.max(0.06, thickness)),
        }
      : { type: "named", name: secAirfoil.value };
  commitDesign(applySectionAirfoils(workingDesign, sections, center));
}

function commitSectionCurve(target: "chord_mm" | "twist_deg", value: number) {
  const center = sectionCenterFrac();
  const width = (Number.parseFloat(sliderPlanformWidth.value) || 25) / 100;
  const sections = readSections(workingDesign, center);
  const field = target === "chord_mm" ? "chord_mm" : "twist_deg";
  sections[activeSection][field] = value;
  const expr = buildCosinePlateauExpr(
    sections.root[field],
    sections.tip[field],
    center,
    width,
    sections.mid[field],
  );
  commitDesign(applyFormulaCurve(workingDesign, target, expr, lockedSpanRatios));
}

function syncSectionPair(range: HTMLInputElement, num: HTMLInputElement, commit: (v: number) => void) {
  range.addEventListener("input", () => {
    num.value = range.value;
    setRangeFill(range);
  });
  range.addEventListener("change", () => commit(Number(range.value)));
  num.addEventListener("change", () => {
    const min = Number(num.min);
    const max = Number(num.max);
    const v = Math.min(max, Math.max(min, Number.parseFloat(num.value)));
    if (!Number.isFinite(v)) {
      renderSectionsPanel(workingDesign);
      return;
    }
    range.value = String(v);
    num.value = String(v);
    commit(v);
  });
}

for (const tab of secTabs) {
  tab.addEventListener("click", () => {
    activeSection = tab.dataset.sec as SectionKey;
    renderSectionsPanel(workingDesign);
  });
}
secAirfoil.addEventListener("change", commitSectionAirfoil);
syncSectionPair(secChord, secChordNum, (v) => commitSectionCurve("chord_mm", v));
syncSectionPair(secTwist, secTwistNum, (v) => commitSectionCurve("twist_deg", v));
syncSectionPair(secThick, secThickNum, () => commitSectionAirfoil());

function syncControlsFromDesign(design: Design) {
  const { rotor, distributions } = design;

  const bladeLenMm = Math.max(0, rotor.radius_mm - rotor.hub_radius_mm);
  rotorSummary.textContent = `R ${rotor.radius_mm} · L ${bladeLenMm.toFixed(0)} · ${rotor.blade_count}B`;
  if (hudRotorSpec) {
    hudRotorSpec.textContent = `R ${rotor.radius_mm} · L ${bladeLenMm.toFixed(0)} mm · ${rotor.blade_count}B`;
  }
  if (atelierHudSpec) {
    atelierHudSpec.textContent = `R ${rotor.radius_mm} · L ${bladeLenMm.toFixed(0)} mm · ${rotor.blade_count}B`;
  }
  inputRadius.value = String(rotor.radius_mm);
  inputHubRadius.value = String(rotor.hub_radius_mm);
  inputBlades.value = String(rotor.blade_count);
  if (sliderRotorRadius) sliderRotorRadius.value = String(rotor.radius_mm);
  if (sliderRotorHub) sliderRotorHub.value = String(rotor.hub_radius_mm);
  if (sliderRotorBlades) sliderRotorBlades.value = String(rotor.blade_count);
  inputTsr.value = String(rotor.design_tsr);
  inputWind.value = String(rotor.wind_speed_mps);
  inputStations.value = String(rotor.station_count);
  inputBladeLength.value = String(Number(bladeLenMm.toFixed(1)));
  sliderBladeLength.value = String(Math.round(bladeLenMm));
  bladeLengthVal.textContent = `${bladeLenMm.toFixed(0)} mm`;
  inputPitchAxis.value = String(rotor.pitch_axis_ratio);
  if (inputMfgMinTe && document.activeElement !== inputMfgMinTe) {
    inputMfgMinTe.value = Number(design.manufacturing?.min_trailing_edge_mm ?? 0.8).toFixed(2);
  }

  const primaryAirfoil = design.airfoils[0]?.airfoil;
  if (primaryAirfoil) {
    if (primaryAirfoil.type === "named") {
      selectAirfoilFamily.value = primaryAirfoil.name;
      naca4Controls.style.display = "none";
    } else {
      selectAirfoilFamily.value = "naca4";
      naca4Controls.style.display = "grid";
      inputAirfoilThickness.value = String(
        Number((primaryAirfoil.thickness_ratio * 100).toFixed(1)),
      );
      inputAirfoilCamber.value = String(
        Number((primaryAirfoil.max_camber * 100).toFixed(1)),
      );
    }
  }
  updateFabricationStatus(design);

  const mode = activeDistributionMode(design);
  btnModeLinear.classList.toggle("active", mode === "linear");
  btnModeLinear.setAttribute("aria-selected", String(mode === "linear"));
  btnModeSchmitz.classList.toggle("active", mode === "schmitz");
  btnModeSchmitz.setAttribute("aria-selected", String(mode === "schmitz"));
  btnModeBezier.classList.toggle("active", mode === "bezier");
  btnModeBezier.setAttribute("aria-selected", String(mode === "bezier"));
  btnModeFormula.classList.toggle("active", mode === "formula");
  btnModeFormula.setAttribute("aria-selected", String(mode === "formula"));

  controlsLinear.style.display = mode === "linear" ? "block" : "none";
  controlsSchmitz.style.display = mode === "schmitz" ? "block" : "none";
  controlsBezier.style.display = mode === "bezier" ? "block" : "none";
  controlsFormula.style.display = mode === "formula" ? "block" : "none";

  if (distributions.chord_mm.type === "linear") {
    inputRootChord.value = String(distributions.chord_mm.root);
    chordSlider.value = String(distributions.chord_mm.tip);
    chordVal.textContent = `${distributions.chord_mm.tip} mm`;
  }
  if (distributions.twist_deg.type === "linear") {
    inputRootTwist.value = String(distributions.twist_deg.root);
    twistSlider.value = String(distributions.twist_deg.tip);
    twistVal.textContent = `${distributions.twist_deg.tip}°`;
  }
  if (distributions.chord_mm.type === "schmitz") {
    inputSchmitzCl.value = String(distributions.chord_mm.design_cl ?? 1.0);
  }
  if (distributions.twist_deg.type === "schmitz") {
    inputSchmitzAlpha.value = String(distributions.twist_deg.design_alpha_deg ?? 6.0);
  }
  if (distributions.chord_mm.type === "formula") {
    inputFormulaChord.value = distributions.chord_mm.expr;
  }
  if (distributions.twist_deg.type === "formula") {
    inputFormulaTwist.value = distributions.twist_deg.expr;
  }

  btnBezierTargetChord.classList.toggle("active", bezierTarget === "chord_mm");
  btnBezierTargetChord.setAttribute("aria-selected", String(bezierTarget === "chord_mm"));
  btnBezierTargetTwist.classList.toggle("active", bezierTarget === "twist_deg");
  btnBezierTargetTwist.setAttribute("aria-selected", String(bezierTarget === "twist_deg"));
  renderBezierEditor(design);
  renderPlanformPanel(design);
  renderSectionsPanel(design);

  const counts = history.counts();
  btnUndo.disabled = !history.canUndo();
  btnRedo.disabled = !history.canRedo();
  btnUndo.title = counts.undo > 0 ? `Undo (${counts.undo}) (Ctrl+Z)` : "Undo (Ctrl+Z)";
  btnRedo.title = counts.redo > 0 ? `Redo (${counts.redo}) (Ctrl+Y)` : "Redo (Ctrl+Y)";
  btnUndo.setAttribute("aria-label", btnUndo.title);
  btnRedo.setAttribute("aria-label", btnRedo.title);

  renderStationTable(design);
  syncAllRangeFills();
}

function getBezierPointsForTarget(
  design: Design,
  target: "chord_mm" | "twist_deg",
): BezierControlPoint[] {
  const curve = design.distributions[target];
  if (curve.type === "bezier") {
    return curve.points;
  }
  return target === "chord_mm" ? defaultChordBezierPoints() : defaultTwistBezierPoints();
}

function renderBezierEditor(design: Design) {
  const pts = getBezierPointsForTarget(design, bezierTarget);
  const w = 320;
  const h = 150;
  const padX = 24;
  const padY = 18;
  const yMin = bezierTarget === "chord_mm" ? 5 : -20;
  const yMax = bezierTarget === "chord_mm" ? 140 : 45;

  const toSvgX = (x: number) => padX + x * (w - 2 * padX);
  const toSvgY = (y: number) =>
    h - padY - ((y - yMin) / Math.max(1e-6, yMax - yMin)) * (h - 2 * padY);

  const samples: string[] = [];
  for (let i = 0; i <= 48; i++) {
    const s = i / 48;
    const y = evalBezierPoints(pts, s);
    samples.push(`${i === 0 ? "M" : "L"}${toSvgX(s).toFixed(1)},${toSvgY(y).toFixed(1)}`);
  }
  const polyPts = pts.map((p) => `${toSvgX(p.x).toFixed(1)},${toSvgY(p.y).toFixed(1)}`).join(" ");

  const isAtelier = activeUiStyle === "atelier";
  const bezPolyColor = isAtelier ? "#cbd5e1" : "#262c3a";
  const bezCurveColor = isAtelier ? "#1d4ed8" : "#38bdf8";
  const bezEndColor = isAtelier ? "#e8451e" : "#f59e0b";
  const bezMidColor = isAtelier ? "#1d4ed8" : "#38bdf8";
  const bezStrokeColor = isAtelier ? "#ffffff" : "#07080d";

  const pathD = samples.join(" ");
  const existingPoly = bezierSvg.querySelector<SVGPolylineElement>("polyline[data-bezier-poly]");
  const existingPath = bezierSvg.querySelector<SVGPathElement>("path[data-bezier-curve]");
  const existingCircles = bezierSvg.querySelectorAll<SVGCircleElement>("circle[data-bezier-pt]");
  const themeMatches = bezierSvg.dataset.theme === activeUiStyle;

  if (existingPoly && existingPath && existingCircles.length === pts.length && themeMatches) {
    // Update SVG elements in place so pointer capture on dragged <circle> is never destroyed!
    existingPoly.setAttribute("points", polyPts);
    existingPath.setAttribute("d", pathD);
    pts.forEach((pt, idx) => {
      const circle = existingCircles[idx]!;
      circle.setAttribute("cx", toSvgX(pt.x).toFixed(1));
      circle.setAttribute("cy", toSvgY(pt.y).toFixed(1));
      circle.setAttribute("fill", idx === 0 || idx === pts.length - 1 ? bezEndColor : bezMidColor);
    });
  } else {
    bezierSvg.dataset.theme = activeUiStyle;
    bezierSvg.innerHTML = "";
    const svgNs = "http://www.w3.org/2000/svg";

    const polyline = document.createElementNS(svgNs, "polyline");
    polyline.setAttribute("data-bezier-poly", "1");
    polyline.setAttribute("points", polyPts);
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", bezPolyColor);
    polyline.setAttribute("stroke-width", "1");
    polyline.setAttribute("stroke-dasharray", "3 3");
    bezierSvg.appendChild(polyline);

    const curvePath = document.createElementNS(svgNs, "path");
    curvePath.setAttribute("data-bezier-curve", "1");
    curvePath.setAttribute("d", pathD);
    curvePath.setAttribute("fill", "none");
    curvePath.setAttribute("stroke", bezCurveColor);
    curvePath.setAttribute("stroke-width", "2");
    bezierSvg.appendChild(curvePath);

    const ptCount = pts.length;
    pts.forEach((pt, idx) => {
      const circle = document.createElementNS(svgNs, "circle");
      circle.setAttribute("data-bezier-pt", String(idx));
      circle.setAttribute("cx", toSvgX(pt.x).toFixed(1));
      circle.setAttribute("cy", toSvgY(pt.y).toFixed(1));
      circle.setAttribute("r", "5");
      circle.setAttribute("fill", idx === 0 || idx === ptCount - 1 ? bezEndColor : bezMidColor);
      circle.setAttribute("stroke", bezStrokeColor);
      circle.setAttribute("stroke-width", "1.5");
      circle.style.cursor = "grab";

      circle.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        circle.setPointerCapture(ev.pointerId);
        const baseSnap = history.current();
        const activeTarget = bezierTarget;
        const activeYMin = activeTarget === "chord_mm" ? 5 : -20;
        const activeYMax = activeTarget === "chord_mm" ? 140 : 45;

        const onMove = (moveEv: PointerEvent) => {
          const rect = bezierSvg.getBoundingClientRect();
          const relX = (moveEv.clientX - rect.left) * (w / Math.max(1, rect.width));
          const relY = (moveEv.clientY - rect.top) * (h / Math.max(1, rect.height));
          const normX =
            idx === 0
              ? 0
              : idx === ptCount - 1
                ? 1
                : Math.min(1, Math.max(0, (relX - padX) / (w - 2 * padX)));
          const valY =
            activeYMin + (1 - (relY - padY) / (h - 2 * padY)) * (activeYMax - activeYMin);
          workingDesign = updateBezierControlPoint(
            baseSnap,
            activeTarget,
            idx,
            {
              x: Number(normX.toFixed(3)),
              y: Number(Math.min(activeYMax, Math.max(activeYMin, valY)).toFixed(2)),
            },
            lockedSpanRatios,
          );
          renderBezierEditor(workingDesign);
          renderStationTable(workingDesign);
          rebuild3D(workingDesign);
        };

        const onUp = () => {
          circle.removeEventListener("pointermove", onMove);
          circle.removeEventListener("pointerup", onUp);
          circle.removeEventListener("pointercancel", onUp);
          circle.removeEventListener("lostpointercapture", onUp);
          commitDesign(workingDesign);
        };

        circle.addEventListener("pointermove", onMove);
        circle.addEventListener("pointerup", onUp);
        circle.addEventListener("pointercancel", onUp);
        circle.addEventListener("lostpointercapture", onUp);
      });

      bezierSvg.appendChild(circle);
    });
  }

  const existingRows = bezierPointsBody.querySelectorAll<HTMLTableRowElement>("tr[data-bezier-row]");
  if (existingRows.length === pts.length) {
    pts.forEach((pt, idx) => {
      const row = existingRows[idx]!;
      const inputX = row.querySelector<HTMLInputElement>("input[data-axis='x']");
      const inputY = row.querySelector<HTMLInputElement>("input[data-axis='y']");
      if (inputX && document.activeElement !== inputX) {
        inputX.value = pt.x.toFixed(3);
      }
      if (inputY && document.activeElement !== inputY) {
        inputY.value = pt.y.toFixed(2);
      }
    });
  } else {
    bezierPointsBody.innerHTML = "";
    pts.forEach((pt, idx) => {
      const tr = document.createElement("tr");
      tr.setAttribute("data-bezier-row", String(idx));
      const tdLabel = document.createElement("td");
      tdLabel.textContent = `P${idx}`;

      const tdX = document.createElement("td");
      const inputX = document.createElement("input");
      inputX.setAttribute("data-axis", "x");
      inputX.type = "number";
      inputX.step = "0.05";
      inputX.min = "0";
      inputX.max = "1";
      inputX.value = pt.x.toFixed(3);
      inputX.disabled = idx === 0 || idx === pts.length - 1;
      inputX.addEventListener("change", () => {
        const val = Number.parseFloat(inputX.value);
        if (Number.isFinite(val)) {
          commitDesign(
            updateBezierControlPoint(workingDesign, bezierTarget, idx, { x: val }, lockedSpanRatios),
          );
        }
      });
      tdX.appendChild(inputX);

      const tdY = document.createElement("td");
      const inputY = document.createElement("input");
      inputY.setAttribute("data-axis", "y");
      inputY.type = "number";
      inputY.step = "0.5";
      inputY.value = pt.y.toFixed(2);
      inputY.addEventListener("change", () => {
        const val = Number.parseFloat(inputY.value);
        if (Number.isFinite(val)) {
          commitDesign(
            updateBezierControlPoint(workingDesign, bezierTarget, idx, { y: val }, lockedSpanRatios),
          );
        }
      });
      tdY.appendChild(inputY);

      tr.append(tdLabel, tdX, tdY);
      bezierPointsBody.appendChild(tr);
    });
  }
}

function renderStationTable(design: Design) {
  const rows = resolveStationsPreview(design);
  stationTableBody.innerHTML = "";

  for (const row of rows) {
    const tr = document.createElement("tr");
    if (row.has_override) {
      tr.classList.add("overridden");
    }

    const tdIndex = document.createElement("td");
    tdIndex.textContent = String(row.index + 1);

    const tdRatio = document.createElement("td");
    tdRatio.textContent = row.span_ratio.toFixed(3);

    const tdRadius = document.createElement("td");
    tdRadius.textContent = row.radius_mm.toFixed(1);

    const tdChord = document.createElement("td");
    const chordInput = document.createElement("input");
    chordInput.type = "number";
    chordInput.step = "0.5";
    chordInput.min = "2";
    chordInput.max = "500";
    chordInput.value = row.effective_chord_mm.toFixed(2);
    chordInput.title =
      row.override_chord_mm !== null
        ? `Layer 3 override (base: ${row.base_chord_mm.toFixed(2)} mm)`
        : `Layer 1/2 base (${row.base_chord_mm.toFixed(2)} mm)`;
    chordInput.addEventListener("change", () => {
      const val = Number.parseFloat(chordInput.value);
      if (Number.isFinite(val) && val > 0) {
        commitDesign(
          setStationOverride(workingDesign, row.span_ratio, { chord_mm: val }),
        );
      }
    });
    tdChord.appendChild(chordInput);

    const tdTwist = document.createElement("td");
    const twistInput = document.createElement("input");
    twistInput.type = "number";
    twistInput.step = "0.25";
    twistInput.min = "-90";
    twistInput.max = "90";
    twistInput.value = row.effective_twist_deg.toFixed(2);
    twistInput.title =
      row.override_twist_deg !== null
        ? `Layer 3 override (base: ${row.base_twist_deg.toFixed(2)}°)`
        : `Layer 1/2 base (${row.base_twist_deg.toFixed(2)}°)`;
    twistInput.addEventListener("change", () => {
      const val = Number.parseFloat(twistInput.value);
      if (Number.isFinite(val)) {
        commitDesign(
          setStationOverride(workingDesign, row.span_ratio, { twist_deg: val }),
        );
      }
    });
    tdTwist.appendChild(twistInput);

    const tdLock = document.createElement("td");
    const locked = isStationLocked(row.span_ratio);
    const lockBtn = document.createElement("button");
    lockBtn.type = "button";
    lockBtn.className = locked ? "lock-btn locked" : "lock-btn";
    lockBtn.textContent = locked ? "Locked" : "Pin";
    lockBtn.title = locked
      ? "Station locked against Layer 1/2 changes (click to unlock)"
      : "Click to lock station against Layer 1/2 changes";
    lockBtn.addEventListener("click", () => {
      toggleStationLock(row.span_ratio);
      renderStationTable(workingDesign);
      scheduleAutoSave();
    });
    tdLock.appendChild(lockBtn);

    const tdClear = document.createElement("td");
    if (row.has_override) {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn-mini";
      clearBtn.textContent = "Clear";
      clearBtn.title = "Clear station override";
      clearBtn.addEventListener("click", () => {
        commitDesign(clearStationOverride(workingDesign, row.span_ratio));
      });
      tdClear.appendChild(clearBtn);
    }

    tr.append(tdIndex, tdRatio, tdRadius, tdChord, tdTwist, tdLock, tdClear);
    stationTableBody.appendChild(tr);
  }
}

// ---- Full Workbench Snapshot Read / Apply & Auto-Save ----
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let suppressAutoSave = false;

function readCurrentFabricationSnapshot(): FabricationSnapshot {
  return {
    spar_hole_enabled: inputSparHoleEnabled.checked,
    spar_show_rod: inputSparShowRod.checked,
    spar_hole_diameter_mm: Math.max(0.5, Number.parseFloat(inputSparHoleDiameter.value) || 5.0),
    spar_hole_depth_mm: Math.max(5, Number.parseFloat(inputSparHoleDepth.value) || 240),
    spar_hole_offset_x_mm: Number.parseFloat(inputSparHoleOffsetX.value) || 0,
    spar_hole_offset_y_mm: Number.parseFloat(inputSparHoleOffsetY.value) || 0,
    spar_hole_tolerance_mm: Math.max(0, Number.parseFloat(inputSparHoleTolerance.value) || 0),
    split_parts: Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1),
    split_active_part: selectSplitActivePart.value || "all",
    split_ratio_pct: Math.max(12, Math.min(88, sliderSplitRatio.valueAsNumber || 50)),
    split_explode_gap_mm: Math.max(0, sliderSplitExplodeGap.valueAsNumber || 0),
    align_shape: selectAlignShape.value || "round",
    align_count: Math.max(1, Number.parseInt(selectAlignCount.value, 10) || 2),
    align_size_mm: Math.max(1, Number.parseFloat(inputAlignSize.value) || 3),
    align_key_length_mm: Math.max(2, Number.parseFloat(inputAlignKeyLength.value) || 6),
    align_height_mm: Math.max(1, Number.parseFloat(inputAlignHeight.value) || 6),
    align_spacing_mm: Math.max(0, Number.parseFloat(inputAlignSpacing.value) || 0),
    align_clearance_mm: Math.max(0, Number.parseFloat(inputAlignClearance.value) || 0),
    align_depth_clearance_mm: Math.max(
      0,
      Number.parseFloat(inputAlignDepthClearance.value) || 0,
    ),
    align_min_wall_mm: Math.max(0.4, Number.parseFloat(inputAlignMinWall.value) || 0.8),
    support_fin_mode: getActiveSupportFinMode(),
    support_fin_show_3d: inputSupportFinsShow3d.checked,
    support_fin_gap_mm: Math.max(0.08, Math.min(0.8, Number.parseFloat(inputSupportFinGap.value) || 0.2)),
    support_fin_layer_height_mm: Math.max(
      0.08,
      Math.min(0.6, Number.parseFloat(inputSupportFinLayerHeight.value) || 0.2),
    ),
    support_fin_tine_width_mm: Math.max(
      0.35,
      Math.min(1.5, Number.parseFloat(inputSupportFinTineWidth.value) || 0.6),
    ),
    support_fin_tine_spacing_mm: Math.max(
      2.5,
      Math.min(30, Number.parseFloat(inputSupportFinTineSpacing.value) || 6.0),
    ),
    support_fin_depth_pct: Math.max(
      6,
      Math.min(45, Number.parseFloat(inputSupportFinDepthPct.value) || 15),
    ),
    support_fin_rib_thickness_mm: Math.max(
      0,
      Math.min(4, Number.parseFloat(inputSupportFinRibThickness.value) || 0),
    ),
    support_fin_foot_height_mm: Math.max(
      0.4,
      Math.min(2, Number.parseFloat(inputSupportFinFootHeight.value) || 0.8),
    ),
    support_fin_outer_t_flange: inputSupportFinTFlange.checked,
  };
}

function applyFabricationSnapshotToDom(fab: FabricationSnapshot) {
  inputSparHoleEnabled.checked = Boolean(fab.spar_hole_enabled);
  inputSparShowRod.checked = fab.spar_show_rod !== false;
  inputSparHoleDiameter.value = String(fab.spar_hole_diameter_mm ?? 5.0);
  inputSparHoleDepth.value = String(fab.spar_hole_depth_mm ?? 240);
  sliderSparHoleDepth.value = String(fab.spar_hole_depth_mm ?? 240);
  inputSparHoleOffsetX.value = String(fab.spar_hole_offset_x_mm ?? 0);
  inputSparHoleOffsetY.value = String(fab.spar_hole_offset_y_mm ?? 0);
  inputSparHoleTolerance.value = String(fab.spar_hole_tolerance_mm ?? 0.2);
  selectSplitParts.value = String(Math.max(1, Math.min(4, fab.split_parts || 1)));
  selectSplitActivePart.value = fab.split_active_part || "all";
  sliderSplitRatio.value = String(Math.max(12, Math.min(88, fab.split_ratio_pct ?? 50)));
  splitRatioVal.textContent = `${sliderSplitRatio.value}%`;
  sliderSplitExplodeGap.value = String(Math.max(0, fab.split_explode_gap_mm ?? 0));
  splitExplodeVal.textContent = `${sliderSplitExplodeGap.value} mm`;
  selectAlignShape.value = fab.align_shape || "round";
  selectAlignCount.value = String(Math.max(1, Math.min(2, fab.align_count ?? 2)));
  inputAlignSize.value = String(fab.align_size_mm ?? 3.0);
  inputAlignKeyLength.value = String(fab.align_key_length_mm ?? 6.0);
  inputAlignHeight.value = String(fab.align_height_mm ?? 6.0);
  inputAlignSpacing.value = String(fab.align_spacing_mm ?? 0);
  inputAlignClearance.value = String(fab.align_clearance_mm ?? 0.2);
  inputAlignDepthClearance.value = String(fab.align_depth_clearance_mm ?? 0.5);
  inputAlignMinWall.value = String(fab.align_min_wall_mm ?? 0.8);
  const finMode = fab.support_fin_mode ?? "off";
  inputSupportFinsEnabled.checked = finMode !== "off";
  selectSupportFinMode.value = finMode;
  inputSupportFinsShow3d.checked = fab.support_fin_show_3d !== false;
  inputSupportFinGap.value = (fab.support_fin_gap_mm ?? 0.2).toFixed(2);
  inputSupportFinLayerHeight.value = (fab.support_fin_layer_height_mm ?? 0.2).toFixed(2);
  inputSupportFinTineWidth.value = (fab.support_fin_tine_width_mm ?? 0.6).toFixed(2);
  inputSupportFinTineSpacing.value = (fab.support_fin_tine_spacing_mm ?? 6.0).toFixed(1);
  inputSupportFinDepthPct.value = String(Math.round(fab.support_fin_depth_pct ?? 15));
  inputSupportFinRibThickness.value = String(fab.support_fin_rib_thickness_mm ?? 0);
  inputSupportFinFootHeight.value = (fab.support_fin_foot_height_mm ?? 0.8).toFixed(1);
  inputSupportFinTFlange.checked = fab.support_fin_outer_t_flange !== false;
  syncSupportFinButtons();
  ensureBladeExportTarget();
}

function readCurrentWorkbenchUiSnapshot(): WorkbenchUiSnapshot {
  return {
    ui_style: activeUiStyle,
    planform_cosine: planformCosine,
    planform_center_pct: Number.parseFloat(sliderPlanformCenter.value) || 45,
    planform_width_pct: Number.parseFloat(sliderPlanformWidth.value) || 25,
    locked_span_ratios: [...lockedSpanRatios],
    bind_taper: inputBindTaper.checked,
    taper_ratio: Number.parseFloat(inputTaperRatio.value) || 0.457,
    chord_offset_x_mm: sliderChordOffsetX.valueAsNumber || 0,
    chord_offset_y_mm: sliderChordOffsetY.valueAsNumber || 0,
    global_light_intensity: sliderGlobalLight.valueAsNumber || 1.35,
    view_mode: viewMode,
    wireframe_mode: wireframeMode,
    heatmap_mode: (selectHeatmapMode.value || "segment") as HeatmapMode,
    structural_material: (selectStructMaterial.value || "petg") as StructuralMaterialKey,
    site_avg_wind_mps: Number.parseFloat(inputSiteAvgWind.value) || 5.5,
    printer_preset: (selectPrinterPreset.value || "bambu_256") as PrinterPresetKey,
    printer_max_z_mm: Number.parseFloat(inputPrinterMaxZ.value) || 256,
    blade_preset: activeBladePreset,
    gen_preset: (selectGenPreset?.value || "low_rpm_pmg") as GeneratorPresetKey,
    gen_kidwind_rules: Boolean(inputGenKidwindRules?.checked),
    gen_kidwind_ruleset: getActiveKidwindRuleset(),
    gen_gear_ratio: Math.max(0.25, Number.parseFloat(inputGenGearRatio?.value) || 1.0),
    gen_kv: Number.parseFloat(inputGenKv.value) || 35,
    gen_r_int: Number.parseFloat(inputGenRInt.value) || 0.8,
    gen_r_load: Number.parseFloat(inputGenRLoad.value) || 12.0,
    exp_data_log: inputExpData.value || "",
    gearbox: readCurrentGearboxConfig(),
    gear_calc: { ...gearCalcState },
    nosecone: readCurrentNoseConeConfig(),
    studio_mode: studioMode,
    gearbox_selected_gear: selectedGearIndex,
    gearbox_inspector_open: gearboxInspector?.classList.contains("open") ?? true,
    collective_pitch_deg: collectivePitchDeg,
    winglet: readCurrentWingletConfig(),
    flip_blade: bladeFlipped,
  };
}

function syncBladePresetButtons(presetKey: BladeWindPresetKey) {
  activeBladePreset = presetKey;
  for (const [btn, key] of [
    [btnPresetAsia2026, "asia_2026_scimitar"],
    [btnPresetLowWind, "low_wind"],
    [btnPresetKidwind, "med_kidwind"],
    [btnPresetScimitar, "scimitar_belly"],
    [btnPresetHighWind, "high_wind"],
    [btnPresetRef, "schmitz_600"],
  ] as const) {
    if (btn) {
      btn.classList.toggle("active", presetKey === key);
    }
  }
  const spec = BLADE_WIND_PRESETS[presetKey];
  if (bladePresetDesc && spec) {
    const midAf =
      spec.sections.mid.airfoil.type === "named" ? spec.sections.mid.airfoil.name : "NACA 4412";
    const rootAf =
      spec.sections.root.airfoil.type === "named" ? spec.sections.root.airfoil.name : "NACA 4412";
    const afSummary = rootAf === midAf ? midAf : `${rootAf}→${midAf}`;
    const sparNote = spec.recommended_spar_mm
      ? `${spec.recommended_spar_mm} mm CF spar`
      : `${spec.recommended_drivetrain.gear_ratio}:1 drive`;
    bladePresetDesc.textContent = `${spec.badge} · ${afSummary} · ${sparNote}`;
    bladePresetDesc.title = spec.description;
  }
}

function applyWorkbenchUiSnapshotToDom(wb: WorkbenchUiSnapshot) {
  planformCosine = Boolean(wb.planform_cosine);
  sliderPlanformCenter.value = String(wb.planform_center_pct ?? 45);
  sliderPlanformWidth.value = String(wb.planform_width_pct ?? 25);
  lockedSpanRatios.splice(0, lockedSpanRatios.length, ...(wb.locked_span_ratios ?? []));
  inputBindTaper.checked = Boolean(wb.bind_taper);
  inputTaperRatio.value = String(wb.taper_ratio ?? 0.457);

  const ox = wb.chord_offset_x_mm ?? 0;
  const oy = wb.chord_offset_y_mm ?? 0;
  sliderChordOffsetX.value = String(ox);
  chordOffsetXVal.textContent = `${ox} mm`;
  sliderChordOffsetY.value = String(oy);
  chordOffsetYVal.textContent = `${oy} mm`;

  const light = wb.global_light_intensity ?? 1.35;
  sliderGlobalLight.value = String(light);
  globalLightVal.textContent = `${light.toFixed(2)}×`;
  setGlobalIlluminationScale(light);

  viewMode =
    wb.view_mode === "single"
      ? "single"
      : wb.view_mode === "gearbox"
        ? "gearbox"
        : "rotor";
  btnViewSingle.classList.toggle("active", viewMode === "single");
  btnViewSingle.setAttribute("aria-pressed", String(viewMode === "single"));
  btnViewRotor.classList.toggle("active", viewMode === "rotor");
  btnViewRotor.setAttribute("aria-pressed", String(viewMode === "rotor"));
  btnViewGearbox?.classList.toggle("active", viewMode === "gearbox");
  btnViewGearbox?.setAttribute("aria-pressed", String(viewMode === "gearbox"));

  if (wb.gearbox) {
    applyGearboxConfigToDom(wb.gearbox);
  } else {
    applyGearboxConfigToDom(defaultGearboxConfig());
  }
  if (wb.gear_calc) {
    gearCalcState = {
      ...defaultGearCalcQuery(
        wb.gearbox?.module_mm ?? 1.25,
        wb.gearbox?.pressure_angle_deg ?? 20.0,
      ),
      ...wb.gear_calc,
    };
  } else {
    gearCalcState = defaultGearCalcQuery(
      wb.gearbox?.module_mm ?? 1.25,
      wb.gearbox?.pressure_angle_deg ?? 20.0,
    );
  }
  syncGearCalcControlsToDom();
  renderGearCalcResults();
  if (wb.nosecone) {
    applyNoseConeConfigToDom(wb.nosecone);
  } else {
    applyNoseConeConfigToDom(defaultNoseConeConfig());
  }

  if (wb.studio_mode === "gearbox" || wb.view_mode === "gearbox") {
    setStudioMode("gearbox");
    const wantInspectorOpen = Boolean(wb.gearbox_inspector_open ?? true);
    if (wb.gearbox_selected_gear !== undefined) {
      selectGear(wb.gearbox_selected_gear, wantInspectorOpen);
    }
    if (!wantInspectorOpen) {
      gearboxInspector?.classList.remove("open");
      btnToggleGearboxInspector?.classList.remove("active");
      btnToggleGearboxInspector?.setAttribute("aria-pressed", "false");
      syncDockAccessibilityState();
    }
  } else if (wb.studio_mode === "nose") {
    setStudioMode("nose");
  } else {
    studioMode = "blade";
    tabStudioBlade?.classList.add("active");
    tabStudioBlade?.setAttribute("aria-selected", "true");
    tabStudioNose?.classList.remove("active");
    tabStudioNose?.setAttribute("aria-selected", "false");
    tabStudioGearbox?.classList.remove("active");
    tabStudioGearbox?.setAttribute("aria-selected", "false");
    document.body.classList.remove("studio-gearbox-mode");
    document.body.classList.remove("studio-nose-mode");
    gearboxInspector?.classList.remove("open");
    noseconeInspector?.classList.remove("open");
    btnToggleGearboxInspector?.classList.remove("active");
    btnToggleGearboxInspector?.setAttribute("aria-pressed", "false");
    btnToggleNoseInspector?.classList.remove("active");
    btnToggleNoseInspector?.setAttribute("aria-pressed", "false");
    selectGear(null, false);

    const r = workingDesign.rotor.radius_mm;
    if (viewMode === "single") {
      camera.position.set(r * 0.7, r * 0.55, r * 1.35);
      controls.target.set(30, 0, r * 0.55);
    } else {
      camera.position.set(r * 0.7, r * 0.55, r * 1.35);
      controls.target.set(0, 0, 0);
    }
    controls.update();

    const l = Math.max(0, r - workingDesign.rotor.hub_radius_mm);
    if (hudRotorSpec) {
      hudRotorSpec.textContent = `R ${r} · L ${l.toFixed(0)} mm · ${workingDesign.rotor.blade_count}B`;
    }
    if (atelierHudSpec) {
      atelierHudSpec.textContent = `R ${r} · L ${l.toFixed(0)} mm · ${workingDesign.rotor.blade_count}B`;
    }
    updateCameraViewportOffset();
    syncDockAccessibilityState();
    syncTopDockOffset();
  }

  wireframeMode = Boolean(wb.wireframe_mode);
  btnViewWireframe.classList.toggle("active", wireframeMode);
  btnViewWireframe.setAttribute("aria-pressed", String(wireframeMode));

  selectHeatmapMode.value = wb.heatmap_mode || "segment";
  selectStructMaterial.value = wb.structural_material || "petg";
  inputSiteAvgWind.value = String(wb.site_avg_wind_mps ?? 5.5);
  selectPrinterPreset.value = wb.printer_preset || "bambu_256";
  inputPrinterMaxZ.value = String(wb.printer_max_z_mm ?? 256);

  syncBladePresetButtons(wb.blade_preset || "schmitz_600");
  const presetKey = (wb.gen_preset || "low_rpm_pmg") as GeneratorPresetKey;
  if (selectGenPreset) {
    selectGenPreset.value = presetKey;
  }
  if (inputGenKidwindRules) {
    inputGenKidwindRules.checked =
      wb.gen_kidwind_rules !== undefined
        ? Boolean(wb.gen_kidwind_rules)
        : isKidwindGeneratorPreset(presetKey);
  }
  if (selectGenKidwindRuleSet) {
    selectGenKidwindRuleSet.value =
      wb.gen_kidwind_ruleset ?? defaultRulesetForGeneratorPreset(presetKey);
  }
  if (inputGenGearRatio) {
    inputGenGearRatio.value = String(wb.gen_gear_ratio ?? 1.0);
  }
  syncGearQuickButtons(wb.gen_gear_ratio ?? 1.0);
  inputGenKv.value = String(wb.gen_kv ?? 35);
  inputGenRInt.value = String(wb.gen_r_int ?? 0.8);
  inputGenRLoad.value = String(wb.gen_r_load ?? 12.0);
  syncKidwindRulesUiState();
  inputExpData.value = wb.exp_data_log ?? "";
  setCollectivePitch(wb.collective_pitch_deg ?? 0.0, false);
  applyWingletConfigToDom(wb.winglet);
  setBladeFlipped(wb.flip_blade ?? true, false);
}

function buildCurrentWorkbenchSnapshot(name?: string): WorkbenchSnapshot {
  return createWorkbenchSnapshot(
    workingDesign,
    readCurrentFabricationSnapshot(),
    readCurrentWorkbenchUiSnapshot(),
    name || slotNameInput.value.trim() || undefined,
  );
}

function formatShortTime(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "just now";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "just now";
  }
}

function flushAutoSaveNow(badgePrefix = "Auto-saved") {
  if (suppressAutoSave) return;
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  try {
    const snap = buildCurrentWorkbenchSnapshot();
    localStorage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(snap));
    const timeLabel = formatShortTime(snap.saved_at);
    autosaveBadge.classList.remove("saving");
    autosaveBadge.textContent = badgePrefix === "Auto-saved" ? "Saved" : badgePrefix;
    autosaveBadge.title = `${badgePrefix} at ${timeLabel} — click to open Projects`;
    autosaveDetail.textContent = `${badgePrefix} at ${timeLabel}`;
  } catch {
    autosaveBadge.classList.remove("saving");
    autosaveBadge.textContent = "Local save full";
  }
}

function scheduleAutoSave(badgePrefix = "Auto-saved") {
  if (suppressAutoSave) return;
  autosaveBadge.classList.add("saving");
  autosaveBadge.textContent = "Saving...";
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer);
  }
  autoSaveTimer = setTimeout(() => {
    flushAutoSaveNow(badgePrefix);
  }, 160);
}

function applyWorkbenchSnapshot(
  snapshot: WorkbenchSnapshot,
  options: { commitToHistory?: boolean; badgePrefix?: string } = {},
) {
  const prevSuppress = suppressAutoSave;
  suppressAutoSave = true;
  try {
    if (options.commitToHistory !== false) {
      history.commit(snapshot.design);
    }
    workingDesign = history.current();
    applyFabricationSnapshotToDom(snapshot.fabrication);
    applyWorkbenchUiSnapshotToDom(snapshot.workbench);
    if (snapshot.name) {
      slotNameInput.value = snapshot.name;
    }
    syncControlsFromDesign(workingDesign);
    rebuild3D(workingDesign);
  } finally {
    suppressAutoSave = prevSuppress;
  }
  flushAutoSaveNow(options.badgePrefix ?? "Loaded");
}

function commitDesign(next: Design) {
  history.commit(next);
  workingDesign = history.current();
  syncControlsFromDesign(workingDesign);
  rebuild3D(workingDesign);
  scheduleAutoSave();
}

// ---- 3D Viewport Mode & Camera Listeners ----
function setViewportMode(nextMode: "single" | "rotor" | "gearbox") {
  viewMode = nextMode;
  btnViewSingle.classList.toggle("active", viewMode === "single");
  btnViewSingle.setAttribute("aria-pressed", String(viewMode === "single"));
  btnViewRotor.classList.toggle("active", viewMode === "rotor");
  btnViewRotor.setAttribute("aria-pressed", String(viewMode === "rotor"));
  btnViewGearbox?.classList.toggle("active", viewMode === "gearbox");
  btnViewGearbox?.setAttribute("aria-pressed", String(viewMode === "gearbox"));

  if (viewMode === "single") {
    const r = workingDesign.rotor.radius_mm;
    camera.position.set(r * 0.7, r * 0.55, r * 1.35);
    controls.target.set(30, 0, r * 0.55);
  } else if (viewMode === "rotor") {
    const r = workingDesign.rotor.radius_mm;
    camera.position.set(r * 0.7, r * 0.55, r * 1.35);
    controls.target.set(0, 0, 0);
  } else {
    const gm = computeGearboxMetrics(readCurrentGearboxConfig());
    const span = Math.max(120, gm.total_span_width_mm);
    camera.position.set(0, span * 0.85, span * 1.15);
    controls.target.set(0, 8, 0);
  }
  controls.update();
  rebuild3D(workingDesign);
  scheduleAutoSave();
}

function setStudioMode(mode: "blade" | "nose" | "gearbox") {
  studioMode = mode;
  tabStudioBlade?.classList.toggle("active", mode === "blade");
  tabStudioBlade?.setAttribute("aria-selected", String(mode === "blade"));
  tabStudioNose?.classList.toggle("active", mode === "nose");
  tabStudioNose?.setAttribute("aria-selected", String(mode === "nose"));
  tabStudioGearbox?.classList.toggle("active", mode === "gearbox");
  tabStudioGearbox?.setAttribute("aria-selected", String(mode === "gearbox"));

  if (mode === "gearbox") {
    document.body.classList.add("studio-gearbox-mode");
    document.body.classList.remove("studio-nose-mode");
    noseconeInspector?.classList.remove("open");
    btnToggleNoseInspector?.classList.remove("active");
    btnToggleNoseInspector?.setAttribute("aria-pressed", "false");
    setViewportMode("gearbox");
    gearboxInspector?.classList.add("open");
    btnToggleGearboxInspector?.classList.add("active");
    btnToggleGearboxInspector?.setAttribute("aria-pressed", "true");
    selectGear(1, true);
  } else if (mode === "nose") {
    document.body.classList.remove("studio-gearbox-mode");
    document.body.classList.add("studio-nose-mode");
    gearboxInspector?.classList.remove("open");
    btnToggleGearboxInspector?.classList.remove("active");
    btnToggleGearboxInspector?.setAttribute("aria-pressed", "false");
    selectGear(null, false);
    noseconeInspector?.classList.add("open");
    btnToggleNoseInspector?.classList.add("active");
    btnToggleNoseInspector?.setAttribute("aria-pressed", "true");
    viewMode = "rotor";
    btnViewSingle.classList.remove("active");
    btnViewSingle.setAttribute("aria-pressed", "false");
    btnViewRotor.classList.add("active");
    btnViewRotor.setAttribute("aria-pressed", "true");
    btnViewGearbox?.classList.remove("active");
    btnViewGearbox?.setAttribute("aria-pressed", "false");
    frameNoseCamera(activeNoseView);
    rebuild3D(workingDesign);
  } else {
    document.body.classList.remove("studio-gearbox-mode");
    document.body.classList.remove("studio-nose-mode");
    gearboxInspector?.classList.remove("open");
    btnToggleGearboxInspector?.classList.remove("active");
    btnToggleGearboxInspector?.setAttribute("aria-pressed", "false");
    noseconeInspector?.classList.remove("open");
    btnToggleNoseInspector?.classList.remove("active");
    btnToggleNoseInspector?.setAttribute("aria-pressed", "false");
    selectGear(null, false);
    setViewportMode("rotor");
    const r = workingDesign.rotor.radius_mm;
    const l = Math.max(0, r - workingDesign.rotor.hub_radius_mm);
    if (hudRotorSpec) {
      hudRotorSpec.textContent = `R ${r} · L ${l.toFixed(0)} mm · ${workingDesign.rotor.blade_count}B`;
    }
    if (atelierHudSpec) {
      atelierHudSpec.textContent = `R ${r} · L ${l.toFixed(0)} mm · ${workingDesign.rotor.blade_count}B`;
    }
  }
  updateCameraViewportOffset();
  syncDockAccessibilityState();
  syncTopDockOffset();
  scheduleAutoSave();
}

tabStudioBlade?.addEventListener("click", () => setStudioMode("blade"));
tabStudioNose?.addEventListener("click", () => setStudioMode("nose"));
tabStudioGearbox?.addEventListener("click", () => setStudioMode("gearbox"));

btnCloseNoseInspector?.addEventListener("click", () => {
  noseconeInspector?.classList.remove("open");
  btnToggleNoseInspector?.classList.remove("active");
  btnToggleNoseInspector?.setAttribute("aria-pressed", "false");
  updateCameraViewportOffset();
  syncDockAccessibilityState();
});

btnToggleNoseInspector?.addEventListener("click", () => {
  const isOpen = noseconeInspector?.classList.toggle("open");
  btnToggleNoseInspector.classList.toggle("active", Boolean(isOpen));
  btnToggleNoseInspector.setAttribute("aria-pressed", String(Boolean(isOpen)));
  updateCameraViewportOffset();
  syncDockAccessibilityState();
});

noseProfileTabs?.querySelectorAll<HTMLButtonElement>("[data-nose-profile]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const p = btn.dataset.noseProfile as NoseConeAeroProfile | undefined;
    if (!p) return;
    activeNoseProfile = p;
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
});

noseWrapTabs?.querySelectorAll<HTMLButtonElement>("[data-nose-wrap]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const w = btn.dataset.noseWrap as NoseConeWrapStyle | undefined;
    if (!w) return;
    activeNoseWrap = w;
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
});

noseFairingTabs?.querySelectorAll<HTMLButtonElement>("[data-nose-fairing]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const f = btn.dataset.noseFairing as NoseConeFairingStyle | undefined;
    if (!f) return;
    activeNoseFairing = f;
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
});

for (const [btn, v] of [
  [btnNoseViewMounted, "mounted"],
  [btnNoseViewOnly, "cone_only"],
  [btnNoseViewRear, "rear_fit"],
] as const) {
  btn?.addEventListener("click", () => {
    activeNoseView = v;
    frameNoseCamera(v);
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
}

btnNoseCutaway?.addEventListener("click", () => {
  noseCutawayMode = !noseCutawayMode;
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

btnTbNoseSpin?.addEventListener("click", () => {
  spinRotorMode = !spinRotorMode;
  btnViewSpin.classList.toggle("active", spinRotorMode);
  btnViewSpin.setAttribute("aria-pressed", String(spinRotorMode));
  btnTbGearSpin?.classList.toggle("active", spinRotorMode);
  btnTbGearSpin?.setAttribute("aria-pressed", String(spinRotorMode));
  btnTbNoseSpin.classList.toggle("active", spinRotorMode);
  btnTbNoseSpin.setAttribute("aria-pressed", String(spinRotorMode));
});

inputNoseEnabled?.addEventListener("change", () => {
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

selectNoseHubFit?.addEventListener("change", () => {
  if (sliderNoseSkirt) {
    const currSkirt = Number.parseFloat(sliderNoseSkirt.value || "20") || 20;
    if (selectNoseHubFit.value === "match_design" && currSkirt <= 20) {
      sliderNoseSkirt.value = String(
        Math.min(52, Math.max(20, Math.round(workingDesign.hub.length_mm * 0.62))),
      );
    } else if (selectNoseHubFit.value === "kidwind4_lockrev4" && currSkirt > 24) {
      sliderNoseSkirt.value = "20";
    }
  }
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

[
  sliderNoseSlide,
  sliderNoseFairingSpan,
  sliderNoseFairingBlend,
  sliderNoseLength,
  sliderNoseSkirt,
  sliderNoseWall,
  sliderNoseGap,
  sliderNoseTrefoilTol,
].forEach((slider) => {
  slider?.addEventListener("input", () => {
    rebuild3D(workingDesign);
  });
  slider?.addEventListener("change", () => {
    scheduleAutoSave();
  });
});

function exportNoseConeTargetStl(target: "cone" | "cuff") {
  const cfg = readCurrentNoseConeConfig();
  const bladeMeshInput = buildNoseBladeMeshInputForConfig(workingDesign, cfg);
  const bladeCtx = getNoseConeBladeContext(workingDesign, bladeMeshInput);
  const bytes = exportNoseConeStlBytes(cfg, bladeCtx, target);
  const effDia =
    cfg.hub_fit_mode === "kidwind4_lockrev4" ? cfg.hub_diameter_mm : bladeCtx.hub_diameter_mm;
  const suffix =
    target === "cuff"
      ? `nose-cuffs-${bladeCtx.blade_count}B`
      : `nosecone-${cfg.aero_profile}-${cfg.wrap_style}-D${effDia.toFixed(0)}`;
  const filename = `bladelab-${suffix}.stl`;
  triggerBlobDownload(bytes, filename, "model/stl");
  exportStatus.textContent = `Saved ${filename} (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
}

btnExportNoseStl?.addEventListener("click", () => exportNoseConeTargetStl("cone"));
btnTbNoseExport?.addEventListener("click", () => exportNoseConeTargetStl("cone"));
btnExportNoseMenu?.addEventListener("click", () => exportNoseConeTargetStl("cone"));
btnExportNoseCuffStl?.addEventListener("click", () => exportNoseConeTargetStl("cuff"));

btnCloseGearboxInspector?.addEventListener("click", () => {
  gearboxInspector?.classList.remove("open");
  btnToggleGearboxInspector?.classList.remove("active");
  btnToggleGearboxInspector?.setAttribute("aria-pressed", "false");
  syncDockAccessibilityState();
});

btnToggleGearboxInspector?.addEventListener("click", () => {
  const isOpen = gearboxInspector?.classList.toggle("open");
  btnToggleGearboxInspector.classList.toggle("active", Boolean(isOpen));
  btnToggleGearboxInspector.setAttribute("aria-pressed", String(Boolean(isOpen)));
  syncDockAccessibilityState();
});

btnSelectGearCalc?.addEventListener("click", () => {
  if (gearboxInspector) {
    gearboxInspector.classList.add("open");
    btnToggleGearboxInspector?.classList.add("active");
    btnToggleGearboxInspector?.setAttribute("aria-pressed", "true");
  }
  btnSelectGearCalc.classList.add("active");
  btnSelectGearTrain?.classList.remove("active");
  btnSelectGearG1?.classList.remove("active");
  btnSelectGearG2?.classList.remove("active");
  btnSelectGearG3?.classList.remove("active");
  gearCalcCard?.scrollIntoView({ behavior: "smooth", block: "nearest" });
});
btnSelectGearTrain?.addEventListener("click", () => selectGear(null, true));
btnSelectGearG1?.addEventListener("click", () => selectGear(1, true));
btnSelectGearG2?.addEventListener("click", () => selectGear(2, true));
btnSelectGearG3?.addEventListener("click", () => selectGear(3, true));

btnViewSingle.addEventListener("click", () => setViewportMode("single"));
btnViewRotor.addEventListener("click", () => setViewportMode("rotor"));
btnViewGearbox?.addEventListener("click", () => setStudioMode("gearbox"));
btnGearbox3dView?.addEventListener("click", () => {
  setStudioMode(studioMode === "gearbox" ? "blade" : "gearbox");
});

btnTbGearLayoutSide?.addEventListener("click", () => {
  activeGearLayoutMode = "side_by_side";
  btnTbGearLayoutSide.classList.add("active");
  btnTbGearLayoutMesh?.classList.remove("active");
  btnGearLayoutSide?.classList.add("active");
  btnGearLayoutMesh?.classList.remove("active");
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

btnTbGearLayoutMesh?.addEventListener("click", () => {
  activeGearLayoutMode = "meshed";
  btnTbGearLayoutMesh.classList.add("active");
  btnTbGearLayoutSide?.classList.remove("active");
  btnGearLayoutMesh?.classList.add("active");
  btnGearLayoutSide?.classList.remove("active");
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

btnTbGearSpin?.addEventListener("click", () => {
  btnViewSpin.click();
  btnTbGearSpin.classList.toggle("active", spinRotorMode);
});

btnTbGearExportAll?.addEventListener("click", () => {
  btnExportGearsAll?.click();
});

btnGearLayoutSide?.addEventListener("click", () => {
  activeGearLayoutMode = "side_by_side";
  btnGearLayoutSide.classList.add("active");
  btnGearLayoutMesh?.classList.remove("active");
  btnTbGearLayoutSide?.classList.add("active");
  btnTbGearLayoutMesh?.classList.remove("active");
  if (viewMode !== "gearbox") {
    setStudioMode("gearbox");
  } else {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  }
});

btnGearLayoutMesh?.addEventListener("click", () => {
  activeGearLayoutMode = "meshed";
  btnGearLayoutMesh.classList.add("active");
  btnGearLayoutSide?.classList.remove("active");
  btnTbGearLayoutMesh?.classList.add("active");
  btnTbGearLayoutSide?.classList.remove("active");
  if (viewMode !== "gearbox") {
    setStudioMode("gearbox");
  } else {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  }
});

function applyGearboxPresetAndRefresh(key: GearboxPresetKey) {
  const cur = readCurrentGearboxConfig();
  const preset = getGearboxPreset(key);
  applyGearboxConfigToDom({
    ...preset,
    layout_mode: activeGearLayoutMode,
    engrave_mode: cur.engrave_mode,
    engrave_face: cur.engrave_face,
    engrave_depth_mm: cur.engrave_depth_mm,
    engrave_font_size_mm: cur.engrave_font_size_mm,
    engrave_label_style: cur.engrave_label_style,
  });
  if (viewMode !== "gearbox") {
    updateGearboxPanelUi();
  }
  rebuild3D(workingDesign);
  renderGearCalcResults();
  scheduleAutoSave();
}

btnGearPresetGear425?.addEventListener("click", () => applyGearboxPresetAndRefresh("gear4_25"));
btnGearPresetGear45?.addEventListener("click", () => applyGearboxPresetAndRefresh("gear4_5_direct"));
btnGearPresetComp11?.addEventListener("click", () => applyGearboxPresetAndRefresh("comp_11_2"));

selectG1HelixHand?.addEventListener("change", () => {
  if (selectG3HelixHand) {
    const g1Hand = selectG1HelixHand.value === "1" ? "1" : "-1";
    const stage = (selectGearStageMode?.value as GearboxStageMode) || "compound_2stage";
    selectG3HelixHand.value = stage === "direct_1stage" ? (g1Hand === "1" ? "-1" : "1") : g1Hand;
  }
});

selectGearStageMode?.addEventListener("change", () => {
  if (selectG3HelixHand && selectG1HelixHand) {
    const g1Hand = selectG1HelixHand.value === "1" ? "1" : "-1";
    const stage = (selectGearStageMode.value as GearboxStageMode) || "compound_2stage";
    selectG3HelixHand.value = stage === "direct_1stage" ? (g1Hand === "1" ? "-1" : "1") : g1Hand;
  }
});

[
  selectGearStageMode,
  inputGearModule,
  inputGearHelix,
  inputGearPressure,
  inputGearBacklash,
  selectGearCutoutStyle,
  inputGearHoleDia,
  inputGearSpokeWidth,
  inputGearRimWall,
  inputGearHubRing,
  inputG1Teeth,
  inputG1Face,
  selectG1Spokes,
  inputG1Bore,
  inputG1DFlat,
  inputG1HubDia,
  inputG1HubH,
  selectG1HelixHand,
  inputG2WheelTeeth,
  inputG2WheelFace,
  selectG2Spokes,
  inputG2PinionTeeth,
  inputG2PinionFace,
  inputG2Bore,
  inputG2DFlat,
  inputG3Teeth,
  inputG3Face,
  inputG3Bore,
  inputG3DFlat,
  inputG3BossH,
  selectG3HelixHand,
  selectGearEngraveMode,
  selectGearEngraveFace,
  inputGearEngraveDepth,
  inputGearEngraveSize,
  selectGearEngraveLabel,
].forEach((el) => {
  el?.addEventListener("change", () => {
    rebuild3D(workingDesign);
    renderGearCalcResults();
    scheduleAutoSave();
  });
});

function formatGearCalcTierLabel(tier: TwoStageGearCandidate["feasibility"]): string {
  if (tier === "standard") return "Standard z≥17";
  if (tier === "robust") return "Robust Shift";
  if (tier === "caution") return "Caution";
  if (tier === "borderline") return "Borderline";
  return "Impractical";
}

function syncGearCalcControlsToDom() {
  const cfg = readCurrentGearboxConfig();
  gearCalcState.module_mm = cfg.module_mm;
  gearCalcState.pressure_angle_deg = cfg.pressure_angle_deg;

  const setNum = (el: HTMLInputElement | null, val: number) => {
    if (el && document.activeElement !== el) {
      el.value = String(val);
    }
  };
  setNum(inputGearCalcTarget, gearCalcState.target_ratio);
  setNum(inputModalCalcTarget, gearCalcState.target_ratio);
  setNum(inputGearCalcCenter, gearCalcState.center_distance_mm);
  setNum(inputModalCalcCenter, gearCalcState.center_distance_mm);
  setNum(inputGearCalcGap, gearCalcState.center_distance_gap_mm);
  setNum(inputModalCalcGap, gearCalcState.center_distance_gap_mm);
  setNum(inputGearCalcTol, gearCalcState.tolerance_pct);
  setNum(inputModalCalcTol, gearCalcState.tolerance_pct);
  setNum(inputGearCalcMinPinion, gearCalcState.min_pinion_teeth);
  setNum(inputModalCalcMinPinion, gearCalcState.min_pinion_teeth);

  if (selectGearCalcCenterMode) selectGearCalcCenterMode.value = gearCalcState.center_mode;
  if (selectModalCalcCenterMode) selectModalCalcCenterMode.value = gearCalcState.center_mode;
  if (selectGearCalcShiftMode) selectGearCalcShiftMode.value = gearCalcState.shift_mode;
  if (selectModalCalcShiftMode) selectModalCalcShiftMode.value = gearCalcState.shift_mode;
  if (selectGearCalcSort) selectGearCalcSort.value = gearCalcState.sort_by;
  if (inputGearCalcAutoSyncAero) inputGearCalcAutoSyncAero.checked = gearCalcAutoSyncAero;

  const isFree = gearCalcState.center_mode === "free";
  const isUnshifted = gearCalcState.shift_mode === "unshifted_gap";
  if (inputGearCalcCenter) inputGearCalcCenter.disabled = isFree;
  if (inputModalCalcCenter) inputModalCalcCenter.disabled = isFree;
  if (inputGearCalcTol) inputGearCalcTol.disabled = gearCalcState.show_all;
  if (inputModalCalcTol) inputModalCalcTol.disabled = gearCalcState.show_all;

  const pm1Disabled = isFree || isUnshifted;
  if (btnCalcFilterPm1) btnCalcFilterPm1.disabled = pm1Disabled;
  if (btnModalCalcFilterPm1) btnModalCalcFilterPm1.disabled = pm1Disabled;

  const syncChip = (btn: HTMLButtonElement | null, active: boolean) => {
    if (!btn) return;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  };
  syncChip(btnGearCalcShowAll, gearCalcState.show_all);
  syncChip(btnModalCalcShowAll, gearCalcState.show_all);
  syncChip(btnCalcFilterSym, gearCalcState.symmetric_only);
  syncChip(btnModalCalcFilterSym, gearCalcState.symmetric_only);
  syncChip(btnCalcFilterZ17, gearCalcState.no_undercut_only);
  syncChip(btnModalCalcFilterZ17, gearCalcState.no_undercut_only);
  syncChip(btnCalcFilterPm1, gearCalcState.allow_z_sum_pm1 && !pm1Disabled);
  syncChip(btnModalCalcFilterPm1, gearCalcState.allow_z_sum_pm1 && !pm1Disabled);
  syncChip(btnCalcFilterHunt, gearCalcState.hunting_only);
  syncChip(btnCalcFilterHunt, gearCalcState.hunting_only);
  syncChip(btnCalcSwapStages, gearCalcState.swap_stages);
  syncChip(btnModalCalcSwapStages, gearCalcState.swap_stages);

  gearCalcModalTable
    ?.querySelectorAll<HTMLButtonElement>("button.sort-th-btn")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.calcSort === gearCalcState.sort_by);
    });
}

function applyCalculatedGearCandidate(cand: TwoStageGearCandidate) {
  const curCfg = readCurrentGearboxConfig();
  const nextCfg = applyGearCandidateToConfig(
    {
      ...curCfg,
      module_mm: gearCalcState.module_mm,
      pressure_angle_deg: gearCalcState.pressure_angle_deg,
    },
    cand,
    gearCalcState.shift_mode,
    gearCalcState.center_distance_gap_mm,
  );
  applyGearboxConfigToDom(nextCfg);
  rebuild3D(workingDesign);

  const m = computeGearboxMetrics(nextCfg);
  if (gearCalcAutoSyncAero && inputGenGearRatio) {
    inputGenGearRatio.value = String(m.total_ratio);
    syncGearQuickButtons(m.total_ratio);
    updateAeroPanel(workingDesign);
  }
  renderGearCalcResults();
  scheduleAutoSave();
  exportStatus.textContent = `Applied ${cand.stage1.z_wheel}:${cand.stage1.z_pinion} × ${cand.stage2.z_wheel}:${cand.stage2.z_pinion} (${m.total_ratio.toFixed(2)}:1 · a₁₂=${m.center_distance_12_mm.toFixed(2)} mm)`;
}

function renderGearCalcResults() {
  const curCfg = readCurrentGearboxConfig();
  gearCalcState.module_mm = curCfg.module_mm;
  gearCalcState.pressure_angle_deg = curCfg.pressure_angle_deg;
  const result = solveTwoStageGearSystems(gearCalcState);
  latestGearCalcResult = result;

  if (gearCalcCountBadge) {
    gearCalcCountBadge.textContent = result.truncated
      ? `${result.candidates.length}/${result.total_matches}`
      : `${result.total_matches} match${result.total_matches === 1 ? "" : "es"}`;
  }
  if (gearCalcModalSummary) {
    const zSumInfo =
      result.searched_z_sums.length > 0
        ? `z_sum ∈ {${result.searched_z_sums.join(",")}}`
        : "free shaft distance";
    gearCalcModalSummary.textContent = `${result.total_matches} matches · m=${result.query.module_mm} · ${zSumInfo}${
      result.truncated ? ` (showing top ${result.candidates.length})` : ""
    }`;
  }

  if (gearCalcList) {
    gearCalcList.innerHTML = "";
    if (result.candidates.length === 0) {
      const empty = document.createElement("div");
      empty.className = "gear-calc-empty";
      empty.textContent =
        "No combinations match these filters. Try widening Tolerance (±%), enabling ±1 Sum, or clicking Show All.";
      gearCalcList.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (const cand of result.candidates) {
        const s1 = cand.stage1;
        const s2 = cand.stage2;
        const isActive = matchesGearCandidateConfig(curCfg, cand);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `gear-calc-row${isActive ? " active" : ""}`;
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", String(isActive));
        btn.dataset.candId = cand.id;
        btn.title = `${cand.feasibility_note} — Click to apply to 3D gears`;

        const errSign = cand.error_pct >= 0 ? "+" : "";
        const errText = gearCalcState.show_all
          ? `z_sum ${s1.z_sum}/${s2.z_sum}`
          : `${errSign}${cand.error_pct.toFixed(2)}%`;

        const top = document.createElement("div");
        top.className = "gear-calc-row-top";
        const ratioSpan = document.createElement("span");
        ratioSpan.className = "gear-calc-row-ratio";
        ratioSpan.innerHTML = `${cand.total_ratio.toFixed(3)}:1 <span class="gear-calc-row-err">${errText}</span>`;
        const badge = document.createElement("span");
        badge.className = `gear-calc-tier tier-${cand.feasibility}`;
        badge.textContent = isActive ? "Applied" : formatGearCalcTierLabel(cand.feasibility);
        top.append(ratioSpan, badge);

        const mid = document.createElement("div");
        mid.className = "gear-calc-row-mid";
        mid.textContent = `S1 ${s1.z_wheel}:${s1.z_pinion} (r ${s1.r_wheel_mm.toFixed(2)}/${s1.r_pinion_mm.toFixed(2)}) · S2 ${s2.z_wheel}:${s2.z_pinion} (r ${s2.r_wheel_mm.toFixed(2)}/${s2.r_pinion_mm.toFixed(2)})`;

        const bot = document.createElement("div");
        bot.className = "gear-calc-row-bot";
        const leftBot = document.createElement("span");
        leftBot.textContent = `a ${s1.a_work_mm.toFixed(2)}/${s2.a_work_mm.toFixed(2)} mm · εα ${cand.min_contact_ratio.toFixed(2)}`;
        const rightBot = document.createElement("span");
        rightBot.textContent = `x ${s1.x_pinion >= 0 ? "+" : ""}${s1.x_pinion.toFixed(2)}/${s2.x_pinion >= 0 ? "+" : ""}${s2.x_pinion.toFixed(2)}`;
        bot.append(leftBot, rightBot);

        btn.append(top, mid, bot);
        btn.addEventListener("click", () => applyCalculatedGearCandidate(cand));
        frag.appendChild(btn);
      }
      gearCalcList.appendChild(frag);
    }
  }

  if (gearCalcModalTbody) {
    gearCalcModalTbody.innerHTML = "";
    const frag = document.createDocumentFragment();
    result.candidates.forEach((cand, idx) => {
      const s1 = cand.stage1;
      const s2 = cand.stage2;
      const isActive = matchesGearCandidateConfig(curCfg, cand);
      const tr = document.createElement("tr");
      if (isActive) tr.className = "active";
      tr.title = cand.feasibility_note;

      const errSign = cand.error_pct >= 0 ? "+" : "";
      const fmtX = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}`;
      tr.innerHTML = `
        <td class="num">${idx + 1}</td>
        <td class="num"><strong>${cand.total_ratio.toFixed(4)}</strong></td>
        <td class="num">${errSign}${cand.error_pct.toFixed(2)}%</td>
        <td><strong>${s1.z_wheel}:${s1.z_pinion}</strong> <span style="color:var(--text-muted)">(${s1.z_sum})</span></td>
        <td class="num">${s1.r_wheel_mm.toFixed(2)}, ${s1.r_pinion_mm.toFixed(2)} / ${s1.ra_wheel_mm.toFixed(2)}, ${s1.ra_pinion_mm.toFixed(2)}</td>
        <td><strong>${s2.z_wheel}:${s2.z_pinion}</strong> <span style="color:var(--text-muted)">(${s2.z_sum})</span></td>
        <td class="num">${s2.r_wheel_mm.toFixed(2)}, ${s2.r_pinion_mm.toFixed(2)} / ${s2.ra_wheel_mm.toFixed(2)}, ${s2.ra_pinion_mm.toFixed(2)}</td>
        <td class="num">${s1.a_work_mm.toFixed(2)} / ${s2.a_work_mm.toFixed(2)}</td>
        <td>(${fmtX(s1.x_wheel)}, ${fmtX(s1.x_pinion)}) / (${fmtX(s2.x_wheel)}, ${fmtX(s2.x_pinion)})</td>
        <td class="num">${cand.min_contact_ratio.toFixed(2)}</td>
        <td><span class="gear-calc-tier tier-${cand.feasibility}">${formatGearCalcTierLabel(cand.feasibility)}</span></td>
        <td><button type="button" class="btn-mini${isActive ? " active" : ""}">${isActive ? "Applied" : "Apply"}</button></td>
      `;
      tr.addEventListener("click", () => applyCalculatedGearCandidate(cand));
      frag.appendChild(tr);
    });
    gearCalcModalTbody.appendChild(frag);
  }
}

function openGearCalcModal() {
  if (!gearCalcModal) return;
  syncGearCalcControlsToDom();
  renderGearCalcResults();
  gearCalcModal.hidden = false;
  btnCloseGearCalcModal?.focus();
}

function closeGearCalcModal() {
  if (!gearCalcModal) return;
  gearCalcModal.hidden = true;
}

function updateGearCalcQuery(patch: Partial<GearCalcQuery>) {
  gearCalcState = { ...gearCalcState, ...patch };
  syncGearCalcControlsToDom();
  renderGearCalcResults();
  scheduleAutoSave();
}

btnGearCalcExpand?.addEventListener("click", openGearCalcModal);
btnCloseGearCalcModal?.addEventListener("click", closeGearCalcModal);
gearCalcModal?.addEventListener("click", (ev) => {
  if (ev.target === gearCalcModal) closeGearCalcModal();
});

[
  [inputGearCalcTarget, "input"],
  [inputModalCalcTarget, "input"],
  [inputGearCalcCenter, "change"],
  [inputModalCalcCenter, "change"],
  [inputGearCalcGap, "change"],
  [inputModalCalcGap, "change"],
  [inputGearCalcTol, "input"],
  [inputModalCalcTol, "input"],
  [inputGearCalcMinPinion, "change"],
  [inputModalCalcMinPinion, "change"],
].forEach(([el, evt]) => {
  (el as HTMLInputElement | null)?.addEventListener(evt as string, () => {
    const raw = Number.parseFloat((el as HTMLInputElement).value);
    if (!Number.isFinite(raw)) return;
    if (el === inputGearCalcTarget || el === inputModalCalcTarget) {
      updateGearCalcQuery({ target_ratio: raw, show_all: false });
    } else if (el === inputGearCalcCenter || el === inputModalCalcCenter) {
      updateGearCalcQuery({ center_distance_mm: raw });
    } else if (el === inputGearCalcGap || el === inputModalCalcGap) {
      updateGearCalcQuery({ center_distance_gap_mm: raw });
    } else if (el === inputGearCalcTol || el === inputModalCalcTol) {
      updateGearCalcQuery({ tolerance_pct: raw });
    } else if (el === inputGearCalcMinPinion || el === inputModalCalcMinPinion) {
      updateGearCalcQuery({ min_pinion_teeth: raw });
    }
  });
});

[selectGearCalcCenterMode, selectModalCalcCenterMode].forEach((el) => {
  el?.addEventListener("change", () => {
    updateGearCalcQuery({
      center_mode: (el.value as GearCenterDistanceMode) || "fixed",
    });
  });
});

[selectGearCalcShiftMode, selectModalCalcShiftMode].forEach((el) => {
  el?.addEventListener("change", () => {
    updateGearCalcQuery({
      shift_mode: (el.value as GearShiftMode) || "profile_fdm",
    });
  });
});

selectGearCalcSort?.addEventListener("change", () => {
  updateGearCalcQuery({
    sort_by: (selectGearCalcSort.value as GearCalcSortBy) || "error",
  });
});

gearCalcModalTable
  ?.querySelectorAll<HTMLButtonElement>("button.sort-th-btn")
  .forEach((btn) => {
    btn.addEventListener("click", () => {
      const sortKey = (btn.dataset.calcSort as GearCalcSortBy) || "error";
      updateGearCalcQuery({ sort_by: sortKey });
    });
  });

inputGearCalcAutoSyncAero?.addEventListener("change", () => {
  gearCalcAutoSyncAero = Boolean(inputGearCalcAutoSyncAero.checked);
});

[btnGearCalcShowAll, btnModalCalcShowAll].forEach((btn) => {
  btn?.addEventListener("click", () => {
    updateGearCalcQuery({ show_all: !gearCalcState.show_all });
  });
});
[btnCalcFilterSym, btnModalCalcFilterSym].forEach((btn) => {
  btn?.addEventListener("click", () => {
    updateGearCalcQuery({ symmetric_only: !gearCalcState.symmetric_only });
  });
});
[btnCalcFilterZ17, btnModalCalcFilterZ17].forEach((btn) => {
  btn?.addEventListener("click", () => {
    updateGearCalcQuery({ no_undercut_only: !gearCalcState.no_undercut_only });
  });
});
[btnCalcFilterPm1, btnModalCalcFilterPm1].forEach((btn) => {
  btn?.addEventListener("click", () => {
    updateGearCalcQuery({ allow_z_sum_pm1: !gearCalcState.allow_z_sum_pm1 });
  });
});
btnCalcFilterHunt?.addEventListener("click", () => {
  updateGearCalcQuery({ hunting_only: !gearCalcState.hunting_only });
});
[btnCalcSwapStages, btnModalCalcSwapStages].forEach((btn) => {
  btn?.addEventListener("click", () => {
    updateGearCalcQuery({ swap_stages: !gearCalcState.swap_stages });
  });
});

btnGearCalcAeroOpt?.addEventListener("click", () => {
  const targetG =
    latestMaxOutReport?.opt_gear_ratio ||
    Number.parseFloat(inputGenGearRatio?.value || "16.0") ||
    16.0;
  updateGearCalcQuery({ target_ratio: Number(targetG.toFixed(2)), show_all: false });
});

btnOpenGearCalcFromAero?.addEventListener("click", () => {
  const targetG =
    latestMaxOutReport?.opt_gear_ratio ||
    Number.parseFloat(inputGenGearRatio?.value || "16.0") ||
    16.0;
  setStudioMode("gearbox");
  gearCalcState = {
    ...gearCalcState,
    target_ratio: Number(targetG.toFixed(2)),
    show_all: false,
  };
  syncGearCalcControlsToDom();
  renderGearCalcResults();
  btnSelectGearCalc?.click();
});

btnGearSolveRatio?.addEventListener("click", () => {
  const targetG =
    latestMaxOutReport?.opt_gear_ratio ||
    Number.parseFloat(inputGenGearRatio?.value || "3.0") ||
    3.0;
  const solved = solveGearTeethForTargetRatio(readCurrentGearboxConfig(), targetG);
  applyGearboxConfigToDom(solved);
  const m = computeGearboxMetrics(solved);
  if (inputGenGearRatio) {
    inputGenGearRatio.value = String(m.total_ratio);
    syncGearQuickButtons(m.total_ratio);
  }
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

btnGearSyncAero?.addEventListener("click", () => {
  const m = computeGearboxMetrics(readCurrentGearboxConfig());
  if (inputGenGearRatio) {
    inputGenGearRatio.value = String(m.total_ratio);
    syncGearQuickButtons(m.total_ratio);
  }
  updateAeroPanel(workingDesign);
  scheduleAutoSave();
});

function exportGearboxTargetStl(target: GearExportTarget) {
  const cfg = readCurrentGearboxConfig();
  const m = computeGearboxMetrics(cfg);
  const bytes = exportGearStlBytes(cfg, target);
  const suffix =
    target === "all"
      ? `all-3gears-G${m.total_ratio.toFixed(2)}-m${cfg.module_mm}`
      : target === "gear1"
        ? `gear1-rotor-${cfg.g1_teeth}T-m${cfg.module_mm}`
        : target === "gear2"
          ? `gear2-compound-${cfg.g2_wheel_teeth}T-${cfg.g2_pinion_teeth}T-m${cfg.module_mm}`
          : `gear3-pinion-${cfg.g3_teeth}T-m${cfg.module_mm}`;
  const filename = `bladelab-${suffix}.stl`;
  triggerBlobDownload(bytes, filename, "model/stl");
  exportStatus.textContent = `Saved ${filename} (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
}

btnExportGearsAll?.addEventListener("click", () => exportGearboxTargetStl("all"));
btnExportGear1?.addEventListener("click", () => exportGearboxTargetStl("gear1"));
btnExportGear2?.addEventListener("click", () => exportGearboxTargetStl("gear2"));
btnExportGear3?.addEventListener("click", () => exportGearboxTargetStl("gear3"));

btnViewWireframe.addEventListener("click", () => {
  wireframeMode = !wireframeMode;
  btnViewWireframe.classList.toggle("active", wireframeMode);
  btnViewWireframe.setAttribute("aria-pressed", String(wireframeMode));
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

btnViewSpin.addEventListener("click", () => {
  spinRotorMode = !spinRotorMode;
  btnViewSpin.classList.toggle("active", spinRotorMode);
  btnViewSpin.setAttribute("aria-pressed", String(spinRotorMode));
  btnTbGearSpin?.classList.toggle("active", spinRotorMode);
  btnTbGearSpin?.setAttribute("aria-pressed", String(spinRotorMode));
  btnTbNoseSpin?.classList.toggle("active", spinRotorMode);
  btnTbNoseSpin?.setAttribute("aria-pressed", String(spinRotorMode));
});

selectHeatmapMode.addEventListener("change", () => {
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

selectPrinterPreset.addEventListener("change", () => {
  const preset = (selectPrinterPreset.value || "bambu_256") as PrinterPresetKey;
  if (preset !== "custom") {
    const spec = PRINTER_PRESETS[preset];
    if (spec) {
      inputPrinterMaxZ.value = String(spec.max_z_mm);
    }
  }
  updatePrinterFitStatus(workingDesign);
  scheduleAutoSave();
});

inputPrinterMaxZ.addEventListener("change", () => {
  selectPrinterPreset.value = "custom";
  updatePrinterFitStatus(workingDesign);
  scheduleAutoSave();
});

inputMfgMinTe?.addEventListener("change", () => {
  const raw = Number.parseFloat(inputMfgMinTe.value);
  if (Number.isFinite(raw)) {
    commitDesign(updateMinTrailingEdgeMm(workingDesign, raw));
  }
});

btnAutoFitPrinter.addEventListener("click", () => {
  const preset = (selectPrinterPreset.value || "bambu_256") as PrinterPresetKey;
  const customZ = Number.parseFloat(inputPrinterMaxZ.value) || 256;
  const fit = evaluatePrinterBuildFit(
    workingDesign,
    readCurrentFabricationSnapshot(),
    preset,
    customZ,
  );
  selectSplitParts.value = String(fit.recommended_split_parts);
  sliderSplitRatio.value = String(fit.recommended_split_ratio_pct);
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

btnCamIso.addEventListener("click", () => {
  if (studioMode === "nose") {
    frameNoseCamera(activeNoseView);
    return;
  }
  if (viewMode === "gearbox") {
    const gm = computeGearboxMetrics(readCurrentGearboxConfig());
    const span = Math.max(120, gm.total_span_width_mm);
    camera.position.set(0, span * 0.85, span * 1.15);
    controls.target.set(0, 8, 0);
    controls.update();
    return;
  }
  const r = workingDesign.rotor.radius_mm;
  camera.position.set(r * 0.85, r * 0.65, r * 1.35);
  controls.target.set(0, 0, viewMode === "rotor" ? 0 : r * 0.5);
  controls.update();
});

btnCamTop.addEventListener("click", () => {
  if (studioMode === "nose") {
    camera.position.set(0, 210, 0.01);
    controls.target.set(0, 20, 0);
    controls.update();
    return;
  }
  if (viewMode === "gearbox") {
    const gm = computeGearboxMetrics(readCurrentGearboxConfig());
    const span = Math.max(120, gm.total_span_width_mm);
    camera.position.set(0, span * 1.5, 0.01);
    controls.target.set(0, 0, 0);
    controls.update();
    return;
  }
  const r = workingDesign.rotor.radius_mm;
  camera.position.set(0, r * 1.9, 0.01);
  controls.target.set(0, 0, viewMode === "rotor" ? 0 : r * 0.5);
  controls.update();
});

btnCamTip.addEventListener("click", () => {
  if (studioMode === "nose") {
    camera.position.set(175, 22, 0.01);
    controls.target.set(0, 22, 0);
    controls.update();
    return;
  }
  if (viewMode === "gearbox") {
    const gm = computeGearboxMetrics(readCurrentGearboxConfig());
    const span = Math.max(120, gm.total_span_width_mm);
    camera.position.set(0, 12, span * 1.3);
    controls.target.set(0, 10, 0);
    controls.update();
    return;
  }
  const r = workingDesign.rotor.radius_mm;
  camera.position.set(0, 60, r * 1.75);
  controls.target.set(0, 0, viewMode === "rotor" ? 0 : r * 0.5);
  controls.update();
});

// ---- CAD & Mesh Export Listeners (STL, 3MF, STEP, JSON) ----
function triggerBlobDownload(bytes: Uint8Array | string, filename: string, mime: string) {
  const blob =
    typeof bytes === "string"
      ? new Blob([bytes], { type: mime })
      : new Blob([bytes.buffer as ArrayBuffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function buildFreshWingletStlBytes(
  design: Design,
  winglet: WingletConfig,
  overrideActivePart?: number | null,
): Uint8Array {
  // Build an unexploded mesh (explode_gap_mm = 0) so winglet STL is always fresh and print-ready
  const rawFab = JSON.parse(buildFabricationOverridesJson(overrideActivePart)) as Record<
    string,
    unknown
  >;
  delete rawFab.explode_gap_mm;
  const fabJsonStr = JSON.stringify(rawFab);
  const meshData = build_mesh(JSON.stringify(design), fabJsonStr);
  let posCopy: Float32Array;
  let idxCopy: Uint32Array;
  try {
    posCopy = new Float32Array(meshData.positions as Float32Array);
    idxCopy = new Uint32Array(meshData.indices as Uint32Array);
  } finally {
    meshData.free();
  }
  applyWingletToBladeGeometry(posCopy, design, winglet);
  const cleanGeo = buildCleanBladeGeometry(posCopy, idxCopy, 32);
  try {
    const posAttr = cleanGeo.getAttribute("position") as THREE.BufferAttribute;
    const bladeFlat = posAttr.array as Float32Array;
    let finalFlat: Float32Array = bladeFlat;
    if (getActiveSupportFinMode() !== "off") {
      const finData = build_support_fins(JSON.stringify(design), fabJsonStr);
      try {
        const fFlat = expandIndexedMeshToFlatPositions(
          finData.fins_positions as Float32Array,
          finData.fins_indices as Uint32Array,
        );
        const tFlat = expandIndexedMeshToFlatPositions(
          finData.tines_positions as Float32Array,
          finData.tines_indices as Uint32Array,
        );
        const combined = new Float32Array(bladeFlat.length + fFlat.length + tFlat.length);
        combined.set(bladeFlat, 0);
        combined.set(fFlat, bladeFlat.length);
        combined.set(tFlat, bladeFlat.length + fFlat.length);
        finalFlat = combined;
      } finally {
        finData.free();
      }
    }
    return exportBufferGeometryStlBytes(
      finalFlat,
      `BladeLab R${design.rotor.radius_mm} Winglet Blade STL`,
    );
  } finally {
    cleanGeo.dispose();
  }
}

async function handleExport(format: "stl" | "3mf" | "step") {
  const part = selectExportPart.value as "blade" | "assembly" | "hub";
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const activePartSuffix =
    part === "blade" && splitParts > 1 && selectSplitActivePart.value !== "all"
      ? `-part${Number.parseInt(selectSplitActivePart.value, 10) + 1}`
      : "";
  const holeSuffix = part !== "hub" && inputSparHoleEnabled.checked ? "-cfhole" : "";
  const jointSuffix =
    part === "blade" && format !== "step" && splitParts > 1 && selectAlignShape.value !== "none"
      ? "-joint"
      : "";
  const finSuffix =
    part === "blade" && format !== "step" && getActiveSupportFinMode() !== "off" ? "-fins" : "";
  const baseName = `bladelab-R${workingDesign.rotor.radius_mm}-B${workingDesign.rotor.blade_count}-${part}${holeSuffix}${activePartSuffix}${jointSuffix}${finSuffix}`;
  exportStatus.textContent = `Exporting ${format.toUpperCase()}...`;

  try {
    const fabJson = buildFabricationOverridesJson();

    // 1. Fast in-browser wasm STEP export (ISO 10303-21 B-rep via truck CAD kernel)
    if (format === "step") {
      try {
        const stepText =
          part === "hub"
            ? export_step(JSON.stringify(workingDesign), "hub")
            : export_part_step(
                JSON.stringify(workingDesign),
                buildFabricationOverridesJson(undefined, "smooth"),
                part,
              );
        triggerBlobDownload(stepText, `${baseName}.step`, "application/step");
        exportStatus.textContent = `Saved ${baseName}.step (${(new Blob([stepText]).size / 1024).toFixed(1)} kB)`;
        return;
      } catch (wasmErr) {
        console.warn("In-browser STEP export failed, attempting server fallback:", wasmErr);
      }
    }

    // 2. Fast in-browser wasm export for blade STL and 3MF (including carbon tube hole & split parts)
    if (part === "blade" && format === "stl") {
      const winglet = readCurrentWingletConfig();
      const bytes: Uint8Array = winglet.enabled
        ? buildFreshWingletStlBytes(workingDesign, winglet)
        : fabJson === "{}"
          ? export_stl_bytes(JSON.stringify(workingDesign))
          : export_fabricated_stl_bytes(JSON.stringify(workingDesign), fabJson);
      triggerBlobDownload(bytes, `${baseName}.stl`, "model/stl");
      exportStatus.textContent = `Saved ${baseName}.stl (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
      return;
    }
    if (part === "blade" && format === "3mf") {
      const bytes =
        fabJson === "{}"
          ? export_3mf_bytes(JSON.stringify(workingDesign))
          : export_fabricated_3mf_bytes(JSON.stringify(workingDesign), fabJson);
      triggerBlobDownload(
        bytes,
        `${baseName}.3mf`,
        "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
      );
      exportStatus.textContent = `Saved ${baseName}.3mf (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
      return;
    }

    // 3. Fast in-browser wasm export for hub and assembly STL and 3MF
    if (part === "hub" || part === "assembly") {
      if (format === "stl") {
        try {
          const bytes = export_part_stl_bytes(JSON.stringify(workingDesign), part);
          triggerBlobDownload(bytes, `${baseName}.stl`, "model/stl");
          exportStatus.textContent = `Saved ${baseName}.stl (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
          return;
        } catch (wasmErr) {
          console.warn("In-browser part STL export failed, attempting server fallback:", wasmErr);
        }
      }
      if (format === "3mf") {
        try {
          const bytes = export_part_3mf_bytes(JSON.stringify(workingDesign), part);
          triggerBlobDownload(
            bytes,
            `${baseName}.3mf`,
            "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
          );
          exportStatus.textContent = `Saved ${baseName}.3mf (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
          return;
        } catch (wasmErr) {
          console.warn("In-browser part 3MF export failed, attempting server fallback:", wasmErr);
        }
      }
    }

    // 4. Server-side export fallback (for local backend development)
    const resp = await fetch(`/api/v1/export?format=${format}&part=${part}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(workingDesign),
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`HTTP ${resp.status}: ${errText}`);
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    const mime =
      format === "step"
        ? "application/step"
        : format === "3mf"
          ? "application/vnd.ms-package.3dmanufacturing-3dmodel+xml"
          : "model/stl";
    triggerBlobDownload(buf, `${baseName}.${format}`, mime);
    exportStatus.textContent = `Saved ${baseName}.${format} (${(buf.byteLength / 1024).toFixed(1)} kB)`;
  } catch (err) {
    const fabJson = buildFabricationOverridesJson();
    // Safety fallback to in-browser CAD/mesh export if server returns 405 or fails
    if (format === "step") {
      try {
        const stepText =
          part === "hub"
            ? export_step(JSON.stringify(workingDesign), "hub")
            : export_part_step(
                JSON.stringify(workingDesign),
                buildFabricationOverridesJson(undefined, "smooth"),
                part,
              );
        triggerBlobDownload(stepText, `${baseName}.step`, "application/step");
        exportStatus.textContent = `Saved ${baseName}.step (${(new Blob([stepText]).size / 1024).toFixed(1)} kB)`;
        return;
      } catch {
        // continue to clean error reporting
      }
    }
    if (format === "stl") {
      try {
        const bytes =
          part === "hub" || part === "assembly"
            ? export_part_stl_bytes(JSON.stringify(workingDesign), part)
            : export_fabricated_stl_bytes(JSON.stringify(workingDesign), fabJson);
        triggerBlobDownload(bytes, `${baseName}.stl`, "model/stl");
        exportStatus.textContent = `Saved ${baseName}.stl (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
        return;
      } catch {
        // continue to clean error reporting
      }
    }
    if (format === "3mf") {
      try {
        const bytes =
          part === "hub" || part === "assembly"
            ? export_part_3mf_bytes(JSON.stringify(workingDesign), part)
            : export_fabricated_3mf_bytes(JSON.stringify(workingDesign), fabJson);
        triggerBlobDownload(
          bytes,
          `${baseName}.3mf`,
          "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
        );
        exportStatus.textContent = `Saved ${baseName}.3mf (${(bytes.byteLength / 1024).toFixed(1)} kB)`;
        return;
      } catch {
        // continue to clean error reporting
      }
    }
    const cleanErr = String(err).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    exportStatus.textContent = `Export failed: ${cleanErr}`;
  }
}

// ---- Fabrication: Carbon Fiber Tube Hole & Split Model Listeners ----
for (const el of [
  inputSparHoleEnabled,
  inputSparShowRod,
  inputSparHoleDiameter,
  inputSparHoleDepth,
  inputSparHoleOffsetX,
  inputSparHoleOffsetY,
  selectSplitParts,
  selectSplitActivePart,
  sliderSplitRatio,
  sliderSplitExplodeGap,
  inputSparHoleTolerance,
  selectAlignShape,
  selectAlignCount,
  inputAlignSize,
  inputAlignKeyLength,
  inputAlignHeight,
  inputAlignSpacing,
  inputAlignClearance,
  inputAlignDepthClearance,
  inputAlignMinWall,
]) {
  el.addEventListener("input", () => {
    if (el === inputSparHoleDepth) {
      sliderSparHoleDepth.value = inputSparHoleDepth.value;
    }
    if (el === selectAlignShape && selectAlignShape.value !== "none") {
      if ((Number.parseInt(selectSplitParts.value, 10) || 1) < 2) {
        selectSplitParts.value = "2";
      }
    }
    if (el === inputSparHoleEnabled || el === selectSplitParts || el === selectAlignShape) {
      ensureBladeExportTarget();
    }
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
  el.addEventListener("change", () => {
    if (el === selectAlignShape && selectAlignShape.value !== "none") {
      if ((Number.parseInt(selectSplitParts.value, 10) || 1) < 2) {
        selectSplitParts.value = "2";
      }
    }
    if (el === inputSparHoleEnabled || el === selectSplitParts || el === selectAlignShape) {
      ensureBladeExportTarget();
    }
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
}

sliderSparHoleDepth.addEventListener("input", () => {
  inputSparHoleDepth.value = String(sliderSparHoleDepth.valueAsNumber);
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

for (const [btn, clearance, tubeTol] of [
  [btnFitTight, 0.1, 0.1],
  [btnFitStandard, 0.2, 0.2],
  [btnFitLoose, 0.35, 0.4],
] as const) {
  btn.addEventListener("click", () => {
    inputAlignClearance.value = clearance.toFixed(2);
    inputSparHoleTolerance.value = tubeTol.toFixed(2);
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
}

for (const [btnId, shapeVal, sizeMm, lenMm] of [
  ["btn-joint-contour", "contour", 3.0, 6.0],
  ["btn-joint-dovetail", "dovetail", 3.2, 6.5],
  ["btn-joint-cruciform", "cruciform", 3.6, 6.5],
  ["btn-joint-snaplock", "snaplock", 3.4, 6.0],
  ["btn-joint-tapered", "tapered", 3.2, 6.0],
  ["btn-joint-round", "round", 3.0, 6.0],
] as const) {
  const el = document.getElementById(btnId);
  el?.addEventListener("click", () => {
    if ((Number.parseInt(selectSplitParts.value, 10) || 1) < 2) {
      selectSplitParts.value = "2";
    }
    selectAlignShape.value = shapeVal;
    if (shapeVal === "contour") {
      inputAlignMinWall.value = "1.2";
      inputAlignHeight.value = "8.0";
    } else {
      inputAlignSize.value = sizeMm.toFixed(1);
      inputAlignKeyLength.value = lenMm.toFixed(1);
    }
    ensureBladeExportTarget();
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
}

for (const [btn, dia] of [
  [btnCf4, 4.0],
  [btnCf5, 5.0],
  [btnCf6, 6.0],
  [btnCf8, 8.0],
] as const) {
  btn.addEventListener("click", () => {
    inputSparHoleEnabled.checked = true;
    inputSparHoleDiameter.value = dia.toFixed(1);
    ensureBladeExportTarget();
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
}

btnSparFullSpan.addEventListener("click", () => {
  inputSparHoleEnabled.checked = true;
  const bladeLen = Math.max(20, workingDesign.rotor.radius_mm - workingDesign.rotor.hub_radius_mm);
  const fullDepth = Math.round(bladeLen * 0.85);
  inputSparHoleDepth.value = String(fullDepth);
  sliderSparHoleDepth.max = String(Math.round(bladeLen));
  sliderSparHoleDepth.value = String(fullDepth);
  ensureBladeExportTarget();
  rebuild3D(workingDesign);
  scheduleAutoSave();
});

function handleExportSplitAllStl() {
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const holeSuffix = inputSparHoleEnabled.checked ? "-cfhole" : "";
  const jointSuffix = splitParts > 1 && selectAlignShape.value !== "none" ? "-joint" : "";
  const finSuffix = getActiveSupportFinMode() !== "off" ? "-fins" : "";
  const winglet = readCurrentWingletConfig();
  exportStatus.textContent = `Exporting ${splitParts} split STL part(s)...`;
  try {
    const outputs: Array<{ bytes: Uint8Array; fname: string }> = [];
    for (let p = 0; p < splitParts; p++) {
      const fabJson = buildFabricationOverridesJson(p);
      const bytes = winglet.enabled
        ? buildFreshWingletStlBytes(workingDesign, winglet, p)
        : export_fabricated_stl_bytes(JSON.stringify(workingDesign), fabJson);
      const fname = `bladelab-R${workingDesign.rotor.radius_mm}-part${p + 1}of${splitParts}${holeSuffix}${jointSuffix}${finSuffix}.stl`;
      outputs.push({ bytes, fname });
    }
    outputs.forEach(({ bytes, fname }, idx) => {
      if (idx === 0) {
        triggerBlobDownload(bytes, fname, "model/stl");
      } else {
        setTimeout(() => triggerBlobDownload(bytes, fname, "model/stl"), idx * 180);
      }
    });
    exportStatus.textContent = `Saved ${splitParts} split STL part(s)`;
  } catch (err) {
    exportStatus.textContent = `STL split export failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function handleExportSplitAll3mf() {
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const holeSuffix = inputSparHoleEnabled.checked ? "-cfhole" : "";
  const jointSuffix = splitParts > 1 && selectAlignShape.value !== "none" ? "-joint" : "";
  const finSuffix = getActiveSupportFinMode() !== "off" ? "-fins" : "";
  exportStatus.textContent = `Exporting ${splitParts} split 3MF part(s)...`;
  try {
    const outputs: Array<{ bytes: Uint8Array; fname: string }> = [];
    for (let p = 0; p < splitParts; p++) {
      const fabJson = buildFabricationOverridesJson(p);
      const bytes = export_fabricated_3mf_bytes(JSON.stringify(workingDesign), fabJson);
      const fname = `bladelab-R${workingDesign.rotor.radius_mm}-part${p + 1}of${splitParts}${holeSuffix}${jointSuffix}${finSuffix}.3mf`;
      outputs.push({ bytes, fname });
    }
    const mime = "application/vnd.ms-package.3dmanufacturing-3dmodel+xml";
    outputs.forEach(({ bytes, fname }, idx) => {
      if (idx === 0) {
        triggerBlobDownload(bytes, fname, mime);
      } else {
        setTimeout(() => triggerBlobDownload(bytes, fname, mime), idx * 180);
      }
    });
    exportStatus.textContent = `Saved ${splitParts} split 3MF part(s)`;
  } catch (err) {
    exportStatus.textContent = `3MF split export failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

btnExportSplitAll.addEventListener("click", handleExportSplitAllStl);
btnExportSplitStlMenu?.addEventListener("click", handleExportSplitAllStl);
btnExportSplitAll3mf?.addEventListener("click", handleExportSplitAll3mf);
btnExportSplit3mfMenu?.addEventListener("click", handleExportSplitAll3mf);

function handleExportSplitAllStep(stepMode: "smooth" | "features" = "smooth") {
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  const holeSuffix = inputSparHoleEnabled.checked ? "-cfhole" : "";
  const modeSuffix = stepMode === "features" ? "-joints" : "-smooth";
  const finSuffix = stepMode === "features" && getActiveSupportFinMode() !== "off" ? "-fins" : "";
  exportStatus.textContent = `Exporting ${splitParts} split STEP part(s) (${stepMode})...`;
  try {
    const outputs: Array<{ stepText: string; fname: string }> = [];
    for (let p = 0; p < splitParts; p++) {
      const fabJson = buildFabricationOverridesJson(p, stepMode);
      const stepText = export_fabricated_step(JSON.stringify(workingDesign), fabJson);
      const fname = `bladelab-R${workingDesign.rotor.radius_mm}-part${p + 1}of${splitParts}${holeSuffix}${modeSuffix}${finSuffix}.step`;
      outputs.push({ stepText, fname });
    }
    outputs.forEach(({ stepText, fname }, idx) => {
      if (idx === 0) {
        triggerBlobDownload(stepText, fname, "application/step");
      } else {
        setTimeout(() => triggerBlobDownload(stepText, fname, "application/step"), idx * 180);
      }
    });
    exportStatus.textContent = `Saved ${splitParts} split STEP part(s) (${stepMode})`;
  } catch (err) {
    exportStatus.textContent = `STEP export failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

btnExportSplitAllStep?.addEventListener("click", () => handleExportSplitAllStep("smooth"));
btnExportSplitStep?.addEventListener("click", () => handleExportSplitAllStep("smooth"));
btnExportSplitAllFabStep?.addEventListener("click", () => handleExportSplitAllStep("features"));
btnExportSplitFabStep?.addEventListener("click", () => handleExportSplitAllStep("features"));

function handleExportPrintableBlade(format: "stl" | "3mf") {
  selectExportPart.value = "blade";
  syncExportMenuLabels();
  const splitParts = Math.max(1, Number.parseInt(selectSplitParts.value, 10) || 1);
  if (splitParts > 1 && selectSplitActivePart.value === "all") {
    if (format === "3mf") {
      handleExportSplitAll3mf();
    } else {
      handleExportSplitAllStl();
    }
    return;
  }
  void handleExport(format);
}

btnExportFinsStl?.addEventListener("click", () => handleExportPrintableBlade("stl"));
btnExportFins3mf?.addEventListener("click", () => handleExportPrintableBlade("3mf"));

// ---- Vertical Support Fins Listeners ----
function applySupportFinSelectionChange() {
  syncSupportFinButtons();
  ensureBladeExportTarget();
  if (inputSupportFinsEnabled.checked && viewMode !== "single") {
    setViewportMode("single");
  } else {
    rebuild3D(workingDesign);
  }
  scheduleAutoSave();
}

inputSupportFinsEnabled.addEventListener("change", () => {
  if (inputSupportFinsEnabled.checked) {
    if (selectSupportFinMode.value === "off") {
      selectSupportFinMode.value = "both";
    }
  } else {
    selectSupportFinMode.value = "off";
  }
  applySupportFinSelectionChange();
});

selectSupportFinMode.addEventListener("change", () => {
  inputSupportFinsEnabled.checked = selectSupportFinMode.value !== "off";
  applySupportFinSelectionChange();
});

for (const [btn, mode] of [
  [btnFinBoth, "both"],
  [btnFinEdges, "edges"],
  [btnFinFaces, "faces"],
] as const) {
  btn.addEventListener("click", () => {
    inputSupportFinsEnabled.checked = true;
    selectSupportFinMode.value = mode;
    applySupportFinSelectionChange();
  });
}

for (const el of [
  inputSupportFinsShow3d,
  inputSupportFinLayerHeight,
  inputSupportFinGap,
  inputSupportFinTineSpacing,
  inputSupportFinTineWidth,
  inputSupportFinDepthPct,
  inputSupportFinRibThickness,
  inputSupportFinFootHeight,
  inputSupportFinTFlange,
]) {
  el.addEventListener("input", () => {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
  el.addEventListener("change", () => {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
}

btnExportStl.addEventListener("click", () => {
  void handleExport("stl");
});

btnExport3mf.addEventListener("click", () => {
  void handleExport("3mf");
});

btnExportStep.addEventListener("click", () => {
  void handleExport("step");
});

function exportWorkbenchSnapshotJson() {
  const snapshot = buildCurrentWorkbenchSnapshot();
  const slug = snapshot.name
    ? snapshot.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
    : `R${workingDesign.rotor.radius_mm}-B${workingDesign.rotor.blade_count}`;
  const filename = `bladelab-${slug || "project"}.json`;
  triggerBlobDownload(
    JSON.stringify(snapshot, null, 2),
    filename,
    "application/json",
  );
  exportStatus.textContent = `Saved ${filename}`;
  flushAutoSaveNow("Saved");
}

btnExportJson.addEventListener("click", exportWorkbenchSnapshotJson);
btnDrawerSaveJson.addEventListener("click", exportWorkbenchSnapshotJson);

function triggerLoadJsonPicker() {
  inputLoadJsonFile.value = "";
  inputLoadJsonFile.click();
}

btnLoadJson.addEventListener("click", triggerLoadJsonPicker);
btnDrawerLoadJson.addEventListener("click", triggerLoadJsonPicker);

inputLoadJsonFile.addEventListener("change", async () => {
  const file = inputLoadJsonFile.files?.[0];
  if (!file) return;
  try {
    const rawText = await file.text();
    const snapshot = parseLoadedProjectJson(rawText);
    if (!snapshot.name) {
      snapshot.name = file.name.replace(/\.json$/i, "");
    }
    activeGistId = null;
    activeGistName = null;
    applyWorkbenchSnapshot(snapshot, { commitToHistory: true, badgePrefix: "Loaded" });
    exportStatus.textContent = `Loaded ${file.name}`;
    errorBanner.style.display = "none";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    exportStatus.textContent = "Load failed";
    errorBanner.textContent = `Could not load ${file.name}: ${msg}`;
    errorBanner.style.display = "block";
  }
});

// Unified Export Dropdown Menu toggle & dismiss listeners
btnExportMain?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const isOpen = exportDropdownMenu?.classList.toggle("open");
  btnExportMain.setAttribute("aria-expanded", String(Boolean(isOpen)));
});

document.addEventListener("click", (ev) => {
  if (exportDropdownMenu?.classList.contains("open")) {
    const t = ev.target as Node;
    const fromExportBtn = t === btnExportMain || Boolean(btnExportMain?.contains(t));
    const fromWizardNext = t === btnWizardNext || Boolean(btnWizardNext?.contains(t));
    if (!exportDropdownMenu.contains(t) && !fromExportBtn && !fromWizardNext) {
      exportDropdownMenu.classList.remove("open");
      btnExportMain?.setAttribute("aria-expanded", "false");
    }
  }
});

window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && exportDropdownMenu?.classList.contains("open")) {
    exportDropdownMenu.classList.remove("open");
    btnExportMain?.setAttribute("aria-expanded", "false");
  }
});

selectExportPart.addEventListener("change", () => {
  syncExportMenuLabels();
});

[
  btnExportStl,
  btnExport3mf,
  btnExportSplitStlMenu,
  btnExportSplit3mfMenu,
  btnExportNoseMenu,
  btnExportStep,
  btnExportSplitStep,
  btnExportSplitFabStep,
  btnExportJson,
  btnLoadJson,
].forEach((btn) => {
  btn?.addEventListener("click", () => {
    exportDropdownMenu?.classList.remove("open");
    btnExportMain?.setAttribute("aria-expanded", "false");
  });
});

// ---- Saved Projects & Named Local Slots Manager ----
let savedSlots: SavedSlotEntry[] = [];

function loadSavedSlotsFromStorage(): SavedSlotEntry[] {
  try {
    const raw = localStorage.getItem(SAVED_SLOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is SavedSlotEntry => {
      if (!item || typeof item !== "object") return false;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== "string" || typeof rec.name !== "string") return false;
      const snap = rec.snapshot as Record<string, unknown> | undefined;
      const design = snap?.design as Record<string, unknown> | undefined;
      const rotor = design?.rotor as Record<string, unknown> | undefined;
      return Boolean(
        rotor &&
          typeof rotor.radius_mm === "number" &&
          Number.isFinite(rotor.radius_mm) &&
          typeof rotor.blade_count === "number" &&
          Number.isFinite(rotor.blade_count),
      );
    });
  } catch {
    return [];
  }
}

function persistSavedSlotsToStorage(slots: readonly SavedSlotEntry[]) {
  try {
    localStorage.setItem(SAVED_SLOTS_STORAGE_KEY, JSON.stringify(slots));
  } catch {
    // Ignore storage quota errors
  }
}

function renderSavedSlotsList() {
  savedSlotsCount.textContent = String(savedSlots.length);
  savedSlotsList.innerHTML = "";
  if (savedSlots.length === 0) {
    const empty = document.createElement("div");
    empty.className = "slot-empty";
    empty.textContent = "No named slots saved yet";
    savedSlotsList.appendChild(empty);
    return;
  }

  for (const entry of savedSlots) {
    const row = document.createElement("div");
    row.className = "slot-row";
    row.setAttribute("role", "listitem");

    const info = document.createElement("div");
    info.className = "slot-info";

    const nameEl = document.createElement("span");
    nameEl.className = "slot-name";
    nameEl.textContent = entry.name;

    const subEl = document.createElement("span");
    subEl.className = "slot-sub";
    const d = entry.snapshot?.design?.rotor;
    const fab = entry.snapshot?.fabrication;
    const splitTag =
      fab && fab.split_parts > 1 ? `${fab.split_parts}-part (${fab.align_shape})` : "1-part";
    subEl.textContent = d
      ? `R${d.radius_mm} B${d.blade_count} · ${splitTag} · ${formatShortTime(entry.saved_at)}`
      : `Saved · ${formatShortTime(entry.saved_at)}`;

    info.append(nameEl, subEl);

    const actions = document.createElement("div");
    actions.className = "slot-actions";

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "btn-mini";
    loadBtn.textContent = "Load";
    loadBtn.title = `Load "${entry.name}" into workbench`;
    loadBtn.addEventListener("click", () => {
      try {
        const validated = parseLoadedProjectJson(JSON.stringify(entry.snapshot));
        validated.name = entry.name;
        activeGistId = null;
        activeGistName = null;
        applyWorkbenchSnapshot(validated, { commitToHistory: true, badgePrefix: "Loaded" });
        exportStatus.textContent = `Loaded slot "${entry.name}"`;
      } catch (err) {
        exportStatus.textContent = `Slot error: ${String(err)}`;
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-mini";
    delBtn.textContent = "×";
    delBtn.title = `Delete saved slot "${entry.name}"`;
    delBtn.setAttribute("aria-label", `Delete saved slot ${entry.name}`);
    delBtn.addEventListener("click", () => {
      savedSlots = removeSavedSlot(savedSlots, entry.id);
      persistSavedSlotsToStorage(savedSlots);
      renderSavedSlotsList();
    });

    actions.append(loadBtn, delBtn);
    row.append(info, actions);
    savedSlotsList.appendChild(row);
  }
}

function toggleProjectsDrawer(forceOpen?: boolean) {
  const isOpen =
    forceOpen !== undefined
      ? projectsDrawer.classList.toggle("open", forceOpen)
      : projectsDrawer.classList.toggle("open");
  btnToggleProjects.classList.toggle("active", isOpen);
  btnToggleProjects.setAttribute("aria-expanded", String(isOpen));
  if (isOpen) {
    document.body.classList.remove("hide-left-dock");
    if (innerWidth <= 1180) {
      document.body.setAttribute("data-mobile-pane", "cad");
    }
  }
}

btnToggleProjects.addEventListener("click", (ev) => {
  ev.stopPropagation();
  toggleProjectsDrawer();
});

autosaveBadge.addEventListener("click", (ev) => {
  ev.stopPropagation();
  toggleProjectsDrawer();
});

document.addEventListener("click", (ev) => {
  if (!projectsDrawer.classList.contains("open")) return;
  const target = ev.target as Node;
  if (
    !projectsDrawer.contains(target) &&
    target !== btnToggleProjects &&
    !btnToggleProjects.contains(target) &&
    target !== autosaveBadge &&
    !btnCloudOpenDrawer?.contains(target) &&
    !btnCloudSave?.contains(target)
  ) {
    toggleProjectsDrawer(false);
  }
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && projectsDrawer.classList.contains("open")) {
    toggleProjectsDrawer(false);
  }
});

// Transient toast behavior for #export-status (never crowds or wraps #top-dock)
let exportToastTimer: ReturnType<typeof setTimeout> | null = null;
function showExportToast() {
  const txt = (exportStatus.textContent || "").trim();
  if (!txt || txt === "Ready") {
    exportStatus.classList.remove("toast-visible");
    return;
  }
  exportStatus.classList.add("toast-visible");
  if (exportToastTimer !== null) {
    clearTimeout(exportToastTimer);
    exportToastTimer = null;
  }
  if (!txt.endsWith("...")) {
    exportToastTimer = setTimeout(() => {
      exportStatus.classList.remove("toast-visible");
    }, 4500);
  }
}
if (typeof MutationObserver !== "undefined") {
  new MutationObserver(() => showExportToast()).observe(exportStatus, {
    childList: true,
    characterData: true,
    subtree: true,
  });
}

// Keep all range slider cyan fill tracks live on any input/change interaction
document.addEventListener("input", (ev) => {
  const t = ev.target;
  if (t instanceof HTMLInputElement && t.type === "range") {
    setRangeFill(t);
  }
});

btnSaveSlot.addEventListener("click", () => {
  const rawName = slotNameInput.value.trim();
  const snap = buildCurrentWorkbenchSnapshot(rawName);
  const slotName =
    rawName ||
    `Rotor R${workingDesign.rotor.radius_mm} B${workingDesign.rotor.blade_count}`;
  savedSlots = upsertSavedSlot(savedSlots, snap, slotName);
  slotNameInput.value = slotName;
  persistSavedSlotsToStorage(savedSlots);
  renderSavedSlotsList();
  flushAutoSaveNow("Saved");
  exportStatus.textContent = `Saved slot "${slotName}"`;

  // Also sync to Team Cloud Workspace if blade-server is reachable
  if (inputCloudDesignName) {
    inputCloudDesignName.value = slotName;
  }
});

slotNameInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    btnSaveSlot.click();
  }
});

// ---- Layer 1 Rotor Listeners ----
function bindRotorNumberInput(input: HTMLInputElement, field: keyof Design["rotor"], isInt = false) {
  input.addEventListener("input", () => {
    const raw = isInt ? Number.parseInt(input.value, 10) : Number.parseFloat(input.value);
    if (!Number.isFinite(raw)) return;
    if (field === "radius_mm" && raw <= workingDesign.rotor.hub_radius_mm + 5) return;
    if (field === "hub_radius_mm" && (raw < 0 || raw >= workingDesign.rotor.radius_mm - 5)) return;
    if (field === "blade_count" && raw < 1) return;
    if (field === "station_count" && raw < 2) return;
    workingDesign = updateRotorField(history.current(), field, raw);
    const bladeLen = Math.max(0, workingDesign.rotor.radius_mm - workingDesign.rotor.hub_radius_mm);
    if (field === "radius_mm") {
      if (sliderRotorRadius) sliderRotorRadius.value = String(workingDesign.rotor.radius_mm);
      inputBladeLength.value = String(Number(bladeLen.toFixed(1)));
      sliderBladeLength.value = String(Math.round(bladeLen));
      bladeLengthVal.textContent = `${bladeLen.toFixed(0)} mm`;
    } else if (field === "hub_radius_mm") {
      if (sliderRotorHub) sliderRotorHub.value = String(workingDesign.rotor.hub_radius_mm);
      inputBladeLength.value = String(Number(bladeLen.toFixed(1)));
      sliderBladeLength.value = String(Math.round(bladeLen));
      bladeLengthVal.textContent = `${bladeLen.toFixed(0)} mm`;
    } else if (field === "blade_count" && sliderRotorBlades) {
      sliderRotorBlades.value = String(workingDesign.rotor.blade_count);
    }
    syncAllRangeFills();
    renderStationTable(workingDesign);
    rebuild3D(workingDesign);
  });
  input.addEventListener("change", () => {
    const raw = isInt ? Number.parseInt(input.value, 10) : Number.parseFloat(input.value);
    if (Number.isFinite(raw)) {
      commitDesign(updateRotorField(history.current(), field, raw));
    }
  });
}

bindRotorNumberInput(inputRadius, "radius_mm");
bindRotorNumberInput(inputHubRadius, "hub_radius_mm");
bindRotorNumberInput(inputBlades, "blade_count", true);
bindRotorNumberInput(inputTsr, "design_tsr");
bindRotorNumberInput(inputWind, "wind_speed_mps");
bindRotorNumberInput(inputStations, "station_count", true);

function bindRotorSlider(
  slider: HTMLInputElement | null,
  targetInput: HTMLInputElement,
  field: keyof Design["rotor"],
  isInt = false,
) {
  if (!slider) return;
  slider.addEventListener("input", () => {
    targetInput.value = slider.value;
    setRangeFill(slider);
    const raw = isInt ? Number.parseInt(slider.value, 10) : Number.parseFloat(slider.value);
    if (!Number.isFinite(raw)) return;
    if (field === "radius_mm" && raw <= workingDesign.rotor.hub_radius_mm + 5) return;
    if (field === "hub_radius_mm" && (raw < 0 || raw >= workingDesign.rotor.radius_mm - 5)) return;
    if (field === "blade_count" && raw < 1) return;
    workingDesign = updateRotorField(history.current(), field, raw);
    const bladeLen = Math.max(0, workingDesign.rotor.radius_mm - workingDesign.rotor.hub_radius_mm);
    inputBladeLength.value = String(Number(bladeLen.toFixed(1)));
    sliderBladeLength.value = String(Math.round(bladeLen));
    bladeLengthVal.textContent = `${bladeLen.toFixed(0)} mm`;
    syncAllRangeFills();
    renderStationTable(workingDesign);
    rebuild3D(workingDesign);
  });
  slider.addEventListener("change", () => {
    const raw = isInt ? Number.parseInt(slider.value, 10) : Number.parseFloat(slider.value);
    if (Number.isFinite(raw)) {
      commitDesign(updateRotorField(history.current(), field, raw));
    }
  });
}

bindRotorSlider(sliderRotorRadius, inputRadius, "radius_mm");
bindRotorSlider(sliderRotorHub, inputHubRadius, "hub_radius_mm");
bindRotorSlider(sliderRotorBlades, inputBlades, "blade_count", true);

inputBladeLength.addEventListener("change", () => {
  const len = Number.parseFloat(inputBladeLength.value);
  if (Number.isFinite(len) && len >= 10) {
    const oldHub = workingDesign.rotor.hub_radius_mm / workingDesign.rotor.radius_mm;
    const next = updateBladeLengthMm(workingDesign, len);
    const newHub = next.rotor.hub_radius_mm / next.rotor.radius_mm;
    if (Math.abs(newHub - oldHub) > RATIO_EPS && lockedSpanRatios.length > 0) {
      for (let i = 0; i < lockedSpanRatios.length; i++) {
        lockedSpanRatios[i] = snapSpanRatioToGrid(
          remapSpanRatio(lockedSpanRatios[i]!, oldHub, newHub),
          next.rotor,
        );
      }
    }
    commitDesign(next);
  }
});

let bladeLenDragBaseLocked: number[] | null = null;
sliderBladeLength.addEventListener("pointerdown", () => {
  bladeLenDragBaseLocked = [...lockedSpanRatios];
});

sliderBladeLength.addEventListener("input", () => {
  const len = sliderBladeLength.valueAsNumber;
  bladeLengthVal.textContent = `${len} mm`;
  if (bladeLenDragBaseLocked === null) {
    bladeLenDragBaseLocked = [...lockedSpanRatios];
  }
  const baseDesign = history.current();
  const oldHub = baseDesign.rotor.hub_radius_mm / baseDesign.rotor.radius_mm;
  workingDesign = updateBladeLengthMm(baseDesign, len);
  const newHub = workingDesign.rotor.hub_radius_mm / workingDesign.rotor.radius_mm;
  if (bladeLenDragBaseLocked.length > 0) {
    const changed = Math.abs(newHub - oldHub) > RATIO_EPS;
    for (let i = 0; i < bladeLenDragBaseLocked.length; i++) {
      lockedSpanRatios[i] = changed
        ? snapSpanRatioToGrid(
            remapSpanRatio(bladeLenDragBaseLocked[i]!, oldHub, newHub),
            workingDesign.rotor,
          )
        : bladeLenDragBaseLocked[i]!;
    }
  }
  inputRadius.value = String(workingDesign.rotor.radius_mm);
  inputBladeLength.value = String(len);
  renderStationTable(workingDesign);
  rebuild3D(workingDesign);
});

sliderBladeLength.addEventListener("change", () => {
  bladeLenDragBaseLocked = null;
  commitDesign(updateBladeLengthMm(history.current(), sliderBladeLength.valueAsNumber));
});

inputPitchAxis.addEventListener("change", () => {
  const ratio = Number.parseFloat(inputPitchAxis.value);
  if (Number.isFinite(ratio)) {
    commitDesign(updatePitchAxisRatio(workingDesign, ratio));
  }
});

sliderChordOffsetX.addEventListener("input", () => {
  chordOffsetXVal.textContent = `${sliderChordOffsetX.valueAsNumber} mm`;
  applyMeshChordOffset();
  scheduleAutoSave();
});

sliderChordOffsetY.addEventListener("input", () => {
  chordOffsetYVal.textContent = `${sliderChordOffsetY.valueAsNumber} mm`;
  applyMeshChordOffset();
  scheduleAutoSave();
});

sliderGlobalLight.addEventListener("input", () => {
  const val = sliderGlobalLight.valueAsNumber || 1.35;
  globalLightVal.textContent = `${val.toFixed(2)}×`;
  setGlobalIlluminationScale(val);
  scheduleAutoSave();
});

// Collective Pitch Listeners
inputRotorCollectivePitch?.addEventListener("input", () => {
  setCollectivePitch(inputRotorCollectivePitch.valueAsNumber);
});
inputTbCollectivePitch?.addEventListener("input", () => {
  setCollectivePitch(inputTbCollectivePitch.valueAsNumber);
});
btnPitchRun?.addEventListener("click", () => setCollectivePitch(0.0));
btnPitchStart?.addEventListener("click", () => setCollectivePitch(4.0));
btnPitchFeatherPanel?.addEventListener("click", () => setCollectivePitch(30.0));
btnPitchFeather?.addEventListener("click", () => setCollectivePitch(30.0));
btnFlipBlade?.addEventListener("click", () => setBladeFlipped(!bladeFlipped));
btnFlipBladePanel?.addEventListener("click", () => setBladeFlipped(!bladeFlipped));

// Winglet Listeners
inputWingletEnabled?.addEventListener("change", () => {
  if (wingletControlsSubbox) {
    wingletControlsSubbox.style.display = inputWingletEnabled.checked ? "block" : "none";
  }
  rebuild3D(workingDesign);
  scheduleAutoSave();
});
for (const input of [inputWingletCant, inputWingletHeight, inputWingletSweep, inputWingletRadius]) {
  input?.addEventListener("input", () => {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
  input?.addEventListener("change", () => {
    rebuild3D(workingDesign);
    scheduleAutoSave();
  });
}

btnChordMinus.addEventListener("click", () => {
  commitDesign(shiftAllChordsMm(workingDesign, -5, lockedSpanRatios));
});

btnChordPlus.addEventListener("click", () => {
  commitDesign(shiftAllChordsMm(workingDesign, 5, lockedSpanRatios));
});

btnChordNarrow.addEventListener("click", () => {
  commitDesign(scaleAllChords(workingDesign, 0.9, lockedSpanRatios));
});

btnChordWiden.addEventListener("click", () => {
  commitDesign(scaleAllChords(workingDesign, 1.1, lockedSpanRatios));
});

function applySelectedAirfoil() {
  const family = selectAirfoilFamily.value;
  let spec: AirfoilSpec;
  if (family === "naca4") {
    const thicknessPct = Math.min(30, Math.max(4, Number.parseFloat(inputAirfoilThickness.value) || 12));
    const camberPct = Math.min(9.5, Math.max(0, Number.parseFloat(inputAirfoilCamber.value) || 0));
    spec = {
      type: "naca4",
      max_camber: Number((camberPct / 100).toFixed(4)),
      camber_position: camberPct > 0 ? 0.4 : 0.0,
      thickness_ratio: Number((thicknessPct / 100).toFixed(4)),
    };
  } else {
    spec = {
      type: "named",
      name: family,
    };
  }
  commitDesign(updatePrimaryAirfoil(workingDesign, spec));
}

selectAirfoilFamily.addEventListener("change", applySelectedAirfoil);
inputAirfoilThickness.addEventListener("change", applySelectedAirfoil);
inputAirfoilCamber.addEventListener("change", applySelectedAirfoil);

// ---- Planform & Span Transitions Listeners ----
function planformEndpoints(design: Design): { root: number; tip: number } {
  const { rotor, distributions } = design;
  const rootRatio = rotor.radius_mm > 0 ? rotor.hub_radius_mm / rotor.radius_mm : 0.1;
  return {
    root: evalChordCurve(distributions.chord_mm, rotor, rootRatio, 0),
    tip: evalChordCurve(distributions.chord_mm, rotor, 1, 1),
  };
}

function cosineCenterOf(design: Design, target: "chord_mm" | "twist_deg"): number | null {
  const curve = design.distributions[target];
  return curve.type === "formula" ? (parseCosinePlateauExpr(curve.expr)?.center ?? null) : null;
}

function applyPlanformCosine() {
  const center = Number.parseFloat(sliderPlanformCenter.value) / 100;
  const width = Number.parseFloat(sliderPlanformWidth.value) / 100;
  let next = workingDesign;
  for (const target of ["chord_mm", "twist_deg"] as const) {
    const oldCenter = cosineCenterOf(workingDesign, target);
    if (oldCenter === null && target === "twist_deg") continue;
    const field = target;
    const secs = readSections(workingDesign, oldCenter ?? center);
    const root = secs.root[field];
    const tip = secs.tip[field];
    const mid = oldCenter === null ? 0.5 * (root + tip) : secs.mid[field];
    next = applyFormulaCurve(
      next,
      target,
      buildCosinePlateauExpr(root, tip, center, width, mid),
      lockedSpanRatios,
    );
  }
  commitDesign(next);
}

btnPlanformLinear.addEventListener("click", () => {
  if (!planformCosine) return;
  const { root, tip } = planformEndpoints(workingDesign);
  const next = cloneDesign(workingDesign);
  next.distributions.chord_mm = { type: "linear", root, tip };
  const twistCenter = cosineCenterOf(workingDesign, "twist_deg");
  if (twistCenter !== null) {
    const secs = readSections(workingDesign, twistCenter);
    next.distributions.twist_deg = {
      type: "linear",
      root: secs.root.twist_deg,
      tip: secs.tip.twist_deg,
    };
  }
  commitDesign(preserveLockedStations(workingDesign, next, lockedSpanRatios));
});

btnPlanformUnpin.addEventListener("click", () => {
  commitDesign(clearAllOverrides(workingDesign));
});

btnPlanformCosine.addEventListener("click", () => {
  if (planformCosine) return;
  applyPlanformCosine();
});

for (const slider of [sliderPlanformCenter, sliderPlanformWidth]) {
  slider.addEventListener("input", () => renderPlanformPanel(workingDesign, false));
  slider.addEventListener("change", () => {
    if (planformCosine) applyPlanformCosine();
  });
}

// ---- Layer 1/2 Distribution Listeners ----
btnModeLinear.addEventListener("click", () => {
  const rootChord = parseFiniteInput(inputRootChord.value, 70);
  const tipChord = parseFiniteInput(chordSlider.value, 35);
  const rootTwist = parseFiniteInput(inputRootTwist.value, 20);
  const tipTwist = parseFiniteInput(twistSlider.value, 3);
  commitDesign(
    applyLinearLayer1(workingDesign, rootChord, tipChord, rootTwist, tipTwist, lockedSpanRatios),
  );
});

btnModeSchmitz.addEventListener("click", () => {
  const cl = parseFiniteInput(inputSchmitzCl.value, 1.0);
  const alpha = parseFiniteInput(inputSchmitzAlpha.value, 6.0);
  commitDesign(applySchmitzLayer1(workingDesign, cl, alpha, lockedSpanRatios));
});

btnModeBezier.addEventListener("click", () => {
  const chordPts = getBezierPointsForTarget(workingDesign, "chord_mm");
  const twistPts = getBezierPointsForTarget(workingDesign, "twist_deg");
  const withChord = applyBezierCurve(workingDesign, "chord_mm", chordPts, lockedSpanRatios);
  commitDesign(applyBezierCurve(withChord, "twist_deg", twistPts, lockedSpanRatios));
});

btnModeFormula.addEventListener("click", () => {
  const chordExpr = inputFormulaChord.value.trim() || "70 - 35 * s";
  const twistExpr = inputFormulaTwist.value.trim() || "20 - 17 * s";
  const withChord = applyFormulaCurve(workingDesign, "chord_mm", chordExpr, lockedSpanRatios);
  commitDesign(applyFormulaCurve(withChord, "twist_deg", twistExpr, lockedSpanRatios));
});

btnBezierTargetChord.addEventListener("click", () => {
  bezierTarget = "chord_mm";
  syncControlsFromDesign(workingDesign);
});

btnBezierTargetTwist.addEventListener("click", () => {
  bezierTarget = "twist_deg";
  syncControlsFromDesign(workingDesign);
});

inputFormulaChord.addEventListener("change", () => {
  commitDesign(
    applyFormulaCurve(workingDesign, "chord_mm", inputFormulaChord.value, lockedSpanRatios),
  );
});

inputFormulaTwist.addEventListener("change", () => {
  commitDesign(
    applyFormulaCurve(workingDesign, "twist_deg", inputFormulaTwist.value, lockedSpanRatios),
  );
});

inputRootChord.addEventListener("change", () => {
  const val = Number.parseFloat(inputRootChord.value);
  if (!Number.isFinite(val)) return;
  if (inputBindTaper.checked) {
    const ratio = Number.parseFloat(inputTaperRatio.value) || 0.5;
    commitDesign(applyBoundRootChord(workingDesign, val, ratio, lockedSpanRatios));
    return;
  }
  if (workingDesign.distributions.chord_mm.type === "linear") {
    const next = cloneDesign(workingDesign);
    next.distributions.chord_mm = {
      type: "linear",
      root: val,
      tip: workingDesign.distributions.chord_mm.tip,
    };
    commitDesign(preserveLockedStations(workingDesign, next, lockedSpanRatios));
  }
});

inputTaperRatio.addEventListener("change", () => {
  if (inputBindTaper.checked) {
    const rootVal = Number.parseFloat(inputRootChord.value) || 70;
    const ratio = Number.parseFloat(inputTaperRatio.value) || 0.5;
    commitDesign(applyBoundRootChord(workingDesign, rootVal, ratio, lockedSpanRatios));
  }
});

inputRootTwist.addEventListener("change", () => {
  const val = Number.parseFloat(inputRootTwist.value);
  if (Number.isFinite(val) && workingDesign.distributions.twist_deg.type === "linear") {
    const next = cloneDesign(workingDesign);
    next.distributions.twist_deg = {
      type: "linear",
      root: val,
      tip: workingDesign.distributions.twist_deg.tip,
    };
    commitDesign(preserveLockedStations(workingDesign, next, lockedSpanRatios));
  }
});

// Live range sliders: `input` updates 3D view & table in < 50 ms, `change` commits to Undo stack
function applySliderEditToDesign(base: Design): Design {
  const next = cloneDesign(base);
  if (next.distributions.twist_deg.type === "linear") {
    next.distributions.twist_deg.tip = twistSlider.valueAsNumber;
  }
  if (next.distributions.chord_mm.type === "linear") {
    next.distributions.chord_mm.tip = chordSlider.valueAsNumber;
  }
  return preserveLockedStations(base, next, lockedSpanRatios);
}

function onSliderInput() {
  twistVal.textContent = `${twistSlider.valueAsNumber}°`;
  chordVal.textContent = `${chordSlider.valueAsNumber} mm`;
  workingDesign = applySliderEditToDesign(history.current());
  renderStationTable(workingDesign);
  rebuild3D(workingDesign);
}

function onSliderChange() {
  commitDesign(applySliderEditToDesign(history.current()));
}

twistSlider.addEventListener("input", onSliderInput);
chordSlider.addEventListener("input", onSliderInput);
twistSlider.addEventListener("change", onSliderChange);
chordSlider.addEventListener("change", onSliderChange);

inputSchmitzCl.addEventListener("change", () => {
  const cl = Number.parseFloat(inputSchmitzCl.value);
  const alpha = parseFiniteInput(inputSchmitzAlpha.value, 6.0);
  if (Number.isFinite(cl) && cl > 0) {
    commitDesign(applySchmitzLayer1(workingDesign, cl, alpha, lockedSpanRatios));
  }
});

inputSchmitzAlpha.addEventListener("change", () => {
  const cl = parseFiniteInput(inputSchmitzCl.value, 1.0);
  const alpha = Number.parseFloat(inputSchmitzAlpha.value);
  if (Number.isFinite(alpha)) {
    commitDesign(applySchmitzLayer1(workingDesign, cl, alpha, lockedSpanRatios));
  }
});

// ---- Value Scrubbing on [data-scrub-for] labels ----
document.querySelectorAll<HTMLElement>("[data-scrub-for]").forEach((labelEl) => {
  const targetId = labelEl.dataset.scrubFor;
  if (!targetId) return;
  const inputEl = document.getElementById(targetId) as HTMLInputElement | null;
  if (!inputEl) return;

  labelEl.addEventListener("pointerdown", (ev) => {
    if (inputEl.disabled) return;
    ev.preventDefault();
    labelEl.setPointerCapture(ev.pointerId);
    const startX = ev.clientX;
    const startVal = parseFiniteInput(inputEl.value, 0);
    const step = parseFiniteInput(inputEl.step, 1);
    const isIntField =
      targetId === "rotor-blades" ||
      targetId === "rotor-stations" ||
      (inputEl.step === "1" && Number.isInteger(startVal));
    const min = inputEl.min !== "" ? Number.parseFloat(inputEl.min) : undefined;
    const max = inputEl.max !== "" ? Number.parseFloat(inputEl.max) : undefined;
    let moved = false;

    const onMove = (moveEv: PointerEvent) => {
      let nextVal = applyScrubDelta(
        startVal,
        moveEv.clientX - startX,
        step,
        { shiftKey: moveEv.shiftKey, altKey: isIntField ? false : moveEv.altKey },
        { min, max },
      );
      if (isIntField) {
        nextVal = Math.round(nextVal);
      }
      const nextStr = String(nextVal);
      if (inputEl.value !== nextStr) {
        moved = true;
        inputEl.value = nextStr;
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
    };

    const onEnd = () => {
      labelEl.removeEventListener("pointermove", onMove);
      labelEl.removeEventListener("pointerup", onEnd);
      labelEl.removeEventListener("pointercancel", onEnd);
      labelEl.removeEventListener("lostpointercapture", onEnd);
      if (moved) {
        inputEl.dispatchEvent(new Event("change", { bubbles: true }));
      }
    };

    labelEl.addEventListener("pointermove", onMove);
    labelEl.addEventListener("pointerup", onEnd);
    labelEl.addEventListener("pointercancel", onEnd);
    labelEl.addEventListener("lostpointercapture", onEnd);
  });
});

// ---- Layer 3 Clear All Overrides ----
btnClearOverrides.addEventListener("click", () => {
  commitDesign(clearAllOverrides(workingDesign));
});

// ---- Phase 3 Aero / A-B / Generator / Test Data Listeners ----
btnAutoOptimize.addEventListener("click", () => {
  try {
    // Snapshot current design as Baseline A so the user sees the before/after Cp-TSR curve comparison
    if (latestBundleB && !baselineBundleA) {
      baselineBundleA = JSON.parse(JSON.stringify(latestBundleB)) as AeroSimulationBundle;
      btnClearA.disabled = false;
    }
    const mode = selectOptObjective.value;
    const cfg = {
      objective:
        mode === "broadband_tsr"
          ? { mode: "broadband_tsr", spread_ratio: 0.2 }
          : { mode: "design_tsr" },
      locked_span_ratios: Array.from(lockedSpanRatios),
      max_iterations: 20,
    };
    const raw = optimize_blade_wasm(JSON.stringify(workingDesign), JSON.stringify(cfg));
    const parsed = JSON.parse(raw) as {
      optimized_design: Design;
      initial_cp: number;
      optimized_cp: number;
      delta_cp: number;
      initial_power_w: number;
      optimized_power_w: number;
      iterations: number;
      evaluations: number;
    };
    commitDesign(parsed.optimized_design);
    const sign = parsed.delta_cp >= 0 ? "+" : "";
    optStatusEl.textContent = `Optimized in ${parsed.evaluations} evals: Cp ${parsed.initial_cp.toFixed(3)} → ${parsed.optimized_cp.toFixed(3)} (${sign}${parsed.delta_cp.toFixed(3)}) / P ${parsed.optimized_power_w.toFixed(1)} W`;
  } catch (err) {
    optStatusEl.textContent = `Optimization error: ${String(err)}`;
  }
});

btnSnapshotA.addEventListener("click", () => {
  if (latestBundleB) {
    baselineBundleA = JSON.parse(JSON.stringify(latestBundleB)) as AeroSimulationBundle;
    btnClearA.disabled = false;
    updateAeroPanel(workingDesign);
  }
});

btnClearA.addEventListener("click", () => {
  baselineBundleA = null;
  btnClearA.disabled = true;
  updateAeroPanel(workingDesign);
});

function applySelectedBladePreset(presetKey: BladeWindPresetKey) {
  const { design, spec: preset } = applyBladeWindPreset(workingDesign, presetKey);
  planformCosine = preset.planform.cosine;
  sliderPlanformCenter.value = String(preset.planform.center_pct);
  sliderPlanformWidth.value = String(preset.planform.width_pct);
  planformCenterVal.textContent = `${preset.planform.center_pct}%`;
  planformWidthVal.textContent = `${preset.planform.width_pct}%`;

  const genPresetKey = preset.recommended_drivetrain.gen_preset;
  const genSpec = GENERATOR_PRESETS[genPresetKey];
  selectGenPreset.value = genPresetKey;
  if (inputGenKidwindRules) {
    inputGenKidwindRules.checked = isKidwindGeneratorPreset(genPresetKey);
  }
  if (selectGenKidwindRuleSet && isKidwindGeneratorPreset(genPresetKey)) {
    selectGenKidwindRuleSet.value = defaultRulesetForGeneratorPreset(genPresetKey);
  }
  if (genSpec) {
    inputGenKv.value = String(genSpec.kv_rpm_per_v);
    inputGenRInt.value = String(genSpec.r_int_ohm);
  }
  inputGenGearRatio.value = String(preset.recommended_drivetrain.gear_ratio);
  inputGenRLoad.value = String(preset.recommended_drivetrain.r_load_ohm);
  inputSiteAvgWind.value = String(preset.recommended_drivetrain.site_avg_wind_mps);
  if (preset.recommended_spar_mm && preset.recommended_spar_mm > 0) {
    inputSparHoleEnabled.checked = true;
    inputSparHoleDiameter.value = String(preset.recommended_spar_mm);
  }
  syncKidwindRulesUiState();
  syncGearQuickButtons(preset.recommended_drivetrain.gear_ratio);
  syncBladePresetButtons(presetKey);
  commitDesign(design);
}

btnPresetAsia2026?.addEventListener("click", () => applySelectedBladePreset("asia_2026_scimitar"));
btnPresetLowWind?.addEventListener("click", () => applySelectedBladePreset("low_wind"));
btnPresetKidwind?.addEventListener("click", () => applySelectedBladePreset("med_kidwind"));
btnPresetScimitar?.addEventListener("click", () => applySelectedBladePreset("scimitar_belly"));
btnPresetHighWind?.addEventListener("click", () => applySelectedBladePreset("high_wind"));
btnPresetRef?.addEventListener("click", () => applySelectedBladePreset("schmitz_600"));

selectGenPreset.addEventListener("change", () => {
  const key = selectGenPreset.value as GeneratorPresetKey;
  const spec = GENERATOR_PRESETS[key];
  if (inputGenKidwindRules) {
    inputGenKidwindRules.checked = isKidwindGeneratorPreset(key);
  }
  if (selectGenKidwindRuleSet && isKidwindGeneratorPreset(key)) {
    selectGenKidwindRuleSet.value = defaultRulesetForGeneratorPreset(key);
  }
  if (spec && key !== "custom") {
    inputGenKv.value = String(spec.kv_rpm_per_v);
    inputGenRInt.value = String(spec.r_int_ohm);
    inputGenGearRatio.value = String(spec.default_gear_ratio);
    inputGenRLoad.value = String(spec.default_r_load_ohm);
    syncGearQuickButtons(spec.default_gear_ratio);
  }
  syncKidwindRulesUiState();
  updateAeroPanel(workingDesign);
  scheduleAutoSave();
});

inputGenKidwindRules?.addEventListener("change", () => {
  syncKidwindRulesUiState();
  updateAeroPanel(workingDesign);
  scheduleAutoSave();
});

selectGenKidwindRuleSet?.addEventListener("change", () => {
  syncKidwindRulesUiState();
  updateAeroPanel(workingDesign);
  scheduleAutoSave();
});

[inputGenKv, inputGenRInt, inputGenGearRatio, inputGenRLoad, inputSiteAvgWind].forEach((el) => {
  el.addEventListener("change", () => {
    if (el === inputGenKv || el === inputGenRInt) {
      selectGenPreset.value = "custom";
    }
    if (el === inputGenGearRatio) {
      const g = Math.max(0.25, Math.min(30, parseFloat(inputGenGearRatio.value) || 1.0));
      inputGenGearRatio.value = String(g);
      syncGearQuickButtons(g);
    }
    if (
      el === inputGenRLoad &&
      inputGenKidwindRules?.checked &&
      getActiveKidwindRuleset() === "asia_2026_vesvl"
    ) {
      const r = Math.max(
        KIDWIND_ASIA_2026_RULES.min_load_ohm,
        Math.min(KIDWIND_ASIA_2026_RULES.max_load_ohm, parseFloat(inputGenRLoad.value) || 55.0),
      );
      inputGenRLoad.value = String(r);
    }
    updateAeroPanel(workingDesign);
    scheduleAutoSave();
  });
});

[
  { btn: btnGear1, g: 1 },
  { btn: btnGear2, g: 2 },
  { btn: btnGear3, g: 3 },
  { btn: btnGear4, g: 4 },
  { btn: btnGear8, g: 8 },
  { btn: btnGear12, g: 12 },
  { btn: btnGear25, g: 25 },
].forEach(({ btn, g }) => {
  btn?.addEventListener("click", () => {
    inputGenGearRatio.value = String(g);
    syncGearQuickButtons(g);
    updateAeroPanel(workingDesign);
    scheduleAutoSave();
  });
});

btnMaxOutDrivetrain?.addEventListener("click", () => {
  if (!latestMaxOutReport) return;
  inputGenGearRatio.value = String(latestMaxOutReport.opt_gear_ratio);
  inputGenRLoad.value = String(latestMaxOutReport.opt_r_load_ohm);
  syncKidwindRulesUiState();
  syncGearQuickButtons(latestMaxOutReport.opt_gear_ratio);
  if (
    latestBundleB &&
    Number.isFinite(latestBundleB.peak_tsr) &&
    Math.abs(workingDesign.rotor.design_tsr - latestBundleB.peak_tsr) > 0.05
  ) {
    commitDesign(
      updateRotorField(workingDesign, "design_tsr", Number(latestBundleB.peak_tsr.toFixed(2))),
    );
  } else {
    updateAeroPanel(workingDesign);
    scheduleAutoSave();
  }
});

btnMatchLoadOnly?.addEventListener("click", () => {
  if (!latestMaxOutReport) return;
  inputGenRLoad.value = String(latestMaxOutReport.best_r_load_at_current_gear_ohm);
  updateAeroPanel(workingDesign);
  scheduleAutoSave();
});

selectStructMaterial.addEventListener("change", () => {
  updateAeroPanel(workingDesign);
  if (selectHeatmapMode.value === "wall_stress") {
    rebuild3D(workingDesign);
  }
  scheduleAutoSave();
});

inputExpData.addEventListener("input", () => {
  updateAeroPanel(workingDesign);
  scheduleAutoSave();
});

// ---- GitHub Gists Cloud Storage & Team Workspace ----
const tabDrawerGist = document.getElementById("tab-drawer-gist") as HTMLButtonElement | null;
const tabDrawerLocal = document.getElementById("tab-drawer-local") as HTMLButtonElement | null;
const drawerGistPanel = document.getElementById("drawer-gist-panel");
const drawerLocalPanel = document.getElementById("drawer-local-panel");

const gistAuthRow = document.getElementById("gist-auth-row");
const gistTokenInput = document.getElementById("gist-token-input") as HTMLInputElement | null;
const btnGistConnect = document.getElementById("btn-gist-connect") as HTMLButtonElement | null;
const gistTokenHelp = document.getElementById("gist-token-help");
const gistUserBar = document.getElementById("gist-user-bar");
const gistUserLogin = document.getElementById("gist-user-login");
const btnGistRefresh = document.getElementById("btn-gist-refresh") as HTMLButtonElement | null;
const btnGistDisconnect = document.getElementById("btn-gist-disconnect") as HTMLButtonElement | null;
const gistSaveContainer = document.getElementById("gist-save-container");
const gistDesignNameInput = document.getElementById("gist-design-name") as HTMLInputElement | null;
const gistIsPublicCheck = document.getElementById("gist-is-public") as HTMLInputElement | null;
const btnSaveGist = document.getElementById("btn-save-gist") as HTMLButtonElement | null;
const gistStatusEl = document.getElementById("gist-status");
const gistDesignsListEl = document.getElementById("gist-designs-list");
const gistLoadInput = document.getElementById("gist-load-input") as HTMLInputElement | null;
const btnGistLoad = document.getElementById("btn-gist-load") as HTMLButtonElement | null;
const gistLoadStatus = document.getElementById("gist-load-status");

// Aero Dock Cloud widgets
const inputCloudDesignName = document.getElementById("cloud-design-name") as HTMLInputElement | null;
const btnCloudSave = document.getElementById("btn-cloud-save") as HTMLButtonElement | null;
const btnCloudOpenDrawer = document.getElementById("btn-cloud-open-drawer") as HTMLButtonElement | null;
const cloudStatusEl = document.getElementById("cloud-status");
const cloudDesignsListEl = document.getElementById("cloud-designs-list");

tabDrawerGist?.addEventListener("click", () => {
  tabDrawerGist.classList.add("active");
  tabDrawerGist.setAttribute("aria-selected", "true");
  tabDrawerLocal?.classList.remove("active");
  tabDrawerLocal?.setAttribute("aria-selected", "false");
  if (drawerGistPanel) drawerGistPanel.style.display = "block";
  if (drawerLocalPanel) drawerLocalPanel.style.display = "none";
});

tabDrawerLocal?.addEventListener("click", () => {
  tabDrawerLocal.classList.add("active");
  tabDrawerLocal.setAttribute("aria-selected", "true");
  tabDrawerGist?.classList.remove("active");
  tabDrawerGist?.setAttribute("aria-selected", "false");
  if (drawerGistPanel) drawerGistPanel.style.display = "none";
  if (drawerLocalPanel) drawerLocalPanel.style.display = "block";
});

btnCloudOpenDrawer?.addEventListener("click", () => {
  toggleProjectsDrawer(true);
  tabDrawerGist?.click();
});

let currentGists: BladeLabGistSummary[] = [];

function renderGistsList(gists: BladeLabGistSummary[]) {
  if (gistDesignsListEl) {
    gistDesignsListEl.innerHTML = "";
    if (gists.length === 0) {
      const empty = document.createElement("div");
      empty.className = "slot-empty";
      empty.textContent = "No BladeLab Gists saved yet in this account.";
      gistDesignsListEl.appendChild(empty);
    } else {
      for (const g of gists) {
        const row = document.createElement("div");
        row.className = "slot-row";

        const info = document.createElement("div");
        info.className = "slot-info";

        const nameEl = document.createElement("div");
        nameEl.className = "slot-name";
        nameEl.style.display = "flex";
        nameEl.style.alignItems = "center";
        nameEl.style.gap = "6px";

        const nameText = document.createElement("span");
        nameText.textContent = g.name;

        const badge = document.createElement("span");
        badge.className = "layer-tag";
        badge.style.fontSize = "10px";
        badge.textContent = g.is_public ? "Public" : "Secret";
        if (g.is_public) {
          badge.style.color = "var(--accent)";
          badge.style.borderColor = "var(--accent)";
        }

        nameEl.append(nameText, badge);

        const sub = document.createElement("div");
        sub.className = "slot-sub";
        const dateStr = new Date(g.updated_at).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
        sub.textContent = `${dateStr} · ID: ${g.id.slice(0, 7)}`;

        info.append(nameEl, sub);

        const actions = document.createElement("div");
        actions.className = "slot-actions";

        // Load button
        const loadBtn = document.createElement("button");
        loadBtn.type = "button";
        loadBtn.className = "btn-mini btn-primary";
        loadBtn.textContent = "Load";
        loadBtn.title = `Load Gist "${g.name}" into workbench`;
        loadBtn.addEventListener("click", async () => {
          try {
            loadBtn.textContent = "Loading...";
            loadBtn.disabled = true;
            const res = await fetchBladeLabGist(g.id, getStoredGitHubToken());
            activeGistId = g.id;
            activeGistName = res.name;
            applyWorkbenchSnapshot(res.snapshot, { commitToHistory: true, badgePrefix: "Gist" });
            if (gistDesignNameInput) gistDesignNameInput.value = res.name;
            if (inputCloudDesignName) inputCloudDesignName.value = res.name;
            if (gistStatusEl) gistStatusEl.textContent = `Loaded "${res.name}"`;
            loadBtn.textContent = "Loaded!";
            setTimeout(() => {
              loadBtn.textContent = "Load";
              loadBtn.disabled = false;
            }, 1200);
          } catch (err) {
            alert(`Failed to load Gist: ${String(err)}`);
            loadBtn.textContent = "Load";
            loadBtn.disabled = false;
          }
        });

        // Share button (copies ?gist=<id> URL)
        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.className = "btn-mini";
        shareBtn.textContent = "Share";
        shareBtn.title = "Copy shareable link for any device";
        shareBtn.addEventListener("click", async () => {
          const shareUrl = buildGistShareUrl(g.id);
          try {
            await navigator.clipboard.writeText(shareUrl);
            shareBtn.textContent = "Copied!";
            shareBtn.style.color = "var(--status-ok)";
            setTimeout(() => {
              shareBtn.textContent = "Share";
              shareBtn.style.color = "";
            }, 1500);
          } catch {
            prompt("Share link:", shareUrl);
          }
        });

        // View on GitHub
        const linkBtn = document.createElement("a");
        linkBtn.href = g.html_url;
        linkBtn.target = "_blank";
        linkBtn.rel = "noopener";
        linkBtn.className = "btn-mini";
        linkBtn.title = "View raw Gist file & Git history on GitHub";
        linkBtn.textContent = "↗";
        linkBtn.style.display = "inline-flex";
        linkBtn.style.alignItems = "center";
        linkBtn.style.textDecoration = "none";

        // Delete button
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-mini";
        delBtn.textContent = "×";
        delBtn.title = `Delete Gist "${g.name}"`;
        delBtn.style.color = "var(--status-err)";
        delBtn.addEventListener("click", async () => {
          if (!confirm(`Delete Gist "${g.name}" permanently from GitHub?`)) return;
          const token = getStoredGitHubToken();
          if (!token) return;
          try {
            delBtn.textContent = "...";
            delBtn.disabled = true;
            await deleteBladeLabGist(token, g.id);
            if (activeGistId === g.id) {
              activeGistId = null;
              activeGistName = null;
            }
            currentGists = currentGists.filter((item) => item.id !== g.id);
            renderGistsList(currentGists);
            if (gistStatusEl) gistStatusEl.textContent = `Deleted Gist "${g.name}"`;
          } catch (err) {
            alert(`Failed to delete Gist: ${String(err)}`);
            delBtn.textContent = "×";
            delBtn.disabled = false;
          }
        });

        actions.append(loadBtn, shareBtn, linkBtn, delBtn);
        row.append(info, actions);
        gistDesignsListEl.appendChild(row);
      }
    }
  }

  // Also update right dock cloud list if present
  if (cloudDesignsListEl) {
    cloudDesignsListEl.innerHTML = "";
    if (gists.length === 0) {
      const empty = document.createElement("div");
      empty.className = "slot-empty";
      empty.textContent = "No cloud Gists saved yet.";
      cloudDesignsListEl.appendChild(empty);
    } else {
      for (const g of gists) {
        const itemRow = document.createElement("div");
        itemRow.className = "bind-row";
        itemRow.style.margin = "0";

        const label = document.createElement("span");
        label.style.fontSize = "11px";
        label.textContent = `${g.name} [${g.is_public ? "Public" : "Secret"}]`;

        const btnLoad = document.createElement("button");
        btnLoad.type = "button";
        btnLoad.className = "btn-mini";
        btnLoad.textContent = "Load";
        btnLoad.addEventListener("click", async () => {
          try {
            btnLoad.textContent = "...";
            const res = await fetchBladeLabGist(g.id, getStoredGitHubToken());
            activeGistId = g.id;
            activeGistName = res.name;
            applyWorkbenchSnapshot(res.snapshot, { commitToHistory: true, badgePrefix: "Gist" });
            if (cloudStatusEl) cloudStatusEl.textContent = `Loaded ${res.name}`;
            btnLoad.textContent = "Load";
          } catch (err) {
            alert(`Load failed: ${String(err)}`);
            btnLoad.textContent = "Load";
          }
        });

        const btnShare = document.createElement("button");
        btnShare.type = "button";
        btnShare.className = "btn-mini";
        btnShare.textContent = "Share";
        btnShare.addEventListener("click", async () => {
          const url = buildGistShareUrl(g.id);
          try {
            await navigator.clipboard.writeText(url);
            btnShare.textContent = "Copied!";
            setTimeout(() => { btnShare.textContent = "Share"; }, 1500);
          } catch {
            prompt("Share link:", url);
          }
        });

        itemRow.append(label, btnLoad, btnShare);
        cloudDesignsListEl.appendChild(itemRow);
      }
    }
    if (cloudStatusEl) cloudStatusEl.textContent = `GitHub Gists: ${gists.length} saved`;
  }
}

async function refreshGistsFromGitHub(token: string) {
  if (gistStatusEl) gistStatusEl.textContent = "Fetching gists...";
  try {
    currentGists = await listBladeLabGists(token);
    renderGistsList(currentGists);
    if (gistStatusEl) gistStatusEl.textContent = `${currentGists.length} cloud design(s)`;
  } catch (err) {
    if (gistStatusEl) gistStatusEl.textContent = `Fetch error: ${String(err)}`;
  }
}

let activeGistId: string | null = null;
let activeGistName: string | null = null;

async function syncGistAuthState() {
  const token = getStoredGitHubToken();
  if (token) {
    try {
      if (btnGistConnect) {
        btnGistConnect.textContent = "Verifying...";
        btnGistConnect.disabled = true;
      }
      const user = await verifyGitHubUser(token);
      if (gistAuthRow) gistAuthRow.style.display = "none";
      if (gistTokenHelp) gistTokenHelp.style.display = "none";
      if (gistUserBar) gistUserBar.style.display = "flex";
      if (gistUserLogin) gistUserLogin.textContent = `@${user.login}`;
      if (gistSaveContainer) gistSaveContainer.style.display = "block";
      if (gistDesignNameInput && !gistDesignNameInput.value) {
        gistDesignNameInput.value = `Rotor-R${workingDesign.rotor.radius_mm}-B${workingDesign.rotor.blade_count}`;
      }
      if (cloudStatusEl) cloudStatusEl.textContent = `Connected as @${user.login}`;
      await refreshGistsFromGitHub(token);
    } catch (err) {
      console.warn("GitHub token verification failed:", err);
      const isAuthRejected = err instanceof GitHubAuthError && err.status === 401;
      if (isAuthRejected) {
        setStoredGitHubToken(null);
        activeGistId = null;
        activeGistName = null;
        if (gistAuthRow) gistAuthRow.style.display = "flex";
        if (gistTokenHelp) gistTokenHelp.style.display = "block";
        if (gistUserBar) gistUserBar.style.display = "none";
        if (gistSaveContainer) gistSaveContainer.style.display = "none";
        if (gistDesignsListEl) {
          gistDesignsListEl.innerHTML = `<div class="slot-empty" style="color: var(--status-err)">Invalid token or expired. Please re-enter your GitHub token.</div>`;
        }
        if (cloudStatusEl) cloudStatusEl.textContent = "Not connected to GitHub";
      } else {
        // Preserve PAT on offline / network / rate-limit / 5xx errors
        if (gistAuthRow) gistAuthRow.style.display = "none";
        if (gistTokenHelp) gistTokenHelp.style.display = "none";
        if (gistUserBar) gistUserBar.style.display = "flex";
        if (gistUserLogin) gistUserLogin.textContent = "Offline (token saved)";
        if (gistSaveContainer) gistSaveContainer.style.display = "block";
        if (gistDesignsListEl) {
          gistDesignsListEl.innerHTML = `<div class="slot-empty">Could not reach GitHub (offline or rate-limited). Token preserved — click Refresh to retry.</div>`;
        }
        if (cloudStatusEl) cloudStatusEl.textContent = "GitHub offline (token preserved)";
      }
    } finally {
      if (btnGistConnect) {
        btnGistConnect.textContent = "Connect";
        btnGistConnect.disabled = false;
      }
    }
  } else {
    activeGistId = null;
    activeGistName = null;
    if (gistAuthRow) gistAuthRow.style.display = "flex";
    if (gistTokenHelp) gistTokenHelp.style.display = "block";
    if (gistUserBar) gistUserBar.style.display = "none";
    if (gistSaveContainer) gistSaveContainer.style.display = "none";
    if (gistDesignsListEl) {
      gistDesignsListEl.innerHTML = `<div class="slot-empty">Connect your GitHub token to view and save cloud designs</div>`;
    }
    if (cloudStatusEl) cloudStatusEl.textContent = "Not connected to GitHub";
  }
}

btnGistConnect?.addEventListener("click", async () => {
  const tokenVal = gistTokenInput?.value.trim() || "";
  if (!tokenVal) {
    alert("Please enter a GitHub personal access token with 'gist' scope.");
    return;
  }
  setStoredGitHubToken(tokenVal);
  if (gistTokenInput) gistTokenInput.value = "";
  await syncGistAuthState();
});

gistTokenInput?.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    btnGistConnect?.click();
  }
});

btnGistRefresh?.addEventListener("click", () => {
  const token = getStoredGitHubToken();
  if (token) void refreshGistsFromGitHub(token);
});

btnGistDisconnect?.addEventListener("click", () => {
  if (confirm("Disconnect GitHub account and remove token from this browser?")) {
    setStoredGitHubToken(null);
    void syncGistAuthState();
  }
});

async function handleLoadGistFromInput() {
  const raw = gistLoadInput?.value.trim();
  if (!raw) {
    if (gistLoadStatus) {
      gistLoadStatus.textContent = "Please enter a Gist ID or URL.";
      gistLoadStatus.style.display = "block";
      gistLoadStatus.style.color = "var(--status-err)";
    }
    return;
  }
  const cleanId = extractGistId(raw);
  if (!cleanId) {
    if (gistLoadStatus) {
      gistLoadStatus.textContent = "Could not parse a valid Gist ID from the input.";
      gistLoadStatus.style.display = "block";
      gistLoadStatus.style.color = "var(--status-err)";
    }
    return;
  }
  try {
    if (btnGistLoad) {
      btnGistLoad.textContent = "Loading...";
      btnGistLoad.disabled = true;
    }
    if (gistLoadStatus) {
      gistLoadStatus.textContent = `Fetching Gist ${cleanId.slice(0, 7)}...`;
      gistLoadStatus.style.display = "block";
      gistLoadStatus.style.color = "var(--text-muted)";
    }
    const gistData = await fetchBladeLabGist(cleanId, getStoredGitHubToken());
    activeGistId = cleanId;
    activeGistName = gistData.name;
    applyWorkbenchSnapshot(gistData.snapshot, { commitToHistory: true, badgePrefix: "Gist" });
    if (gistDesignNameInput) gistDesignNameInput.value = gistData.name;
    if (inputCloudDesignName) inputCloudDesignName.value = gistData.name;
    if (gistLoadStatus) {
      gistLoadStatus.textContent = `Loaded "${gistData.name}" successfully!`;
      gistLoadStatus.style.color = "var(--status-ok)";
    }
    if (btnGistLoad) btnGistLoad.textContent = "Loaded!";
    setTimeout(() => {
      if (btnGistLoad) {
        btnGistLoad.textContent = "Load Gist";
        btnGistLoad.disabled = false;
      }
    }, 1500);
  } catch (err) {
    console.error("Failed to load Gist from input:", err);
    if (gistLoadStatus) {
      gistLoadStatus.textContent = `Error: ${String(err)}`;
      gistLoadStatus.style.color = "var(--status-err)";
    }
    if (btnGistLoad) {
      btnGistLoad.textContent = "Load Gist";
      btnGistLoad.disabled = false;
    }
  }
}
btnGistLoad?.addEventListener("click", handleLoadGistFromInput);
gistLoadInput?.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    void handleLoadGistFromInput();
  }
});

async function handleSaveCurrentToGist() {
  const token = getStoredGitHubToken();
  if (!token) {
    toggleProjectsDrawer(true);
    tabDrawerGist?.click();
    gistTokenInput?.focus();
    return;
  }

  const nameVal =
    gistDesignNameInput?.value.trim() ||
    inputCloudDesignName?.value.trim() ||
    `Rotor-R${workingDesign.rotor.radius_mm}-B${workingDesign.rotor.blade_count}`;

  const isPublic = gistIsPublicCheck?.checked || false;

  try {
    if (btnSaveGist) {
      btnSaveGist.textContent = "Saving...";
      btnSaveGist.disabled = true;
    }
    if (btnCloudSave) {
      btnCloudSave.textContent = "Saving...";
      btnCloudSave.disabled = true;
    }
    if (gistStatusEl) gistStatusEl.textContent = "Saving to GitHub Gist...";

    const snap = buildCurrentWorkbenchSnapshot(nameVal);
    const canUpdateActive =
      activeGistId !== null &&
      activeGistName === nameVal &&
      currentGists.some((g) => g.id === activeGistId);
    const created = await saveBladeLabGist(
      token,
      nameVal,
      snap,
      isPublic,
      canUpdateActive ? activeGistId ?? undefined : undefined,
    );
    activeGistId = created.id;
    activeGistName = nameVal;

    if (gistStatusEl) {
      gistStatusEl.textContent = `${canUpdateActive ? "Updated" : "Saved"}: ${created.id.slice(0, 7)}`;
    }
    if (exportStatus) {
      exportStatus.textContent = `${canUpdateActive ? "Updated" : "Saved"} Gist "${nameVal}"`;
    }
    flushAutoSaveNow("Saved to Gist");

    await refreshGistsFromGitHub(token);

    if (btnSaveGist) {
      btnSaveGist.textContent = "Saved!";
      setTimeout(() => {
        btnSaveGist.textContent = "Save to Gist";
        btnSaveGist.disabled = false;
      }, 1500);
    }
    if (btnCloudSave) {
      btnCloudSave.textContent = "Saved!";
      setTimeout(() => {
        btnCloudSave.textContent = "Save to Gist";
        btnCloudSave.disabled = false;
      }, 1500);
    }
  } catch (err) {
    alert(`Failed to save Gist: ${String(err)}`);
    if (btnSaveGist) {
      btnSaveGist.textContent = "Save to Gist";
      btnSaveGist.disabled = false;
    }
    if (btnCloudSave) {
      btnCloudSave.textContent = "Save to Gist";
      btnCloudSave.disabled = false;
    }
    if (gistStatusEl) gistStatusEl.textContent = "Save error";
  }
}

btnSaveGist?.addEventListener("click", handleSaveCurrentToGist);
btnCloudSave?.addEventListener("click", handleSaveCurrentToGist);

// Initialize Gists Auth state
void syncGistAuthState();

// ---- Undo / Redo / Reset ----
function performUndo() {
  const prev = history.undo();
  if (prev) {
    workingDesign = prev;
    syncControlsFromDesign(workingDesign);
    rebuild3D(workingDesign);
    scheduleAutoSave("Auto-saved");
  }
}

function performRedo() {
  const next = history.redo();
  if (next) {
    workingDesign = next;
    syncControlsFromDesign(workingDesign);
    rebuild3D(workingDesign);
    scheduleAutoSave("Auto-saved");
  }
}

btnUndo.addEventListener("click", performUndo);
btnRedo.addEventListener("click", performRedo);
btnReset.addEventListener("click", () => {
  slotNameInput.value = "";
  activeGistId = null;
  activeGistName = null;
  const factorySnapshot = createWorkbenchSnapshot(
    initialDesign,
    defaultFabricationSnapshot(),
    defaultWorkbenchUiSnapshot(),
  );
  applyWorkbenchSnapshot(factorySnapshot, { commitToHistory: true, badgePrefix: "Reset" });
  exportStatus.textContent = "Reset to factory default";
});

// ---- Responsive Workspace Switcher, Dock Toggles & Section Navigation ----
const topDockEl = document.getElementById("top-dock");
const panelEl = document.getElementById("panel");
const aeroDockEl = document.getElementById("aero-dock");
const btnToggleLeft = document.getElementById("btn-toggle-left") as HTMLButtonElement | null;
const btnToggleRight = document.getElementById("btn-toggle-right") as HTMLButtonElement | null;
const btnZen3d = document.getElementById("btn-zen-3d") as HTMLButtonElement | null;
const panelScrollContainer = document.getElementById("panel-scroll-container");
const aeroScrollContainer = document.getElementById("aero-scroll-container");
const mobileNavButtons = document.querySelectorAll<HTMLButtonElement>(
  "#mobile-workspace-nav button[data-mobile-target]",
);

// Interactive SVG Chart Crosshair & Hover Readout (#cp-tsr-svg & #wind-power-svg)
cpTsrSvg.addEventListener("pointermove", (ev) => {
  if (!latestBundleB) return;
  const rect = cpTsrSvg.getBoundingClientRect();
  if (rect.width <= 0) return;
  const svgX = ((ev.clientX - rect.left) / rect.width) * 320;
  const info = inspectCpTsrAtSvgX(
    svgX,
    latestBundleB.sweep,
    baselineBundleA ? baselineBundleA.sweep : null,
    workingDesign.rotor.radius_mm,
    workingDesign.rotor.wind_speed_mps,
  );
  const g = cpTsrSvg.querySelector<SVGGElement>(".chart-crosshair");
  if (g) {
    g.style.display = "block";
    const line = g.querySelector<SVGLineElement>(".ch-line");
    const dotB = g.querySelector<SVGCircleElement>(".ch-dot-primary");
    const dotA = g.querySelector<SVGCircleElement>(".ch-dot-secondary");
    if (line) {
      line.setAttribute("x1", info.svg_x.toFixed(1));
      line.setAttribute("x2", info.svg_x.toFixed(1));
    }
    if (dotB) {
      dotB.setAttribute("cx", info.svg_x.toFixed(1));
      dotB.setAttribute("cy", info.svg_y_b.toFixed(1));
    }
    if (dotA) {
      if (info.svg_y_a !== null) {
        dotA.style.display = "block";
        dotA.setAttribute("cx", info.svg_x.toFixed(1));
        dotA.setAttribute("cy", info.svg_y_a.toFixed(1));
      } else {
        dotA.style.display = "none";
      }
    }
  }
  if (cpTsrHoverReadout) {
    cpTsrHoverReadout.classList.add("active");
    cpTsrHoverReadout.textContent = info.readout;
  }
});

cpTsrSvg.addEventListener("pointerleave", () => {
  const g = cpTsrSvg.querySelector<SVGGElement>(".chart-crosshair");
  if (g) g.style.display = "none";
  if (cpTsrHoverReadout) {
    cpTsrHoverReadout.classList.remove("active");
    cpTsrHoverReadout.textContent = "Hover curve to inspect λ, Cp & RPM";
  }
});

windPowerSvg.addEventListener("pointermove", (ev) => {
  if (!latestAepReport) return;
  const rect = windPowerSvg.getBoundingClientRect();
  if (rect.width <= 0) return;
  const svgX = ((ev.clientX - rect.left) / rect.width) * 320;
  const info = inspectWindPowerAtSvgX(svgX, latestAepReport);
  const g = windPowerSvg.querySelector<SVGGElement>(".chart-crosshair");
  if (g) {
    g.style.display = "block";
    const line = g.querySelector<SVGLineElement>(".ch-line");
    const dotMech = g.querySelector<SVGCircleElement>(".ch-dot-primary");
    const dotElec = g.querySelector<SVGCircleElement>(".ch-dot-secondary");
    if (line) {
      line.setAttribute("x1", info.svg_x.toFixed(1));
      line.setAttribute("x2", info.svg_x.toFixed(1));
    }
    if (dotMech) {
      dotMech.setAttribute("cx", info.svg_x.toFixed(1));
      dotMech.setAttribute("cy", info.svg_y_mech.toFixed(1));
    }
    if (dotElec) {
      dotElec.setAttribute("cx", info.svg_x.toFixed(1));
      dotElec.setAttribute("cy", info.svg_y_elec.toFixed(1));
    }
  }
  if (windPowerHoverReadout) {
    windPowerHoverReadout.classList.add("active");
    windPowerHoverReadout.textContent = info.readout;
  }
});

windPowerSvg.addEventListener("pointerleave", () => {
  const g = windPowerSvg.querySelector<SVGGElement>(".chart-crosshair");
  if (g) g.style.display = "none";
  if (windPowerHoverReadout) {
    windPowerHoverReadout.classList.remove("active");
    windPowerHoverReadout.textContent = "Hover curve to inspect V, Watts & RPM";
  }
});

// Measure #top-dock height dynamically so #aero-dock / #panel never collide when toolbar wraps
function syncTopDockOffset() {
  if (!topDockEl) return;
  const h = Math.max(44, Math.ceil(topDockEl.getBoundingClientRect().height));
  document.documentElement.style.setProperty("--top-dock-h", `${h}px`);
}
if (topDockEl && typeof ResizeObserver !== "undefined") {
  const ro = new ResizeObserver(() => syncTopDockOffset());
  ro.observe(topDockEl);
}
syncTopDockOffset();

// Synchronize inert & aria-hidden on hidden docks so off-screen inputs never trap keyboard focus (ui-taste Audit §1)
function syncDockAccessibilityState() {
  const isMobileLayout = innerWidth <= 1180;
  const mobilePane = document.body.getAttribute("data-mobile-pane") || "cad";

  if (studioMode === "gearbox") {
    if (panelEl) {
      panelEl.inert = true;
      panelEl.setAttribute("aria-hidden", "true");
    }
    if (aeroDockEl) {
      aeroDockEl.inert = true;
      aeroDockEl.setAttribute("aria-hidden", "true");
    }
    if (atelierWizardHeader) {
      (atelierWizardHeader as any).inert = true;
      atelierWizardHeader.setAttribute("aria-hidden", "true");
    }
    if (atelierWizardFooter) {
      (atelierWizardFooter as any).inert = true;
      atelierWizardFooter.setAttribute("aria-hidden", "true");
    }
    if (gearboxInspector) {
      const open = gearboxInspector.classList.contains("open");
      (gearboxInspector as any).inert = !open;
      gearboxInspector.setAttribute("aria-hidden", String(!open));
    }
    if (noseconeInspector) {
      (noseconeInspector as any).inert = true;
      noseconeInspector.setAttribute("aria-hidden", "true");
    }
    return;
  }

  if (studioMode === "nose") {
    if (panelEl) {
      panelEl.inert = true;
      panelEl.setAttribute("aria-hidden", "true");
    }
    if (aeroDockEl) {
      aeroDockEl.inert = true;
      aeroDockEl.setAttribute("aria-hidden", "true");
    }
    if (atelierWizardHeader) {
      (atelierWizardHeader as any).inert = true;
      atelierWizardHeader.setAttribute("aria-hidden", "true");
    }
    if (atelierWizardFooter) {
      (atelierWizardFooter as any).inert = true;
      atelierWizardFooter.setAttribute("aria-hidden", "true");
    }
    if (gearboxInspector) {
      (gearboxInspector as any).inert = true;
      gearboxInspector.setAttribute("aria-hidden", "true");
    }
    if (noseconeInspector) {
      const mobileHide = isMobileLayout && mobilePane !== "cad";
      const open = noseconeInspector.classList.contains("open") && !mobileHide;
      (noseconeInspector as any).inert = !open;
      noseconeInspector.setAttribute("aria-hidden", String(!open));
    }
    return;
  }

  if (gearboxInspector) {
    (gearboxInspector as any).inert = true;
    gearboxInspector.setAttribute("aria-hidden", "true");
  }
  if (noseconeInspector) {
    (noseconeInspector as any).inert = true;
    noseconeInspector.setAttribute("aria-hidden", "true");
  }

  if (activeUiStyle === "atelier") {
    const sheetHidden = isMobileLayout ? mobilePane === "canvas" : atelierSheetHidden;
    const isStepAero = atelierStep === 3;
    if (atelierWizardHeader) {
      (atelierWizardHeader as any).inert = sheetHidden;
      atelierWizardHeader.setAttribute("aria-hidden", String(sheetHidden));
    }
    if (atelierWizardFooter) {
      (atelierWizardFooter as any).inert = sheetHidden;
      atelierWizardFooter.setAttribute("aria-hidden", String(sheetHidden));
    }
    if (panelEl) {
      const hidePanel = sheetHidden || isStepAero;
      panelEl.inert = hidePanel;
      panelEl.setAttribute("aria-hidden", String(hidePanel));
    }
    if (aeroDockEl) {
      const hideAero = sheetHidden || !isStepAero;
      aeroDockEl.inert = hideAero;
      aeroDockEl.setAttribute("aria-hidden", String(hideAero));
    }
    btnZen3d?.classList.toggle("active", atelierSheetHidden);
    btnZen3d?.setAttribute("aria-pressed", String(atelierSheetHidden));
    return;
  }

  if (atelierWizardHeader) {
    (atelierWizardHeader as any).inert = true;
    atelierWizardHeader.setAttribute("aria-hidden", "true");
  }
  if (atelierWizardFooter) {
    (atelierWizardFooter as any).inert = true;
    atelierWizardFooter.setAttribute("aria-hidden", "true");
  }

  const leftHidden = isMobileLayout
    ? mobilePane !== "cad"
    : document.body.classList.contains("hide-left-dock");
  const rightHidden = isMobileLayout
    ? mobilePane !== "aero"
    : document.body.classList.contains("hide-right-dock");

  if (panelEl) {
    panelEl.inert = leftHidden;
    panelEl.setAttribute("aria-hidden", String(leftHidden));
  }
  if (aeroDockEl) {
    aeroDockEl.inert = rightHidden;
    aeroDockEl.setAttribute("aria-hidden", String(rightHidden));
  }

  btnToggleLeft?.classList.toggle("active", !leftHidden);
  btnToggleLeft?.setAttribute("aria-pressed", String(!leftHidden));
  btnToggleRight?.classList.toggle("active", !rightHidden);
  btnToggleRight?.setAttribute("aria-pressed", String(!rightHidden));
  const bothHidden =
    document.body.classList.contains("hide-left-dock") &&
    document.body.classList.contains("hide-right-dock");
  btnZen3d?.classList.toggle("active", bothHidden);
  btnZen3d?.setAttribute("aria-pressed", String(bothHidden));
}

btnToggleLeft?.addEventListener("click", () => {
  document.body.classList.toggle("hide-left-dock");
  syncDockAccessibilityState();
  syncTopDockOffset();
});

btnToggleRight?.addEventListener("click", () => {
  document.body.classList.toggle("hide-right-dock");
  syncDockAccessibilityState();
});

btnZen3d?.addEventListener("click", () => {
  if (activeUiStyle === "atelier") {
    atelierSheetHidden = !atelierSheetHidden;
    document.body.classList.toggle("atelier-sheet-hidden", atelierSheetHidden);
    updateCameraViewportOffset();
    syncDockAccessibilityState();
    syncTopDockOffset();
    return;
  }
  const bothHidden =
    document.body.classList.contains("hide-left-dock") &&
    document.body.classList.contains("hide-right-dock");
  if (bothHidden) {
    document.body.classList.remove("hide-left-dock", "hide-right-dock");
  } else {
    document.body.classList.add("hide-left-dock", "hide-right-dock");
  }
  syncDockAccessibilityState();
  syncTopDockOffset();
});

// Focused Single-Tab Switcher inside Left CAD Dock and Right Telemetry Dock
function bindDockSectionNav(
  navSelector: string,
  scrollContainerEl: HTMLElement | null,
  sectionIds: readonly string[],
  onActivate?: (targetId: string) => void,
) {
  const navButtons = document.querySelectorAll<HTMLButtonElement>(
    `${navSelector} button[data-scroll-target]`,
  );

  function activateSectionTab(targetId: string) {
    if (!targetId) return;
    for (const id of sectionIds) {
      const sec = document.getElementById(id);
      if (!sec) continue;
      const isActive = id === targetId;
      sec.classList.toggle("tab-active", isActive);
      if (isActive) {
        sec.classList.remove("collapsed");
        const toggleBtn = sec.querySelector<HTMLButtonElement>("[data-collapse-section]");
        toggleBtn?.setAttribute("aria-expanded", "true");
      }
    }
    navButtons.forEach((b) => {
      const isTarget = b.dataset.scrollTarget === targetId;
      b.classList.toggle("active", isTarget);
      if (isTarget) {
        b.setAttribute("aria-current", "true");
      } else {
        b.removeAttribute("aria-current");
      }
    });
    if (scrollContainerEl) {
      scrollContainerEl.scrollTop = 0;
    }
    onActivate?.(targetId);
  }

  navButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.scrollTarget;
      if (targetId) activateSectionTab(targetId);
    });
  });

  if (sectionIds[0]) {
    activateSectionTab(sectionIds[0]);
  }
  return { activateSectionTab };
}

const SHAPE_SECTION_IDS = new Set([
  "layer1-distributions",
  "layer2-planform",
  "layer2-sections",
  "layer3-stations",
]);

const { activateSectionTab: activatePanelSectionTab } = bindDockSectionNav(
  "#panel-section-nav",
  panelScrollContainer,
  [
    "layer1-rotor",
    "layer1-distributions",
    "layer2-planform",
    "layer2-sections",
    "layer-fabrication",
    "layer3-stations",
  ],
  (targetId) => {
    if (SHAPE_SECTION_IDS.has(targetId)) {
      lastShapeSectionId = targetId;
    }
  },
);

bindDockSectionNav("#aero-section-nav", aeroScrollContainer, [
  "layer-aero",
  "layer-aero-aep",
  "layer-aero-struct",
  "layer-aero-cloud",
]);

const STEP_TITLE_MAP: Record<1 | 2 | 3 | 4, string> = {
  1: "01 WIND",
  2: "02 SHAPE",
  3: "03 AERO",
  4: "04 PRINT",
};

function setAtelierWizardStep(step: 1 | 2 | 3 | 4) {
  atelierStep = step;
  document.body.setAttribute("data-atelier-step", String(step));
  wizardStepButtons.forEach((btn) => {
    const btnStep = Number(btn.dataset.wizardStep);
    const active = btnStep === step;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  if (atelierStepTitle) {
    atelierStepTitle.textContent = STEP_TITLE_MAP[step];
  }
  if (atelierWizardProgress) {
    atelierWizardProgress.textContent = `STEP ${step}/4`;
  }
  if (btnWizardPrev) {
    btnWizardPrev.disabled = step === 1;
  }
  if (btnWizardNext) {
    const isLast = step === 4;
    btnWizardNext.textContent = isLast ? "EXPORT ✓" : "NEXT →";
    btnWizardNext.classList.toggle("is-export", isLast);
  }

  if (step === 1) {
    activatePanelSectionTab("layer1-rotor");
  } else if (step === 2) {
    activatePanelSectionTab(lastShapeSectionId);
  } else if (step === 4) {
    activatePanelSectionTab("layer-fabrication");
  }

  const curMobPane = document.body.getAttribute("data-mobile-pane") || "cad";
  if (curMobPane !== "canvas") {
    const nextMobPane = step === 3 ? "aero" : "cad";
    document.body.setAttribute("data-mobile-pane", nextMobPane);
    mobileNavButtons.forEach((b) => {
      const isAct = (b.dataset.mobileTarget || "cad") === nextMobPane;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-pressed", String(isAct));
    });
  }
  syncDockAccessibilityState();
}

function applyUiStyle(
  style: UiStyleMode,
  options: { persist?: boolean; rerender?: boolean } = {},
) {
  activeUiStyle = style;
  document.body.setAttribute("data-ui-style", style);
  const isAtelier = style === "atelier";
  btnStyleAtelier?.classList.toggle("active", isAtelier);
  btnStyleAtelier?.setAttribute("aria-pressed", String(isAtelier));
  btnStyleDark?.classList.toggle("active", !isAtelier);
  btnStyleDark?.setAttribute("aria-pressed", String(!isAtelier));

  if (options.persist !== false && typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(UI_STYLE_STORAGE_KEY, style);
    } catch {
      // Ignore storage quota errors
    }
  }

  applySceneTheme(style);
  if (isAtelier) {
    setAtelierWizardStep(atelierStep);
  }
  updateCameraViewportOffset();
  syncDockAccessibilityState();
  syncTopDockOffset();

  if (options.rerender !== false) {
    rebuild3D(workingDesign);
    renderBezierEditor(workingDesign);
  }
}

btnStyleAtelier?.addEventListener("click", () => applyUiStyle("atelier"));
btnStyleDark?.addEventListener("click", () => applyUiStyle("dark"));

wizardStepButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const nextStep = Number(btn.dataset.wizardStep);
    if (nextStep >= 1 && nextStep <= 4) {
      setAtelierWizardStep(nextStep as 1 | 2 | 3 | 4);
    }
  });
});

btnWizardPrev?.addEventListener("click", () => {
  if (atelierStep > 1) {
    setAtelierWizardStep((atelierStep - 1) as 1 | 2 | 3 | 4);
  }
});

btnWizardNext?.addEventListener("click", (ev) => {
  if (atelierStep < 4) {
    setAtelierWizardStep((atelierStep + 1) as 1 | 2 | 3 | 4);
  } else {
    ev.stopPropagation();
    const isOpen = exportDropdownMenu?.classList.toggle("open");
    btnExportMain?.setAttribute("aria-expanded", String(Boolean(isOpen)));
  }
});

// Collapsible section toggle buttons with aria-expanded state
document.querySelectorAll<HTMLButtonElement>("button[data-collapse-section]").forEach((toggleBtn) => {
  toggleBtn.addEventListener("click", () => {
    const sec = toggleBtn.closest("section");
    if (!sec) return;
    const isCollapsed = sec.classList.toggle("collapsed");
    toggleBtn.setAttribute("aria-expanded", String(!isCollapsed));
  });
});

// Mobile & Tablet Workspace Switcher (<= 1180px)
mobileNavButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetPane = btn.dataset.mobileTarget || "cad";
    document.body.setAttribute("data-mobile-pane", targetPane);
    mobileNavButtons.forEach((b) => {
      const isAct = b === btn;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-pressed", String(isAct));
    });
    if (activeUiStyle === "atelier") {
      if (targetPane === "aero") {
        setAtelierWizardStep(3);
      } else if (targetPane === "cad" && atelierStep === 3) {
        setAtelierWizardStep(1);
      }
    }
    syncDockAccessibilityState();
  });
});

syncDockAccessibilityState();

addEventListener("keydown", (event) => {
  const tag = (document.activeElement?.tagName || "").toLowerCase();
  const isTyping = tag === "input" || tag === "textarea" || tag === "select";

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    if (event.shiftKey) {
      event.preventDefault();
      performRedo();
    } else {
      event.preventDefault();
      performUndo();
    }
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
    event.preventDefault();
    performRedo();
  } else if (!isTyping && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (studioMode === "nose" && (event.key === "[" || event.key === "]")) {
      const isOpen = noseconeInspector?.classList.toggle("open");
      btnToggleNoseInspector?.classList.toggle("active", Boolean(isOpen));
      btnToggleNoseInspector?.setAttribute("aria-pressed", String(Boolean(isOpen)));
      updateCameraViewportOffset();
      syncDockAccessibilityState();
    } else if (activeUiStyle === "atelier" && (event.key === "[" || event.key === "]")) {
      atelierSheetHidden = !atelierSheetHidden;
      document.body.classList.toggle("atelier-sheet-hidden", atelierSheetHidden);
      updateCameraViewportOffset();
      syncDockAccessibilityState();
      syncTopDockOffset();
    } else if (event.key === "[") {
      document.body.classList.toggle("hide-left-dock");
      syncDockAccessibilityState();
      syncTopDockOffset();
    } else if (event.key === "]") {
      document.body.classList.toggle("hide-right-dock");
      syncDockAccessibilityState();
    }
  }
});

// ---- render loop ----
let lastFrameTime = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
  lastFrameTime = now;

  if (spinRotorMode && rotorGroup) {
    const rpm = latestBundleB?.design_point.rpm ?? 300;
    // Visually scaled angular rate so high-RPM rotors remain smooth to inspect
    const visualRadPerSec = Math.min(8.0, (rpm * 2 * Math.PI) / 60 / 12);
    if (rotorGroup.userData.isGearboxGroup) {
      gearSpinAngleRad += visualRadPerSec * 0.65 * dt;
      rotorGroup.children.forEach((child) => {
        if (child.userData.isGearPivot) {
          const ratio = Number(child.userData.spinRatio ?? 1);
          const phase = Number(child.userData.meshPhaseRad ?? 0);
          child.rotation.y = gearSpinAngleRad * ratio + phase;
        }
      });
    } else {
      rotorGroup.rotation.y += visualRadPerSec * dt;
    }
  }

  if (studioMode === "nose" && nosePreviewCanvas && noseconeInspector?.classList.contains("open")) {
    noseBlueprintPhase += dt * (spinRotorMode ? 3.2 : 1.4);
    drawNoseConeBlueprint2D(
      nosePreviewCanvas,
      latestNoseCfgCache,
      latestNoseBladeCtxCache,
      noseBlueprintPhase,
      activeUiStyle,
    );
  }

  controls.update();
  renderer.render(scene, camera);
});

// ---- 3D Gear Raycaster & Interactive Click/Hover Selection ----
const gearRaycaster = new THREE.Raycaster();
const gearMouse = new THREE.Vector2();
let gearPointerDownPos = { x: 0, y: 0 };

renderer.domElement.addEventListener("pointerdown", (ev) => {
  gearPointerDownPos = { x: ev.clientX, y: ev.clientY };
});

renderer.domElement.addEventListener("pointermove", (ev) => {
  if (viewMode !== "gearbox" || !rotorGroup || !rotorGroup.userData.isGearboxGroup) {
    renderer.domElement.style.cursor = "default";
    return;
  }
  const rect = renderer.domElement.getBoundingClientRect();
  gearMouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  gearMouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  gearRaycaster.setFromCamera(gearMouse, camera);

  const intersects = gearRaycaster.intersectObjects(rotorGroup.children, true);
  let foundGearIndex: (1 | 2 | 3) | null = null;
  for (const hit of intersects) {
    if (hit.object instanceof THREE.Mesh && hit.object.userData.gearIndex) {
      foundGearIndex = hit.object.userData.gearIndex as (1 | 2 | 3);
      break;
    }
  }

  if (foundGearIndex !== null) {
    renderer.domElement.style.cursor = "pointer";
    if (hoveredGearIndex !== foundGearIndex) {
      hoveredGearIndex = foundGearIndex;
      updateGearboxHud(foundGearIndex);
    }
  } else {
    renderer.domElement.style.cursor = "default";
    if (hoveredGearIndex !== null) {
      hoveredGearIndex = null;
      updateGearboxHud(selectedGearIndex);
    }
  }
});

renderer.domElement.addEventListener("pointerup", (ev) => {
  if (Math.hypot(ev.clientX - gearPointerDownPos.x, gearPointerDownPos.y - ev.clientY) > 6) {
    return; // Orbit drag
  }
  if (viewMode !== "gearbox" || !rotorGroup || !rotorGroup.userData.isGearboxGroup) {
    return;
  }
  const rect = renderer.domElement.getBoundingClientRect();
  gearMouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  gearMouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  gearRaycaster.setFromCamera(gearMouse, camera);

  const intersects = gearRaycaster.intersectObjects(rotorGroup.children, true);
  let foundGearIndex: (1 | 2 | 3) | null = null;
  for (const hit of intersects) {
    if (hit.object instanceof THREE.Mesh && hit.object.userData.gearIndex) {
      foundGearIndex = hit.object.userData.gearIndex as (1 | 2 | 3);
      break;
    }
  }

  if (foundGearIndex !== null) {
    selectGear(foundGearIndex, true);
  } else {
    // Clicked empty background
    selectGear(null, false);
  }
});

addEventListener("keydown", (event) => {
  if (event.key === "Escape" && gearCalcModal && !gearCalcModal.hidden) {
    closeGearCalcModal();
  } else if (event.key === "Escape" && studioMode === "gearbox" && gearboxInspector?.classList.contains("open")) {
    gearboxInspector.classList.remove("open");
    btnToggleGearboxInspector?.classList.remove("active");
    btnToggleGearboxInspector?.setAttribute("aria-pressed", "false");
    syncDockAccessibilityState();
  } else if (event.key === "Escape" && studioMode === "nose" && noseconeInspector?.classList.contains("open")) {
    noseconeInspector.classList.remove("open");
    btnToggleNoseInspector?.classList.remove("active");
    btnToggleNoseInspector?.setAttribute("aria-pressed", "false");
    updateCameraViewportOffset();
    syncDockAccessibilityState();
  }
});

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  updateCameraViewportOffset();
  renderer.setSize(innerWidth, innerHeight);
  syncTopDockOffset();
  syncDockAccessibilityState();
});

addEventListener("beforeunload", () => {
  flushAutoSaveNow("Auto-saved");
});

applyUiStyle(activeUiStyle, { persist: false, rerender: false });

// ---- Startup Restore (Auto-Save, Saved Slots & ?gist= URL param) ----
savedSlots = loadSavedSlotsFromStorage();
renderSavedSlotsList();

let restoredOnStartup = false;

// 1. Restore synchronously from local auto-save (or factory default) so initial 3D render is never blocked
try {
  const rawAutoSave = localStorage.getItem(AUTOSAVE_STORAGE_KEY);
  if (rawAutoSave) {
    const restoredSnapshot = parseLoadedProjectJson(rawAutoSave);
    const isDifferentFromInitial =
      JSON.stringify(restoredSnapshot.design) !== JSON.stringify(initialDesign);
    applyWorkbenchSnapshot(restoredSnapshot, {
      commitToHistory: isDifferentFromInitial,
      badgePrefix: "Restored",
    });
    restoredOnStartup = true;
  }
} catch {
  // Ignore corrupted storage and start from initialDesign
}

if (!restoredOnStartup) {
  applyNoseConeConfigToDom(defaultNoseConeConfig());
  syncGearCalcControlsToDom();
  renderGearCalcResults();
  syncControlsFromDesign(workingDesign);
  rebuild3D(workingDesign);
  flushAutoSaveNow("Auto-saved");
}
syncExportMenuLabels();

// 2. If a ?gist=<gist_id> URL parameter was passed, fetch and apply asynchronously without blocking initial 3D viewport
const urlParams = new URLSearchParams(window.location.search);
const gistParam = urlParams.get("gist");
if (gistParam) {
  const cleanGistId = extractGistId(gistParam);
  if (cleanGistId) {
    autosaveBadge.textContent = "Loading Gist...";
    void fetchBladeLabGist(cleanGistId, getStoredGitHubToken())
      .then((gistData) => {
        activeGistId = cleanGistId;
        activeGistName = gistData.name;
        applyWorkbenchSnapshot(gistData.snapshot, {
          commitToHistory: true,
          badgePrefix: "Gist",
        });
        autosaveBadge.textContent = `Gist: ${gistData.name}`;
        autosaveBadge.title = `Loaded from GitHub Gist ${cleanGistId}`;
        if (gistDesignNameInput) gistDesignNameInput.value = gistData.name;
        if (inputCloudDesignName) inputCloudDesignName.value = gistData.name;
        console.log(`Loaded design from GitHub Gist ${gistParam} (${gistData.name})`);
      })
      .catch((err) => {
        console.error("Failed to load Gist from URL param:", err);
        errorBanner.textContent = `Could not load design from Gist URL: ${String(err)}`;
        errorBanner.style.display = "block";
        autosaveBadge.textContent = "Gist load failed";
      });
  }
}

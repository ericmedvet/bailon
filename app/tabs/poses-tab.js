import { Config, GK_DIVE_SOURCES } from '../config.js';
import {
  createControlSection,
  styleToggleButton,
  buildBodyDimensionsBlock,
  buildSportCharacteristicsSection
} from '../ui-helpers.js';
import { PoseGraphView } from './pose-graph.js';

/**
 * Poses tab: body proportions, sport characteristics, pose/transition controls,
 * and incoming ball trajectory settings (automatically choosing low/high traps).
 */
export class PosesTab {
  constructor({ mannequin }) {
    this.id = 'poses';
    this.label = 'Poses';
    this.sidebarWidthClass = 'w-[432px]';
    this.capabilities = { sequences: true, physics: false, offballAgent: false, matchRules: false };
    this.mannequin = mannequin;

    const defaults = Config.transitions['standing->standingBall']?.defaults || {};
    this.incomingSpeed = defaults.speed || 'M';
    this.incomingHeight = defaults.height || 'LM';
    this.outgoingHeight = 'L';
    this.incomingAngle = defaults.angle || 'center';
    this.outgoingAngle = defaults.angle || 'center';

    this.rootEl = null;
    this.dimensionsControl = null;
    this.sportControl = null;
    this.poseGraph = null;
    this.trajectoryButtons = null;
  }

  mount(container) {
    if (!this.rootEl) {
      this.rootEl = document.createElement('div');
      this.rootEl.className = 'space-y-2.5';
      this.#buildControls(this.rootEl);
    }

    container.appendChild(this.rootEl);
    this.syncAll();
  }

  unmount() {
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
  }

  syncAll() {
    if (!this.mannequin) return;
    this.dimensionsControl?.sync();
    this.sportControl?.sync();
    this.poseGraph?.syncDivePanel?.();
    this.poseGraph?.syncOfficialsPanel?.();
    this.#updateTrajectoryStyles();
    this.onPoseStateChange(this.mannequin.poseController.getStateSummary());
  }

  onPoseStateChange(stateSummary) {
    if (!this.poseGraph || !this.mannequin) return;
    this.poseGraph.update(stateSummary);
    this.poseGraph.syncDivePanel?.();
  }

  #buildButtonGroup(options, onSelect, gapClass = 'gap-0.5') {
    const group = document.createElement('div');
    group.className = `flex items-center justify-center ${gapClass}`;

    const buttons = {};
    options.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.title = opt.title || opt.label;
      btn.addEventListener('click', () => onSelect(opt.value));
      group.appendChild(btn);
      buttons[opt.value] = btn;
    });

    return { group, buttons };
  }

  #buildControls(container) {
    if (!this.mannequin) return;

    // 1. Physical characteristics (body dimensions only)
    const physicalSection = createControlSection('Physical Characteristics');
    this.dimensionsControl = buildBodyDimensionsBlock(this.mannequin);
    physicalSection.appendChild(this.dimensionsControl.element);
    container.appendChild(physicalSection);

    // 2. Sport characteristics
    this.sportControl = buildSportCharacteristicsSection(this.mannequin, {
      onChange: () => this.poseGraph?.syncDivePanel?.()
    });
    container.appendChild(this.sportControl.section);

    // 3. Pose selection via interactive pose-transition graph
    const poseSection = createControlSection('Pose');
    this.poseGraph = new PoseGraphView(this.mannequin, {
      onTriggerGkDive: (diveCode, outcome) => {
        const pc = this.mannequin.poseController;
        if (pc.isTransitioning()) return;
        if (!GK_DIVE_SOURCES.includes(pc.currentPose)) {
          pc.reset('gkStanding');
        }
        pc.requestGkDive(diveCode, outcome);
      },
      onSelectPose: (poseKey, overrideOptions) => {
        const currentPose = this.mannequin.poseController.currentPose;
        const transitionCfg = Config.transitions[`${currentPose}->${poseKey}`];
        const isTackle = overrideOptions?.variant === 'tackle';
        const isStumble = overrideOptions?.variant === 'stumble';
        const isHop = overrideOptions?.variant === 'hop' || transitionCfg?.customCurve === 'hurdleHop';
        const isOfficialFlag = overrideOptions?.variant === 'flagUp' || overrideOptions?.variant === 'flagCorner';
        const isOfficialPoint = !isOfficialFlag && (overrideOptions?.variant === 'point' || transitionCfg?.customCurve === 'officialPoint');
        const isOfficialWaveNo = !isOfficialFlag && !isOfficialPoint && (overrideOptions?.variant === 'waveNo' || transitionCfg?.customCurve === 'officialWaveNo');
        const isFirstTouch = !isTackle && !isStumble && !isHop && !isOfficialPoint && !isOfficialWaveNo && !isOfficialFlag &&
          (transitionCfg?.customCurve === 'firstTouchKick' || transitionCfg?.customCurve === 'firstTouchRunKick');
        const isRelease = !isStumble && transitionCfg?.customCurve === 'releaseBall';
        const isTrap = transitionCfg?.customCurve === 'trapToStandingBall' || transitionCfg?.customCurve === 'trapInMotion';

        const options = {
          incomingSpeed: this.incomingSpeed,
          kickSpeed: overrideOptions?.kickSpeed || 'M',
          height: isTrap ? this.incomingHeight : this.outgoingHeight,
          incomingAngle: this.incomingAngle,
          outgoingAngle: this.outgoingAngle
        };

        if (isTackle) {
          options.variant = 'tackle';
        } else if (isStumble) {
          options.variant = 'stumble';
        } else if (isHop) {
          options.variant = 'hop';
        } else if (isOfficialFlag) {
          options.variant = overrideOptions.variant;
        } else if (isOfficialPoint) {
          options.variant = 'point';
        } else if (isOfficialWaveNo) {
          options.variant = 'waveNo';
        } else if (!isTrap && overrideOptions?.variant) {
          options.variant = overrideOptions.variant;
        }

        if (isTrap && overrideOptions?.variant) {
          if (overrideOptions.variant === 'low' && (this.incomingHeight === 'HM' || this.incomingHeight === 'H')) {
            this.incomingHeight = 'LM';
            options.height = 'LM';
            this.#updateTrajectoryStyles();
          } else if (overrideOptions.variant === 'highSteep') {
            if (this.incomingHeight !== 'H') {
              this.incomingHeight = 'H';
              options.height = 'H';
              this.#updateTrajectoryStyles();
            }
          } else if (overrideOptions.variant === 'high' && (this.incomingHeight === 'L' || this.incomingHeight === 'LM')) {
            this.incomingHeight = 'HM';
            options.height = 'HM';
            this.#updateTrajectoryStyles();
          }
          options.variant = overrideOptions.variant;
        }

        // For first-touch kicks (S -> S), incomingHeight applies only when L or LM (HM/H fall back to ground level)
        if (isFirstTouch && !isRelease) {
          const distance = transitionCfg.approachDistance ?? 5.0;
          const inRad = transitionCfg.angles?.[this.incomingAngle]?.rad ?? 0;
          const footAnchor = this.mannequin.getPreferredFootLocalAnchor();
          const arrivalY = this.incomingHeight === 'LM'
            ? this.mannequin.dimensions.hipHeight * 0.62
            : Config.ball.radius;
          options.arrivalLocalPos = {
            x: footAnchor.x * 0.35 + distance * Math.sin(inRad),
            y: arrivalY,
            z: distance * Math.cos(inRad)
          };
        }

        this.mannequin.poseController.requestPose(poseKey, options);
      }
    });
    poseSection.appendChild(this.poseGraph.rootEl);
    container.appendChild(poseSection);

    // 4. Ball Trajectory (2-column compact grid: Incoming | Outgoing)
    const trajectorySection = createControlSection('Ball Trajectory');
    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-[38px_1fr_1fr] items-center gap-x-1.5 gap-y-1.5';

    const makeHeaderCell = (text) => {
      const el = document.createElement('span');
      el.className = 'text-[10px] font-medium uppercase tracking-wide text-slate-400 text-center';
      el.textContent = text;
      return el;
    };
    const makeRowLabel = (text) => {
      const el = document.createElement('span');
      el.className = 'text-[11px] text-slate-600';
      el.textContent = text;
      return el;
    };

    // Column headers
    grid.appendChild(document.createElement('span'));
    grid.appendChild(makeHeaderCell('In'));
    grid.appendChild(makeHeaderCell('Out'));

    // Row 1: Angle (Incoming arrows converge up; Outgoing arrows diverge down)
    const inAngleGroup = this.#buildButtonGroup(
      [
        { value: 'left',   label: '↗', title: 'Incoming Left (45° from player left)' },
        { value: 'center', label: '↑', title: 'Incoming Center (frontal 0°)' },
        { value: 'right',  label: '↖', title: 'Incoming Right (45° from player right)' }
      ],
      (val) => {
        this.incomingAngle = val;
        this.#updateTrajectoryStyles();
      }
    );
    const outAngleGroup = this.#buildButtonGroup(
      [
        { value: 'left',   label: '↙', title: 'Outgoing Left (45° to player left)' },
        { value: 'center', label: '↓', title: 'Outgoing Center (frontal 0°)' },
        { value: 'right',  label: '↘', title: 'Outgoing Right (45° to player right)' }
      ],
      (val) => {
        this.outgoingAngle = val;
        this.#updateTrajectoryStyles();
      }
    );
    grid.appendChild(makeRowLabel('Angle'));
    grid.appendChild(inAngleGroup.group);
    grid.appendChild(outAngleGroup.group);

    // Row 2: Height (Incoming + Outgoing)
    const inHeightGroup = this.#buildButtonGroup(
      [
        { value: 'L',  label: 'L',  title: 'Incoming Low (ground — SL / first-touch)' },
        { value: 'LM', label: 'LM', title: 'Incoming Low-Mid (below pelvis — SL / first-touch)' },
        { value: 'HM', label: 'HM', title: 'Incoming High-Mid (above pelvis — SH)' },
        { value: 'H',  label: 'H',  title: 'Incoming High (lofted — SH)' }
      ],
      (val) => {
        this.incomingHeight = val;
        this.#updateTrajectoryStyles();
      }
    );
    const outHeightGroup = this.#buildButtonGroup(
      [
        { value: 'L',  label: 'L',  title: 'Outgoing Low (ground)' },
        { value: 'LM', label: 'LM', title: 'Outgoing Low-Mid' },
        { value: 'HM', label: 'HM', title: 'Outgoing High-Mid' },
        { value: 'H',  label: 'H',  title: 'Outgoing High (lofted)' }
      ],
      (val) => {
        this.outgoingHeight = val;
        this.#updateTrajectoryStyles();
      }
    );
    grid.appendChild(makeRowLabel('Height'));
    grid.appendChild(inHeightGroup.group);
    grid.appendChild(outHeightGroup.group);

    // Row 3: Speed (Incoming only; outgoing speed is chosen via edge variant pills KPa/KS/KPo)
    const inSpeedGroup = this.#buildButtonGroup(
      [
        { value: 'L', label: 'L', title: 'Low incoming ball speed' },
        { value: 'M', label: 'M', title: 'Medium incoming ball speed' },
        { value: 'H', label: 'H', title: 'High incoming ball speed' }
      ],
      (val) => {
        this.incomingSpeed = val;
        this.#updateTrajectoryStyles();
      }
    );
    const outSpeedPlaceholder = document.createElement('span');
    outSpeedPlaceholder.className = 'text-[10px] text-slate-400 text-center';
    outSpeedPlaceholder.textContent = '—';
    outSpeedPlaceholder.title = 'Outgoing speed is selected via graph edge pills (KPa / KS / KPo)';

    grid.appendChild(makeRowLabel('Speed'));
    grid.appendChild(inSpeedGroup.group);
    grid.appendChild(outSpeedPlaceholder);

    this.trajectoryButtons = {
      incomingAngle: inAngleGroup.buttons,
      outgoingAngle: outAngleGroup.buttons,
      incomingHeight: inHeightGroup.buttons,
      outgoingHeight: outHeightGroup.buttons,
      incomingSpeed: inSpeedGroup.buttons
    };

    trajectorySection.appendChild(grid);
    container.appendChild(trajectorySection);
  }

  #updateTrajectoryStyles() {
    if (!this.trajectoryButtons) return;

    for (const [val, btn] of Object.entries(this.trajectoryButtons.incomingAngle)) {
      styleToggleButton(btn, val === this.incomingAngle, 'w-6 py-0.5');
    }
    for (const [val, btn] of Object.entries(this.trajectoryButtons.outgoingAngle)) {
      styleToggleButton(btn, val === this.outgoingAngle, 'w-6 py-0.5');
    }
    for (const [val, btn] of Object.entries(this.trajectoryButtons.incomingHeight)) {
      styleToggleButton(btn, val === this.incomingHeight, 'px-1 py-0.5');
    }
    for (const [val, btn] of Object.entries(this.trajectoryButtons.outgoingHeight)) {
      styleToggleButton(btn, val === this.outgoingHeight, 'px-1 py-0.5');
    }
    for (const [val, btn] of Object.entries(this.trajectoryButtons.incomingSpeed)) {
      styleToggleButton(btn, val === this.incomingSpeed, 'w-6 py-0.5');
    }
  }
}

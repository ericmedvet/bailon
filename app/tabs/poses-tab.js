import { Config } from '../config.js';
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
    this.mannequin = mannequin;

    const defaults = Config.transitions['standing->standingBall']?.defaults || {};
    this.ballSpeed = defaults.speed || 'M';
    this.ballHeight = defaults.height || 'LM';
    this.ballAngle = defaults.angle || 'center';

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
    this.#updateTrajectoryStyles();
    this.onPoseStateChange(this.mannequin.poseController.getStateSummary());
  }

  onPoseStateChange(stateSummary) {
    if (!this.poseGraph || !this.mannequin) return;
    this.poseGraph.update(stateSummary);
  }

  #buildOptionRow(labelText, options, onSelect) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-2';

    const label = document.createElement('span');
    label.className = 'text-xs text-slate-600';
    label.textContent = labelText;

    const group = document.createElement('div');
    group.className = 'flex gap-1';

    const buttons = {};
    options.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.title = opt.title || `${labelText}: ${opt.label}`;
      btn.addEventListener('click', () => onSelect(opt.value));
      group.appendChild(btn);
      buttons[opt.value] = btn;
    });

    row.appendChild(label);
    row.appendChild(group);
    return { row, buttons };
  }

  #buildControls(container) {
    if (!this.mannequin) return;

    // 1. Physical characteristics (body dimensions only)
    const physicalSection = createControlSection('Physical Characteristics');
    this.dimensionsControl = buildBodyDimensionsBlock(this.mannequin);
    physicalSection.appendChild(this.dimensionsControl.element);
    container.appendChild(physicalSection);

    // 2. Sport characteristics
    this.sportControl = buildSportCharacteristicsSection(this.mannequin);
    container.appendChild(this.sportControl.section);

    // 3. Pose selection via interactive pose-transition graph
    const poseSection = createControlSection('Pose');
    this.poseGraph = new PoseGraphView(this.mannequin, {
      onSelectPose: (poseKey, overrideOptions) => {
        const options = {
          speed: this.ballSpeed,
          height: this.ballHeight,
          angle: this.ballAngle
        };
        if (overrideOptions?.speed) {
          this.ballSpeed = overrideOptions.speed;
          options.speed = overrideOptions.speed;
          this.#updateTrajectoryStyles();
        }
        if (overrideOptions?.variant) {
          if (overrideOptions.variant === 'low' && (this.ballHeight === 'HM' || this.ballHeight === 'H')) {
            this.ballHeight = 'LM';
            options.height = 'LM';
            this.#updateTrajectoryStyles();
          } else if (overrideOptions.variant === 'high' && (this.ballHeight === 'L' || this.ballHeight === 'LM')) {
            this.ballHeight = 'HM';
            options.height = 'HM';
            this.#updateTrajectoryStyles();
          }
          options.variant = overrideOptions.variant;
        }
        this.mannequin.poseController.requestPose(poseKey, options);
      }
    });
    poseSection.appendChild(this.poseGraph.rootEl);
    container.appendChild(poseSection);

    // 4. Ball Trajectory (speed, height L/LM/HM/H, angle)
    const trajectorySection = createControlSection('Ball Trajectory');

    const speedRow = this.#buildOptionRow(
      'Speed',
      [
        { value: 'L', label: 'L', title: 'Low Speed (Release: Inside Pass)' },
        { value: 'M', label: 'M', title: 'Medium Speed (Release: Soft Kick)' },
        { value: 'H', label: 'H', title: 'High Speed (Release: Power Shot)' }
      ],
      (val) => {
        this.ballSpeed = val;
        this.#updateTrajectoryStyles();
      }
    );

    const heightRow = this.#buildOptionRow(
      'Height',
      [
        { value: 'L',  label: 'L',  title: 'Low (ground pass — foot trap)' },
        { value: 'LM', label: 'LM', title: 'Low-Mid (below pelvis — foot trap)' },
        { value: 'HM', label: 'HM', title: 'High-Mid (above pelvis — chest trap)' },
        { value: 'H',  label: 'H',  title: 'High (lofted pass — chest trap)' }
      ],
      (val) => {
        this.ballHeight = val;
        this.#updateTrajectoryStyles();
      }
    );

    const angleRow = this.#buildOptionRow(
      'Angle',
      [
        { value: 'left',   label: 'Left',   title: '45° to player left' },
        { value: 'center', label: 'Center', title: 'Frontal (0°)' },
        { value: 'right',  label: 'Right',  title: '45° to player right' }
      ],
      (val) => {
        this.ballAngle = val;
        this.#updateTrajectoryStyles();
      }
    );

    this.trajectoryButtons = {
      speed: speedRow.buttons,
      height: heightRow.buttons,
      angle: angleRow.buttons
    };

    trajectorySection.appendChild(speedRow.row);
    trajectorySection.appendChild(heightRow.row);
    trajectorySection.appendChild(angleRow.row);
    container.appendChild(trajectorySection);
  }

  #updateTrajectoryStyles() {
    if (!this.trajectoryButtons) return;

    for (const [val, btn] of Object.entries(this.trajectoryButtons.speed)) {
      styleToggleButton(btn, val === this.ballSpeed, 'w-6 py-0.5');
    }
    for (const [val, btn] of Object.entries(this.trajectoryButtons.height)) {
      styleToggleButton(btn, val === this.ballHeight, 'px-1.5 py-0.5');
    }
    for (const [val, btn] of Object.entries(this.trajectoryButtons.angle)) {
      styleToggleButton(btn, val === this.ballAngle, 'px-1.5 py-0.5');
    }
  }
}

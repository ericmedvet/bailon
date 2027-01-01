export const REFERENCE_LEG_LENGTH = 1.80 * 0.46;

const TRAP_BALL_SHARED = {
  arcDip: 0.0,
  approachDistance: 5.0,
  defaults: {
    speed: 'M',
    height: 'LM',
    angle: 'center'
  },
  speeds: {
    L: { label: 'L', approachDuration: 0.85 },
    M: { label: 'M', approachDuration: 0.52 },
    H: { label: 'H', approachDuration: 0.33 }
  },
  angles: {
    left:   { label: 'Left',   rad: Math.PI / 4 },
    center: { label: 'Center', rad: 0 },
    right:  { label: 'Right',  rad: -Math.PI / 4 }
  },
  heights: {
    L:  { label: 'L',  variant: 'low',  hipMult: 0.0,     arc: 0.04, contactLift: 0.14 },
    LM: { label: 'LM', variant: 'low',  hipMult: 0.62,    arc: 0.24, contactLift: 0.26 },
    HM: { label: 'HM', variant: 'high', hipMult: 1.15,    arc: 0.38 },
    H:  { label: 'H',  variant: 'high', heightMult: 1.12, arc: 0.80 }
  }
};

const TRAP_TO_STANDING_BALL_TRANSITION = {
  ...TRAP_BALL_SHARED,
  duration: 1.04,
  customCurve: 'trapToStandingBall',
  variants: {
    low:  { code: 'SL', label: 'Stop Low (Foot)',   controlDuration: 0.52 },
    high: { code: 'SH', label: 'Stop High (Chest)', controlDuration: 0.70 }
  }
};

const TRAP_TO_STANDING_BALL_STEEP_TRANSITION = {
  ...TRAP_TO_STANDING_BALL_TRANSITION,
  variants: {
    ...TRAP_TO_STANDING_BALL_TRANSITION.variants,
    highSteep: { code: 'SHH', label: 'Stop High Steep (>30° Chest)', controlDuration: 0.74 }
  }
};

const TRAP_IN_MOTION_TRANSITION = {
  ...TRAP_BALL_SHARED,
  duration: 1.00,
  customCurve: 'trapInMotion',
  variants: {
    low:  { code: 'SL', label: 'Stop Low (Foot)',   controlDuration: 0.48 },
    high: { code: 'SH', label: 'Stop High (Chest)', controlDuration: 0.66 }
  }
};

const TRAP_IN_MOTION_STEEP_TRANSITION = {
  ...TRAP_IN_MOTION_TRANSITION,
  variants: {
    ...TRAP_IN_MOTION_TRANSITION.variants,
    highSteep: { code: 'SHH', label: 'Stop High Steep (>30° Chest)', controlDuration: 0.70 }
  }
};

const RELEASE_BALL_TRANSITION = {
  duration: 0.64,
  arcDip: 0.0,
  customCurve: 'releaseBall',
  maxTurnRate: 0.8,
  flightDistance: 5.0,
  defaults: {
    speed: 'M',
    height: 'L',
    angle: 'center'
  },
  speeds: {
    L: { label: 'L', code: 'KPa', title: 'Kick Pass',  kickType: 'pass',  windupDuration: 0.22, followThroughDuration: 0.28, flightDuration: 0.85 },
    M: { label: 'M', code: 'KS',  title: 'Kick Soft',  kickType: 'soft',  windupDuration: 0.28, followThroughDuration: 0.36, flightDuration: 0.52 },
    H: { label: 'H', code: 'KPo', title: 'Kick Power', kickType: 'power', windupDuration: 0.34, followThroughDuration: 0.44, flightDuration: 0.33 }
  },
  angles: {
    left:   { label: 'Left',   rad: Math.PI / 4 },
    center: { label: 'Center', rad: 0 },
    right:  { label: 'Right',  rad: -Math.PI / 4 }
  },
  heights: {
    L:  { label: 'L',  peakY: 0.0,  arcSpan: 1.0 },
    LM: { label: 'LM', peakY: 0.55, arcSpan: 0.78 },
    HM: { label: 'HM', peakY: 1.35, arcSpan: 0.72 },
    H:  { label: 'H',  peakY: 2.55, arcSpan: 0.68 }
  }
};

const FIRST_TOUCH_KICK_TRANSITION = {
  duration: 0.68,
  arcDip: 0.0,
  customCurve: 'firstTouchKick',
  maxTurnRate: 0.8,
  approachDistance: 5.0,
  flightDistance: 5.0,
  defaults: {
    incomingSpeed: 'M',
    speed: 'M',
    height: 'L',
    angle: 'center'
  },
  incomingSpeeds: {
    L: { label: 'L', approachDuration: 0.68 },
    M: { label: 'M', approachDuration: 0.42 },
    H: { label: 'H', approachDuration: 0.30 }
  },
  speeds: {
    L: { label: 'L', code: 'KPa', title: 'First-Touch Kick Pass',  kickType: 'pass',  windupDuration: 0.16, followThroughDuration: 0.22, flightDuration: 0.85 },
    M: { label: 'M', code: 'KS',  title: 'First-Touch Kick Soft',  kickType: 'soft',  windupDuration: 0.20, followThroughDuration: 0.26, flightDuration: 0.52 },
    H: { label: 'H', code: 'KPo', title: 'First-Touch Kick Power', kickType: 'power', windupDuration: 0.24, followThroughDuration: 0.32, flightDuration: 0.33 }
  },
  angles: {
    left:   { label: 'Left',   rad: Math.PI / 4 },
    center: { label: 'Center', rad: 0 },
    right:  { label: 'Right',  rad: -Math.PI / 4 }
  },
  heights: {
    L:  { label: 'L',  approachPeakY: 0.04, peakY: 0.0,  arcSpan: 1.0 },
    LM: { label: 'LM', approachPeakY: 0.16, peakY: 0.55, arcSpan: 0.78 },
    HM: { label: 'HM', approachPeakY: 0.16, peakY: 1.35, arcSpan: 0.72 },
    H:  { label: 'H',  approachPeakY: 0.16, peakY: 2.55, arcSpan: 0.68 }
  }
};

const FIRST_TOUCH_RUN_KICK_TRANSITION = {
  duration: 0.76,
  arcDip: 0.0,
  customCurve: 'firstTouchRunKick',
  maxTurnRate: 0.8,
  approachDistance: 5.0,
  flightDistance: 5.0,
  defaults: {
    incomingSpeed: 'M',
    speed: 'M',
    height: 'L',
    angle: 'center'
  },
  incomingSpeeds: {
    L: { label: 'L', approachDuration: 0.74 },
    M: { label: 'M', approachDuration: 0.48 },
    H: { label: 'H', approachDuration: 0.34 }
  },
  speeds: {
    L: { label: 'L', code: 'KPa', title: 'In-Stride Run Kick Pass',  kickType: 'pass',  windupDuration: 0.22, followThroughDuration: 0.26, flightDuration: 0.85, jumpApex: 0.00 },
    M: { label: 'M', code: 'KS',  title: 'In-Stride Run Kick Soft',  kickType: 'soft',  windupDuration: 0.25, followThroughDuration: 0.30, flightDuration: 0.52, jumpApex: 0.06 },
    H: { label: 'H', code: 'KPo', title: 'In-Stride Run Kick Power', kickType: 'power', windupDuration: 0.29, followThroughDuration: 0.35, flightDuration: 0.33, jumpApex: 0.13 }
  },
  angles: {
    left:   { label: 'Left',   rad: Math.PI / 4 },
    center: { label: 'Center', rad: 0 },
    right:  { label: 'Right',  rad: -Math.PI / 4 }
  },
  heights: {
    L:  { label: 'L',  approachPeakY: 0.10, peakY: 0.0,  arcSpan: 1.0 },
    LM: { label: 'LM', approachPeakY: 0.24, peakY: 0.55, arcSpan: 0.78 },
    HM: { label: 'HM', approachPeakY: 0.24, peakY: 1.35, arcSpan: 0.72 },
    H:  { label: 'H',  approachPeakY: 0.24, peakY: 2.55, arcSpan: 0.68 }
  }
};

const FALL_TO_GROUND_BACK_TRANSITION = {
  duration: 0.78,
  arcDip: 0.0,
  customCurve: 'fallToGroundBack',
  maxTurnRate: 0.0,
  defaults: {
    variant: 'backward'
  },
  variants: {
    backward: {
      code: 'FB',
      label: 'Backward',
      fallDuration: 0.44,
      settleDuration: 0.34,
      backwardImpulseDistance: 0.92,
      hipStanceSpread: 0.22,
      pelvisPitchEnd: -1.52,
      chestPitchEnd: -0.05,
      hipFlexionEnd: 0.42,
      kneeFlexionEnd: 0.30,
      shoulderPitchEnd: -1.25,
      shoulderAbductionEnd: 0.55,
      elbowFlexionEnd: 0.38,
      headPitchEnd: 0.48
    }
  }
};

function makeFallOrSlideToGroundBack({ duration, slideDistance, mode = 'moving', strikeStart = 0.22, strikeEnd = 0.68 }) {
  return {
    ...FALL_TO_GROUND_BACK_TRANSITION,
    variants: {
      backward: FALL_TO_GROUND_BACK_TRANSITION.variants.backward,
      slide: {
        code: 'TS',
        label: 'Slide Tackle',
        mode,
        fallDuration: duration * 0.72,
        settleDuration: duration * 0.28,
        slideDistance,
        strikeStart,
        strikeEnd
      }
    }
  };
}

const FALL_OR_SLIDE_STAND_GB = makeFallOrSlideToGroundBack({ duration: 1.08, slideDistance: 0.95, mode: 'standing', strikeStart: 0.30, strikeEnd: 0.70 });
const FALL_OR_SLIDE_WALK_GB  = makeFallOrSlideToGroundBack({ duration: 1.05, slideDistance: 1.85, mode: 'moving' });
const FALL_OR_SLIDE_JOG_GB   = makeFallOrSlideToGroundBack({ duration: 1.18, slideDistance: 2.95, mode: 'moving' });
const FALL_OR_SLIDE_RUN_GB   = makeFallOrSlideToGroundBack({ duration: 1.32, slideDistance: 4.20, mode: 'moving' });

const FALL_TO_GROUND_FRONT_TRANSITION = {
  duration: 0.76,
  arcDip: 0.0,
  customCurve: 'fallToGroundFront',
  maxTurnRate: 0.0,
  defaults: {
    variant: 'pushBack'
  },
  variants: {
    pushBack: {
      code: 'FF',
      label: 'Push From Behind',
      fallDuration: 0.48,
      settleDuration: 0.28,
      forwardImpulseDistance: 0.78
    },
    sideLeft: {
      code: 'FSL',
      label: 'Fall Side Left (Swept From Left)',
      fallSign: -1,
      fallDuration: 0.78,
      settleDuration: 0.38,
      speedCarryScale: 0.92
    },
    sideRight: {
      code: 'FSR',
      label: 'Fall Side Right (Swept From Right)',
      fallSign: 1,
      fallDuration: 0.78,
      settleDuration: 0.38,
      speedCarryScale: 0.92
    }
  }
};

const FALL_WALK_TO_GROUND_FRONT_TRANSITION = {
  ...FALL_TO_GROUND_FRONT_TRANSITION,
  duration: 0.90,
  variants: {
    pushBack: {
      code: 'FF',
      label: 'Push From Behind',
      fallDuration: 0.56,
      settleDuration: 0.34,
      forwardImpulseDistance: 0.80,
      speedCarryScale: 0.95
    },
    sideLeft: {
      code: 'FSL',
      label: 'Fall Side Left (Swept From Left)',
      fallSign: -1,
      fallDuration: 0.82,
      settleDuration: 0.40,
      speedCarryScale: 0.95
    },
    sideRight: {
      code: 'FSR',
      label: 'Fall Side Right (Swept From Right)',
      fallSign: 1,
      fallDuration: 0.82,
      settleDuration: 0.40,
      speedCarryScale: 0.95
    }
  }
};

const FALL_JOG_TO_GROUND_FRONT_TRANSITION = {
  ...FALL_TO_GROUND_FRONT_TRANSITION,
  duration: 0.98,
  variants: {
    pushBack: {
      code: 'FF',
      label: 'Push From Behind',
      fallDuration: 0.60,
      settleDuration: 0.38,
      forwardImpulseDistance: 0.82,
      speedCarryScale: 0.88
    },
    sideLeft: {
      code: 'FSL',
      label: 'Fall Side Left (Swept From Left)',
      fallSign: -1,
      fallDuration: 0.86,
      settleDuration: 0.42,
      speedCarryScale: 0.90
    },
    sideRight: {
      code: 'FSR',
      label: 'Fall Side Right (Swept From Right)',
      fallSign: 1,
      fallDuration: 0.86,
      settleDuration: 0.42,
      speedCarryScale: 0.90
    }
  }
};

const FALL_RUN_TO_GROUND_FRONT_TRANSITION = {
  ...FALL_TO_GROUND_FRONT_TRANSITION,
  duration: 1.06,
  variants: {
    pushBack: {
      code: 'FF',
      label: 'Push From Behind',
      fallDuration: 0.64,
      settleDuration: 0.42,
      forwardImpulseDistance: 0.84,
      speedCarryScale: 0.84
    },
    sideLeft: {
      code: 'FSL',
      label: 'Fall Side Left (Swept From Left)',
      fallSign: -1,
      fallDuration: 0.92,
      settleDuration: 0.44,
      speedCarryScale: 0.85
    },
    sideRight: {
      code: 'FSR',
      label: 'Fall Side Right (Swept From Right)',
      fallSign: 1,
      fallDuration: 0.92,
      settleDuration: 0.44,
      speedCarryScale: 0.85
    }
  }
};

function buildOmniLocomotionTransitions() {
  const omniWalk = ['walkingLeft', 'walkingRight', 'walkingBack'];
  const omniJog = ['joggingLeft', 'joggingRight', 'joggingBack'];
  const allWalk = ['walking', ...omniWalk];
  const allJog = ['jogging', ...omniJog];
  const out = {};

  for (const w of omniWalk) {
    out[`standing->${w}`] = { duration: 0.30, arcDip: 0.0, customCurve: 'launchStandToOmni' };
    out[`${w}->standing`] = {
      duration: 0.32,
      arcDip: 0.020,
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.10, maxTurnRate: 0.0 }
    };
    out[`${w}->running`] = { duration: 0.34, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    out[`${w}->standingBall`] = TRAP_TO_STANDING_BALL_STEEP_TRANSITION;
    out[`${w}->walkingBall`] = TRAP_IN_MOTION_STEEP_TRANSITION;
    out[`${w}->groundBack`] = FALL_TO_GROUND_BACK_TRANSITION;
    out[`${w}->groundFront`] = FALL_WALK_TO_GROUND_FRONT_TRANSITION;
  }

  for (const j of omniJog) {
    out[`standing->${j}`] = { duration: 0.32, arcDip: 0.0, customCurve: 'launchStandToOmni' };
    out[`${j}->standing`] = {
      duration: 0.38,
      arcDip: 0.022,
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.20, maxTurnRate: 0.0 }
    };
    out[`${j}->running`] = { duration: 0.32, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    out[`running->${j}`] = { duration: 0.36, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    out[`${j}->standingBall`] = TRAP_TO_STANDING_BALL_TRANSITION;
    out[`${j}->walkingBall`] = TRAP_IN_MOTION_TRANSITION;
    out[`${j}->joggingBall`] = TRAP_IN_MOTION_TRANSITION;
    out[`${j}->groundBack`] = FALL_TO_GROUND_BACK_TRANSITION;
    out[`${j}->groundFront`] = FALL_JOG_TO_GROUND_FRONT_TRANSITION;
  }

  for (const a of allWalk) {
    for (const b of allWalk) {
      if (a !== b) out[`${a}->${b}`] = { duration: 0.28, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    }
  }
  for (const a of allJog) {
    for (const b of allJog) {
      if (a !== b) out[`${a}->${b}`] = { duration: 0.28, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    }
  }
  for (const w of allWalk) {
    for (const j of allJog) {
      if (w === 'walking' && j === 'jogging') continue;
      out[`${w}->${j}`] = { duration: 0.29, arcDip: 0.0, customCurve: 'shiftOmniGait' };
      out[`${j}->${w}`] = { duration: 0.30, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    }
  }

  return out;
}

export const GK_DIVE_SOURCES = [
  'gkStanding', 'gkLeft', 'gkRight', 'gkForward', 'gkBack',
  'standing',
  'walking', 'walkingLeft', 'walkingRight', 'walkingBack',
  'jogging', 'joggingLeft', 'joggingRight', 'joggingBack'
];

export const GK_DIVE_SPECS = (() => {
  const dirs = ['L', 'C', 'R'];
  const heights = ['H', 'M', 'L'];
  const reaches = ['S', 'M', 'L'];
  const specs = {};
  for (const dir of dirs) {
    for (const height of heights) {
      for (const reach of reaches) {
        const code = `${dir}${height}${reach}`;
        // Standing saves (-> GSb on catch):
        //   - L/R: High-Short (LHS/RHS) and Medium-Short (LMS/RMS)
        //   - C:   High-Short/Med (CHS/CHM), Medium-Short/Med (CMS/CMM), Low-Short (CLS)
        const isStandingSave =
          dir === 'C'
            ? (reach === 'S' || (reach === 'M' && height !== 'L'))
            : (reach === 'S' && height !== 'L');
        specs[code] = {
          code,
          dir,
          height,
          reach,
          isStandingSave,
          isGroundSave: !isStandingSave
        };
      }
    }
  }
  return specs;
})();

export function getGkDiveTargetPose(diveCode, outcome = 'catch', preferredFoot = 'right') {
  if (outcome === 'parry') return 'gkStanding';
  const spec = GK_DIVE_SPECS[diveCode];
  if (!spec) return 'gkStandBall';
  if (spec.isStandingSave) return 'gkStandBall';
  if (spec.dir === 'L') return 'gkCurledLeftBall';
  if (spec.dir === 'R') return 'gkCurledRightBall';
  return preferredFoot === 'left' ? 'gkCurledLeftBall' : 'gkCurledRightBall';
}

function buildGoalkeeperTransitions() {
  const gkMoves = ['gkLeft', 'gkRight', 'gkForward', 'gkBack'];
  const out = {
    'standing->gkStanding': { duration: 0.30, arcDip: 0.02, diveParrySupported: true },
    'gkStanding->standing': { duration: 0.30, arcDip: 0.015 },
    'walking->gkStanding':  { duration: 0.34, arcDip: 0.025, diveParrySupported: true },
    'gkStanding->walking':  { duration: 0.34, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'gkStanding->jogging':  { duration: 0.32, arcDip: 0.0, customCurve: 'launchStandToMove', hideInGraph: true },
    'gkStanding->running':  { duration: 0.36, arcDip: 0.0, customCurve: 'launchStandToMove', hideInGraph: true },
    'gkStanding->gkStanding': { duration: 0.80, arcDip: 0.0, customCurve: 'gkDive', diveOutcome: 'parry', defaultDiveCode: 'CMS', maxTurnRate: 0.0, hideInGraph: true },
    'gkCurledLeftBall->gkStandBall':  { duration: 1.65, arcDip: 0.0, customCurve: 'gkRiseFromCurled', maxTurnRate: 0.0 },
    'gkCurledRightBall->gkStandBall': { duration: 1.65, arcDip: 0.0, customCurve: 'gkRiseFromCurled', maxTurnRate: 0.0 },
    'gkStandBall->gkWalkBall':  { duration: 0.34, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'gkWalkBall->gkStandBall':  { duration: 0.38, arcDip: 0.02 },
    'gkStandBall->standingBall': { duration: 0.52, arcDip: 0.0, customCurve: 'gkDropBallToFeet' },
    'gkStandBall->standing':    RELEASE_BALL_TRANSITION,
    'gkWalkBall->walking':      RELEASE_BALL_TRANSITION
  };

  for (const gm of gkMoves) {
    out[`gkStanding->${gm}`] = { duration: 0.26, arcDip: 0.0, customCurve: 'launchStandToOmni' };
    out[`${gm}->gkStanding`] = { duration: 0.28, arcDip: 0.015, diveParrySupported: true };
    out[`${gm}->standing`] = { duration: 0.32, arcDip: 0.015 };
    out[`${gm}->walking`] = { duration: 0.28, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    out[`${gm}->jogging`] = { duration: 0.28, arcDip: 0.0, customCurve: 'shiftOmniGait', hideInGraph: true };
    out[`${gm}->running`] = { duration: 0.32, arcDip: 0.0, customCurve: 'shiftOmniGait', hideInGraph: true };
    out[`walking->${gm}`] = { duration: 0.28, arcDip: 0.0, customCurve: 'shiftOmniGait' };
  }
  for (const a of gkMoves) {
    for (const b of gkMoves) {
      if (a !== b) out[`${a}->${b}`] = { duration: 0.24, arcDip: 0.0, customCurve: 'shiftOmniGait' };
    }
  }

  // All 14 dive sources -> Catch targets (GSb / GCLb / GCRb) and Parry target (GKS)
  for (const src of GK_DIVE_SOURCES) {
    out[`${src}->gkStandBall`] = {
      duration: 0.78, arcDip: 0.0, customCurve: 'gkDive', diveOutcome: 'catch',
      defaultDiveCode: 'CMS', maxTurnRate: 0.0, hideInGraph: true
    };
    out[`${src}->gkCurledLeftBall`] = {
      duration: 1.05, arcDip: 0.0, customCurve: 'gkDive', diveOutcome: 'catch',
      defaultDiveCode: 'LMM', maxTurnRate: 0.0, hideInGraph: true
    };
    out[`${src}->gkCurledRightBall`] = {
      duration: 1.05, arcDip: 0.0, customCurve: 'gkDive', diveOutcome: 'catch',
      defaultDiveCode: 'RMM', maxTurnRate: 0.0, hideInGraph: true
    };
    if (!out[`${src}->gkStanding`]) {
      out[`${src}->gkStanding`] = {
        duration: 0.34, arcDip: 0.02, diveParrySupported: true, hideInGraph: true
      };
    }
  }
  return out;
}

/**
 * Builds transitions for match official poses (RS, RP) and non-lateral official gesture self-loops
 * (PT: 3.0 s horizontal pointing arm while moving; NO: emphatic forearm wave in front of face).
 */
function buildOfficialTransitions() {
  const out = {};
  const omniNoBall = ['walkingLeft', 'walkingRight', 'walkingBack', 'joggingLeft', 'joggingRight', 'joggingBack'];

  // RS <-> RP / RPL / RPR & RS/RP/RPL/RPR <-> S
  out['refereeStanding->refereePointing']   = { duration: 0.34, arcDip: 0.0 };
  out['refereePointing->refereeStanding']   = { duration: 0.34, arcDip: 0.0 };
  out['refereeStanding->refereePointLeft']  = { duration: 0.34, arcDip: 0.0 };
  out['refereePointLeft->refereeStanding']  = { duration: 0.34, arcDip: 0.0 };
  out['refereeStanding->refereePointRight'] = { duration: 0.34, arcDip: 0.0 };
  out['refereePointRight->refereeStanding'] = { duration: 0.34, arcDip: 0.0 };
  out['refereePointLeft->refereePointRight']  = { duration: 0.40, arcDip: 0.0 };
  out['refereePointRight->refereePointLeft']  = { duration: 0.40, arcDip: 0.0 };
  out['refereePointing->refereePointLeft']    = { duration: 0.36, arcDip: 0.0 };
  out['refereePointLeft->refereePointing']    = { duration: 0.36, arcDip: 0.0 };
  out['refereePointing->refereePointRight']   = { duration: 0.36, arcDip: 0.0 };
  out['refereePointRight->refereePointing']   = { duration: 0.36, arcDip: 0.0 };
  out['refereeStanding->standing']          = { duration: 0.30, arcDip: 0.0 };
  out['standing->refereeStanding']          = { duration: 0.30, arcDip: 0.0 };
  out['refereePointing->standing']          = { duration: 0.34, arcDip: 0.0 };
  out['standing->refereePointing']          = { duration: 0.34, arcDip: 0.0 };
  out['refereePointLeft->standing']         = { duration: 0.34, arcDip: 0.0 };
  out['standing->refereePointLeft']         = { duration: 0.34, arcDip: 0.0 };
  out['refereePointRight->standing']        = { duration: 0.34, arcDip: 0.0 };
  out['standing->refereePointRight']        = { duration: 0.34, arcDip: 0.0 };

  // RS <-> forward locomotion (W/J/R) and omni locomotion (WL/WR/WB/JL/JR/JB)
  out['refereeStanding->walking'] = { duration: 0.36, arcDip: 0.0, customCurve: 'launchStandToMove' };
  out['walking->refereeStanding'] = { duration: 0.42, arcDip: 0.030 };
  out['refereeStanding->jogging'] = { duration: 0.38, arcDip: 0.0, customCurve: 'launchStandToMove' };
  out['jogging->refereeStanding'] = { duration: 0.50, arcDip: 0.0, customCurve: 'brakeRunToStand' };
  out['refereeStanding->running'] = { duration: 0.42, arcDip: 0.0, customCurve: 'launchStandToMove' };
  out['running->refereeStanding'] = { duration: 0.58, arcDip: 0.0, customCurve: 'brakeRunToStand' };

  for (const p of omniNoBall) {
    const isJog = p.startsWith('jogging');
    out[`refereeStanding->${p}`] = { duration: isJog ? 0.36 : 0.32, arcDip: 0.0, customCurve: 'launchStandToOmni' };
    out[`${p}->refereeStanding`] = { duration: isJog ? 0.42 : 0.36, arcDip: 0.02 };
  }

  // RP / RPL / RPR <-> primary referee movement poses (W, WB, J, JB, R)
  for (const rpPose of ['refereePointing', 'refereePointLeft', 'refereePointRight']) {
    out[`${rpPose}->walking`]     = { duration: 0.36, arcDip: 0.0, customCurve: 'launchStandToMove' };
    out[`walking->${rpPose}`]     = { duration: 0.42, arcDip: 0.02 };
    out[`${rpPose}->jogging`]     = { duration: 0.38, arcDip: 0.0, customCurve: 'launchStandToMove' };
    out[`jogging->${rpPose}`]     = { duration: 0.50, arcDip: 0.02 };
    out[`${rpPose}->running`]     = { duration: 0.42, arcDip: 0.0, customCurve: 'launchStandToMove' };
    out[`${rpPose}->walkingBack`] = { duration: 0.34, arcDip: 0.0, customCurve: 'launchStandToOmni' };
    out[`walkingBack->${rpPose}`] = { duration: 0.38, arcDip: 0.02 };
    out[`${rpPose}->joggingBack`] = { duration: 0.38, arcDip: 0.0, customCurve: 'launchStandToOmni' };
    out[`joggingBack->${rpPose}`] = { duration: 0.44, arcDip: 0.02 };
  }

  // Fall safety edges from RS / RP / RPL / RPR
  for (const offPose of ['refereeStanding', 'refereePointing', 'refereePointLeft', 'refereePointRight']) {
    out[`${offPose}->groundBack`]  = FALL_TO_GROUND_BACK_TRANSITION;
    out[`${offPose}->groundFront`] = FALL_TO_GROUND_FRONT_TRANSITION;
  }

  // Official gesture self-transitions on RS (NO, FU, FC), WB (PT), JB (PT)
  out['refereeStanding->refereeStanding'] = {
    duration: 1.60,
    arcDip: 0.0,
    customCurve: 'officialWaveNo',
    waveNoVariant: { code: 'NO', label: 'Wave No', duration: 1.60 },
    flagUpVariant: { code: 'FU', label: 'Flag Up (Out)', duration: 3.50 },
    flagCornerVariant: { code: 'FC', label: 'Flag Corner (45°)', duration: 3.50 }
  };
  out['walkingBack->walkingBack'] = {
    duration: 3.50,
    arcDip: 0.0,
    customCurve: 'officialPoint',
    pointVariant: { code: 'PT', label: 'Point Direction', duration: 3.50 }
  };
  out['joggingBack->joggingBack'] = {
    duration: 3.50,
    arcDip: 0.0,
    customCurve: 'officialPoint',
    pointVariant: { code: 'PT', label: 'Point Direction', duration: 3.50 }
  };

  return out;
}

/**
 * Global simulation, field, ball, physique, pose, and transition configuration.
 */
export const Config = {
  physics: {
    gravity: -9.81,
    fixedTimeStep: 1 / 120,
    maxSubSteps: 6,
    groundPenetrationTolerance: 0.02
  },
  audio: {
    ballGain: 1.30,        // Output volume multiplier for all ball sounds (kicks, bounces, traps, rebounds, dribble, post, net)
    voiceGain: 0.70,       // Output volume multiplier for all mannequin vocalizations (bumps, falls, max-power shots)
    distanceAttenuationMode: 'on', // 'on' | 'off' — toggle 3D camera-distance attenuation
    refDistance: 15.0,     // Medium camera distance (m) where distance gain equals 1.0
    distanceScale: 8.5,    // Smoothness scale (m) inside tanh((refDistance - dist) / distanceScale)
    minDistanceGain: 0.55, // Lower floor for distant field sounds
    maxDistanceGain: 1.45  // Upper ceiling for close-up field sounds
  },
  matchRules: {
    goalStoppageSec: 5.0,       // Post-goal natural ball drift duration (s) before moving ball to center for kickoff
    outStoppageSec: 2.5,        // Post-out-of-bounds / foul drift duration (s) before moving ball to restart spot
    foulWhistleDelaySec: 0.28   // Realistic human referee reaction delay (s) before blowing the foul whistle
  },
  hud: {
    staminaBarPosition: 'bottom', // 'bottom' | 'above' | 'below'
    powerBarPosition: 'above'     // 'bottom' | 'above' | 'below'
  },
  visual: {
    measurementGrid: 'on',    // 'on' | 'off'
    ballLandingMarker: 'on',  // 'on' | 'off' (4-triangle reticle at estimated first bounce of long airborne flights > 1s)
    shadowQuality: 'soft',    // 'off' | 'soft'
    cameraFov: 42,          // Vertical perspective camera FOV (deg) for Free / Stadium / Follow
    tvWideFov: 34,          // Vertical perspective FOV (deg) for TV-Wide broadcast dolly camera
    tvNarrowFov: 22,        // Vertical perspective FOV (deg) for TV-Narrow telephoto dolly camera
    tvLeadTime: 0.55        // Velocity anticipation lead time (s) for TV broadcast cameras
  },
  mannequinGeometrics: {
    variableHeadSize: 'off' // 'on' (scales with body proportions) | 'off' (fixed M reference head)
  },
  sport: {
    defaultStrength: 3,
    minStrength: 1,
    maxStrength: 5,
    defaultTechnique: 3,
    minTechnique: 1,
    maxTechnique: 5,
    defaultSpeed: 3,
    minSpeed: 1,
    maxSpeed: 5,
    defaultStamina: 3,
    minStamina: 1,
    maxStamina: 5,
    defaultAgility: 3,
    minAgility: 1,
    maxAgility: 5,
    defaultIntelligence: 3,
    minIntelligence: 1,
    maxIntelligence: 5
  },
  player: {
    // Speed rating (1..5 stars) scales ONLY running (R / Rb), never walking (W / Wb)
    runSpeedMultipliers: [0.82, 0.91, 1.00, 1.09, 1.18],
    // Continuous sprint duration (s) from 100% -> 0% stamina for Stamina rating 1..5 stars
    staminaSprintMinSec: 6.0,
    staminaSprintMaxSec: 20.0,
    staminaDrainSeconds: [6.0, 9.5, 13.0, 16.5, 20.0],
    staminaRecoverStandRate: 0.24,   // +24%/s while standing (~4.2s full recharge)
    staminaRecoverWalkRate: 0.14,    // +14%/s while walking (~7.1s full recharge)
    staminaRecoverJogRate: 0.0,      // 0%/s while jogging (neither drains nor recovers at default)
    staminaExhaustedThreshold: 0.18, // Must recover to 18% after emptying before sprinting again
    turnRateStandMax: 18.0,               // rad/s at 5★ Agility, standing without ball (S)
    turnRateGkMax: 13.25,                 // rad/s at 5★ Agility, GK ready stances (GKS/GKL/GKR/GKF/GKB) — midway between W & S
    turnRateWalkMax: 8.5,                 // rad/s at 5★ Agility, walking without ball (W)
    turnRateJogMax: 5.0,                  // rad/s at 5★ Agility, jogging without ball (J)
    turnRateRunMax: 2.1,                  // rad/s at 5★ Agility, sprinting without ball (R)
    ballPossessionTurnFactorStand: 0.78,  // Turn-rate multiplier in ball possession while standing (Sb/SJb)
    ballPossessionTurnFactorWalk: 0.78,   // Turn-rate multiplier in ball possession while walking (Wb)
    ballPossessionTurnFactorJog: 0.56,    // Turn-rate multiplier in ball possession while jogging (Jb -> 2.80 rad/s at 5★)
    ballPossessionTurnFactorRun: 0.78,    // Turn-rate multiplier in ball possession while sprinting (Rb)
    agilityTurnMinFactorNoBall: 0.60,     // 1★ Agility turn-rate multiplier without ball (linear 1★..5★ -> min..1.0)
    agilityTurnMinFactorBall: 0.40,       // 1★ Agility turn-rate multiplier with ball (linear 1★..5★ -> min..1.0)
    stickJogThreshold: 0.80,              // Stick tilt magnitude above which movement selects J/Jb instead of W/Wb
    reverseStopAngleDeg: 120,             // Heading error (deg) above which J/Jb/R/Rb automatically brakes to S/Sb before pivoting rapidly
    juggleDoubleTapWindow: 0.38,     // Max seconds between two C taps in Sb to enter SJb
    kickChargeDuration: 0.25,        // Seconds to reach 100% kick/pass charge
    maxKickAimAngleDeg: 45,          // Max left/right deflection from locked heading while charging
    passMinSpeed: 8.0,               // m/s at tap
    passMaxSpeed: 25.0,              // m/s at full charge (low driven ground pass)
    passMaxSpeedHigh: 44.0,          // m/s at full charge (high lofted aerial pass, blended by loftFactor)
    shootMinSpeed: 10.0,             // m/s at tap
    shootMaxSpeedByStrength: [35.0, 37.5, 40.0, 42.5, 45.0], // Max shot speed for Strength 1..5 stars
    passAssistConeDeg: 40,           // Max angular cone (deg) around stick aim to snap a Pass (A) to a teammate
    shotAssistConeDeg: 40,           // Max angular cone (deg) outside goal mouth to snap a Shot (B) on target
    aimAssistMaxFix5s: 0.95,         // Deterministic aim-fix interpolation weight at 5★ Technique (0..1)
    aimAssistMinFactor1s: 0.40,      // 1★ Technique multiplier relative to 5★ aim-fix (linear 1★..5★ -> min..1.0)
    passPowerAssistMaxFix5s: 0.85,   // Deterministic pass-power fix interpolation weight at 5★ Technique (0..1)
    passPowerAssistMinFactor1s: 0.40,// 1★ Technique multiplier relative to 5★ pass-power fix (linear 1★..5★ -> min..1.0)
    shotElevAssistMaxFix5s: 0.90,    // Deterministic shot-elevation fix interpolation weight at 5★ Technique (0..1)
    shotElevAssistMinFactor1s: 0.40, // 1★ Technique multiplier relative to 5★ shot-elevation fix (linear 1★..5★ -> min..1.0)
    shotLongRangeDist: 16.0,         // Goal-line distance (m) beyond which shots enforce shotLongRangeMinElevDeg
    shotLongRangeMinElevDeg: 10,     // Minimum launch elevation (deg) for long-range shots (never flat grounders)
    passCurveMaxAngleDeg: 30,        // Max launch angle bend (deg) at 5★ Technique for inside-foot passes (outside-foot = 0.5x)
    passCurveMinTechFactor: 0.30,    // 1★ Technique multiplier for pass curve max angle (linear 1★..5★ -> min..1.0)
    passCurveMinSpeed: 14.0,         // Natural pass exit speed (m/s) below which curve angle is 0 (linearly ramps above)
    shotCurveMaxSpin: 0.85,          // Max aftertouch Magnus spin (rad/s) at 5★ Technique for inside-foot shots (outside-foot = 0.5x)
    shotCurveMinTechFactor: 0.30,    // 1★ Technique multiplier for shot aftertouch spin (linear 1★..5★ -> min..1.0)
    shotCurveMinSpeed: 14.0,         // Minimum shot speed (m/s) below which aftertouch spin is 0 (linearly ramps to max shot speed)
    shotAftertouchWindowSec: 0.35,   // Post-launch time window (s) during which lateral stick input accumulates Magnus spin on shots
    kickIgnoreSeconds: 0.28,         // Post-kick self-collision immunity (s)
    firstTouchChargeRange: 6.0,      // Max horizontal distance (m) to start charging a first-touch kick
    firstTouchCancelRange: 7.5,      // Cancel out-of-possession charge if ball moves farther than this (m)
    firstTouchAimLockRange: 2.2,     // Distance (m) below which stick switches from player steering to kick aiming
    firstTouchStrikeRange: 1.45,     // Max horizontal distance (m) to trigger first-touch kick on release
    firstTouchAutoFireRange: 0.75,   // Auto-fire armed first-touch kick if ball reaches foot while still holding
    firstTouchMaxHeight: 1.35,       // Max playable ball height (m) for first-touch kicks
    firstTouchReleaseBuffer: 0.75    // Grace window (s) if player releases A/B before ball enters strike range
  },
  collisions: {
    pairCooldown: 0.42,            // Seconds before the same mannequin pair triggers another impact event
    knockbackDamping: 5.2,         // Exponential decay rate (1/s) for root-level knockback velocity on turf
    headingTurnRate: 11.0,         // Smooth turn rate (rad/s) toward deflected heading after impact
    shallowAngleMaxDeg: 45,        // Max trajectory incidence angle for high-speed billiard glancing deflection
    headOnAngleMinDeg: 135,        // Min trajectory incidence angle for head-on collision regime
    glancingMaxDeflectDeg: 55,     // Cap on glancing heading deflection to prevent abrupt flips
    knockbackScale: 0.82,          // Global scaling of normal speed difference -> knockback impulse
    walkStopKnockbackScale: 0.95,  // Recoil scale when walkers bump and stop (counteracts W->S braking drift)
    walkStopYawMax: 0.24,          // Small heading nudge (rad) when walkers bump and stop
    asymmetricFallThreshold: 3.8,  // Strength-weighted impact score above which S/W falls when hit by R
    offBallFoulMinClosingSpeed: 5.5, // Min normal closing speed (m/s) for off-ball non-tackle collision foul
    offBallFoulMinOffenderSpeed: 5.2, // Min pre-impact offender speed (m/s) for off-ball non-tackle collision foul
    offBallFoulMinSpeedGap: 2.0,   // Min offender-over-victim speed gap (m/s) for off-ball non-tackle collision foul
    clearanceGraceTime: 0.10,      // Brief impact clash window (s) before smooth post-impact separation engages
    clearanceGain: 5.5,            // Smooth post-impact separation rate (1/s)
    clearanceMaxSpeed: 2.6,        // Max smooth separation speed (m/s)
    clearanceMargin: 0.04,         // Extra steady-state air gap (m) beyond live limb extents
    ballPairCooldown: 0.25,        // Cooldown (s) after a ball-mannequin rebound before re-triggering
    ballControlReachExtra: 0.80,   // Extra horizontal foot-reach radius (m) when taking control of a free ball (vertical capped at mannequin height)
    ballFrontalConeDeg: 65,        // Arrival angle <= 65 deg: controlled by upright mannequin below max control speed
    ballMaxControlSpeedHigh: 30.0, // Max relative ball speed (m/s) controllable at/above hip height (faster shots rebound)
    ballMaxControlSpeedLow: 25.0,  // Max relative ball speed (m/s) controllable below hip height (faster shots rebound)
    ballRearBlockDeg: 150,         // Arrival angle > 150 deg + high ball: never controlled
    ballReboundRestitution: 0.30,  // Damped restitution for ball rebound off mannequin capsule
    ballReboundTangentDamp: 0.72,  // Tangential speed retention on damped body rebound
    ballReboundMannequinCarry: 0.28, // Fraction of mannequin velocity transferred to rebounding ball
    ballMannequinRecoil: 0.045,    // Minimal mannequin knockback from ball impact
    ballMannequinYawMax: 0.06      // Minimal mannequin yaw nudge (rad) from ball impact
  },
  tackle: {
    cooldownSec: 0.30,             // Post-transition cooldown (s) before another standing tackle can fire
    bufferSec: 0.25,               // Max input buffer (s) if A is pressed while another transition is finishing
    sideDeltaDeg: 15,              // Min stick deflection (deg) vs body heading to force right/left tackle leg
    reachRadius: 0.92,             // Contact radius (m) around extended tackling foot to opponent ball/body
    footForwardReach: 0.68,        // Forward foot lunge offset (m, scaled by legScale)
    footLateralReach: 0.30,        // Lateral outward foot offset toward tackleSide (m, scaled by legScale)
    stealMinScore: 0.60,           // Deterministic tackle score Q >= this yields clean Steal (-> Wb/Sb)
    dislodgeMinScore: 0.30,        // Deterministic tackle score Q >= this yields Dislodge (ball loose)
    fallImpactThreshold: 4.6       // Independent physical momentum score above which tackled opponent falls (GB/GF)
  },
  slideTackle: {
    cooldownSec: 0.45,             // Post-transition cooldown (s) before another slide tackle can fire
    bufferSec: 0.25,               // Max input buffer (s) if B is pressed while another transition is finishing
    reachRadius: 1.50,             // Contact radius (m) around extended sliding strong foot (longer than TK)
    footForwardReach: 1.08,        // Forward strong-foot reach during slide glide (m, scaled by legScale)
    footLateralReach: 0.18,        // Slight lateral offset toward preferredFoot (m, scaled by legScale)
    strikeStart: 0.14,             // Normalized transition progress when active slide contact window opens
    strikeEnd: 0.64,               // Normalized transition progress when active slide contact window closes
    dislodgeMinScore: 0.34,        // Deterministic slide score Q >= this cleanly pokes ball free (never direct steal)
    fallImpactThreshold: 3.1,      // Lower momentum score threshold than TK (low leg sweep trips opponents more readily)
    pokeSpeedBase: 3.4,            // Gentle forward ball poke speed along slide heading (m/s) so tackler finds ball nearby
    pokeSpeedSlideBonus: 0.35      // Extra ball poke speed factor from tackler's slide momentum
  },
  goalkeeper: {
    quality: 1.0,                  // Master GK quality multiplier scaling both dive reach and dive speed
    strengthReachMinFactor: 0.84,  // Quantized dive reach factor at 1★ Strength
    strengthReachMaxFactor: 1.16,  // Quantized dive reach factor at 5★ Strength
    agilitySpeedMinFactor: 0.84,   // Quantized dive execution speed factor at 1★ Agility
    agilitySpeedMaxFactor: 1.18,   // Quantized dive execution speed factor at 5★ Agility
    handCatchRadius: 0.16,         // Extra glove catch reach margin (m) around hands/forearms
    catchMaxSpeed: 32.0,           // Max relative shot speed (m/s) cleanly catchable by GK (faster shots always parry)
    parryRestitution: 0.54,        // Elastic bounce restitution for arm/hand parry deflections
    parryOutwardBias: 0.42         // Outward/away-from-goal reflex deflection impulse on arm parries
  },
  offballAgent: {
    plannerFreqMaxHz: 5.0,        // Offball-agent-planner cadence (Hz) at 5★ Intelligence
    plannerFreqMinFactor: 0.25,   // 1★ Intelligence planner frequency factor (linear 1★..5★ -> min..1.0)
    moverFreqHz: 15.0,            // Offball-agent-mover motor-tracking cadence (Hz, ZOH between ticks)
    arriveStopRadius: 0.45,       // Distance (m) within which mover stops in S upon reaching target
    arriveResumeRadius: 0.95,     // Hysteresis distance (m) beyond which a stopped mover resumes
    walkDistanceThreshold: 1.25,  // Target distance (m) below which non-urgent mover walks (W)
    targetFacingMaxDistance: 12.0, // Max distance (m) from T target where outfield players face the ball using lateral/back gaits (GK always faces ball)
    sprintMaxTurnAngleDeg: 30,    // Narrow heading cone (deg) required for urgent mover to sprint (R)
    avoidRadius: 5.0,             // Max distance (m) within which mover predicts linear CPA collisions with nearby players/posts
    avoidHorizonSec: 1.8,         // Max linear lookahead horizon (s) for predicted encounter (CPA)
    avoidPlayerClearance: 1.05,   // Target minimum predicted clearance (m) from other players
    avoidPostClearance: 0.65,     // Target minimum predicted clearance (m) from goalposts
    blockPressCount: 1,           // Number of closest non-GK teammates (n) entering Block (B); exit hysteresis n+1
    closeCarrierMinSpeed: 1.2,    // Min opponent carrier speed (m/s) toward own goal to trigger Close (C)
    closeGoalConeDeg: 60,         // Max angle (deg) between carrier velocity and carrier->own-goal vector for Close (C)
    closeMaxCorridorDist: 14.0,   // Max lateral distance (m) from carrier->own-goal segment for Close (C)
    closeDepthWeight: 0.35,       // Weight on projection depth s in (d_perp + w*s) choosing the stepping-up defender in C
    interceptReceiverRadius: 2.0, // Receiver circle radius (m) truncating estimated ball trajectory in Intercept (I)
    markDistance: 2.0,            // Distance (m) below which an opponent is considered marked by another teammate
    markZoneFraction: 0.30,       // Longitudinal defensive zone from own goal (0..1; 0.30 -> u <= -0.40) enabling Mark (M)
    markZoneExitHysteresis: 0.04, // Normalized-u hysteresis margin on the mark zone boundary to prevent M <-> T flicker
    markGoalOffsetRatio: 0.55,    // Goal-side target offset as a fraction of markDistance (clamped 0.65..1.50 m)
    receiveCorridorRadius: 5.0,   // Max lateral distance (m) from forward free-ball ray to trigger Receive (R)
    laneSupportCount: 2,          // Closest non-GK teammates (n) to ball carrier entering Passing Lane (L); exit n+1
    laneRingRadii: [9.0, 14.0, 20.0], // Concentric support circle radii (m) by rank (1st=9m, 2nd=14m, 3rd=20m, +6m beyond)
    laneRadialMargin: 3.0,        // Extra radial margin (m) beyond ring R to include angular obstacles around carrier
    laneMinAngleDeg: 25,          // Min angular clearance (deg) on each side (P'-C-P* and P*-C-P'') in L (Option 1)
    freeMarkedDistance: 2.5,      // Max distance (m) to nearest opponent A1 to enter Free (F) (stay hysteresis 1.6x)
    freeMarkerMaxSpeed: 2.5,      // Max speed (m/s) of marker A1 to consider oneself caught up / marked in F
    freeTacticMaxDistance: 3.0,   // Max distance (m) from natural T target to enter/stay in F before returning to T
    freePeelDistance: 5.0,        // Perpendicular peel-off distance d (m) of target N from A1 orthogonal to A2-A1
    deepRunCheckDist: 15.0,       // Free corridor check distance (m) required ahead to trigger Deep Run (D)
    deepRunTargetDist: 20.0,      // Locked sprint target distance (m) along selected open corridor in D
    deepRunConeDeg: 20,           // Full cone opening angle (deg, +/-10 deg) that must be clear of opponents up to checkDist
    deepRunFanMaxDeg: 45,         // Max angular deviation (deg) from +u (perpendicular to opp goal line) sampled in D
    deepRunClearanceCap: 15.0,    // Cap (m) on opponent-to-segment clearance so clear space breaks ties straight toward goal (0 deg)
    deepRunCallDurationSec: 2.0,  // Duration (s) of RC (runningCall) poseHint at start of D before switching to standard R
    deepRunMaxDurationSec: 3.8,   // Safety timeout (s) exiting D if locked target is not reached
    deepRunArriveDist: 1.5,       // Distance (m) from locked target terminating D cleanly
    deepRunBlockDist: 4.0,        // Opponent distance (m) directly ahead along run vector aborting D early
    deepRunCooldownSec: 2.0,      // Cooldown (s) after exiting D before the same player can re-enter D
    deepRunMaxCarrierDist: 55.0   // Max distance (m) from ball carrier to initiate a Deep Run (D)
  },
  cpuGamer: {
    defaultSkill: 3,              // Default CPU gamer skill level (1..5 stars)
    intentFreqHz: 2.0,            // cpu-gamer-intent strategic FSM frequency (Hz, clamped <= actuatorFreq)
    intentMinDwellSec: 2.0,       // Min seconds inside HOLD / ADV before switching possession intent (anti-flicker)
    holdMaxDurationSec: 2.8,      // Max consolidation time (s) in HOLD before transitioning to ADV (coach/score knob)
    advEnterBallU: -0.15,         // Team-normalized ball u >= -0.15 allowing HOLD -> ADV when not swarmed
    advRetreatBallU: -0.32,       // Deep own-half ball u < -0.32 under close pressure returning ADV -> HOLD
    advCounterMaxOppsAhead: 4,    // Max outfield opponents ahead of ball triggering immediate counter-attack ADV
    advPassFwdBonus: 0.20,        // Forward pass progression bonus at +18m longitudinal gain in ADV
    advPassBackPenalty: 0.45,     // Backward pass regression penalty at -18m longitudinal loss in ADV
    advOpenPassMinScore: 0.72,    // High forward-pass score triggering a pass in ADV even when open space is ahead
    advGoalAttractWeight: 1.15,   // Goal-attraction vector weight blended into dribble field during ADV
    shootIntentMaxDist: 26.0,     // Max distance (m) from opponent goal center to enter SHOOT intent
    shootIntentExitDist: 30.0,    // Hysteresis exit distance (m) returning SHOOT -> ADV
    shootMaxDist: 32.0,           // Distance (m) at which shot distance score s_dist reaches 0
    shootMinScore: 0.45,          // Minimum 3-target shot score (0..1) to fire immediately in Sh
    shootAimConeDeg: 42,          // Max body-to-target angle (deg) allowing instant B fire without pre-turn
    shootSetupTimeoutSec: 3.0,    // Max seconds in SHOOT without firing before recycling back to ADV
    actuatorFreqMaxHz: 6.0,       // cpu-gamer-actuator FSM frequency (Hz) at 5★ skill
    actuatorFreqMinFactor: 0.25,  // 1★ skill frequency factor (linear 1★..5★ -> min..1.0)
    holdPassPressureDist: 8.5,    // Nearest opponent distance (m) triggering proactive pass in HOLD
    holdPassMinDist: 5.0,         // Min teammate distance (m) considered for a low ground pass in HOLD
    holdPassMaxDist: 30.0,        // Max teammate distance (m) considered for a low ground pass in HOLD
    holdPassSafeMarginSec: 1.0,   // Interception time margin (s) yielding full s_lane = 1.0 in HOLD
    holdPassMinScore: 0.55,       // Minimum unified score (0..1 + bias) required to execute a pass (Pa) in HOLD
    holdFirstTouchBias: -0.20,    // Score bias for open-space first-touch passes (0 penalty when pressured at meeting point)
    holdLowPassBias: 0.00,        // Fixed style bonus/malus added to low ground pass scores in HOLD
    holdHighPassBias: -0.10,      // Fixed style bonus/malus added to high lofted pass scores in HOLD
    holdLoftMinDist: 22.0,        // Min teammate distance (m) considered for a high lofted pass in HOLD
    holdLoftMaxDist: 75.0,        // Max teammate distance (m) considered for a high lofted pass in HOLD
    holdLoftMinOppDist: 2.2,      // Minimum nearest opponent distance (m) required to attempt a high lofted pass
    holdPassCooldown: 0.45,       // Min time (s) after receiving/passing before starting a new pass in HOLD
    holdEvadeMinDist: 9.0,        // Opponent distance (m) below which carrier actively evades in HOLD
    pressSwitchMargin: 2.5,       // Distance advantage (m) required to tap D and switch defender in PRESS
    pressSwitchCooldown: 0.55,    // Min cooldown (s) between consecutive D taps in PRESS
    slideTackleThreshold: 0.78,   // Min emergency slide-tackle score required in PRESS (scaled slightly by CPU skill)
    slideTackleBoxPenalty: 0.55,  // Step penalty subtracted from slide score inside own penalty box
    passChargeLevels: {
      veryShort: 0.08,            // Quantized level 1 (~7.5 m ground pass)
      short:     0.20,            // Quantized level 2 (~11.5 m ground pass)
      med:       0.36,            // Quantized level 3 (~18.2 m ground pass)
      long:      0.56,            // Quantized level 4 (~28.8 m ground pass)
      veryLong:  0.82             // Quantized level 5 (~46.1 m ground pass)
    }
  },
  formations: {
    flankBandThreshold: 1 / 3,      // Outer 33% width bands (|v| >= 1/3) activating flank possession shape
    defenseWidthScale: 0.72,        // Lateral compression factor of outfield block out of possession
    defenseFarPull: 0.34,           // Distance-weighted pull of far outfield players toward ball out of possession
    attackWidthScale: 1.08,         // Base lateral expansion factor of outfield shape in possession
    attackFlankFarStretch: 0.26,    // Extra outward stretch for opposite-flank players when ball is wide in possession
    attackFlankNearSupport: 0.30,   // Extra inward support pull for nearby players when ball is wide in possession
    attackNearRadius: 0.78,         // Normalized distance within which teammates step closer to support a wide ball
    attackMinBallSpacing: 0.14      // Minimum normalized spacing kept from the ball during near-ball support
  },
  field: {
    length: 20.0, // meters along X (compact test pitch)
    width: 12.0,  // meters along Z (compact test pitch)
    thickness: 0.25,
    turnMargin: 1.35
  },
  playField: {
    length: 52.5, // Half-pitch length along X for Play tab (50% of 105m regulation length)
    width: 68.0,  // Full regulation pitch width along Z (matching Tactics)
    apron: 3.5,   // Turf apron outside lines around the single regulation goal (m)
    goalSides: [1]
  },
  fullField: {
    length: 105.0, // Standard regulation soccer pitch length along X (m)
    width: 68.0,   // Standard regulation soccer pitch width along Z (m)
    apron: 3.5     // Extra turf margin outside regulation white touch/goal lines (m)
  },
  goals: {
    innerWidth: 7.32,         // FIFA regulation inner width between posts (m)
    innerHeight: 2.44,        // FIFA regulation inner height under crossbar (m)
    depth: 2.0,               // Goal box depth behind the goal line (m)
    postRadius: 0.06,         // Cylindrical post & crossbar radius (12 cm regulation diameter)
    postRestitution: 0.80,    // Crisp elastic rebound off cylindrical posts and crossbar
    mannequinPostRestitution: 0.30, // Gentle kinetic restitution when a mannequin collides with posts/crossbar
    netRestitution: 0.08,     // Very low restitution so the ball dies inside the net
    netTangentialDamp: 0.25   // Strong tangential damping simulating net pocket absorption
  },
  // Ball geometry, free-physics parameters & elastic 'in-control' parameters
  ball: {
    radius: 0.11, // Standard size-5 soccer ball (~22 cm diameter)
    freePhysics: {
      airDrag: 0.40,              // Aerodynamic drag slowing airborne free balls (1/s)
      groundRestitution: 0.62,    // Vertical bounce restitution on turf
      groundBounceFriction: 0.84, // Horizontal speed retained on each turf bounce
      bounceSpinDamping: 0.65,    // Lateral Magnus spin retained on each turf bounce
      rollingFriction: 8.0,       // Grass rolling deceleration (m/s^2)
      stopSpeed: 0.08,            // Snap to rest below this horizontal speed (m/s)
      bounceStopVy: 0.38,         // Transition from micro-bounce to rolling below this vy (m/s)
      wallRestitution: 0.68       // Soft rebound off invisible pitch boundary walls in test mode
    },
    dribble: {
      standingBall: {
        static: true,
        gap: 0.04            // Stationary clearance in front of preferred foot toe (m)
      },
      standingControlBall: {
        static: true,
        gap: 0.05            // Stationary ball under preferred foot sole (m)
      },
      standingJugglingBall: {
        juggling: true,
        tapClearance: 0.015, // Crisp close contact between instep top and ball bottom (m)
        lowHoverHeight: 0.14,
        tapHeight: 0.28,
        footLongitudinalRatio: 0.80, // Ball center sits vertically above 80% from heel to toe
        tapExtensionRatio: 0.985     // Nearly fully extended juggling leg at ball tap
      },
      walkingBall: {
        minGap: 0.015,       // Crisp close contact ahead of peak forward toe reach (m)
        maxGap: 0.34,        // Realistic elastic push ahead of walking stride (m)
        peakHeight: 0.0,     // Ball stays strictly on ground (y = 0) while walking
        touchesPerCycle: 1,  // Elastic push-and-return cycles per gait period
        pushSplit: 0.26,     // Smoother forward push phase after foot strike
        pushSharpness: 2.6,  // Gentler initial impulse in walking
        returnSharpness: 1.05
      },
      joggingBall: {
        minGap: 0.015,       // Crisp close contact ahead of peak forward toe reach (m)
        maxGap: 0.62,        // Realistic jog push ahead of jogging stride (m)
        peakHeight: 0.20,    // Peak height (m) during outbound parabola only
        touchesPerCycle: 1,  // Elastic push-and-return cycles per stride period
        pushSplit: 0.20,     // Crisp forward kick phase before long elastic return
        pushSharpness: 4.0,  // Sharp initial burst followed by rapid deceleration
        returnSharpness: 1.15
      },
      runningBall: {
        minGap: 0.015,       // Crisp close contact ahead of peak forward toe reach (m)
        maxGap: 0.80,        // Extended sprint push ahead of longer running stride (m)
        peakHeight: 0.24,    // Peak height (m) during outbound parabola only
        touchesPerCycle: 1,  // Elastic push-and-return cycles per stride period
        pushSplit: 0.20,     // Crisp forward kick phase before long elastic return
        pushSharpness: 4.0,  // Sharp initial burst followed by rapid deceleration
        returnSharpness: 1.15
      },
      gkCurledLeftBall:  { gkCurled: true, lieSign:  1 },
      gkCurledRightBall: { gkCurled: true, lieSign: -1 },
      gkStandBall:       { gkHandBounce: true },
      gkWalkBall:        { gkHandBounce: true }
    }
  },
  // Categorical physique presets (XS/S/M/L/XL for totalHeight; S/M/L for the other 3 parameters)
  physiquePresets: {
    totalHeight:   { XS: 1.48, S: 1.64, M: 1.80, L: 1.98, XL: 2.15 }, // Overall height (m)
    hipRatio:      { S: 0.40, M: 0.46, L: 0.52 }, // Hip-to-total-height ratio
    shoulderWidth: { S: 0.32, M: 0.46, L: 0.64 }, // Shoulder width (m)
    pelvisWidth:   { S: 0.22, M: 0.31, L: 0.44 }  // Pelvis width (m)
  },
  defaultPhysique: {
    totalHeight: 'M',
    hipRatio: 'M',
    shoulderWidth: 'M',
    pelvisWidth: 'M'
  },
  headFeaturePresets: {
    hair:  ['none', 'short', 'quiff', 'mohawk', 'ponytail', 'long', 'mane', 'afro'],
    beard: ['none', 'mustache', 'short', 'long'],
    nose:  ['small', 'medium', 'large']
  },
  defaultHeadFeatures: {
    hair: 'short',
    beard: 'none',
    nose: 'medium'
  },
  skinPalette: [
    { id: 'veryLight', label: 'Very Light', hex: 0xf1cfb8 },
    { id: 'light',     label: 'Light',      hex: 0xd9a78b },
    { id: 'medium',    label: 'Medium',     hex: 0xb07552 },
    { id: 'dark',      label: 'Dark',       hex: 0x5c3824 }
  ],
  hairPalette: [
    { id: 'gray',       label: 'Gray',        hex: 0x94a3b8 },
    { id: 'blonde',     label: 'Blonde',      hex: 0xdcb957 },
    { id: 'lightBrown', label: 'Light Brown', hex: 0x7c4f2d },
    { id: 'darkBrown',  label: 'Dark Brown',  hex: 0x332419 }
  ],
  defaultAppearance: {
    skinColor: 0xd9a78b,
    hairColor: 0x332419
  },
  kitPalette: [
    { id: 'blue',   label: 'Blue',     hex: 0x2563eb },
    { id: 'red',    label: 'Red',      hex: 0xdc2626 },
    { id: 'white',  label: 'White',    hex: 0xf8fafc },
    { id: 'black',  label: 'Black',    hex: 0x18181b },
    { id: 'yellow', label: 'Yellow',   hex: 0xfacc15 },
    { id: 'sky',    label: 'Sky Blue', hex: 0x38bdf8 },
    { id: 'orange', label: 'Orange',   hex: 0xf97316 },
    { id: 'green',  label: 'Green',    hex: 0x166534 }
  ],
  shirtModels: {
    solid:           { label: 'Solid',     colorCount: 1, sleeveColorIndex: 0, leftSleeveColorIndex: 0, rightSleeveColorIndex: 0, patternId: 0 },
    verticalStripes: { label: 'V-Stripes', colorCount: 2, sleeveColorIndex: 0, leftSleeveColorIndex: 0, rightSleeveColorIndex: 0, patternId: 1 },
    horizontalBands: { label: 'H-Bands',   colorCount: 2, sleeveColorIndex: 1, leftSleeveColorIndex: 1, rightSleeveColorIndex: 1, patternId: 2 },
    diagonalSplit:   { label: 'Diagonal',  colorCount: 2, sleeveColorIndex: 0, leftSleeveColorIndex: 1, rightSleeveColorIndex: 0, patternId: 3 },
    horizontalSplit: { label: 'H-Split',   colorCount: 2, sleeveColorIndex: 0, leftSleeveColorIndex: 0, rightSleeveColorIndex: 0, waistColorIndex: 1, patternId: 4 },
    verticalSplit:   { label: 'V-Split',   colorCount: 2, sleeveColorIndex: 0, leftSleeveColorIndex: 1, rightSleeveColorIndex: 0, patternId: 5 },
    checkered:       { label: 'Checkers',  colorCount: 2, sleeveColorIndex: 0, leftSleeveColorIndex: 0, rightSleeveColorIndex: 0, patternId: 6 }
  },
  shortsModels: {
    short: { label: 'Short', coverage: 1 / 3 },
    long:  { label: 'Long',  coverage: 2 / 3 }
  },
  socksModels: {
    short: { label: 'Short', coverage: 1 / 4 },
    long:  { label: 'Long',  coverage: 3 / 4 }
  },
  defaultKit: {
    shirt: {
      model: 'solid',
      colors: [0x2563eb, 0xf8fafc, 0x18181b]
    },
    shorts: {
      model: 'long',
      color: 0x18181b
    },
    socks: {
      model: 'long',
      color: 0xf8fafc
    }
  },
  // Open-loop dynamic poses. Convention: poses with ball end with lowercase 'b' (Sb, Wb, Rb).
  poses: {
    standing: {
      type: 'periodic',
      label: 'S',
      title: 'Standing',
      translationalSpeed: 0.0,
      cycleFrequency: 0.85,
      hipStanceSpread: 0.25,
      hipBaseFlexion: 0.30,
      kneeFlexion: 0.64,
      kneeOscillationAmplitude: 0.14,
      pelvisLean: 0.14,
      chestLean: 0.20,
      chestPitchAmplitude: 0.08,
      chestYawAmplitude: 0.17,
      shoulderAbduction: 0.34,
      shoulderBasePitch: 0.14,
      shoulderCounterYaw: 0.22,
      elbowFlexion: 0.68,
      headPitchCompensation: -0.24
    },
    standingWide: {
      type: 'periodic',
      label: 'SW',
      title: 'Standing Wide (Crossed Arms)',
      translationalSpeed: 0.0,
      cycleFrequency: 0.85,
      // Angle matching a 175 cm person with 65 cm foot spacing (~16 deg per leg)
      hipStanceSpread: 0.279,
      hipBaseFlexion: 0.05,
      kneeFlexion: 0.10,
      pelvisLean: 0.02,
      chestLean: 0.0,
      headBasePitch: 0.02,
      headNodAmplitude: 0.085
    },
    standingKneeling: {
      type: 'periodic',
      label: 'SK',
      title: 'Standing Kneeling',
      translationalSpeed: 0.0,
      cycleFrequency: 0.85,
      pelvisLean: 0.08,
      chestLean: 0.14,
      headBasePitch: -0.14,
      headNodAmplitude: 0.06,
      maxTurnRate: 0.0
    },
    walking: {
      type: 'periodic',
      label: 'W',
      title: 'Walking (no ball)',
      translationalSpeed: 1.56,
      stepFrequency: 0.95,
      thighSwingAmplitude: 0.48,
      kneeSwingFlexion: 0.88,
      kneeStanceFlexion: 0.0,
      anklePushOffAmplitude: 0.24,
      pelvisBobAmplitude: 0.042,
      pelvisLean: 0.04,
      pelvisSwayAmplitude: 0.032,
      pelvisYawAmplitude: 0.06,
      chestLean: 0.05,
      chestYawAmplitude: 0.08,
      shoulderSwingAmplitude: 0.36,
      shoulderAbduction: 0.12,
      elbowBaseFlexion: 0.28,
      elbowSwingAmplitude: 0.14,
      headPitchCompensation: -0.05
    },
    walkingLeft: {
      type: 'periodic',
      label: 'WL',
      title: 'Walking Left (no ball)',
      headingOffset: Math.PI * 0.5,
      translationalSpeed: 0.0,
      lateralSpeed: 1.35,
      stepFrequency: 1.70,
      hipSpreadMin: 0.07,
      hipSpreadMax: 0.46,
      hipBaseFlexion: 0.22,
      hipSwingExtra: 0.18,
      kneeStanceFlexion: 0.32,
      kneeSwingExtra: 0.46,
      pelvisLean: 0.10,
      chestLean: 0.11,
      chestYawAmplitude: 0.06,
      shoulderAbduction: 0.26,
      shoulderBasePitch: -0.08,
      shoulderSwingAmplitude: 0.12,
      elbowBaseFlexion: 0.58,
      headPitchCompensation: -0.14
    },
    walkingRight: {
      type: 'periodic',
      label: 'WR',
      title: 'Walking Right (no ball)',
      headingOffset: -Math.PI * 0.5,
      translationalSpeed: 0.0,
      lateralSpeed: -1.35,
      stepFrequency: 1.70,
      hipSpreadMin: 0.07,
      hipSpreadMax: 0.46,
      hipBaseFlexion: 0.22,
      hipSwingExtra: 0.18,
      kneeStanceFlexion: 0.32,
      kneeSwingExtra: 0.46,
      pelvisLean: 0.10,
      chestLean: 0.11,
      chestYawAmplitude: 0.06,
      shoulderAbduction: 0.26,
      shoulderBasePitch: -0.08,
      shoulderSwingAmplitude: 0.12,
      elbowBaseFlexion: 0.58,
      headPitchCompensation: -0.14
    },
    walkingBack: {
      type: 'periodic',
      label: 'WB',
      title: 'Walking Back (no ball)',
      headingOffset: Math.PI,
      translationalSpeed: -1.25,
      lateralSpeed: 0.0,
      stepFrequency: 0.94,
      thighSwingAmplitude: 0.36,
      thighForwardBias: 0.14,
      kneeSwingFlexion: 0.72,
      kneeStanceFlexion: 0.22,
      anklePushOffAmplitude: 0.20,
      pelvisBobAmplitude: 0.036,
      pelvisLean: 0.10,
      pelvisSwayAmplitude: 0.028,
      pelvisYawAmplitude: 0.055,
      chestLean: 0.12,
      chestYawAmplitude: 0.075,
      shoulderSwingAmplitude: 0.30,
      shoulderAbduction: 0.18,
      elbowBaseFlexion: 0.46,
      elbowSwingAmplitude: 0.14,
      headPitchCompensation: -0.14
    },
    jogging: {
      type: 'periodic',
      label: 'J',
      title: 'Jogging (no ball)',
      translationalSpeed: 4.0,
      stepFrequency: 1.65,
      thighSwingAmplitude: 0.82,
      thighForwardBias: 0.14,
      kneeSwingFlexion: 1.55,
      kneeStanceFlexion: 0.18,
      anklePushOffAmplitude: 0.36,
      pelvisBobAmplitude: 0.065,
      pelvisBounceFrequencyMultiplier: 2,
      pelvisLean: 0.21,
      pelvisSwayAmplitude: 0.045,
      pelvisYawAmplitude: 0.11,
      chestLean: 0.21,
      chestYawAmplitude: 0.15,
      shoulderSwingAmplitude: 0.72,
      shoulderAbduction: 0.18,
      elbowBaseFlexion: 1.38,
      elbowSwingAmplitude: 0.22,
      headPitchCompensation: -0.26
    },
    joggingLeft: {
      type: 'periodic',
      label: 'JL',
      title: 'Jogging Left (no ball)',
      headingOffset: Math.PI * 0.5,
      translationalSpeed: 0.0,
      lateralSpeed: 3.3,
      stepFrequency: 2.45,
      hipSpreadMin: 0.08,
      hipSpreadMax: 0.58,
      hipBaseFlexion: 0.44,
      hipSwingExtra: 0.24,
      kneeStanceFlexion: 0.64,
      kneeSwingExtra: 0.50,
      hopAmplitude: 0.095,
      pelvisLean: 0.20,
      chestLean: 0.22,
      chestYawAmplitude: 0.08,
      shoulderAbduction: 0.34,
      shoulderBasePitch: -0.22,
      shoulderSwingAmplitude: 0.22,
      elbowBaseFlexion: 1.18,
      headPitchCompensation: -0.32
    },
    joggingRight: {
      type: 'periodic',
      label: 'JR',
      title: 'Jogging Right (no ball)',
      headingOffset: -Math.PI * 0.5,
      translationalSpeed: 0.0,
      lateralSpeed: -3.3,
      stepFrequency: 2.45,
      hipSpreadMin: 0.08,
      hipSpreadMax: 0.58,
      hipBaseFlexion: 0.44,
      hipSwingExtra: 0.24,
      kneeStanceFlexion: 0.64,
      kneeSwingExtra: 0.50,
      hopAmplitude: 0.095,
      pelvisLean: 0.20,
      chestLean: 0.22,
      chestYawAmplitude: 0.08,
      shoulderAbduction: 0.34,
      shoulderBasePitch: -0.22,
      shoulderSwingAmplitude: 0.22,
      elbowBaseFlexion: 1.18,
      headPitchCompensation: -0.32
    },
    joggingBack: {
      type: 'periodic',
      label: 'JB',
      title: 'Jogging Back (no ball)',
      headingOffset: Math.PI,
      translationalSpeed: -3.0,
      lateralSpeed: 0.0,
      stepFrequency: 1.62,
      thighSwingAmplitude: 0.62,
      thighForwardBias: 0.22,
      kneeSwingFlexion: 1.24,
      kneeStanceFlexion: 0.32,
      anklePushOffAmplitude: 0.32,
      pelvisBobAmplitude: 0.058,
      pelvisBounceFrequencyMultiplier: 2,
      pelvisLean: 0.18,
      pelvisSwayAmplitude: 0.038,
      pelvisYawAmplitude: 0.09,
      chestLean: 0.20,
      chestYawAmplitude: 0.12,
      shoulderSwingAmplitude: 0.64,
      shoulderAbduction: 0.22,
      elbowBaseFlexion: 1.28,
      elbowSwingAmplitude: 0.20,
      headPitchCompensation: -0.28
    },
    running: {
      type: 'periodic',
      label: 'R',
      title: 'Running (no ball)',
      translationalSpeed: 6.8,
      stepFrequency: 1.85,
      thighSwingAmplitude: 1.20,
      thighForwardBias: 0.24,
      kneeSwingFlexion: 1.86,
      kneeStanceFlexion: 0.18,
      anklePushOffAmplitude: 0.50,
      pelvisBobAmplitude: 0.082,
      pelvisBounceFrequencyMultiplier: 2,
      pelvisLean: 0.36,
      pelvisSwayAmplitude: 0.052,
      pelvisYawAmplitude: 0.17,
      chestLean: 0.38,
      chestYawAmplitude: 0.25,
      shoulderSwingAmplitude: 1.18,
      shoulderAbduction: 0.23,
      elbowBaseFlexion: 1.52,
      elbowSwingAmplitude: 0.36,
      headPitchCompensation: -0.54
    },
    runningCall: {
      type: 'periodic',
      label: 'RC',
      title: 'Running Calling for Ball',
      translationalSpeed: 6.8,
      stepFrequency: 1.85,
      thighSwingAmplitude: 1.20,
      thighForwardBias: 0.24,
      kneeSwingFlexion: 1.86,
      kneeStanceFlexion: 0.18,
      anklePushOffAmplitude: 0.50,
      pelvisBobAmplitude: 0.080,
      pelvisBounceFrequencyMultiplier: 2,
      pelvisLean: 0.22,
      pelvisSwayAmplitude: 0.048,
      pelvisYawAmplitude: 0.15,
      chestLean: 0.20,
      chestYawAmplitude: 0.20,
      shoulderSwingAmplitude: 1.12,
      shoulderAbduction: 0.23,
      elbowBaseFlexion: 1.48,
      elbowSwingAmplitude: 0.34,
      callArmShoulderPitch: -2.55,
      callArmShoulderRoll: 0.30,
      callArmElbowPitch: 0.44,
      callHeadYaw: 1.05, // ~60 deg toward weak-foot side
      callHeadPitch: -0.22,
      callHeadRoll: -0.34,
      headPitchCompensation: -0.22
    },
    standingBall: {
      type: 'periodic',
      label: 'Sb',
      title: 'Standing with Ball',
      hasBall: true,
      translationalSpeed: 0.0,
      cycleFrequency: 0.85,
      hipStanceSpread: 0.25,
      hipBaseFlexion: 0.30,
      kneeFlexion: 0.64,
      kneeOscillationAmplitude: 0.14,
      pelvisLean: 0.14,
      chestLean: 0.20,
      chestPitchAmplitude: 0.08,
      chestYawAmplitude: 0.17,
      shoulderAbduction: 0.34,
      shoulderBasePitch: 0.14,
      shoulderCounterYaw: 0.22,
      elbowFlexion: 0.68,
      headPitchCompensation: -0.24
    },
    standingControlBall: {
      type: 'periodic',
      label: 'SCb',
      title: 'Standing Control with Ball (Foot on Ball)',
      hasBall: true,
      translationalSpeed: 0.0,
      cycleFrequency: 0.78,
      hipStanceSpread: 0.20,
      prefHipSpread: 0.02,
      hipBaseFlexion: 0.22,
      kneeFlexion: 0.44,
      kneeOscillationAmplitude: 0.07,
      pelvisLean: 0.11,
      chestLean: 0.16,
      chestPitchAmplitude: 0.045,
      chestYawAmplitude: 0.10,
      shoulderAbduction: 0.30,
      shoulderBasePitch: 0.12,
      shoulderCounterYaw: 0.14,
      elbowFlexion: 0.62,
      headPitchCompensation: -0.06
    },
    standingJugglingBall: {
      type: 'periodic',
      label: 'SJb',
      title: 'Standing Juggling with Ball',
      hasBall: true,
      translationalSpeed: 0.0,
      cycleFrequency: 1.50,
      hipStanceSpread: 0.16,
      prefHipSpread: 0.02,
      hipBaseFlexion: 0.24,
      kneeFlexion: 0.46,
      kneeBounceAmplitude: 0.07,
      pelvisLean: 0.02,
      chestLean: 0.02,
      chestYawAmplitude: 0.08,
      shoulderAbduction: 0.36,
      shoulderSwingAmplitude: 0.34,
      elbowBaseFlexion: 0.50,
      elbowSwingAmplitude: 0.10,
      headLookDownPitch: 0.48,
      headTrackAmplitude: 0.14
    },
    walkingBall: {
      type: 'periodic',
      label: 'Wb',
      title: 'Walking with Ball',
      hasBall: true,
      translationalSpeed: 1.56,
      stepFrequency: 0.95,
      thighSwingAmplitude: 0.48,
      kneeSwingFlexion: 0.88,
      kneeStanceFlexion: 0.0,
      anklePushOffAmplitude: 0.24,
      pelvisBobAmplitude: 0.042,
      pelvisLean: 0.04,
      pelvisSwayAmplitude: 0.032,
      pelvisYawAmplitude: 0.06,
      chestLean: 0.05,
      chestYawAmplitude: 0.08,
      shoulderSwingAmplitude: 0.36,
      shoulderAbduction: 0.12,
      elbowBaseFlexion: 0.28,
      elbowSwingAmplitude: 0.14,
      headPitchCompensation: -0.05
    },
    joggingBall: {
      type: 'periodic',
      label: 'Jb',
      title: 'Jogging with Ball',
      hasBall: true,
      translationalSpeed: 4.0,
      stepFrequency: 1.65,
      thighSwingAmplitude: 0.82,
      thighForwardBias: 0.14,
      kneeSwingFlexion: 1.55,
      kneeStanceFlexion: 0.18,
      anklePushOffAmplitude: 0.36,
      pelvisBobAmplitude: 0.065,
      pelvisBounceFrequencyMultiplier: 2,
      pelvisLean: 0.21,
      pelvisSwayAmplitude: 0.045,
      pelvisYawAmplitude: 0.11,
      chestLean: 0.21,
      chestYawAmplitude: 0.15,
      shoulderSwingAmplitude: 0.72,
      shoulderAbduction: 0.18,
      elbowBaseFlexion: 1.38,
      elbowSwingAmplitude: 0.22,
      headPitchCompensation: -0.26
    },
    runningBall: {
      type: 'periodic',
      label: 'Rb',
      title: 'Running with Ball',
      hasBall: true,
      translationalSpeed: 5.5,
      stepFrequency: 1.75,
      thighSwingAmplitude: 1.02,
      thighForwardBias: 0.18,
      kneeSwingFlexion: 1.72,
      kneeStanceFlexion: 0.18,
      anklePushOffAmplitude: 0.44,
      pelvisBobAmplitude: 0.074,
      pelvisBounceFrequencyMultiplier: 2,
      pelvisLean: 0.31,
      pelvisSwayAmplitude: 0.048,
      pelvisYawAmplitude: 0.14,
      chestLean: 0.32,
      chestYawAmplitude: 0.20,
      shoulderSwingAmplitude: 0.96,
      shoulderAbduction: 0.20,
      elbowBaseFlexion: 1.46,
      elbowSwingAmplitude: 0.28,
      headPitchCompensation: -0.44
    },
    groundBack: {
      type: 'periodic',
      label: 'GB',
      title: 'Ground Back',
      translationalSpeed: 0.0,
      maxTurnRate: 0.0,
      cycleFrequency: 0.75,
      pelvisBackOffset: 0.72,
      pelvisPitch: -0.52,
      chestPitch: -0.27,
      kneeFlexion: 1.52,
      hipStanceSpread: 0.20,
      shoulderAbduction: 0.24,
      elbowFlexion: 0.24,
      headBasePitch: 0.44,
      headNodAmplitude: 0.09
    },
    groundFront: {
      type: 'periodic',
      label: 'GF',
      title: 'Ground Front',
      translationalSpeed: 0.0,
      maxTurnRate: 0.0,
      cycleFrequency: 0.65,
      pelvisForwardOffset: 0.72,
      pelvisPitch: Math.PI * 0.5,
      chestBasePitch: -0.02,
      chestBreatheAmplitude: 0.02,
      hipStanceSpread: 0.14,
      armSpreadAngle: Math.PI / 3, // 60 deg outward -> 120 deg interior elbow angle with forearms parallel to body
      armGroundDropRoll: 0.10,
      headBasePitch: -0.34,
      headNodAmplitude: 0.04
    },
    gkStanding: {
      type: 'periodic',
      label: 'GKS',
      title: 'GK Ready Standing',
      group: 'goalkeeper',
      translationalSpeed: 0.0,
      cycleFrequency: 1.15,
      hipStanceSpread: 0.40,
      hipBaseFlexion: 0.88,
      kneeFlexion: 1.34,
      kneeOscillationAmplitude: 0.10,
      pelvisLean: 0.28,
      chestLean: 0.26,
      chestPitchAmplitude: 0.05,
      chestYawAmplitude: 0.06,
      shoulderAbduction: 1.00,
      shoulderBasePitch: -0.84,
      shoulderCounterYaw: 0.08,
      elbowFlexion: 1.18,
      headPitchCompensation: -0.50
    },
    gkLeft: {
      type: 'periodic',
      label: 'GKL',
      title: 'GK Ready Left',
      group: 'goalkeeper',
      headingOffset: Math.PI * 0.5,
      translationalSpeed: 0.0,
      lateralSpeed: 2.2,
      stepFrequency: 2.05,
      hipSpreadMin: 0.16,
      hipSpreadMax: 0.58,
      hipBaseFlexion: 0.80,
      hipSwingExtra: 0.18,
      kneeStanceFlexion: 1.12,
      kneeSwingExtra: 0.34,
      hopAmplitude: 0.04,
      pelvisLean: 0.26,
      chestLean: 0.24,
      chestYawAmplitude: 0.05,
      shoulderAbduction: 0.98,
      shoulderBasePitch: -0.82,
      shoulderSwingAmplitude: 0.07,
      elbowBaseFlexion: 1.16,
      headPitchCompensation: -0.46
    },
    gkRight: {
      type: 'periodic',
      label: 'GKR',
      title: 'GK Ready Right',
      group: 'goalkeeper',
      headingOffset: -Math.PI * 0.5,
      translationalSpeed: 0.0,
      lateralSpeed: -2.2,
      stepFrequency: 2.05,
      hipSpreadMin: 0.16,
      hipSpreadMax: 0.58,
      hipBaseFlexion: 0.80,
      hipSwingExtra: 0.18,
      kneeStanceFlexion: 1.12,
      kneeSwingExtra: 0.34,
      hopAmplitude: 0.04,
      pelvisLean: 0.26,
      chestLean: 0.24,
      chestYawAmplitude: 0.05,
      shoulderAbduction: 0.98,
      shoulderBasePitch: -0.82,
      shoulderSwingAmplitude: 0.07,
      elbowBaseFlexion: 1.16,
      headPitchCompensation: -0.46
    },
    gkForward: {
      type: 'periodic',
      label: 'GKF',
      title: 'GK Ready Forward',
      group: 'goalkeeper',
      crouchStance: true,
      headingOffset: 0.0,
      translationalSpeed: 1.85,
      stepFrequency: 1.20,
      thighSwingAmplitude: 0.38,
      thighForwardBias: 0.72,
      kneeBaseFlexion: 0.76,
      kneeSwingFlexion: 0.62,
      kneeStanceFlexion: 0.38,
      anklePushOffAmplitude: 0.18,
      pelvisBobAmplitude: 0.03,
      pelvisLean: 0.26,
      pelvisSwayAmplitude: 0.025,
      pelvisYawAmplitude: 0.05,
      chestLean: 0.24,
      chestYawAmplitude: 0.05,
      shoulderBasePitch: -0.82,
      shoulderSwingAmplitude: 0.08,
      shoulderAbduction: 0.98,
      elbowBaseFlexion: 1.16,
      elbowSwingAmplitude: 0.07,
      headPitchCompensation: -0.46
    },
    gkBack: {
      type: 'periodic',
      label: 'GKB',
      title: 'GK Ready Back',
      group: 'goalkeeper',
      crouchStance: true,
      headingOffset: Math.PI,
      translationalSpeed: -1.55,
      lateralSpeed: 0.0,
      stepFrequency: 1.15,
      thighSwingAmplitude: 0.34,
      thighForwardBias: 0.68,
      kneeBaseFlexion: 0.72,
      kneeSwingFlexion: 0.56,
      kneeStanceFlexion: 0.36,
      anklePushOffAmplitude: 0.16,
      pelvisBobAmplitude: 0.028,
      pelvisLean: 0.25,
      pelvisSwayAmplitude: 0.024,
      pelvisYawAmplitude: 0.045,
      chestLean: 0.24,
      chestYawAmplitude: 0.05,
      shoulderBasePitch: -0.82,
      shoulderSwingAmplitude: 0.08,
      shoulderAbduction: 0.98,
      elbowBaseFlexion: 1.16,
      elbowSwingAmplitude: 0.07,
      headPitchCompensation: -0.45
    },
    gkCurledLeftBall: {
      type: 'periodic',
      label: 'GCLb',
      title: 'GK Curled Left with Ball',
      group: 'goalkeeper',
      hasBall: true,
      translationalSpeed: 0.0,
      maxTurnRate: 0.0,
      cycleFrequency: 0.72,
      lieSign: 1
    },
    gkCurledRightBall: {
      type: 'periodic',
      label: 'GCRb',
      title: 'GK Curled Right with Ball',
      group: 'goalkeeper',
      hasBall: true,
      translationalSpeed: 0.0,
      maxTurnRate: 0.0,
      cycleFrequency: 0.72,
      lieSign: -1
    },
    gkStandBall: {
      type: 'periodic',
      label: 'GSb',
      title: 'GK Standing Hand-Bounce',
      group: 'goalkeeper',
      hasBall: true,
      translationalSpeed: 0.0,
      cycleFrequency: 1.05,
      hipStanceSpread: 0.24,
      hipBaseFlexion: 0.28,
      kneeFlexion: 0.54,
      pelvisLean: 0.10,
      chestLean: 0.14
    },
    gkWalkBall: {
      type: 'periodic',
      label: 'GWb',
      title: 'GK Walking Hand-Bounce',
      group: 'goalkeeper',
      hasBall: true,
      translationalSpeed: 1.45,
      stepFrequency: 0.95,
      thighSwingAmplitude: 0.42,
      kneeSwingFlexion: 0.80,
      kneeStanceFlexion: 0.04,
      anklePushOffAmplitude: 0.20,
      pelvisBobAmplitude: 0.036,
      pelvisLean: 0.08,
      pelvisSwayAmplitude: 0.026,
      pelvisYawAmplitude: 0.05,
      chestLean: 0.12,
      chestYawAmplitude: 0.06
    },
    // Match official poses (referee calm upright stance & horizontal restart-direction pointing)
    refereeStanding: {
      type: 'periodic',
      group: 'official',
      label: 'RS',
      title: 'Referee Standing',
      translationalSpeed: 0.0,
      cycleFrequency: 0.55,
      hipStanceSpread: 0.13,
      hipBaseFlexion: 0.04,
      kneeFlexion: 0.08,
      kneeOscillationAmplitude: 0.015,
      pelvisLean: 0.02,
      chestLean: 0.03,
      chestPitchAmplitude: 0.015,
      chestYawAmplitude: 0.025,
      shoulderAbduction: 0.16,
      shoulderBasePitch: 0.03,
      shoulderCounterYaw: 0.02,
      elbowFlexion: 0.22,
      headPitchCompensation: -0.05
    },
    refereePointing: {
      type: 'periodic',
      group: 'official',
      label: 'RP',
      title: 'Referee Pointing (Forward)',
      translationalSpeed: 0.0,
      cycleFrequency: 0.55,
      hipStanceSpread: 0.14,
      hipBaseFlexion: 0.04,
      kneeFlexion: 0.08,
      kneeOscillationAmplitude: 0.015,
      pelvisLean: 0.02,
      chestLean: 0.03,
      chestPitchAmplitude: 0.015,
      chestYawAmplitude: 0.02,
      shoulderAbduction: 0.16,
      shoulderBasePitch: 0.03,
      shoulderCounterYaw: 0.02,
      elbowFlexion: 0.22,
      headPitchCompensation: -0.05
    },
    refereePointLeft: {
      type: 'periodic',
      group: 'official',
      label: 'RPL',
      title: 'Referee Point Left (Throw-In)',
      translationalSpeed: 0.0,
      cycleFrequency: 0.55,
      hipStanceSpread: 0.14,
      hipBaseFlexion: 0.04,
      kneeFlexion: 0.08,
      kneeOscillationAmplitude: 0.015,
      pelvisLean: 0.02,
      chestLean: 0.03,
      chestPitchAmplitude: 0.015,
      chestYawAmplitude: 0.02,
      shoulderAbduction: 0.16,
      shoulderBasePitch: 0.03,
      shoulderCounterYaw: 0.02,
      elbowFlexion: 0.22,
      headPitchCompensation: -0.05
    },
    refereePointRight: {
      type: 'periodic',
      group: 'official',
      label: 'RPR',
      title: 'Referee Point Right (Throw-In)',
      translationalSpeed: 0.0,
      cycleFrequency: 0.55,
      hipStanceSpread: 0.14,
      hipBaseFlexion: 0.04,
      kneeFlexion: 0.08,
      kneeOscillationAmplitude: 0.015,
      pelvisLean: 0.02,
      chestLean: 0.03,
      chestPitchAmplitude: 0.015,
      chestYawAmplitude: 0.02,
      shoulderAbduction: 0.16,
      shoulderBasePitch: 0.03,
      shoulderCounterYaw: 0.02,
      elbowFlexion: 0.22,
      headPitchCompensation: -0.05
    }
  },
  // Directed transitions between poses (durations in seconds)
  transitions: {
    'standing->walking': { duration: 0.36, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'walking->standing': {
      duration: 0.42,
      arcDip: 0.030,
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.10, maxTurnRate: 0.0 }
    },
    ...buildOmniLocomotionTransitions(),
    ...buildGoalkeeperTransitions(),
    ...buildOfficialTransitions(),
    'standing->standingWide': { duration: 0.52, arcDip: 0.0, customCurve: 'stepWideStance' },
    'standingWide->standing': { duration: 0.52, arcDip: 0.0, customCurve: 'stepWideStance' },
    'standing->standingKneeling': { duration: 0.78, arcDip: 0.0, customCurve: 'kneelFromStanding', maxTurnRate: 0.0 },
    'standingKneeling->standing': { duration: 0.72, arcDip: 0.0, customCurve: 'standUpFromKneeling', maxTurnRate: 0.0 },
    'standing->jogging': { duration: 0.38, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'jogging->standing': {
      duration: 0.50,
      arcDip: 0.0,
      customCurve: 'brakeRunToStand',
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.20, maxTurnRate: 0.0 }
    },
    'walking->jogging':  { duration: 0.34, arcDip: 0.0, customCurve: 'shiftGait' },
    'jogging->walking':  {
      duration: 0.38,
      arcDip: 0.0,
      customCurve: 'shiftGait',
      tackleVariant: { code: 'TK', label: 'Standing Tackle', duration: 0.48, maxTurnRate: 0.4, strikeStart: 0.22, strikeEnd: 0.54, strikePeak: 0.38 }
    },
    'jogging->running':  { duration: 0.32, arcDip: 0.0, customCurve: 'shiftGait' },
    'running->jogging':  { duration: 0.38, arcDip: 0.0, customCurve: 'shiftGait' },
    'walking->running':  { duration: 0.36, arcDip: 0.0, customCurve: 'shiftGait' },
    'running->walking':  {
      duration: 0.44,
      arcDip: 0.0,
      customCurve: 'shiftGait',
      tackleVariant: { code: 'TK', label: 'Standing Tackle', duration: 0.50, maxTurnRate: 0.4, strikeStart: 0.22, strikeEnd: 0.54, strikePeak: 0.38 }
    },
    'standing->running': { duration: 0.42, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'running->standing': {
      duration: 0.58,
      arcDip: 0.0,
      customCurve: 'brakeRunToStand',
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.30, maxTurnRate: 0.0 }
    },
    'running->runningCall': { duration: 0.28, arcDip: 0.0, customCurve: 'shiftGait' },
    'runningCall->running': { duration: 0.28, arcDip: 0.0, customCurve: 'shiftGait' },
    'jogging->runningCall': { duration: 0.34, arcDip: 0.0, customCurve: 'shiftGait' },
    'runningCall->jogging': { duration: 0.38, arcDip: 0.0, customCurve: 'shiftGait' },
    'runningCall->walking': { duration: 0.44, arcDip: 0.0, customCurve: 'shiftGait' },
    'runningCall->standing': {
      duration: 0.58,
      arcDip: 0.0,
      customCurve: 'brakeRunToStand',
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.30, maxTurnRate: 0.0 }
    },

    'standingBall->walkingBall': { duration: 0.36, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'walkingBall->standingBall': { duration: 0.42, arcDip: 0.030 },
    'standingBall->joggingBall': { duration: 0.38, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'joggingBall->standingBall': { duration: 0.48, arcDip: 0.042 },
    'walkingBall->joggingBall':  { duration: 0.34, arcDip: 0.0, customCurve: 'shiftGait' },
    'joggingBall->walkingBall':  { duration: 0.38, arcDip: 0.0, customCurve: 'shiftGait' },
    'joggingBall->runningBall':  { duration: 0.32, arcDip: 0.0, customCurve: 'shiftGait' },
    'runningBall->joggingBall':  { duration: 0.38, arcDip: 0.0, customCurve: 'shiftGait' },
    'standingBall->runningBall': { duration: 0.42, arcDip: 0.0, customCurve: 'launchStandToMove' },
    'runningBall->standingBall': { duration: 0.52, arcDip: 0.050 },
    'walkingBall->runningBall':  { duration: 0.36, arcDip: 0.0, customCurve: 'shiftGait' },
    'runningBall->walkingBall':  { duration: 0.44, arcDip: 0.0, customCurve: 'shiftGait' },

    'standing->groundBack': FALL_OR_SLIDE_STAND_GB,
    'walking->groundBack':  FALL_OR_SLIDE_WALK_GB,
    'jogging->groundBack':  FALL_OR_SLIDE_JOG_GB,
    'running->groundBack':  FALL_OR_SLIDE_RUN_GB,
    'runningCall->groundBack': FALL_TO_GROUND_BACK_TRANSITION,
    'standing->groundFront': FALL_TO_GROUND_FRONT_TRANSITION,
    'walking->groundFront':  FALL_WALK_TO_GROUND_FRONT_TRANSITION,
    'jogging->groundFront':  FALL_JOG_TO_GROUND_FRONT_TRANSITION,
    'running->groundFront':  FALL_RUN_TO_GROUND_FRONT_TRANSITION,
    'runningCall->groundFront': FALL_RUN_TO_GROUND_FRONT_TRANSITION,

    'standingBall->groundBack':  FALL_TO_GROUND_BACK_TRANSITION,
    'walkingBall->groundBack':   FALL_TO_GROUND_BACK_TRANSITION,
    'joggingBall->groundBack':   FALL_TO_GROUND_BACK_TRANSITION,
    'runningBall->groundBack':   FALL_TO_GROUND_BACK_TRANSITION,
    'standingControlBall->groundBack':   FALL_TO_GROUND_BACK_TRANSITION,
    'standingJugglingBall->groundBack':  FALL_TO_GROUND_BACK_TRANSITION,
    'standingBall->groundFront': FALL_TO_GROUND_FRONT_TRANSITION,
    'walkingBall->groundFront':  FALL_WALK_TO_GROUND_FRONT_TRANSITION,
    'joggingBall->groundFront':  FALL_JOG_TO_GROUND_FRONT_TRANSITION,
    'runningBall->groundFront':  FALL_RUN_TO_GROUND_FRONT_TRANSITION,
    'standingControlBall->groundFront':  FALL_TO_GROUND_FRONT_TRANSITION,
    'standingJugglingBall->groundFront': FALL_TO_GROUND_FRONT_TRANSITION,

    'standing->standingBall': TRAP_TO_STANDING_BALL_STEEP_TRANSITION,
    'standing->walkingBall':  { ...TRAP_IN_MOTION_STEEP_TRANSITION, hideInGraph: true },
    'standing->joggingBall':  { ...TRAP_IN_MOTION_TRANSITION, hideInGraph: true },
    'standing->runningBall':  { ...TRAP_IN_MOTION_TRANSITION, hideInGraph: true },
    'walking->standingBall':  TRAP_TO_STANDING_BALL_STEEP_TRANSITION,
    'walking->walkingBall':   TRAP_IN_MOTION_STEEP_TRANSITION,
    'walking->joggingBall':   { ...TRAP_IN_MOTION_TRANSITION, hideInGraph: true },
    'walking->runningBall':   { ...TRAP_IN_MOTION_TRANSITION, hideInGraph: true },
    'jogging->standingBall':  TRAP_TO_STANDING_BALL_TRANSITION,
    'jogging->walkingBall':   { ...TRAP_IN_MOTION_STEEP_TRANSITION, hideInGraph: true },
    'jogging->joggingBall':   TRAP_IN_MOTION_TRANSITION,
    'jogging->runningBall':   { ...TRAP_IN_MOTION_TRANSITION, hideInGraph: true },
    'running->standingBall':  TRAP_TO_STANDING_BALL_TRANSITION,
    'running->walkingBall':   { ...TRAP_IN_MOTION_STEEP_TRANSITION, hideInGraph: true },
    'running->joggingBall':   { ...TRAP_IN_MOTION_TRANSITION, hideInGraph: true },
    'running->runningBall':   TRAP_IN_MOTION_TRANSITION,
    'runningCall->runningBall': TRAP_IN_MOTION_TRANSITION,

    'standingBall->standingControlBall': { duration: 0.42, arcDip: 0.0, customCurve: 'stepBallControl' },
    'standingControlBall->standingBall': { duration: 0.42, arcDip: 0.0, customCurve: 'stepBallControl' },
    'standingControlBall->standingJugglingBall': { duration: 0.96, arcDip: 0.0, customCurve: 'scoopToJuggle' },
    'standingJugglingBall->standingControlBall': { duration: 0.96, arcDip: 0.0, customCurve: 'dropFromJuggle' },

    'standingBall->standingBall': { duration: 0.64, arcDip: 0.0, customCurve: 'hurdleHop', mode: 'stand', forwardHopDist: 0.50, ballPeakY: 0.75, maxTurnRate: 0.4 },
    'walkingBall->walkingBall':   { duration: 0.56, arcDip: 0.0, customCurve: 'hurdleHop', mode: 'walk',  ballPeakY: 0.75, maxTurnRate: 0.6 },
    'joggingBall->joggingBall':   { duration: 0.52, arcDip: 0.0, customCurve: 'hurdleHop', mode: 'run',   ballPeakY: 0.75, maxTurnRate: 0.6 },
    'runningBall->runningBall':   { duration: 0.50, arcDip: 0.0, customCurve: 'hurdleHop', mode: 'run',   ballPeakY: 0.75, maxTurnRate: 0.6 },

    'standing->standing': {
      ...FIRST_TOUCH_KICK_TRANSITION,
      tackleVariant: { code: 'TK', label: 'Standing Tackle', duration: 0.44, maxTurnRate: 0.4, strikeStart: 0.22, strikeEnd: 0.54, strikePeak: 0.38 },
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.05, maxTurnRate: 0.0 },
      hopVariant: { code: 'HP', label: 'Hurdle Hop', duration: 0.62, mode: 'stand', forwardHopDist: 0.50, maxTurnRate: 0.4 },
      waveNoVariant: { code: 'NO', label: 'Wave No', duration: 1.60 }
    },
    'walking->walking': {
      ...FIRST_TOUCH_KICK_TRANSITION,
      tackleVariant: { code: 'TK', label: 'Standing Tackle', duration: 0.46, maxTurnRate: 0.4, strikeStart: 0.22, strikeEnd: 0.54, strikePeak: 0.38 },
      hopVariant: { code: 'HP', label: 'Hurdle Hop', duration: 0.56, mode: 'walk', maxTurnRate: 0.6 },
      pointVariant: { code: 'PT', label: 'Point Direction', duration: 3.50 },
      waveNoVariant: { code: 'NO', label: 'Wave No', duration: 1.60 }
    },
    'jogging->jogging': {
      ...FIRST_TOUCH_KICK_TRANSITION,
      hopVariant: { code: 'HP', label: 'Hurdle Hop', duration: 0.52, mode: 'run', maxTurnRate: 0.6 },
      pointVariant: { code: 'PT', label: 'Point Direction', duration: 3.50 },
      waveNoVariant: { code: 'NO', label: 'Wave No', duration: 1.60 }
    },
    'running->running': {
      ...FIRST_TOUCH_RUN_KICK_TRANSITION,
      hopVariant: { code: 'HP', label: 'Hurdle Hop', duration: 0.50, mode: 'run', maxTurnRate: 0.6 }
    },

    'standingBall->standing': {
      ...RELEASE_BALL_TRANSITION,
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.05, maxTurnRate: 0.0 }
    },
    'walkingBall->walking':   RELEASE_BALL_TRANSITION,
    'walkingBall->standing': {
      ...RELEASE_BALL_TRANSITION,
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.10, maxTurnRate: 0.0 }
    },
    'joggingBall->jogging':   RELEASE_BALL_TRANSITION,
    'joggingBall->walking':   RELEASE_BALL_TRANSITION,
    'joggingBall->standing': {
      ...RELEASE_BALL_TRANSITION,
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.20, maxTurnRate: 0.0 }
    },
    'runningBall->running':   RELEASE_BALL_TRANSITION,
    'runningBall->jogging':   RELEASE_BALL_TRANSITION,
    'runningBall->walking':   RELEASE_BALL_TRANSITION,
    'runningBall->standing': {
      ...RELEASE_BALL_TRANSITION,
      stumbleVariant: { code: 'ST', label: 'Stumble', duration: 1.30, maxTurnRate: 0.0 }
    },

    'groundBack->standing': { duration: 1.15, arcDip: 0.0, customCurve: 'standUpFromBack', maxTurnRate: 0.0 },
    'groundFront->standing': { duration: 1.55, arcDip: 0.0, customCurve: 'standUpFromFront', maxTurnRate: 0.0 },
    'groundFront->jogging': { duration: 1.18, arcDip: 0.0, customCurve: 'standUpFromFrontToJog', maxTurnRate: 0.0 }
  },
  // Single mannequin spawn configuration
  mannequins: [
    { id: 'P1', name: 'Player 1', shirtNumber: 1, x: 0.0, z: 0.0, heading: 0.0, preferredFoot: 'right', strength: 3, technique: 3, speed: 3, stamina: 3, agility: 3, intelligence: 3, shirtColor: 0x2563eb, shortColor: 0x1e293b, pose: 'standing' }
  ],
  mannequinProportions: {
    headRadiusRatio: 0.155,
    neckLengthRatio: 0.045,
    chestHeightRatio: 0.66,
    pelvisHeightRatio: 0.295,
    torsoDepthRatio: 0.56,
    upperArmLengthRatio: 0.35,
    forearmLengthRatio: 0.33,
    upperArmRadiusRatio: 0.135,
    forearmRadiusRatio: 0.11,
    thighLengthRatio: 0.48,
    shinLengthRatio: 0.45,
    footHeightRatio: 0.07,
    thighRadiusRatio: 0.22,
    shinRadiusRatio: 0.165,
    footLengthRatio: 0.285,
    footWidthRatio: 0.34,
    hipWidthOffsetRatio: 0.62,
    shoulderWidthOffsetRatio: 0.96
  },
  colors: {
    background: 0xe8eaed,
    fieldSurface: 0x4ea358,
    fieldBorder: 0x357a3e,
    fieldGridPrimary: 0x9ae6a5,
    fieldGridSecondary: 0x86d993,
    fieldLine: 0xf1f5f9,
    skin: 0xd9a78b,
    hair: 0x332419,
    beard: 0x332419,
    joint: 0x334155,
    shoe: 0x0f172a
  }
};

/**
 * Computes derived segment dimensions from the 4 categorical physique parameters.
 */
export function computeBodyDimensions(physique) {
  const H = Config.physiquePresets.totalHeight[physique.totalHeight];
  const R = Config.physiquePresets.hipRatio[physique.hipRatio];
  const S = Config.physiquePresets.shoulderWidth[physique.shoulderWidth];
  const P = Config.physiquePresets.pelvisWidth[physique.pelvisWidth];
  const pr = Config.mannequinProportions;

  const hipHeight = H * R;
  const upperBodyHeight = H - hipHeight;

  const refUpperBodyHeight =
    Config.physiquePresets.totalHeight.M * (1 - Config.physiquePresets.hipRatio.M);
  const headRadius =
    Config.mannequinGeometrics?.variableHeadSize === 'off'
      ? refUpperBodyHeight * pr.headRadiusRatio
      : upperBodyHeight * pr.headRadiusRatio;
  const neckLength = upperBodyHeight * pr.neckLengthRatio;
  const torsoHeight = Math.max(0.24, upperBodyHeight - headRadius * 2 - neckLength);

  const chestHeight = torsoHeight * pr.chestHeightRatio;
  const pelvisHeight = torsoHeight * pr.pelvisHeightRatio;

  const chestTopWidth = S;
  const chestBottomWidth = (S + P) * 0.5;
  const pelvisWidth = P;
  const torsoDepth = Math.max(0.14, ((S + P) * 0.5) * pr.torsoDepthRatio);

  const thighLength = hipHeight * pr.thighLengthRatio;
  const shinLength = hipHeight * pr.shinLengthRatio;
  const footHeight = hipHeight * pr.footHeightRatio;

  const thighRadius = Math.max(0.042, P * pr.thighRadiusRatio);
  const shinRadius = Math.max(0.032, P * pr.shinRadiusRatio);
  const footLength = Math.max(0.18, hipHeight * pr.footLengthRatio);
  const footWidth = Math.max(0.075, P * pr.footWidthRatio);

  const upperArmLength = torsoHeight * pr.upperArmLengthRatio + upperBodyHeight * 0.14;
  const forearmLength = torsoHeight * pr.forearmLengthRatio + upperBodyHeight * 0.13;
  const upperArmRadius = Math.max(0.032, S * pr.upperArmRadiusRatio);
  const forearmRadius = Math.max(0.026, S * pr.forearmRadiusRatio);

  const hipOffset = (P * 0.5) * pr.hipWidthOffsetRatio;
  const shoulderOffset = (S * 0.5) * pr.shoulderWidthOffsetRatio + upperArmRadius * 0.45;

  return {
    totalHeight: H,
    hipHeight,
    upperBodyHeight,
    headRadius,
    neckLength,
    chestHeight,
    pelvisHeight,
    chestTopWidth,
    chestBottomWidth,
    pelvisWidth,
    torsoDepth,
    thighLength,
    shinLength,
    footHeight,
    thighRadius,
    shinRadius,
    footLength,
    footWidth,
    upperArmLength,
    forearmLength,
    upperArmRadius,
    forearmRadius,
    hipOffset,
    shoulderOffset
  };
}

/**
 * Computes the synchronized juggling ankle Z and vertical ball Z (at 80% along the foot
 * toward the toe) for SJb so the nearly-extended juggling leg never intersects the ball.
 */
export function computeJugglingAnchor(d) {
  const pose = Config.poses.standingJugglingBall;
  const dribble = Config.ball.dribble.standingJugglingBall;
  const legScale = d.hipHeight / REFERENCE_LEG_LENGTH;

  const pelvisPitch = pose.pelvisLean || 0;
  const standSpread = pose.hipStanceSpread || 0.16;
  const prefSpread = pose.prefHipSpread ?? 0.02;
  const standKnee0 = pose.kneeFlexion - pose.kneeBounceAmplitude;
  const standHip0 = pose.hipBaseFlexion - pose.kneeBounceAmplitude * 0.5;
  const standThigh0 = pelvisPitch - standHip0;
  const standShin0 = standThigh0 + standKnee0;

  const pelvisWorldY0 =
    (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
    d.thighLength * Math.cos(standThigh0) * Math.cos(standSpread) +
    d.shinLength * Math.cos(standShin0) * Math.cos(standSpread) +
    d.footHeight;

  const hipY0 = pelvisWorldY0 - (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);
  const hipZ0 = -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch);
  const tapSoleY = (dribble.tapHeight ?? 0.28) * legScale;
  const lowSoleY = (dribble.lowHoverHeight ?? 0.14) * legScale;
  const tapAnkleY = tapSoleY + d.footHeight;

  const cosPrefSpread = Math.cos(prefSpread);
  const maxReach = (d.thighLength + d.shinLength) * (dribble.tapExtensionRatio ?? 0.985);
  const dy0 = Math.max(0, (hipY0 - tapAnkleY) / cosPrefSpread);
  const dz0 = Math.sqrt(Math.max(0.04, maxReach * maxReach - dy0 * dy0));
  const ankleZ = hipZ0 + dz0 * cosPrefSpread;

  // Foot center is at ankleZ + 0.22*footLength, heel at ankleZ - 0.28*footLength
  const ratio = dribble.footLongitudinalRatio ?? 0.80;
  const ballZ = ankleZ + (ratio - 0.28) * d.footLength;
  const tapInstepTopY = tapAnkleY;

  return { ankleZ, ballZ, lowSoleY, tapSoleY, tapInstepTopY };
}

/**
 * Helper: transforms a chest-local point (cx, cy, cz) into mannequin-local world space
 * using the exact Three.js Euler('YXZ') hierarchy (pelvis -> spine -> chest).
 */
export function gkChestLocalToWorld(d, pelvisY, pelvisPitch, pelvisRoll, chestPitch, cx, cy, cz) {
  const cp = Math.cos(chestPitch);
  const sp = Math.sin(chestPitch);
  const lx = cx;
  const ly = (d.pelvisHeight * 0.5) + (d.chestHeight * 0.5 + cy) * cp - cz * sp;
  const lz = (d.chestHeight * 0.5 + cy) * sp + cz * cp;

  // Euler('YXZ') with yaw = 0 is Rx(pelvisPitch) * Rz(pelvisRoll)
  const cr = Math.cos(pelvisRoll);
  const sr = Math.sin(pelvisRoll);
  const rx1 = lx * cr - ly * sr;
  const ry1 = lx * sr + ly * cr;
  const rz1 = lz;

  const cpx = Math.cos(pelvisPitch);
  const spx = Math.sin(pelvisPitch);
  return {
    x: rx1,
    y: pelvisY + ry1 * cpx - rz1 * spx,
    z: ry1 * spx + rz1 * cpx
  };
}

/**
 * Inverse of gkChestLocalToWorld: converts a mannequin-local world point into chest-local coordinates.
 */
export function gkWorldToChestLocal(d, pelvisY, pelvisPitch, pelvisRoll, chestPitch, wx, wy, wz) {
  const dy = wy - pelvisY;
  const cpx = Math.cos(pelvisPitch);
  const spx = Math.sin(pelvisPitch);
  const rx1 = wx;
  const ry1 = dy * cpx + wz * spx;
  const rz1 = -dy * spx + wz * cpx;

  const cr = Math.cos(pelvisRoll);
  const sr = Math.sin(pelvisRoll);
  const lx = rx1 * cr + ry1 * sr;
  const ly = -rx1 * sr + ry1 * cr;
  const lz = rz1;

  const sy = ly - d.pelvisHeight * 0.5;
  const cp = Math.cos(chestPitch);
  const sp = Math.sin(chestPitch);
  return {
    x: lx,
    y: sy * cp + lz * sp - d.chestHeight * 0.5,
    z: -sy * sp + lz * cp
  };
}

/**
 * Computes the chest-local and mannequin-local ball center for GK curled ground-save poses (GCLb / GCRb),
 * adapting body roll tilt to shoulder vs. hip width so BOTH bottom shoulder and bottom hip/feet rest
 * flush on the turf across all 135 physiques (XS-XL, S/M/L shoulders & pelvis).
 */
export function computeGkCurledBallLocalPos(d, lieSign = 1, phase = 0) {
  const ballR = Config.ball.radius;
  const breath = Math.sin(phase);
  // Zero pelvis pitch keeps curled legs, forearms, and ball strictly parallel to the turf
  const pelvisPitch = 0.0;
  const chestPitch = 0.24 + 0.02 * breath;

  // Physique-adaptive side-lying tilt: wider shoulders tilt torso slightly more upright so BOTH
  // bottom shoulder and bottom hip/thigh/foot rest flush on the grass (zero floating feet, zero lift).
  const rHip = Math.max(d.pelvisWidth * 0.5, d.hipOffset + d.thighRadius * 1.15);
  const rSh = d.shoulderOffset + d.upperArmRadius * 1.25;
  const spanY = d.pelvisHeight * 0.5 + d.chestHeight * 0.88;
  const tiltFromFlat = Math.atan2(Math.max(0.03, rSh - rHip + 0.03), Math.max(0.20, spanY));
  const rollMag = Math.PI * 0.5 - tiltFromFlat;
  const pelvisRoll = -lieSign * rollMag;

  // Pelvis center rests right above turf so bottom hip, foot, shoulder & forearm all touch y ~ 0..3cm (zero hover)
  const pelvisY = rHip * Math.sin(rollMag) + 0.08;

  // Ball cradled snugly against chest slightly toward the upper side (-lieSign) so the bottom forearm
  // rests flush on the turf level with the bottom hip, thigh, and foot (zero ground-lift mismatch)
  const cx = -lieSign * 0.08;
  const cy = 0.06 * d.chestHeight;
  const cz = d.torsoDepth * 0.5 + ballR + 0.082;

  const w = gkChestLocalToWorld(d, pelvisY, pelvisPitch, pelvisRoll, chestPitch, cx, cy, cz);
  const clampedY = Math.max(ballR, w.y);

  return {
    chestLocal: { x: cx, y: cy, z: cz },
    worldLocal: { x: w.x, y: clampedY, z: w.z },
    pelvisY,
    pelvisPitch,
    pelvisRoll,
    chestPitch,
    tiltFromFlat
  };
}

/**
 * Shared 3-phase kinematics & exact ball coordinates for GK rise from curled ground save (GCLb/GCRb -> GSb):
 *  - Phase 1 (0.00..0.34): tuck knees closer and roll onto both knees + forearms on turf over the ball.
 *  - Phase 2 (0.34..0.66): weak arm clutches ball to chest while strong arm plants on turf and pushes torso
 *    upright into full kneeling (thigh-to-torso angle flat).
 *  - Phase 3 (0.66..1.00): raise strong knee to plant strong foot flat on turf (brief SK-like half-kneel at 0.80)
 *    then push upright over planted strong foot while both arms bring ball into GSb hold.
 */
export function computeGkRiseKinematics(d, lieSign = 1, prefFoot = 'right', rawT = 0) {
  const t = Math.max(0, Math.min(1, rawT));
  const ss = (x) => {
    const c = Math.max(0, Math.min(1, x));
    return c * c * (3 - 2 * c);
  };
  const mix = (a, b, u) => a + (b - a) * u;

  const ballR = Config.ball.radius;
  const startInfo = computeGkCurledBallLocalPos(d, lieSign, 0);
  const endHb = computeGkHandBounceBallLocalPos(d, Math.PI);
  const isLeftPref = prefFoot === 'left';
  const prefSign = isLeftPref ? 1 : -1;
  const weakSign = -prefSign;

  // Standing GSb reference pelvis height (matching gkStandBall at phase = pi)
  const gsbPose = Config.poses.gkStandBall || {};
  const gsbPelvisPitch = gsbPose.pelvisLean ?? 0.10;
  const gsbChestPitch = gsbPose.chestLean ?? 0.14;
  const gsbHip = gsbPose.hipBaseFlexion ?? 0.16;
  const gsbKnee = gsbPose.kneeFlexion ?? 0.24;
  const gsbSpread = gsbPose.hipStanceSpread ?? 0.18;
  const gsbThighP = gsbPelvisPitch - gsbHip;
  const gsbShinP = gsbThighP + gsbKnee;
  const gsbPelvisY =
    (d.pelvisHeight * 0.5) * Math.cos(gsbPelvisPitch) +
    d.thighLength * Math.cos(gsbThighP) * Math.cos(gsbSpread) +
    d.shinLength * Math.cos(gsbShinP) * Math.cos(gsbSpread) +
    d.footHeight;

  // Phase boundaries
  const t1 = 0.34;
  const t2 = 0.66;
  const t2b = 0.80;

  const kneeGroundY = d.shinRadius + 0.025;
  const k1PelvisPitch = 1.26;
  const k1ChestPitch = 0.22;
  const k1ThighP = -0.34;
  const k1PelvisY =
    kneeGroundY +
    d.thighLength * Math.cos(k1ThighP) * Math.cos(0.16) +
    (d.pelvisHeight * 0.5) * Math.cos(k1PelvisPitch);

  const k2PelvisPitch = 0.10;
  const k2ChestPitch = 0.08;
  const k2ThighP = 0.02;
  const k2PelvisY =
    kneeGroundY +
    d.thighLength * Math.cos(k2ThighP) * Math.cos(0.16) +
    (d.pelvisHeight * 0.5) * Math.cos(k2PelvisPitch);

  // SK-like half-kneel at t2b: weak knee on turf, strong foot planted flat ahead with vertical shin
  const k2bPelvisPitch = 0.18;
  const k2bChestPitch = 0.16;
  const k2bWeakThighP = -0.02;
  const k2bPelvisY =
    kneeGroundY +
    d.thighLength * Math.cos(k2bWeakThighP) * Math.cos(0.16) +
    (d.pelvisHeight * 0.5) * Math.cos(k2bPelvisPitch);

  // Exact strong-leg angles at t2b so planted strong foot sits flush on y = 0 with nearly vertical shin
  const k2bHipY = k2bPelvisY - (d.pelvisHeight * 0.5) * Math.cos(k2bPelvisPitch);
  const prefSpreadK2b = 0.20;
  const k2bPrefShinP = 0.06;
  const cosPrefThigh = Math.max(
    -0.85,
    Math.min(
      0.85,
      ((k2bHipY - d.footHeight) / Math.cos(prefSpreadK2b) - d.shinLength * Math.cos(k2bPrefShinP)) /
        Math.max(0.1, d.thighLength)
    )
  );
  const k2bPrefThighP = -Math.acos(cosPrefThigh);

  let pelvisY, pelvisPitch, pelvisRoll, chestPitch, headPitch;
  let prefThighP, prefShinP, prefSpread, prefAnkleP, prefFlat;
  let weakThighP, weakShinP, weakSpread, weakAnkleP, weakFlat;
  let ballChestX, ballChestY, ballChestZ;

  // Starting leg world pitches in GCLb/GCRb (bottom vs top leg)
  const isPrefBottom = (lieSign > 0 && isLeftPref) || (lieSign < 0 && !isLeftPref);
  const startBottomHip = 1.06;
  const startBottomKnee = 1.52;
  const startTopHip = 1.28;
  const startTopKnee = 1.66;
  const startBottomRoll = -lieSign * Math.min(0.62, startInfo.tiltFromFlat * 0.90);
  const startTopRoll = -lieSign * Math.min(0.55, startInfo.tiltFromFlat * 0.72 + 0.04);

  const startPrefHip = isPrefBottom ? startBottomHip : startTopHip;
  const startPrefKnee = isPrefBottom ? startBottomKnee : startTopKnee;
  const startPrefRoll = isPrefBottom ? startBottomRoll : startTopRoll;
  const startWeakHip = isPrefBottom ? startTopHip : startBottomHip;
  const startWeakKnee = isPrefBottom ? startTopKnee : startBottomKnee;
  const startWeakRoll = isPrefBottom ? startTopRoll : startBottomRoll;

  const startPrefThighP = startInfo.pelvisPitch - startPrefHip;
  const startPrefShinP = startPrefThighP + startPrefKnee;
  const startWeakThighP = startInfo.pelvisPitch - startWeakHip;
  const startWeakShinP = startWeakThighP + startWeakKnee;

  // Chest-local ball anchor when clutched snugly by weak arm against chest
  const clutchX = weakSign * (d.chestTopWidth * 0.14);
  const clutchY = 0.05 * d.chestHeight;
  const clutchZ = d.torsoDepth * 0.5 + ballR + 0.075;

  if (t <= t1) {
    // Phase 1: early knee tuck (0..0.14) then roll smoothly onto both knees & forearms over ball (0.08..0.34)
    const uTuck = ss(t / 0.16);
    const uRoll = ss((t - 0.06) / (t1 - 0.06));

    pelvisRoll = mix(startInfo.pelvisRoll, 0, uRoll);
    pelvisPitch = mix(startInfo.pelvisPitch, k1PelvisPitch, uRoll);
    chestPitch = mix(startInfo.chestPitch, k1ChestPitch, uRoll);
    pelvisY = mix(startInfo.pelvisY, k1PelvisY, uRoll);
    headPitch = mix(0.24, -0.78, uRoll);

    // Extra early tuck pulls knees closer to torso before rolling onto them
    const tuckPulse = Math.sin(Math.min(1, t / t1) * Math.PI) * 0.28 * uTuck;
    prefThighP = mix(startPrefThighP, k1ThighP, uRoll) - tuckPulse;
    prefShinP = mix(startPrefShinP, k1ThighP + 1.90, uRoll) + tuckPulse * 0.35;
    prefSpread = mix(startPrefRoll, prefSign * 0.16, uRoll);
    prefAnkleP = mix(0.12, 0.40, uRoll);
    prefFlat = 0;

    weakThighP = mix(startWeakThighP, k1ThighP, uRoll) - tuckPulse;
    weakShinP = mix(startWeakShinP, k1ThighP + 1.90, uRoll) + tuckPulse * 0.35;
    weakSpread = mix(startWeakRoll, weakSign * 0.16, uRoll);
    weakAnkleP = mix(0.12, 0.40, uRoll);
    weakFlat = 0;

    ballChestX = mix(startInfo.chestLocal.x, 0, uRoll);
    ballChestY = mix(startInfo.chestLocal.y, 0.08 * d.chestHeight, uRoll);
    ballChestZ = mix(startInfo.chestLocal.z, d.torsoDepth * 0.5 + ballR + 0.115, uRoll);
  } else if (t <= t2) {
    // Phase 2: strong arm pushes off turf while torso & thighs straighten upright on both knees
    const u = ss((t - t1) / (t2 - t1));

    pelvisRoll = 0;
    pelvisPitch = mix(k1PelvisPitch, k2PelvisPitch, u);
    chestPitch = mix(k1ChestPitch, k2ChestPitch, u);
    headPitch = mix(-0.78, -(k2PelvisPitch + k2ChestPitch), u);

    const thP = mix(k1ThighP, k2ThighP, u);
    const kneeP = mix(1.90, 1.56, u);
    pelvisY =
      kneeGroundY +
      d.thighLength * Math.cos(thP) * Math.cos(0.16) +
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);

    prefThighP = thP;
    prefShinP = thP + kneeP;
    prefSpread = prefSign * 0.16;
    prefAnkleP = mix(0.40, 0.46, u);
    prefFlat = 0;

    weakThighP = thP;
    weakShinP = thP + kneeP;
    weakSpread = weakSign * 0.16;
    weakAnkleP = mix(0.40, 0.46, u);
    weakFlat = 0;

    // Shift ball cleanly into weak-arm chest cradle as strong arm releases to push off turf
    const uClutch = ss(Math.min(1, (t - t1) / 0.14));
    ballChestX = mix(0, clutchX, uClutch);
    ballChestY = mix(0.08 * d.chestHeight, clutchY, uClutch);
    ballChestZ = mix(d.torsoDepth * 0.5 + ballR + 0.115, clutchZ, uClutch);
  } else if (t <= t2b) {
    // Phase 3a: weak knee stays on turf while strong knee lifts & plants strong foot flat ahead (SK-like)
    const u = ss((t - t2) / (t2b - t2));
    const stepArc = Math.sin(u * Math.PI);

    pelvisRoll = 0;
    pelvisPitch = mix(k2PelvisPitch, k2bPelvisPitch, u);
    chestPitch = mix(k2ChestPitch, k2bChestPitch, u);
    headPitch = -(pelvisPitch + chestPitch);

    weakThighP = mix(k2ThighP, k2bWeakThighP, u);
    weakShinP = weakThighP + mix(1.56, 1.58, u);
    weakSpread = weakSign * 0.16;
    weakAnkleP = 0.46;
    weakFlat = 0;

    pelvisY =
      kneeGroundY +
      d.thighLength * Math.cos(weakThighP) * Math.cos(0.16) +
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch);

    // Lift strong knee slightly higher mid-step so foot clears the turf cleanly before planting flat
    prefThighP = mix(k2ThighP, k2bPrefThighP, u) - 0.24 * stepArc;
    prefShinP = mix(k2ThighP + 1.56, k2bPrefShinP, u) + 0.12 * stepArc;
    prefSpread = mix(prefSign * 0.16, prefSign * prefSpreadK2b, u);
    prefAnkleP = mix(0.46, 0.0, u);
    prefFlat = ss(Math.max(0, (u - 0.55) / 0.45));

    ballChestX = clutchX;
    ballChestY = clutchY;
    ballChestZ = clutchZ;
  } else {
    // Phase 3b: push smoothly upright off the planted strong foot (SK -> S style) into GSb(pi)
    const u = ss((t - t2b) / (1 - t2b));
    const leanBell = Math.sin(u * Math.PI);

    pelvisRoll = 0;
    pelvisPitch = mix(k2bPelvisPitch, gsbPelvisPitch, u) + 0.08 * leanBell;
    chestPitch = mix(k2bChestPitch, gsbChestPitch, u) + 0.10 * leanBell;
    headPitch = -(pelvisPitch + chestPitch);

    prefSpread = mix(prefSign * prefSpreadK2b, prefSign * gsbSpread, u);
    prefThighP = mix(k2bPrefThighP, gsbThighP, u);
    prefShinP = mix(k2bPrefShinP, gsbShinP, u);
    prefAnkleP = 0;
    prefFlat = 1.0;

    // Exact planted strong-foot ankle drop keeps strong foot glued to turf while rising
    pelvisY =
      (d.pelvisHeight * 0.5) * Math.cos(pelvisPitch) +
      d.thighLength * Math.cos(prefThighP) * Math.cos(Math.abs(prefSpread)) +
      d.shinLength * Math.cos(prefShinP) * Math.cos(Math.abs(prefSpread)) +
      d.footHeight;

    // Weak leg lifts off turf and steps cleanly alongside strong foot into GSb
    const liftArc = Math.sin(u * Math.PI);
    weakSpread = mix(weakSign * 0.16, weakSign * gsbSpread, u);
    weakThighP = mix(k2bWeakThighP, gsbThighP, u) - 0.18 * liftArc;
    const weakKneeP = mix(1.58, gsbKnee, u) + 0.22 * liftArc * (1 - 0.45 * u);
    weakShinP = weakThighP + weakKneeP;
    weakAnkleP = mix(0.46, 0.0, u);
    weakFlat = ss(Math.max(0, (u - 0.52) / 0.48));

    // Move ball smoothly from weak-arm chest cradle into exact GSb(pi) two-handed hold
    const endChest = gkWorldToChestLocal(
      d, gsbPelvisY, gsbPelvisPitch, 0, gsbChestPitch,
      endHb.x, endHb.y, endHb.z
    );
    ballChestX = mix(clutchX, endChest.x, u);
    ballChestY = mix(clutchY, endChest.y, u);
    ballChestZ = mix(clutchZ, endChest.z, u);
  }

  // Exact world ball coordinates (guaranteeing >= ballR above turf)
  const bwRaw = gkChestLocalToWorld(d, pelvisY, pelvisPitch, pelvisRoll, chestPitch, ballChestX, ballChestY, ballChestZ);
  const bwY = Math.max(ballR + 0.005, bwRaw.y);
  const ballWorld = { x: bwRaw.x, y: bwY, z: bwRaw.z };
  const ballChest = bwY > bwRaw.y + 1e-4
    ? gkWorldToChestLocal(d, pelvisY, pelvisPitch, pelvisRoll, chestPitch, ballWorld.x, ballWorld.y, ballWorld.z)
    : { x: ballChestX, y: ballChestY, z: ballChestZ };

  const prefAnkleLocalZ =
    -(d.pelvisHeight * 0.5) * Math.sin(pelvisPitch) -
    d.thighLength * Math.sin(prefThighP) * Math.cos(Math.abs(prefSpread)) -
    d.shinLength * Math.sin(prefShinP) * Math.cos(Math.abs(prefSpread));

  return {
    pelvisY,
    pelvisPitch,
    pelvisRoll,
    chestPitch,
    headPitch,
    prefHipPitch: pelvisPitch - prefThighP,
    prefKneePitch: Math.max(0.05, prefShinP - prefThighP),
    prefHipRoll: prefSpread,
    prefAnklePitch: prefAnkleP,
    prefFlat,
    prefAnkleLocalZ,
    weakHipPitch: pelvisPitch - weakThighP,
    weakKneePitch: Math.max(0.05, weakShinP - weakThighP),
    weakHipRoll: weakSpread,
    weakAnklePitch: weakAnkleP,
    weakFlat,
    ballWorld,
    ballChest,
    t1,
    t2,
    t2b
  };
}

/**
 * Computes the mannequin-local ball position & hand bounce height for GK hand-bounce poses (GSb / GWb).
 * Ball bounces cleanly onto turf at phi = pi/2 and is cradled in both hands across [pi, 2*pi).
 */
export function computeGkHandBounceBallLocalPos(d, phase = 0) {
  const ballR = Config.ball.radius;
  const legScale = d.hipHeight / REFERENCE_LEG_LENGTH;
  const twoPi = Math.PI * 2;
  const normPhi = ((phase % twoPi) + twoPi) % twoPi;

  const holdY = Math.max(d.hipHeight + 0.14 * legScale, d.hipHeight + d.pelvisHeight * 0.52);
  // Placed cleanly ahead of torso & walking knees across XS-XL physiques
  const ballZ = d.torsoDepth * 0.5 + ballR + 0.30 * legScale;

  let ballY = holdY;
  let handY = holdY;
  if (normPhi < Math.PI) {
    const u = normPhi / Math.PI;
    if (u <= 0.5) {
      const v = u * 2.0; // 0..1 push downward to turf
      ballY = holdY + (ballR - holdY) * (v * v);
      // Hands follow smoothly downward during release (0..0.38), then hover ready
      const pushFollow = Math.sin(Math.min(1, u / 0.45) * Math.PI);
      handY = holdY - 0.14 * legScale * pushFollow;
    } else {
      const v = (u - 0.5) * 2.0; // 0..1 rebound back up into hands
      const easeUp = 1 - (1 - v) * (1 - v);
      ballY = ballR + (holdY - ballR) * easeUp;
      const catchDip = Math.sin(Math.max(0, (u - 0.55) / 0.45) * Math.PI);
      handY = holdY - 0.08 * legScale * catchDip;
    }
  } else {
    const w = (normPhi - Math.PI) / Math.PI;
    const cradleDip = 0.03 * legScale * Math.sin(w * Math.PI);
    ballY = holdY - cradleDip;
    handY = ballY;
  }

  return { x: 0, y: ballY, z: ballZ, holdY, handY };
}

/**
 * Computes the quantized parametric physical profile of any of the 27 GK diving saves
 * (`dir ∈ {L,C,R}`, `height ∈ {H,M,L}`, `reach ∈ {S,M,L}`) given Strength (1..5★), Agility (1..5★),
 * global `Config.goalkeeper.quality`, and body dimensions.
 * Shared across poses.js (kinematics), ball.js (preview), collisions.js (Phase 2), and GK AI (Phase 3).
 */
export function computeGkDiveProfile(
  diveCode,
  strength = 3,
  agility = 3,
  bodyDimensions = null,
  outcome = 'catch',
  preferredFoot = 'right'
) {
  const spec = GK_DIVE_SPECS[diveCode] || GK_DIVE_SPECS.CMS;
  const gkCfg = Config.goalkeeper || {};
  const d = bodyDimensions || computeBodyDimensions(Config.defaultPhysique);

  const strStar = Math.max(1, Math.min(5, Math.round(Number(strength) || 3)));
  const agiStar = Math.max(1, Math.min(5, Math.round(Number(agility) || 3)));
  const strU = (strStar - 1) / 4;
  const agiU = (agiStar - 1) / 4;

  const quality = Math.max(0.50, Math.min(1.50, Number(gkCfg.quality) || 1.0));
  const strMin = gkCfg.strengthReachMinFactor ?? 0.84;
  const strMax = gkCfg.strengthReachMaxFactor ?? 1.16;
  const agiMin = gkCfg.agilitySpeedMinFactor ?? 0.84;
  const agiMax = gkCfg.agilitySpeedMaxFactor ?? 1.18;

  const reachScale = Math.max(0.55, Math.min(1.55, (strMin + strU * (strMax - strMin)) * quality));
  const speedScale = Math.max(0.55, Math.min(1.60, (agiMin + agiU * (agiMax - agiMin)) * quality));
  const hScale = d.totalHeight / 1.80;

  const dirSign = spec.dir === 'L' ? 1 : (spec.dir === 'R' ? -1 : 0);
  const prefSign = preferredFoot === 'left' ? 1 : -1;
  const lieSign = dirSign !== 0 ? dirSign : prefSign;
  const targetPose = getGkDiveTargetPose(spec.code, outcome, preferredFoot);

  // Base travel distance (m) before strength/quality/height scaling:
  //   - Lateral L/R: displacement along ±X (pelvis center travel; arms add ~1.15m lateral reach on top!)
  //   - Center C:    forward displacement along +Z (facing direction)
  const lateralDistTable = {
    S: { H: 0.48, M: 0.52, L: 0.68 },
    M: { H: 1.32, M: 1.42, L: 1.35 },
    L: { H: 2.28, M: 2.38, L: 2.22 }
  };
  const centerDistTable = {
    S: { H: 0.22, M: 0.20, L: 0.30 },
    M: { H: 0.92, M: 0.96, L: 1.15 },
    L: { H: 1.85, M: 1.95, L: 2.10 }
  };
  const baseTravel = spec.dir === 'C'
    ? centerDistTable[spec.reach][spec.height]
    : lateralDistTable[spec.reach][spec.height];
  const travelDist = baseTravel * reachScale * hScale;

  // Base time to peak hand extension (s) & touchdown/settle time (s), divided by agility*quality speedScale
  const contactTimeTable = {
    S: { H: 0.26, M: 0.22, L: 0.26 },
    M: { H: 0.36, M: 0.34, L: 0.34 },
    L: { H: 0.46, M: 0.44, L: 0.44 }
  };
  const contactTime = contactTimeTable[spec.reach][spec.height] / speedScale;

  let landTime;
  let duration;
  if (spec.isStandingSave) {
    // Standing saves finish upright in GSb (catch) or GKS (parry) with identical timing
    landTime = (spec.reach === 'S' ? 0.66 : 0.78) / Math.sqrt(speedScale);
    duration = landTime;
  } else {
    // Ground saves share IDENTICAL contactTime and landTime between catch (-> GCLb/GCRb) and parry (-> GKS)
    const settleExtra = spec.reach === 'S' ? 0.56 : (spec.reach === 'M' ? 0.64 : 0.72);
    landTime = contactTime + settleExtra / Math.sqrt(speedScale);
    duration = outcome === 'parry'
      ? landTime + 0.68 / Math.sqrt(speedScale) // athletic scramble rise from side into GKS
      : landTime;
  }

  // Target pelvis height & world hand height at peak extension
  const standPelvisY = d.thighLength + d.shinLength + d.footHeight + d.pelvisHeight * 0.5;
  const curledInfo = computeGkCurledBallLocalPos(d, lieSign, 0);
  let peakPelvisY;
  let handTargetY;

  if (spec.isStandingSave) {
    if (spec.height === 'H') {
      const hop = (spec.dir === 'C' ? 0.36 : 0.28) * Math.min(1.28, reachScale) * hScale;
      peakPelvisY = standPelvisY + hop;
      handTargetY = d.totalHeight + hop + d.upperArmLength * 0.65;
    } else if (spec.height === 'M') {
      peakPelvisY = standPelvisY - 0.10 * hScale;
      handTargetY = d.hipHeight + d.chestHeight * 0.55;
    } else {
      // CLS: low bent-knee scoop right above turf
      peakPelvisY = standPelvisY * 0.56;
      handTargetY = Config.ball.radius + 0.10;
    }
  } else if (spec.dir === 'C') {
    // Forward dives (CHL, CML, CLM, CLL)
    if (spec.height === 'H') {
      peakPelvisY = standPelvisY + 0.20 * Math.min(1.25, reachScale) * hScale;
      handTargetY = d.totalHeight * 1.10;
    } else if (spec.height === 'M') {
      peakPelvisY = standPelvisY * 0.86;
      handTargetY = d.hipHeight * 1.18;
    } else {
      peakPelvisY = Math.max(curledInfo.pelvisY + 0.10, standPelvisY * 0.44);
      handTargetY = Config.ball.radius + 0.12;
    }
  } else {
    // Lateral ground dives (L/R x M/L reach + LLS/RLS)
    const reachBoost = spec.reach === 'L' ? 0.14 : (spec.reach === 'M' ? 0.06 : 0.0);
    if (spec.height === 'H') {
      peakPelvisY = (standPelvisY + (0.28 + reachBoost) * Math.min(1.25, reachScale) * hScale);
      handTargetY = Math.min(2.42 * hScale, peakPelvisY + 0.72 * hScale);
    } else if (spec.height === 'M') {
      peakPelvisY = standPelvisY * (0.90 + reachBoost * 0.45);
      handTargetY = peakPelvisY + 0.12 * hScale;
    } else {
      peakPelvisY = Math.max(curledInfo.pelvisY + 0.08, standPelvisY * 0.42);
      handTargetY = Config.ball.radius + 0.11;
    }
  }

  return {
    code: spec.code,
    dir: spec.dir,
    height: spec.height,
    reach: spec.reach,
    dirSign,
    lieSign,
    isStandingSave: spec.isStandingSave,
    isGroundSave: spec.isGroundSave,
    outcome,
    targetPose,
    strength: strStar,
    agility: agiStar,
    quality,
    reachScale,
    speedScale,
    travelDist,
    contactTime,
    landTime,
    duration,
    contactT: duration > 0 ? contactTime / duration : 0.4,
    landT: duration > 0 ? landTime / duration : 1.0,
    peakPelvisY,
    handTargetY
  };
}

/**
 * Computes the mannequin-local 3D hand-contact ball center at peak extension (`t = contactT`)
 * for a given GK dive profile (shared by poses.js, ball.js, and check-ball-penetration.mjs).
 */
export function computeGkDiveHandLocalAtContact(d, profile) {
  const ballR = Config.ball.radius;
  const hScale = d.totalHeight / 1.80;
  const armReach = d.pelvisHeight * 0.5 + d.chestHeight + d.upperArmLength + d.forearmLength * 0.72;

  if (profile.isStandingSave) {
    if (profile.dir === 'C') {
      if (profile.height === 'H') {
        return { x: 0, y: profile.handTargetY, z: d.torsoDepth * 0.5 + ballR + 0.24 * hScale };
      }
      if (profile.height === 'M') {
        return { x: 0, y: profile.handTargetY, z: d.torsoDepth * 0.5 + ballR + 0.42 * hScale + 0.04 };
      }
      // CLS
      return { x: 0, y: Math.max(ballR + 0.04, profile.handTargetY), z: d.torsoDepth * 0.5 + ballR + 0.38 * hScale };
    }
    // LHS / LMS / RHS / RMS
    const sideX = profile.dirSign * (d.shoulderOffset + 0.44 * hScale);
    const fwdZ = d.torsoDepth * 0.5 + ballR + 0.28 * hScale;
    return { x: sideX, y: profile.handTargetY, z: fwdZ };
  }

  if (profile.dir === 'C') {
    // Forward dive (CHL, CML, CLM, CLL): hands stretched far ahead along +Z
    const fwdZ = armReach * 0.88 + ballR + 0.06;
    return { x: 0, y: Math.max(ballR + 0.05, profile.handTargetY), z: fwdZ };
  }

  // Lateral ground dive (L/R): hands stretched far outward along dirSign * X
  const rollAng = profile.height === 'H' ? 1.18 : (profile.height === 'M' ? 1.48 : 1.56);
  const sideX = profile.dirSign * (armReach * Math.sin(rollAng) * 0.92 + ballR + 0.05);
  const handY = Math.max(ballR + 0.05, profile.peakPelvisY + armReach * Math.cos(rollAng) * 0.82);
  const fwdZ = d.torsoDepth * 0.5 + ballR + 0.24 * hScale;
  return { x: sideX, y: handY, z: fwdZ };
}

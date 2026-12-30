import { Config } from '../config.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const POSE_GRAPH_VIEWBOX = { width: 424, height: 436 };
const POSE_GRAPH_NODE_RADIUS = 13;

const POSE_GRAPH_NODE_POSITIONS = {
  standingWide:         { x: 26,  y: 20 },
  standingKneeling:     { x: 144, y: 20 },
  groundFront:          { x: 26,  y: 74 },
  groundBack:           { x: 26,  y: 242 },
  standing:             { x: 200, y: 74 },
  walking:              { x: 200, y: 162 },
  walkingLeft:          { x: 96,  y: 126 },
  walkingBack:          { x: 76,  y: 170 },
  walkingRight:         { x: 124, y: 206 },
  jogging:              { x: 200, y: 288 },
  joggingLeft:          { x: 96,  y: 256 },
  joggingBack:          { x: 76,  y: 300 },
  joggingRight:         { x: 124, y: 336 },
  running:              { x: 200, y: 382 },
  runningCall:          { x: 112, y: 406 },
  standingControlBall:  { x: 286, y: 20 },
  standingJugglingBall: { x: 364, y: 20 },
  standingBall:         { x: 352, y: 74 },
  walkingBall:          { x: 352, y: 162 },
  joggingBall:          { x: 352, y: 288 },
  runningBall:          { x: 352, y: 382 }
};

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function getTransitionVariants(transitionConfig) {
  if (!transitionConfig) return [];

  if (
    (transitionConfig.customCurve === 'releaseBall' ||
      transitionConfig.customCurve === 'firstTouchKick' ||
      transitionConfig.customCurve === 'firstTouchRunKick') &&
    transitionConfig.speeds
  ) {
    const seen = new Set();
    const result = [];
    for (const [speedKey, speedCfg] of Object.entries(transitionConfig.speeds)) {
      const kickType = speedCfg.kickType || speedKey;
      if (seen.has(kickType)) continue;
      seen.add(kickType);
      result.push({
        id: kickType,
        label: speedCfg.code || kickType,
        title: speedCfg.title || kickType,
        options: { kickSpeed: speedKey }
      });
    }
    if (transitionConfig.tackleVariant) {
      result.push({
        id: 'tackle',
        label: transitionConfig.tackleVariant.code || 'TK',
        title: transitionConfig.tackleVariant.label || 'Standing Tackle',
        options: { variant: 'tackle' }
      });
    }
    if (transitionConfig.stumbleVariant) {
      result.push({
        id: 'stumble',
        label: transitionConfig.stumbleVariant.code || 'ST',
        title: transitionConfig.stumbleVariant.label || 'Stumble',
        options: { variant: 'stumble' }
      });
    }
    if (transitionConfig.hopVariant) {
      result.push({
        id: 'hop',
        label: transitionConfig.hopVariant.code || 'HP',
        title: transitionConfig.hopVariant.label || 'Hurdle Hop',
        options: { variant: 'hop' }
      });
    }
    return result;
  }

  if (transitionConfig.customCurve === 'hurdleHop') {
    return [
      {
        id: 'hop',
        label: 'HP',
        title: 'Hurdle Hop',
        options: { variant: 'hop' }
      }
    ];
  }

  if (transitionConfig.stumbleVariant && !transitionConfig.variants) {
    return [
      {
        id: 'gait',
        label: 'Stop',
        title: 'Brake to Stand',
        options: {}
      },
      {
        id: 'stumble',
        label: transitionConfig.stumbleVariant.code || 'ST',
        title: transitionConfig.stumbleVariant.label || 'Stumble',
        options: { variant: 'stumble' }
      }
    ];
  }

  if (transitionConfig.tackleVariant && !transitionConfig.variants) {
    return [
      {
        id: 'gait',
        label: 'Dec',
        title: 'Decelerate to Walk',
        options: {}
      },
      {
        id: 'tackle',
        label: transitionConfig.tackleVariant.code || 'TK',
        title: transitionConfig.tackleVariant.label || 'Standing Tackle',
        options: { variant: 'tackle' }
      }
    ];
  }

  if (transitionConfig.variants) {
    return Object.entries(transitionConfig.variants).map(([variantKey, variantCfg]) => ({
      id: variantKey,
      label: variantCfg?.code || variantKey,
      title: variantCfg?.label || variantKey,
      options: { variant: variantKey }
    }));
  }

  return [];
}

function evalQuadBezier(p0, ctrl, p1, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * ctrl.x + t * t * p1.x,
    y: u * u * p0.y + 2 * u * t * ctrl.y + t * t * p1.y
  };
}

function evalCubicBezier(p0, c1, c2, p1, t) {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0.x + 3 * u2 * t * c1.x + 3 * u * t2 * c2.x + t2 * t * p1.x,
    y: u2 * u * p0.y + 3 * u2 * t * c1.y + 3 * u * t2 * c2.y + t2 * t * p1.y
  };
}

/**
 * Interactive SVG pose-transition graph for the Poses tab.
 * Renders poses as clickable nodes and transitions as directed edges,
 * showing one label per variant only when a transition has 2+ variants.
 */
export class PoseGraphView {
  constructor(mannequin, { onSelectPose }) {
    this.mannequin = mannequin;
    this.onSelectPose = onSelectPose;

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'pt-0.5';

    this.nodePositions = this.#computeNodePositions();
    this.nodeElements = new Map();
    this.edgeElements = new Map();

    this.#buildSvg();
  }

  #computeNodePositions() {
    const positions = {};
    const poseKeys = Object.keys(Config.poses);
    let extraIdx = 0;

    for (const key of poseKeys) {
      if (POSE_GRAPH_NODE_POSITIONS[key]) {
        positions[key] = { ...POSE_GRAPH_NODE_POSITIONS[key] };
      } else {
        positions[key] = {
          x: 34 + (extraIdx % 5) * 54,
          y: POSE_GRAPH_VIEWBOX.height - 18 - Math.floor(extraIdx / 5) * 32
        };
        extraIdx++;
      }
    }
    return positions;
  }

  #buildSvg() {
    const { width, height } = POSE_GRAPH_VIEWBOX;
    const svg = createSvgElement('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'w-full h-auto block select-none rounded-md bg-white/80 border border-slate-200/70'
    });

    const defs = createSvgElement('defs');
    const markerSpecs = [
      { id: 'pg-arrow-muted', fill: '#cbd5e1' },
      { id: 'pg-arrow-ready', fill: '#475569' },
      { id: 'pg-arrow-active', fill: '#e11d48' }
    ];
    for (const spec of markerSpecs) {
      const marker = createSvgElement('marker', {
        id: spec.id,
        viewBox: '0 0 8 8',
        refX: '6.8',
        refY: '4',
        markerWidth: '5.5',
        markerHeight: '5.5',
        orient: 'auto-start-reverse'
      });
      marker.appendChild(createSvgElement('path', { d: 'M 0 1 L 7.2 4 L 0 7 z', fill: spec.fill }));
      defs.appendChild(marker);
    }
    svg.appendChild(defs);

    this.mutedEdgesLayer = createSvgElement('g');
    this.readyEdgesLayer = createSvgElement('g');
    this.activeEdgeLayer = createSvgElement('g');
    this.nodesLayer = createSvgElement('g');

    svg.appendChild(this.mutedEdgesLayer);
    svg.appendChild(this.readyEdgesLayer);
    svg.appendChild(this.activeEdgeLayer);
    svg.appendChild(this.nodesLayer);

    this.#buildEdges();
    this.#buildNodes();

    this.rootEl.appendChild(svg);
  }

  #computeEdgeGeometry(fromKey, toKey, hasReverse) {
    const p1 = this.nodePositions[fromKey];
    const p2 = this.nodePositions[toKey];

    // Self-loops (S->S above S; W->W & J->J lower-right; R->R below R; Sb/Wb/Jb/Rb->self on right)
    if (fromKey === toKey) {
      const r = POSE_GRAPH_NODE_RADIUS;
      let start, end, c1, c2;
      if (fromKey.endsWith('Ball')) {
        start = { x: p1.x + r * 0.88, y: p1.y - r * 0.50 };
        end = { x: p1.x + r * 0.96, y: p1.y + r * 0.54 };
        c1 = { x: p1.x + 56, y: p1.y - 24 };
        c2 = { x: p1.x + 56, y: p1.y + 24 };
      } else if (fromKey === 'walking' || fromKey === 'jogging') {
        start = { x: p1.x + r * 0.94, y: p1.y + r * 0.35 };
        end = { x: p1.x + r * 0.35, y: p1.y + r * 1.08 };
        c1 = { x: p1.x + 76, y: p1.y + 14 };
        c2 = { x: p1.x + 30, y: p1.y + 78 };
      } else if (fromKey === 'running') {
        start = { x: p1.x - r * 0.62, y: p1.y + r * 0.85 };
        end = { x: p1.x + r * 0.62, y: p1.y + r * 1.02 };
        c1 = { x: p1.x - 58, y: p1.y + 54 };
        c2 = { x: p1.x + 58, y: p1.y + 54 };
      } else {
        start = { x: p1.x - r * 0.62, y: p1.y - r * 0.85 };
        end = { x: p1.x + r * 0.62, y: p1.y - r * 1.02 };
        c1 = { x: p1.x - 68, y: p1.y - 56 };
        c2 = { x: p1.x + 68, y: p1.y - 56 };
      }
      return {
        isCubic: true,
        start,
        c1,
        c2,
        end,
        dStr: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`
      };
    }

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const midX = (p1.x + p2.x) * 0.5;
    const midY = (p1.y + p2.y) * 0.5;

    let ctrl;
    // Vertical skip edges curve outward around intermediate locomotion nodes
    if ((fromKey === 'standing' && toKey === 'running') || (fromKey === 'running' && toKey === 'standing')) {
      const outwardX = fromKey === 'standing' ? 246 : 254;
      ctrl = { x: outwardX, y: midY };
    } else if ((fromKey === 'standing' && toKey === 'jogging') || (fromKey === 'jogging' && toKey === 'standing')) {
      const outwardX = fromKey === 'standing' ? 232 : 240;
      ctrl = { x: outwardX, y: midY };
    } else if ((fromKey === 'walking' && toKey === 'running') || (fromKey === 'running' && toKey === 'walking')) {
      const outwardX = fromKey === 'walking' ? 232 : 240;
      ctrl = { x: outwardX, y: midY };
    } else if ((fromKey === 'standingBall' && toKey === 'runningBall') || (fromKey === 'runningBall' && toKey === 'standingBall')) {
      const outwardX = fromKey === 'standingBall' ? 386 : 394;
      ctrl = { x: outwardX, y: midY };
    } else if ((fromKey === 'standingBall' && toKey === 'joggingBall') || (fromKey === 'joggingBall' && toKey === 'standingBall')) {
      const outwardX = fromKey === 'standingBall' ? 378 : 386;
      ctrl = { x: outwardX, y: midY };
    } else if ((fromKey === 'walkingBall' && toKey === 'runningBall') || (fromKey === 'runningBall' && toKey === 'walkingBall')) {
      const outwardX = fromKey === 'walkingBall' ? 378 : 386;
      ctrl = { x: outwardX, y: midY };
    } else if (Math.abs(dy) < 5 && Math.abs(dx) > 100) {
      // Horizontal cross-group pairs (S<->Sb, W<->Wb, J<->Jb, R<->Rb)
      const offset = hasReverse ? -22 : 0;
      ctrl = { x: midX + nx * offset, y: midY + ny * offset };
    } else if (Math.abs(dx) < 5) {
      // Adjacent vertical pairs (S<->W, W<->J, J<->R, Sb<->Wb, Wb<->Jb, Jb<->Rb)
      const offset = hasReverse ? -10 : 0;
      ctrl = { x: midX + nx * offset, y: midY + ny * offset };
    } else if (fromKey === 'running' && toKey === 'standingBall') {
      ctrl = { x: midX - 28, y: midY - 12 };
    } else if (fromKey === 'runningBall' && toKey === 'standing') {
      ctrl = { x: midX + 28, y: midY - 12 };
    } else if (fromKey === 'jogging' && toKey === 'standingBall') {
      ctrl = { x: midX - 18, y: midY - 10 };
    } else if (fromKey === 'joggingBall' && toKey === 'standing') {
      ctrl = { x: midX + 18, y: midY - 10 };
    } else if (fromKey === 'walking' && toKey === 'standingBall') {
      ctrl = { x: midX - 10, y: midY - 10 };
    } else if (fromKey === 'walkingBall' && toKey === 'standing') {
      ctrl = { x: midX + 10, y: midY - 10 };
    } else if (fromKey === 'joggingBall' && toKey === 'walking') {
      ctrl = { x: midX + 8, y: midY + 10 };
    } else if (fromKey === 'runningBall' && toKey === 'jogging') {
      ctrl = { x: midX + 8, y: midY + 10 };
    } else if (fromKey === 'runningBall' && toKey === 'walking') {
      ctrl = { x: midX + 12, y: midY + 14 };
    } else if (fromKey === 'standing' && toKey === 'groundBack') {
      ctrl = { x: 146, y: 84 };
    } else if (fromKey === 'walking' && toKey === 'groundBack') {
      ctrl = { x: 164, y: 226 };
    } else if (fromKey === 'jogging' && toKey === 'groundBack') {
      ctrl = { x: 158, y: 226 };
    } else if (fromKey === 'running' && toKey === 'groundBack') {
      ctrl = { x: 152, y: 374 };
    } else if (fromKey === 'jogging' && toKey === 'groundFront') {
      ctrl = { x: midX - 12, y: midY - 4 };
    } else if (fromKey === 'groundFront' && toKey === 'jogging') {
      ctrl = { x: midX + 8, y: midY + 4 };
    } else if (fromKey === 'running' && toKey === 'groundFront') {
      ctrl = { x: midX - 18, y: midY - 4 };
    } else if (fromKey === 'standingBall' && toKey === 'groundFront') {
      ctrl = { x: 200, y: 34 };
    } else if (fromKey === 'standingBall' && toKey === 'groundBack') {
      ctrl = { x: 215, y: 132 };
    } else if (fromKey === 'standingControlBall' && toKey === 'groundFront') {
      ctrl = { x: 170, y: 30 };
    } else if (fromKey === 'standingJugglingBall' && toKey === 'groundFront') {
      ctrl = { x: 210, y: 4 };
    } else if (fromKey === 'standingControlBall' && toKey === 'groundBack') {
      ctrl = { x: 185, y: 112 };
    } else if (fromKey === 'standingJugglingBall' && toKey === 'groundBack') {
      ctrl = { x: 245, y: 140 };
    } else if (fromKey === 'walkingBall' && toKey === 'groundFront') {
      ctrl = { x: 210, y: 105 };
    } else if (fromKey === 'walkingBall' && toKey === 'groundBack') {
      ctrl = { x: 200, y: 215 };
    } else if (fromKey === 'joggingBall' && toKey === 'groundFront') {
      ctrl = { x: 215, y: 148 };
    } else if (fromKey === 'joggingBall' && toKey === 'groundBack') {
      ctrl = { x: 200, y: 280 };
    } else if (fromKey === 'runningBall' && toKey === 'groundFront') {
      ctrl = { x: 220, y: 185 };
    } else if (fromKey === 'runningBall' && toKey === 'groundBack') {
      ctrl = { x: 200, y: 350 };
    } else if (hasReverse) {
      ctrl = { x: midX + nx * -11, y: midY + ny * -11 };
    } else {
      ctrl = { x: midX, y: midY };
    }

    // Trim curve endpoints to node rims along initial/final tangents
    const startDx = ctrl.x - p1.x;
    const startDy = ctrl.y - p1.y;
    const startLen = Math.hypot(startDx, startDy) || 1;
    const endDx = p2.x - ctrl.x;
    const endDy = p2.y - ctrl.y;
    const endLen = Math.hypot(endDx, endDy) || 1;

    const start = {
      x: p1.x + (startDx / startLen) * (POSE_GRAPH_NODE_RADIUS + 1.5),
      y: p1.y + (startDy / startLen) * (POSE_GRAPH_NODE_RADIUS + 1.5)
    };
    const end = {
      x: p2.x - (endDx / endLen) * (POSE_GRAPH_NODE_RADIUS + 3.5),
      y: p2.y - (endDy / endLen) * (POSE_GRAPH_NODE_RADIUS + 3.5)
    };

    return {
      isCubic: false,
      start,
      ctrl,
      end,
      dStr: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`
    };
  }

  #getVariantLabelTs(fromKey, toKey, count) {
    if (fromKey === toKey && count === 1) {
      return [0.50];
    }
    if (fromKey === toKey && count === 6) {
      return [0.11, 0.27, 0.42, 0.58, 0.73, 0.89];
    }
    if (fromKey === toKey && count === 5) {
      return [0.14, 0.32, 0.50, 0.68, 0.86];
    }
    if (fromKey === toKey && count === 4) {
      return [0.16, 0.39, 0.62, 0.84];
    }
    if (fromKey === toKey && count === 3) {
      if (fromKey === 'walking') return [0.22, 0.50, 0.78];
      return [0.22, 0.50, 0.78];
    }
    if (count === 2) {
      if (fromKey === 'walking' && toKey === 'standingBall') return [0.24, 0.42];
      if (fromKey === 'jogging' && toKey === 'standingBall') return [0.22, 0.38];
      if (fromKey === 'running' && toKey === 'standingBall') return [0.20, 0.35];
      if (fromKey === 'standing' && toKey === 'groundBack') return [0.20, 0.38];
      if (fromKey === 'walking' && toKey === 'groundBack') return [0.22, 0.44];
      if (fromKey === 'jogging' && toKey === 'groundBack') return [0.20, 0.40];
      if (fromKey === 'running' && toKey === 'groundBack') return [0.18, 0.36];
      return [0.35, 0.65];
    }
    if (count === 3) {
      if (fromKey === 'walkingBall' && toKey === 'standing') return [0.18, 0.33, 0.48];
      if (fromKey === 'joggingBall' && toKey === 'standing') return [0.17, 0.31, 0.45];
      if (fromKey === 'joggingBall' && toKey === 'walking') return [0.24, 0.48, 0.72];
      if (fromKey === 'runningBall' && toKey === 'standing') return [0.15, 0.27, 0.39];
      if (fromKey === 'runningBall' && toKey === 'walking') return [0.22, 0.44, 0.66];
      if (fromKey === 'runningBall' && toKey === 'jogging') return [0.24, 0.48, 0.72];
      return [0.23, 0.50, 0.77];
    }
    return Array.from({ length: count }, (_, idx) => (idx + 1) / (count + 1));
  }

  #buildEdges() {
    const entries = Object.entries(Config.transitions);

    for (const [key, transitionConfig] of entries) {
      const [fromKey, toKey] = key.split('->');
      if (!this.nodePositions[fromKey] || !this.nodePositions[toKey]) continue;

      const hasReverse = Boolean(Config.transitions[`${toKey}->${fromKey}`]);
      const geom = this.#computeEdgeGeometry(fromKey, toKey, hasReverse);
      const variants = getTransitionVariants(transitionConfig);
      const showVariantLabels = variants.length >= 2 || (fromKey === toKey && variants.length === 1);

      const group = createSvgElement('g', { 'data-edge': key });
      const dStr = geom.dStr;

      // Invisible wider hit path for easier clicking on outgoing edges
      const hitPath = createSvgElement('path', {
        d: dStr,
        fill: 'none',
        stroke: 'transparent',
        'stroke-width': '9'
      });
      const hitTitle = createSvgElement('title');
      hitTitle.textContent = `${Config.poses[fromKey]?.label || fromKey} → ${Config.poses[toKey]?.label || toKey}`;
      hitPath.appendChild(hitTitle);

      const path = createSvgElement('path', {
        d: dStr,
        fill: 'none',
        stroke: '#cbd5e1',
        'stroke-width': '1.2',
        'marker-end': 'url(#pg-arrow-muted)'
      });

      hitPath.addEventListener('click', () => {
        if (this.mannequin.poseController.currentPose === fromKey && this.mannequin.poseController.canTransitionTo(toKey)) {
          this.onSelectPose?.(toKey, null);
        }
      });

      group.appendChild(path);
      group.appendChild(hitPath);

      const variantItems = [];
      if (showVariantLabels) {
        const ts = this.#getVariantLabelTs(fromKey, toKey, variants.length);
        variants.forEach((variant, idx) => {
          const pt = geom.isCubic
            ? evalCubicBezier(geom.start, geom.c1, geom.c2, geom.end, ts[idx])
            : evalQuadBezier(geom.start, geom.ctrl, geom.end, ts[idx]);
          const pillW = Math.max(15, variant.label.length * 4.5 + 4.5);
          const pillH = 10.5;

          const vGroup = createSvgElement('g', {
            transform: `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`
          });
          const vTitle = createSvgElement('title');
          vTitle.textContent = `${Config.poses[fromKey]?.label || fromKey} → ${Config.poses[toKey]?.label || toKey} (${variant.label}: ${variant.title || variant.id})`;
          vGroup.appendChild(vTitle);

          const bg = createSvgElement('rect', {
            x: (-pillW * 0.5).toFixed(1),
            y: (-pillH * 0.5).toFixed(1),
            width: pillW.toFixed(1),
            height: pillH.toFixed(1),
            rx: '3',
            fill: '#ffffff',
            stroke: '#cbd5e1',
            'stroke-width': '0.75'
          });
          const label = createSvgElement('text', {
            x: '0',
            y: '0.4',
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
            'font-size': '6.5',
            'font-weight': '600',
            fill: '#475569'
          });
          label.textContent = variant.label;

          vGroup.appendChild(bg);
          vGroup.appendChild(label);

          vGroup.addEventListener('click', (evt) => {
            evt.stopPropagation();
            if (this.mannequin.poseController.currentPose === fromKey && this.mannequin.poseController.canTransitionTo(toKey)) {
              this.onSelectPose?.(toKey, variant.options);
            }
          });

          group.appendChild(vGroup);
          variantItems.push({ variant, group: vGroup, bg, label });
        });
      }

      this.mutedEdgesLayer.appendChild(group);
      this.edgeElements.set(key, {
        key,
        fromKey,
        toKey,
        group,
        path,
        hitPath,
        variantItems
      });
    }
  }

  #buildNodes() {
    for (const [poseKey, pos] of Object.entries(this.nodePositions)) {
      const poseCfg = Config.poses[poseKey];
      if (!poseCfg) continue;

      const group = createSvgElement('g', {
        transform: `translate(${pos.x}, ${pos.y})`,
        'data-node': poseKey
      });

      const title = createSvgElement('title');
      title.textContent = `${poseCfg.label} — ${poseCfg.title}`;
      group.appendChild(title);

      const circle = createSvgElement('circle', {
        r: POSE_GRAPH_NODE_RADIUS,
        fill: '#e2e8f0',
        stroke: '#94a3b8',
        'stroke-width': '1.2'
      });

      const text = createSvgElement('text', {
        x: '0',
        y: '0.5',
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        'font-size': poseCfg.label.length >= 3 ? '7.5' : '9',
        'font-weight': '700',
        fill: '#334155'
      });
      text.textContent = poseCfg.label;

      group.appendChild(circle);
      group.appendChild(text);

      group.addEventListener('click', () => {
        this.onSelectPose?.(poseKey, null);
      });

      this.nodesLayer.appendChild(group);
      this.nodeElements.set(poseKey, { group, circle, text });
    }
  }

  update(stateSummary) {
    if (!stateSummary || !this.mannequin) return;

    const controller = this.mannequin.poseController;
    const isTransitioning = stateSummary.status === 'transitioning';
    const activeTransition = controller.transition;
    const activeEdgeKey = isTransitioning ? `${stateSummary.fromPose}->${stateSummary.toPose}` : null;
    const activeVariantId = activeTransition
      ? (activeTransition.kickType || activeTransition.variant || (activeTransition.customCurve === 'shiftGait' ? 'gait' : null))
      : null;

    // Update edges and layer order so outgoing/active edges sit cleanly above muted ones
    for (const edge of this.edgeElements.values()) {
      const isExecuting = edge.key === activeEdgeKey;
      const isOutgoing = !isTransitioning && edge.fromKey === stateSummary.activePose;

      if (isExecuting) {
        this.activeEdgeLayer.appendChild(edge.group);
        edge.path.setAttribute('stroke', '#e11d48');
        edge.path.setAttribute('stroke-width', '2.0');
        edge.path.setAttribute('opacity', '1');
        edge.path.setAttribute('marker-end', 'url(#pg-arrow-active)');
        edge.hitPath.style.cursor = 'default';

        for (const item of edge.variantItems) {
          const isChosen = activeVariantId && item.variant.id === activeVariantId;
          item.group.setAttribute('opacity', isChosen ? '1' : '0.45');
          item.group.style.cursor = 'default';
          item.bg.setAttribute('fill', isChosen ? '#fef3c7' : '#ffffff');
          item.bg.setAttribute('stroke', isChosen ? '#d97706' : '#cbd5e1');
          item.label.setAttribute('fill', isChosen ? '#92400e' : '#64748b');
        }
      } else if (isOutgoing) {
        this.readyEdgesLayer.appendChild(edge.group);
        edge.path.setAttribute('stroke', '#475569');
        edge.path.setAttribute('stroke-width', '1.45');
        edge.path.setAttribute('opacity', '0.92');
        edge.path.setAttribute('marker-end', 'url(#pg-arrow-ready)');
        edge.hitPath.style.cursor = 'pointer';

        for (const item of edge.variantItems) {
          item.group.setAttribute('opacity', '1');
          item.group.style.cursor = 'pointer';
          item.bg.setAttribute('fill', '#f8fafc');
          item.bg.setAttribute('stroke', '#64748b');
          item.label.setAttribute('fill', '#1e293b');
        }
      } else {
        this.mutedEdgesLayer.appendChild(edge.group);
        edge.path.setAttribute('stroke', '#cbd5e1');
        edge.path.setAttribute('stroke-width', '1.0');
        edge.path.setAttribute('opacity', '0.55');
        edge.path.setAttribute('marker-end', 'url(#pg-arrow-muted)');
        edge.hitPath.style.cursor = 'default';

        for (const item of edge.variantItems) {
          item.group.setAttribute('opacity', '0.28');
          item.group.style.cursor = 'default';
          item.bg.setAttribute('fill', '#ffffff');
          item.bg.setAttribute('stroke', '#cbd5e1');
          item.label.setAttribute('fill', '#64748b');
        }
      }
    }

    // Update node styles matching the Pose buttons above
    for (const [poseKey, node] of this.nodeElements.entries()) {
      if (!isTransitioning) {
        if (poseKey === stateSummary.activePose) {
          node.circle.setAttribute('fill', '#059669');
          node.circle.setAttribute('stroke', '#047857');
          node.circle.setAttribute('stroke-width', '1.8');
          node.text.setAttribute('fill', '#ffffff');
          node.group.setAttribute('opacity', '1');
          node.group.style.cursor = 'pointer';
        } else if (controller.canTransitionTo(poseKey)) {
          node.circle.setAttribute('fill', '#e2e8f0');
          node.circle.setAttribute('stroke', '#64748b');
          node.circle.setAttribute('stroke-width', '1.3');
          node.text.setAttribute('fill', '#1e293b');
          node.group.setAttribute('opacity', '1');
          node.group.style.cursor = 'pointer';
        } else if (controller.canJumpInPlayground(poseKey)) {
          node.circle.setAttribute('fill', '#eff6ff');
          node.circle.setAttribute('stroke', '#93c5fd');
          node.circle.setAttribute('stroke-width', '1.3');
          node.text.setAttribute('fill', '#1d4ed8');
          node.group.setAttribute('opacity', '1');
          node.group.style.cursor = 'pointer';
        } else {
          node.circle.setAttribute('fill', '#f1f5f9');
          node.circle.setAttribute('stroke', '#cbd5e1');
          node.circle.setAttribute('stroke-width', '1.1');
          node.text.setAttribute('fill', '#94a3b8');
          node.group.setAttribute('opacity', '0.5');
          node.group.style.cursor = 'not-allowed';
        }
      } else {
        node.group.style.cursor = 'not-allowed';
        if (poseKey === stateSummary.fromPose && poseKey === stateSummary.toPose) {
          node.circle.setAttribute('fill', '#e11d48');
          node.circle.setAttribute('stroke', '#fbbf24');
          node.circle.setAttribute('stroke-width', '2.2');
          node.text.setAttribute('fill', '#ffffff');
          node.group.setAttribute('opacity', '1');
        } else if (poseKey === stateSummary.fromPose) {
          node.circle.setAttribute('fill', '#e11d48');
          node.circle.setAttribute('stroke', '#be123c');
          node.circle.setAttribute('stroke-width', '1.8');
          node.text.setAttribute('fill', '#ffffff');
          node.group.setAttribute('opacity', '1');
        } else if (poseKey === stateSummary.toPose) {
          node.circle.setAttribute('fill', '#fbbf24');
          node.circle.setAttribute('stroke', '#d97706');
          node.circle.setAttribute('stroke-width', '1.8');
          node.text.setAttribute('fill', '#0f172a');
          node.group.setAttribute('opacity', '1');
        } else {
          node.circle.setAttribute('fill', '#f1f5f9');
          node.circle.setAttribute('stroke', '#cbd5e1');
          node.circle.setAttribute('stroke-width', '1.1');
          node.text.setAttribute('fill', '#94a3b8');
          node.group.setAttribute('opacity', '0.45');
        }
      }
    }
  }
}

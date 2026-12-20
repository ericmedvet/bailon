import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Config } from './config.js';

/**
 * Minimalist Three.js renderer with 20m x 12m field and ~45-degree full-pitch overhead view.
 */
export class SceneRenderer {
  constructor(container = document.body) {
    this.container = container || document.body;
    const { width, height } = this.#getViewportSize();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(Config.colors.background);
    this.scene.fog = new THREE.Fog(Config.colors.background, 32, 68);

    this.camera = new THREE.PerspectiveCamera(Config.visual?.cameraFov ?? 42, width / height, 0.1, 120);
    this.cameraMode = 'field'; // 'field' (45 deg) | 'broadcast' (30 deg TV pan) | 'follow' (tight close-up)
    this.followTarget = false;
    this._followOffset = new THREE.Vector3(0, 3.6, 5.4);
    this._desiredCamPos = new THREE.Vector3();
    this._desiredTarget = new THREE.Vector3();

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 46.0;
    this.controls.maxPolarAngle = Math.PI * 0.49;

    this.fieldLength = Config.field.length;
    this.fieldWidth = Config.field.width;
    this.fieldGroup = null;
    this.measurementGrid = null;
    this.measurementGridVisible = true;
    this.dirLight = null;

    this.#setupLights();
    this.#setupField(this.fieldLength, this.fieldWidth);
    this.resetCameraView();
    window.addEventListener('resize', () => this.#onResize());
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.#onResize());
      this.resizeObserver.observe(this.container);
    }
  }

  #setupLights() {
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.72);
    this.scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 0.85);
    dirLight.position.set(8, 16, 11);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.camera.near = 1;
    dirLight.shadow.camera.far = 45;
    const d = 13;
    dirLight.shadow.camera.left = -d;
    dirLight.shadow.camera.right = d;
    dirLight.shadow.camera.top = d;
    dirLight.shadow.camera.bottom = -d;
    dirLight.shadow.bias = -0.0005;
    this.scene.add(dirLight);
    this.dirLight = dirLight;
  }

  #disposeFieldGroup() {
    if (!this.fieldGroup) return;
    this.fieldGroup.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) obj.material.dispose();
    });
    this.scene.remove(this.fieldGroup);
    this.fieldGroup = null;
    this.measurementGrid = null;
  }

  setFieldLength(length) {
    this.setFieldDimensions(length || Config.field.length, Config.field.width);
  }

  setFieldDimensions(length = Config.field.length, width = Config.field.width) {
    const targetLength = length || Config.field.length;
    const targetWidth = width || Config.field.width;
    if (
      Math.abs(targetLength - this.fieldLength) < 0.001 &&
      Math.abs(targetWidth - this.fieldWidth) < 0.001
    ) {
      return;
    }

    this.fieldLength = targetLength;
    this.fieldWidth = targetWidth;
    this.#disposeFieldGroup();
    this.#setupField(this.fieldLength, this.fieldWidth);

    const maxSpan = Math.max(this.fieldLength, this.fieldWidth);
    this.camera.far = Math.max(120, maxSpan * 3.4);
    this.camera.updateProjectionMatrix();
    if (this.scene.fog) {
      this.scene.fog.near = Math.max(32, maxSpan * 1.25);
      this.scene.fog.far = Math.max(68, maxSpan * 2.75);
    }
    this.controls.maxDistance = Math.max(46.0, maxSpan * 1.65);

    if (this.dirLight) {
      const shadowHalf = Math.max(13, maxSpan * 0.58);
      const lightScale = Math.max(1.0, maxSpan / 28.0);
      this.dirLight.position.set(8 * lightScale, 16 * lightScale, 11 * lightScale);
      this.dirLight.shadow.camera.far = Math.max(45, maxSpan * 2.2);
      this.dirLight.shadow.camera.left = -shadowHalf;
      this.dirLight.shadow.camera.right = shadowHalf;
      this.dirLight.shadow.camera.top = shadowHalf;
      this.dirLight.shadow.camera.bottom = -shadowHalf;
      this.dirLight.shadow.camera.updateProjectionMatrix();
    }
    if (this.cameraMode === 'field' || this.cameraMode === 'broadcast') {
      this.resetCameraView();
    }
  }

  #setupField(length = Config.field.length, width = Config.field.width) {
    const { thickness } = Config.field;
    const isFullPitch = length >= 60 && width >= 40;
    this.fieldGroup = new THREE.Group();

    const slabGeometry = new THREE.BoxGeometry(length, thickness, width);
    const slabMaterial = new THREE.MeshStandardMaterial({
      color: Config.colors.fieldSurface,
      roughness: 0.85
    });
    const slabMesh = new THREE.Mesh(slabGeometry, slabMaterial);
    slabMesh.position.set(0, -thickness * 0.5, 0);
    slabMesh.receiveShadow = true;
    this.fieldGroup.add(slabMesh);

    const borderEdges = new THREE.EdgesGeometry(slabGeometry);
    const borderLines = new THREE.LineSegments(
      borderEdges,
      new THREE.LineBasicMaterial({ color: Config.colors.fieldBorder })
    );
    borderLines.position.copy(slabMesh.position);
    this.fieldGroup.add(borderLines);

    const lineMaterial = new THREE.MeshBasicMaterial({ color: Config.colors.fieldLine });
    const lineWidth = isFullPitch ? 0.14 : 0.05;
    const yLine = 0.004;

    const addRectLine = (cx, cz, w, h) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), lineMaterial);
      mesh.rotation.x = -Math.PI * 0.5;
      mesh.position.set(cx, yLine, cz);
      this.fieldGroup.add(mesh);
    };

    // Halfway line & center circle
    addRectLine(0, 0, lineWidth, width);
    const centerRadius = isFullPitch ? 9.15 : 1.0;
    const circleMesh = new THREE.Mesh(
      new THREE.RingGeometry(centerRadius - lineWidth, centerRadius, 64),
      lineMaterial
    );
    circleMesh.rotation.x = -Math.PI * 0.5;
    circleMesh.position.y = yLine;
    this.fieldGroup.add(circleMesh);

    if (isFullPitch) {
      const halfL = length * 0.5;
      const halfW = width * 0.5;
      // Touchlines & goal lines
      addRectLine(0, -halfW + lineWidth * 0.5, length, lineWidth);
      addRectLine(0,  halfW - lineWidth * 0.5, length, lineWidth);
      addRectLine(-halfL + lineWidth * 0.5, 0, lineWidth, width);
      addRectLine( halfL - lineWidth * 0.5, 0, lineWidth, width);

      // Center spot
      const spotMesh = new THREE.Mesh(new THREE.CircleGeometry(0.32, 20), lineMaterial);
      spotMesh.rotation.x = -Math.PI * 0.5;
      spotMesh.position.y = yLine;
      this.fieldGroup.add(spotMesh);

      // Penalty areas (16.5m x 40.32m), 6-yard goal areas (5.5m x 18.32m), and penalty spots (11m)
      const penDepth = 16.5;
      const penHalfW = 20.16;
      const boxDepth = 5.5;
      const boxHalfW = 9.16;

      for (const side of [-1, 1]) {
        const goalX = side * halfL;
        const penInnerX = goalX - side * penDepth;
        const penMidX = goalX - side * (penDepth * 0.5);
        addRectLine(penInnerX, 0, lineWidth, penHalfW * 2);
        addRectLine(penMidX, -penHalfW, penDepth, lineWidth);
        addRectLine(penMidX,  penHalfW, penDepth, lineWidth);

        const boxInnerX = goalX - side * boxDepth;
        const boxMidX = goalX - side * (boxDepth * 0.5);
        addRectLine(boxInnerX, 0, lineWidth, boxHalfW * 2);
        addRectLine(boxMidX, -boxHalfW, boxDepth, lineWidth);
        addRectLine(boxMidX,  boxHalfW, boxDepth, lineWidth);

        const penSpot = new THREE.Mesh(new THREE.CircleGeometry(0.28, 16), lineMaterial);
        penSpot.rotation.x = -Math.PI * 0.5;
        penSpot.position.set(goalX - side * 11.0, yLine, 0);
        this.fieldGroup.add(penSpot);
      }
    }

    this.#setupMeasurementGrid(length, width, isFullPitch);
    this.scene.add(this.fieldGroup);
  }

  #setupMeasurementGrid(length, width, isFullPitch = false) {
    const halfX = length * 0.5;
    const halfZ = width * 0.5;
    const subStep = isFullPitch ? 1.0 : 0.2;
    const subPerMajor = 5;
    const primaryVerts = [];
    const secondaryVerts = [];

    const maxIx = Math.round(halfX / subStep);
    for (let i = -maxIx; i <= maxIx; i++) {
      const x = i * subStep;
      const target = i % subPerMajor === 0 ? primaryVerts : secondaryVerts;
      target.push(x, 0, -halfZ, x, 0, halfZ);
    }

    const maxIz = Math.round(halfZ / subStep);
    for (let i = -maxIz; i <= maxIz; i++) {
      const z = i * subStep;
      const target = i % subPerMajor === 0 ? primaryVerts : secondaryVerts;
      target.push(-halfX, 0, z, halfX, 0, z);
    }

    const buildGridLines = (verts, color, opacity, yOffset) => {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false
      });
      const lines = new THREE.LineSegments(geom, mat);
      lines.position.y = yOffset;
      return lines;
    };

    this.measurementGrid = new THREE.Group();
    this.measurementGrid.add(
      buildGridLines(secondaryVerts, Config.colors.fieldGridSecondary, 0.36, 0.0010),
      buildGridLines(primaryVerts, Config.colors.fieldGridPrimary, 0.72, 0.0015)
    );
    this.measurementGrid.visible = this.measurementGridVisible;
    this.fieldGroup.add(this.measurementGrid);
  }

  setMeasurementGridVisible(visible) {
    this.measurementGridVisible = Boolean(visible);
    if (this.measurementGrid) {
      this.measurementGrid.visible = this.measurementGridVisible;
    }
  }

  setShadowQuality(mode) {
    const enabled = mode !== 'off';
    if (this.dirLight) {
      this.dirLight.castShadow = enabled;
    }
    if (this.renderer) {
      this.renderer.shadowMap.enabled = enabled;
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  setCameraFov(fovDeg) {
    const clamped = Math.max(20, Math.min(85, Number(fovDeg) || 42));
    if (this.camera && Math.abs(this.camera.fov - clamped) > 0.01) {
      this.camera.fov = clamped;
      this.camera.updateProjectionMatrix();
    }
  }

  setCameraMode(mode, targetPosition = null) {
    if (mode !== 'field' && mode !== 'broadcast' && mode !== 'follow') return;
    this.cameraMode = mode;
    this.followTarget = mode !== 'field';

    if (mode === 'field') {
      this.resetCameraView();
    } else if (mode === 'broadcast') {
      const { camPos, lookAt } = this.#computeBroadcastPose(targetPosition);
      this.camera.position.copy(camPos);
      this.controls.target.copy(lookAt);
      this.controls.update();
    } else if (mode === 'follow') {
      const tx = targetPosition ? targetPosition.x : 0;
      const tz = targetPosition ? targetPosition.z : 0;
      this.controls.target.set(tx, 0.95, tz);
      this.camera.position.set(
        tx + this._followOffset.x,
        this._followOffset.y,
        tz + this._followOffset.z
      );
      this.controls.update();
    }
  }

  #computeBroadcastPose(targetPosition) {
    // Fixed midfield sideline gantry at 30 deg elevation taking the entire pitch height in frame,
    // rotating smoothly left/right to follow the target along the pitch.
    const distZ = Math.max(13.0, this.fieldWidth * 1.12);
    const heightY = distZ * Math.tan((30 * Math.PI) / 180);
    this._desiredCamPos.set(0, heightY, distZ);

    const tx = targetPosition ? targetPosition.x : 0;
    const tz = targetPosition ? targetPosition.z : 0;
    const maxPanX = Math.max(4.0, this.fieldLength * 0.36);
    const clampedX = Math.max(-maxPanX, Math.min(maxPanX, tx * 0.72));
    this._desiredTarget.set(clampedX, 0.35, tz * 0.12);

    return { camPos: this._desiredCamPos, lookAt: this._desiredTarget };
  }

  resetCameraView() {
    if (this.cameraMode === 'broadcast') {
      const { camPos, lookAt } = this.#computeBroadcastPose(null);
      this.camera.position.copy(camPos);
      this.controls.target.copy(lookAt);
      this.controls.update();
      return;
    }
    const lenScale = Math.max(1.0, this.fieldLength / Config.field.length);
    const widScale = Math.max(1.0, this.fieldWidth / Config.field.width);
    const scale = Math.max(lenScale, widScale);
    const dist = this.fieldLength >= 60
      ? Math.max(this.fieldLength * 0.72, this.fieldWidth * 1.08)
      : 16.2 * (1 + (scale - 1) * 0.72);
    this.camera.position.set(0, dist, dist);
    this.controls.target.set(0, 0.3, 0);
    this.controls.update();
  }

  render(targetPosition) {
    if (this.cameraMode === 'broadcast') {
      const { camPos, lookAt } = this.#computeBroadcastPose(targetPosition);
      this.camera.position.lerp(camPos, 0.12);
      this.controls.target.lerp(lookAt, 0.10);
    } else if (this.cameraMode === 'follow' && targetPosition) {
      this._desiredTarget.set(targetPosition.x, 0.95, targetPosition.z);
      this._desiredCamPos.set(
        targetPosition.x + this._followOffset.x,
        this._followOffset.y,
        targetPosition.z + this._followOffset.z
      );
      this.controls.target.lerp(this._desiredTarget, 0.14);
      this.camera.position.lerp(this._desiredCamPos, 0.12);
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  #getViewportSize() {
    const width = this.container?.clientWidth || window.innerWidth;
    const height = this.container?.clientHeight || window.innerHeight;
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }

  #onResize() {
    const { width, height } = this.#getViewportSize();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  projectWorldToViewport(worldPos) {
    const projected = new THREE.Vector3(worldPos.x, worldPos.y, worldPos.z).project(this.camera);
    const { width, height } = this.#getViewportSize();
    return {
      x: (projected.x * 0.5 + 0.5) * width,
      y: (-projected.y * 0.5 + 0.5) * height,
      visible: projected.z >= -1 && projected.z <= 1
    };
  }
}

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

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 120);
    this.followTarget = false;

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
    this.fieldGroup = null;
    this.measurementGrid = null;
    this.measurementGridVisible = true;
    this.dirLight = null;

    this.#setupLights();
    this.#setupField(this.fieldLength);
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
    const targetLength = length || Config.field.length;
    if (Math.abs(targetLength - this.fieldLength) < 0.001) return;
    this.fieldLength = targetLength;
    this.#disposeFieldGroup();
    this.#setupField(this.fieldLength);
    if (this.dirLight) {
      const shadowHalf = Math.max(13, this.fieldLength * 0.58);
      this.dirLight.shadow.camera.left = -shadowHalf;
      this.dirLight.shadow.camera.right = shadowHalf;
      this.dirLight.shadow.camera.top = shadowHalf;
      this.dirLight.shadow.camera.bottom = -shadowHalf;
      this.dirLight.shadow.camera.updateProjectionMatrix();
    }
    if (!this.followTarget) {
      this.resetCameraView();
    }
  }

  #setupField(length = Config.field.length) {
    const { width, thickness } = Config.field;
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
    const lineWidth = 0.05;

    const halfwayMesh = new THREE.Mesh(new THREE.PlaneGeometry(lineWidth, width), lineMaterial);
    halfwayMesh.rotation.x = -Math.PI * 0.5;
    halfwayMesh.position.y = 0.0022;
    this.fieldGroup.add(halfwayMesh);

    const circleMesh = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.0, 48), lineMaterial);
    circleMesh.rotation.x = -Math.PI * 0.5;
    circleMesh.position.y = 0.0022;
    this.fieldGroup.add(circleMesh);

    this.#setupMeasurementGrid(length, width);
    this.scene.add(this.fieldGroup);
  }

  #setupMeasurementGrid(length, width) {
    const halfX = length * 0.5;
    const halfZ = width * 0.5;
    const subStep = 0.2;
    const subPerMeter = 5;
    const primaryVerts = [];
    const secondaryVerts = [];

    const maxIx = Math.round(halfX / subStep);
    for (let i = -maxIx; i <= maxIx; i++) {
      const x = i * subStep;
      const target = i % subPerMeter === 0 ? primaryVerts : secondaryVerts;
      target.push(x, 0, -halfZ, x, 0, halfZ);
    }

    const maxIz = Math.round(halfZ / subStep);
    for (let i = -maxIz; i <= maxIz; i++) {
      const z = i * subStep;
      const target = i % subPerMeter === 0 ? primaryVerts : secondaryVerts;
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

  resetCameraView() {
    const scale = Math.max(1.0, this.fieldLength / Config.field.length);
    const dist = 16.2 * (1 + (scale - 1) * 0.72);
    this.camera.position.set(0, dist, dist);
    this.controls.target.set(0, 0.3, 0);
    this.controls.update();
  }

  render(targetPosition) {
    if (this.followTarget && targetPosition) {
      this.controls.target.lerp(new THREE.Vector3(targetPosition.x, 0.85, targetPosition.z), 0.12);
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
}

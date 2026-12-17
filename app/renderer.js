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

    this.#setupLights();
    this.#setupField();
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
  }

  #setupField() {
    const { length, width, thickness } = Config.field;

    const slabGeometry = new THREE.BoxGeometry(length, thickness, width);
    const slabMaterial = new THREE.MeshStandardMaterial({
      color: Config.colors.fieldSurface,
      roughness: 0.85
    });
    const slabMesh = new THREE.Mesh(slabGeometry, slabMaterial);
    slabMesh.position.set(0, -thickness * 0.5, 0);
    slabMesh.receiveShadow = true;
    this.scene.add(slabMesh);

    const borderEdges = new THREE.EdgesGeometry(slabGeometry);
    const borderLines = new THREE.LineSegments(
      borderEdges,
      new THREE.LineBasicMaterial({ color: Config.colors.fieldBorder })
    );
    borderLines.position.copy(slabMesh.position);
    this.scene.add(borderLines);

    const lineMaterial = new THREE.MeshBasicMaterial({ color: Config.colors.fieldLine });
    const lineWidth = 0.05;

    const halfwayMesh = new THREE.Mesh(new THREE.PlaneGeometry(lineWidth, width), lineMaterial);
    halfwayMesh.rotation.x = -Math.PI * 0.5;
    halfwayMesh.position.y = 0.002;
    this.scene.add(halfwayMesh);

    const circleMesh = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.0, 48), lineMaterial);
    circleMesh.rotation.x = -Math.PI * 0.5;
    circleMesh.position.y = 0.002;
    this.scene.add(circleMesh);
  }

  resetCameraView() {
    this.camera.position.set(0, 16.2, 16.2);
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

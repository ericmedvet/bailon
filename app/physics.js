import * as CANNON from 'cannon-es';
import { Config } from './config.js';

/**
 * Minimalist 3D physics world backed by cannon-es.
 */
export class PhysicsWorld {
  constructor() {
    this.world = new CANNON.World();
    this.world.gravity.set(0, Config.physics.gravity, 0);
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = true;

    this.defaultMaterial = new CANNON.Material('default');
    this.world.defaultContactMaterial = new CANNON.ContactMaterial(
      this.defaultMaterial,
      this.defaultMaterial,
      { friction: 0.7, restitution: 0.1 }
    );

    this.#createFieldFloor();
  }

  #createFieldFloor() {
    const halfExtents = new CANNON.Vec3(
      Config.field.length * 0.5,
      Config.field.thickness * 0.5,
      Config.field.width * 0.5
    );
    const floorBody = new CANNON.Body({
      mass: 0,
      material: this.defaultMaterial,
      shape: new CANNON.Box(halfExtents),
      position: new CANNON.Vec3(0, -Config.field.thickness * 0.5, 0)
    });
    this.world.addBody(floorBody);
  }

  step(dt) {
    this.world.step(Config.physics.fixedTimeStep, dt, Config.physics.maxSubSteps);
  }
}

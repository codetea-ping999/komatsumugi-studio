/**
 * three.js side of the GLB viewer. Kept apart from the React component so the
 * library is only downloaded when someone opens the viewer, and so tests can
 * replace it (jsdom has no WebGL).
 */
import {
  Box3,
  DirectionalLight,
  HemisphereLight,
  LoadingManager,
  PerspectiveCamera,
  Scene,
  Sphere,
  Spherical,
  Texture,
  Vector3,
  WebGLRenderer,
  type Light,
  type Material,
  type Mesh,
  type Object3D,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
// Bundled with the app so compressed models never fetch a decoder from a CDN.
// Named explicitly: DRACOLoader's own default path breaks under the Vite dev
// server, where three is pre-bundled into another folder.
import dracoWrapperUrl from "three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url";
import dracoWasmUrl from "three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url";

export type GlbScene = {
  rotate: (radians: number) => void;
  /** Factor below 1 moves closer, above 1 moves away. */
  zoom: (factor: number) => void;
  reset: () => void;
  dispose: () => void;
};

/** A GLB is self-contained; never follow a URI it points at elsewhere. */
export function isEmbeddedUrl(url: string): boolean {
  return url.startsWith("data:") || url.startsWith("blob:");
}

function disposeObject(root: Object3D): void {
  root.traverse((node) => {
    const mesh = node as Mesh;
    mesh.geometry?.dispose();
    const materials: Material[] = mesh.material ? [mesh.material].flat() : [];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof Texture) {
          value.dispose();
        }
      }
      material.dispose();
    }
  });
}

export async function createGlbScene(
  canvas: HTMLCanvasElement,
  data: ArrayBuffer,
): Promise<GlbScene> {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => (isEmbeddedUrl(url) ? url : "data:,"));
  // Blender and gltf-transform can export Draco or meshopt compressed meshes.
  const draco = new DRACOLoader().setDecoderPath({ js: dracoWrapperUrl, wasm: dracoWasmUrl });
  const loader = new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
  let gltf;
  try {
    gltf = await loader.parseAsync(data, "");
  } finally {
    // The decoder worker is only needed while parsing.
    draco.dispose();
  }
  const model = gltf.scene;

  // Exported lamp intensities vary by orders of magnitude between tools, so
  // the viewer lights every model the same way instead.
  const importedLights: Object3D[] = [];
  model.traverse((node) => {
    if ((node as Light).isLight) {
      importedLights.push(node);
    }
  });
  importedLights.forEach((light) => light.removeFromParent());

  const bounds = new Box3().setFromObject(model).getBoundingSphere(new Sphere());
  const radius = bounds.radius > 0 ? bounds.radius : 1;

  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new Scene();
  const key = new DirectionalLight(undefined, 1.8);
  key.position.set(1, 2, 1.5);
  scene.add(new HemisphereLight(undefined, undefined, 1.4), key, model);

  const camera = new PerspectiveCamera(45, 1, radius / 100, radius * 100);
  const home = new Vector3(1, 0.7, 1.4)
    .normalize()
    .multiplyScalar(radius * 2.8)
    .add(bounds.center);
  camera.position.copy(home);

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(bounds.center);
  controls.minDistance = radius / 20;
  controls.maxDistance = radius * 20;

  // Render only when something changes; an idle viewer should not hold the GPU.
  const render = () => renderer.render(scene, camera);
  const resize = () => {
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  };
  controls.addEventListener("change", render);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  controls.update();
  resize();

  const orbit = (radians: number, factor: number) => {
    const offset = camera.position.clone().sub(controls.target);
    const spherical = new Spherical().setFromVector3(offset);
    spherical.theta += radians;
    spherical.radius = Math.min(
      controls.maxDistance,
      Math.max(controls.minDistance, spherical.radius * factor),
    );
    camera.position.setFromSpherical(spherical).add(controls.target);
    controls.update();
    render();
  };

  return {
    rotate: (radians) => orbit(radians, 1),
    zoom: (factor) => orbit(0, factor),
    reset: () => {
      camera.position.copy(home);
      controls.target.copy(bounds.center);
      controls.update();
      render();
    },
    dispose: () => {
      observer.disconnect();
      controls.dispose();
      disposeObject(model);
      renderer.dispose();
    },
  };
}

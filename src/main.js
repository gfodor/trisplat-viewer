import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import Stats from 'three/examples/jsm/libs/stats.module.js';
import { GUI } from 'lil-gui';
import { ShaderLib, UniformsLib, UniformsUtils } from 'three';

const APP_CONTAINER = document.getElementById('app');

const stats = new Stats();
stats.dom.style.position = 'absolute';
stats.dom.style.top = '1rem';
stats.dom.style.right = '1rem';
APP_CONTAINER.appendChild(stats.dom);

const fullscreenButton = document.createElement('button');
fullscreenButton.className = 'fullscreen-button';
fullscreenButton.type = 'button';
fullscreenButton.textContent = 'Fullscreen';
APP_CONTAINER.appendChild(fullscreenButton);

function updateFullscreenButton() {
  fullscreenButton.textContent = document.fullscreenElement ? 'Exit Fullscreen' : 'Fullscreen';
}

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      await APP_CONTAINER.requestFullscreen?.();
    } else {
      await document.exitFullscreen?.();
    }
  } catch (error) {
    console.error('Fullscreen toggle failed', error);
  }
}

fullscreenButton.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', updateFullscreenButton);
updateFullscreenButton();

// --- Unity reference data ---------------------------------------------------
const UNITY_BACKGROUND = new THREE.Color(0.19215687, 0.3019608, 0.4745098);
const UNITY_CAMERA_POSITION = new THREE.Vector3(16.07, 52.04, 65.54);
const UNITY_CAMERA_ROTATION = new THREE.Quaternion(-0.7892419, 0.006992465, -0.013712561, 0.6138895);
const UNITY_MODEL_POSITION = new THREE.Vector3(22.2, 78, 50.3);
const UNITY_MODEL_ROTATION = new THREE.Quaternion(0.24395804, 0, 0, 0.96978575);
const UNITY_MODEL_SCALE = 589.91174;
const UNITY_LIGHT_ROTATION = new THREE.Quaternion(0.40821788, -0.23456968, 0.10938163, 0.8754261);
const UNITY_LIGHT_POSITION = new THREE.Vector3(0, 3, 0);
const UNITY_LIGHT_INTENSITY = 2;
const UNITY_LIGHT_TEMPERATURE = 5000;

// Fly camera parameters taken from Assets/cam_control.cs
const CAMERA_ACCELERATION = 50 * UNITY_MODEL_SCALE;
const CAMERA_SPRINT_MULTIPLIER = 4;
const CAMERA_DAMPING = 5;
const LOOK_SENSITIVITY = 0.12; // degrees per mouse pixel, tuned to feel close to Unity
const TRACKPAD_YAW_SENSITIVITY = 0.005;

const ZERO = new THREE.Vector3(0, 0, 0);
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const WORLD_RIGHT = new THREE.Vector3(1, 0, 0);
const UNITY_TO_THREE_FLIP = new THREE.Matrix4().makeScale(1, 1, -1);

const clock = new THREE.Clock();
const scene = new THREE.Scene();
scene.background = UNITY_BACKGROUND.clone();

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.3, 120000);
camera.position.copy(unityToThreePosition(UNITY_CAMERA_POSITION));
camera.quaternion.copy(unityToThreeQuaternion(UNITY_CAMERA_ROTATION));
camera.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(WORLD_UP, Math.PI));
camera.updateProjectionMatrix();

const initialEuler = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
let cameraPitch = initialEuler.x;
let cameraYaw = initialEuler.y;

function applyCameraOrientation() {
  camera.quaternion.setFromEuler(new THREE.Euler(cameraPitch, cameraYaw, 0, 'YXZ'));
}

const renderer = new THREE.WebGLRenderer({ antialias: false, logarithmicDepthBuffer: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.NoToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;
APP_CONTAINER.appendChild(renderer.domElement);

const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
composer.addPass(renderPass);

const neutralToneMappingShader = {
  uniforms: {
    tDiffuse: { value: null },
    exposure: { value: 1.0 }
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    varying vec2 vUv;
    uniform sampler2D tDiffuse;
    uniform float exposure;

    vec3 NeutralCurve(vec3 x, float a, float b, float c, float d, float e, float f) {
      return ((x * (a * x + vec3(c * b)) + vec3(d * e)) / (x * (a * x + vec3(b)) + vec3(d * f))) - vec3(e / f);
    }

    vec3 NeutralTonemap(vec3 color) {
      color = max(color, vec3(0.0));

      const float a = 0.2;
      const float b = 0.29;
      const float c = 0.24;
      const float d = 0.272;
      const float e = 0.02;
      const float f = 0.3;
      const float whiteLevel = 5.3;
      const float whiteClip = 1.0;

      vec3 whiteScale = vec3(1.0) / NeutralCurve(vec3(whiteLevel), a, b, c, d, e, f);
      color = NeutralCurve(color * whiteScale, a, b, c, d, e, f);
      color *= whiteScale;
      color /= whiteClip;

      return clamp(color, 0.0, 1.0);
    }

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 color = tex.rgb * exposure;
      color = NeutralTonemap(color);
      gl_FragColor = vec4(color, tex.a);
    }
  `
};

const vignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    intensity: { value: 0.2 },
    smoothness: { value: 0.2 }
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    varying vec2 vUv;
    uniform sampler2D tDiffuse;
    uniform float intensity;
    uniform float smoothness;
    void main() {
      vec4 color = texture2D(tDiffuse, vUv);
      float dist = distance(vUv, vec2(0.5));
      float vig = smoothstep(0.5 - smoothness, 0.5, dist);
      color.rgb *= mix(1.0, 1.0 - intensity, vig);
      gl_FragColor = color;
    }
  `
};

const toneMappingPass = new ShaderPass(neutralToneMappingShader);
toneMappingPass.uniforms.exposure.value = 3.0;
const vignettePass = new ShaderPass(vignetteShader);
const fxaaPass = new ShaderPass(FXAAShader);
composer.addPass(toneMappingPass);
composer.addPass(vignettePass);
composer.addPass(fxaaPass);

// --- Lighting ---------------------------------------------------------------
const directionalLight = new THREE.DirectionalLight(colorFromTemperature(UNITY_LIGHT_TEMPERATURE), UNITY_LIGHT_INTENSITY);
directionalLight.castShadow = true;
directionalLight.position.copy(unityToThreePosition(UNITY_LIGHT_POSITION));
directionalLight.shadow.bias = -0.001;
directionalLight.shadow.normalBias = 0.4;
directionalLight.shadow.mapSize.set(2048, 2048);
directionalLight.shadow.camera.near = 10;
directionalLight.shadow.camera.far = 150000;
directionalLight.shadow.camera.left = -60000;
directionalLight.shadow.camera.right = 60000;
directionalLight.shadow.camera.top = 60000;
directionalLight.shadow.camera.bottom = -60000;
directionalLight.quaternion.copy(unityToThreeQuaternion(UNITY_LIGHT_ROTATION));
directionalLight.intensity = 0.0;
scene.add(directionalLight);

const lightDirection = new THREE.Vector3(0, 0, -1).applyQuaternion(directionalLight.quaternion);
directionalLight.target.position.copy(directionalLight.position.clone().add(lightDirection));
scene.add(directionalLight.target);

// --- Ambient fill to match URP defaults ------------------------------------
const ambient = new THREE.AmbientLight(0xffffff, 0.0);
scene.add(ambient);

// --- Custom shader matching Assets/custom_shader.shader --------------------
const shaderUniforms = UniformsUtils.merge([
  ShaderLib.basic.uniforms,
  UniformsLib.lights,
  { baseColor: { value: new THREE.Color(1, 1, 1) } }
]);

shaderUniforms.uGammaExponent = { value: 0.8 };
shaderUniforms.uShadowWeight = { value: 0.75 };
shaderUniforms.uShadowFloor = { value: 0.2 };
shaderUniforms.uColorMultiplier = { value: 0.82 };

const worldMaterial = new THREE.ShaderMaterial({
  uniforms: shaderUniforms,
  vertexColors: true,
  lights: true,
  fog: false,
  side: THREE.DoubleSide,
  vertexShader: /* glsl */`
    varying vec3 vColor;
    varying vec3 vWorldPosition;
    #include <common>
    #include <shadowmap_pars_vertex>

    void main() {
#if defined(USE_COLOR_ALPHA) || defined(USE_COLOR)
      vColor = color.rgb;
#else
      vColor = vec3(1.0);
#endif

      vec3 transformedNormal = normalize(normalMatrix * normal);

      vec4 worldPosition = modelMatrix * vec4(position, 1.0);
      vWorldPosition = worldPosition.xyz;

#if NUM_DIR_LIGHT_SHADOWS > 0
      for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i++) {
        vec3 shadowOffset = transformedNormal * directionalLightShadows[i].shadowNormalBias;
        vec4 shadowWorldPosition = worldPosition + vec4(shadowOffset, 0.0);
        vDirectionalShadowCoord[i] = directionalShadowMatrix[i] * shadowWorldPosition;
      }
#endif

      gl_Position = projectionMatrix * viewMatrix * worldPosition;
    }
  `,
  fragmentShader: /* glsl */`
    varying vec3 vColor;
    varying vec3 vWorldPosition;

    #include <common>
    #include <packing>
    #include <shadowmap_pars_fragment>

    uniform float uGammaExponent;
    uniform float uShadowWeight;
    uniform float uShadowFloor;
    uniform float uColorMultiplier;

    void main() {
      vec3 gammaColor = pow(max(vColor, vec3(1e-6)), vec3(uGammaExponent));
      float shadowFactor = 1.0;
    #if NUM_DIR_LIGHT_SHADOWS > 0
      vec4 shadowCoord = vDirectionalShadowCoord[0];
      shadowFactor = getShadow(
        directionalShadowMap[0],
        directionalLightShadows[0].shadowMapSize,
        directionalLightShadows[0].shadowBias,
        directionalLightShadows[0].shadowRadius,
        shadowCoord
      );
    #endif
      float shade = clamp(shadowFactor, 0.0, 1.0) * uShadowWeight + uShadowFloor;
      shade = clamp(shade, 0.0, 1.0);
      gl_FragColor = vec4(gammaColor * shade * uColorMultiplier, 1.0);
    }
  `
});

worldMaterial.defines = worldMaterial.defines || {};
worldMaterial.defines.USE_SHADOWMAP = '';
worldMaterial.needsUpdate = true;

const renderSettings = { scale: 0.8 };
const fxaaSettings = { quality: 1.0 };

const guiParams = {
  toneExposure: toneMappingPass.uniforms.exposure.value,
  gammaExponent: shaderUniforms.uGammaExponent.value,
  shadowWeight: shaderUniforms.uShadowWeight.value,
  shadowFloor: shaderUniforms.uShadowFloor.value,
  colorMultiplier: shaderUniforms.uColorMultiplier.value,
  ambientIntensity: ambient.intensity,
  mainLightIntensity: directionalLight.intensity,
  renderScale: renderSettings.scale,
  fxaaEnabled: true,
  fxaaQuality: fxaaSettings.quality
};

const gui = new GUI({ title: 'Viewer Controls' });

const toneFolder = gui.addFolder('Tone Mapping');
toneFolder.add(guiParams, 'toneExposure', 0.1, 10.0, 0.01).name('Exposure').onChange((value) => {
  toneMappingPass.uniforms.exposure.value = value;
});
toneFolder.open();

const lightingFolder = gui.addFolder('Lighting');
lightingFolder.add(guiParams, 'ambientIntensity', 0.0, 2.0, 0.01).name('Ambient').onChange((value) => {
  ambient.intensity = value;
});
lightingFolder.add(guiParams, 'mainLightIntensity', 0.0, 5.0, 0.01).name('Directional').onChange((value) => {
  directionalLight.intensity = value;
});

const shaderFolder = gui.addFolder('Shader');
shaderFolder.add(guiParams, 'gammaExponent', 0.1, 4.0, 0.01).name('Gamma Exponent').onChange((value) => {
  worldMaterial.uniforms.uGammaExponent.value = value;
  worldMaterial.needsUpdate = true;
});
shaderFolder.add(guiParams, 'shadowWeight', 0.0, 2.0, 0.01).name('Shadow Weight').onChange((value) => {
  worldMaterial.uniforms.uShadowWeight.value = value;
});
shaderFolder.add(guiParams, 'shadowFloor', 0.0, 1.0, 0.01).name('Shadow Floor').onChange((value) => {
  worldMaterial.uniforms.uShadowFloor.value = value;
});
shaderFolder.add(guiParams, 'colorMultiplier', 0.0, 5.0, 0.01).name('Color Multiplier').onChange((value) => {
  worldMaterial.uniforms.uColorMultiplier.value = value;
});

const rendererFolder = gui.addFolder('Renderer');
rendererFolder.add(guiParams, 'renderScale', 0.25, 1.0, 0.01).name('Render Scale').onChange((value) => {
  setRenderScale(value);
});
rendererFolder.add(guiParams, 'fxaaEnabled').name('FXAA Enabled').onChange((value) => {
  fxaaPass.enabled = value;
});
rendererFolder.add(guiParams, 'fxaaQuality', 0.5, 2.0, 0.01).name('FXAA Quality').onChange((value) => {
  fxaaSettings.quality = value;
  updateFXAAResolution();
});

function updateFXAAResolution() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const pixelRatio = renderer.getPixelRatio();
  if (fxaaPass && fxaaPass.material.uniforms.resolution) {
    const scale = fxaaSettings.quality;
    fxaaPass.material.uniforms.resolution.value.set(1 / (width * pixelRatio * scale), 1 / (height * pixelRatio * scale));
  }
}

function updateRendererSize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setPixelRatio(window.devicePixelRatio * renderSettings.scale);
  renderer.setSize(width, height);
  composer.setSize(width, height);
  updateFXAAResolution();
}

function setRenderScale(value) {
  renderSettings.scale = THREE.MathUtils.clamp(value, 0.1, 1.0);
  guiParams.renderScale = renderSettings.scale;
  updateRendererSize();
}

updateRendererSize();
fxaaPass.enabled = guiParams.fxaaEnabled;

// --- Load world geometry ----------------------------------------------------
const fbxLoader = new FBXLoader();
const gltfLoader = new GLTFLoader();
const WORLD_CONTAINER_NAME = 'world-container';

function disposeExistingWorld() {
  const existing = scene.getObjectByName(WORLD_CONTAINER_NAME);
  if (!existing) return;
  scene.remove(existing);
  existing.traverse((child) => {
    if (child.isMesh) {
      child.geometry.dispose?.();
    }
  });
}

function applyWorldMaterial(mesh) {
  mesh.material = worldMaterial;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const geometry = mesh.geometry;
  if (geometry && !geometry.attributes.normal) {
    geometry.computeVertexNormals();
  }

  if (geometry && !geometry.attributes.color) {
    const vertexCount = geometry.getAttribute('position')?.count ?? 0;
    if (vertexCount > 0) {
      const colors = new Float32Array(vertexCount * 3).fill(1);
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      console.warn('[trisplat-viewer] Mesh missing vertex colors. Injected fallback white colors.', mesh.name || mesh.id);
    }
  }
}

function flipTriangleWinding(geometry) {
  if (geometry.index) {
    const index = geometry.index.array;
    for (let i = 0; i < index.length; i += 3) {
      const tmp = index[i + 1];
      index[i + 1] = index[i + 2];
      index[i + 2] = tmp;
    }
    geometry.index.needsUpdate = true;
    return;
  }

  const attributes = geometry.attributes;
  const swapAttributeItems = (attribute, a, b) => {
    if (!attribute) return;
    const itemSize = attribute.itemSize;
    for (let k = 0; k < itemSize; k += 1) {
      const ia = a * itemSize + k;
      const ib = b * itemSize + k;
      const tmp = attribute.array[ia];
      attribute.array[ia] = attribute.array[ib];
      attribute.array[ib] = tmp;
    }
    attribute.needsUpdate = true;
  };

  const position = attributes.position;
  if (!position) return;
  const triangleCount = position.count / 3;
  for (let tri = 0; tri < triangleCount; tri += 1) {
    const i0 = tri * 3 + 0;
    const i1 = tri * 3 + 1;
    const i2 = tri * 3 + 2;
    swapAttributeItems(attributes.position, i1, i2);
    swapAttributeItems(attributes.normal, i1, i2);
    swapAttributeItems(attributes.color, i1, i2);
    swapAttributeItems(attributes.uv, i1, i2);
    swapAttributeItems(attributes.uv2, i1, i2);
  }
}

function normalizeWorldGroup(sourceGroup) {
  const normalized = new THREE.Group();
  normalized.name = sourceGroup.name ? `${sourceGroup.name}-normalized` : 'world-normalized';

  sourceGroup.updateMatrixWorld(true);
  const rootMatrixWorld = sourceGroup.matrixWorld.clone();
  const rootInverse = rootMatrixWorld.clone().invert();
  const relativeMatrix = new THREE.Matrix4();

  sourceGroup.traverse((child) => {
    if (!child.isMesh || !child.geometry) return;

    const sourceGeometry = child.geometry;
    const geometry = sourceGeometry.clone();

    relativeMatrix.copy(child.matrixWorld).premultiply(rootInverse);
    geometry.applyMatrix4(relativeMatrix);

    if (relativeMatrix.determinant() < 0) {
      flipTriangleWinding(geometry);
    }

    const mesh = new THREE.Mesh(geometry);
    mesh.name = child.name || mesh.uuid;
    normalized.add(mesh);
  });

  normalized.updateMatrixWorld(true);
  return normalized;
}

let referenceSizeLength = null;
let referenceSizePromise = null;

function ensureReferenceSize() {
  if (referenceSizeLength !== null) {
    return Promise.resolve(referenceSizeLength);
  }
  if (referenceSizePromise) {
    return referenceSizePromise;
  }

  const worldGlbUrl = `${import.meta.env.BASE_URL}world.glb`;
  referenceSizePromise = new Promise((resolve) => {
    const referenceLoader = new GLTFLoader();
    referenceLoader.load(
      worldGlbUrl,
      (gltf) => {
        const normalized = normalizeWorldGroup(gltf.scene);
        const bounds = new THREE.Box3().setFromObject(normalized);
        referenceSizeLength = bounds.getSize(new THREE.Vector3()).length();

        normalized.traverse((child) => {
          if (child.isMesh) {
            child.geometry.dispose();
          }
        });
        gltf.scene.traverse((child) => {
          if (child.isMesh) {
            child.geometry.dispose();
          }
        });

        resolve(referenceSizeLength);
      },
      undefined,
      () => resolve(null)
    );
  });

  return referenceSizePromise;
}

function addWorldToScene(worldGroup, sourceLabel) {
  disposeExistingWorld();

  worldGroup.updateMatrixWorld(true);
  const rawBounds = new THREE.Box3().setFromObject(worldGroup);
  const rawSize = rawBounds.getSize(new THREE.Vector3());
  const rawDiagonal = rawSize.length();

  if (sourceLabel === 'GLB' && rawDiagonal > 0 && !referenceSizeLength) {
    referenceSizeLength = rawDiagonal;
  }

  if (sourceLabel === 'FBX' && referenceSizeLength && rawDiagonal > 0) {
    const scaleFactor = referenceSizeLength / rawDiagonal;
    worldGroup.scale.multiplyScalar(scaleFactor);
    worldGroup.updateMatrixWorld(true);
  }

  worldGroup.position.set(0, 0, 0);
  worldGroup.rotation.set(0, 0, 0);
  worldGroup.quaternion.identity();

  worldGroup.traverse((child) => {
    if (child.isMesh) {
      applyWorldMaterial(child);
    }
  });

  const container = new THREE.Group();
  container.name = WORLD_CONTAINER_NAME;
  container.position.copy(unityToThreePosition(UNITY_MODEL_POSITION));
  container.quaternion.copy(unityToThreeQuaternion(UNITY_MODEL_ROTATION));
  container.scale.set(UNITY_MODEL_SCALE, UNITY_MODEL_SCALE, UNITY_MODEL_SCALE);
  container.add(worldGroup);

  scene.add(container);

  const bounds = new THREE.Box3().setFromObject(container);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  console.info(`[trisplat-viewer] Loaded world (${sourceLabel})`, { bounds, size, center });
}

function loadWorldFromFBX() {
  const worldFbxUrl = `${import.meta.env.BASE_URL}world.fbx`;
  ensureReferenceSize()
    .catch(() => null)
    .finally(() => {
      fbxLoader.load(
        worldFbxUrl,
        (fbx) => {
          const normalized = normalizeWorldGroup(fbx);
          addWorldToScene(normalized, 'FBX');
        },
        undefined,
        (fbxError) => {
          console.warn('[trisplat-viewer] Failed to load FBX, falling back to GLB', fbxError);
          loadWorldFromGLB();
        }
      );
    });
}

function loadWorldFromGLB() {
  const worldGlbUrl = `${import.meta.env.BASE_URL}world.glb`;
  gltfLoader.load(
    worldGlbUrl,
    (gltf) => {
      const normalized = normalizeWorldGroup(gltf.scene);
      addWorldToScene(normalized, 'GLB');
    },
    undefined,
    (glbError) => {
      console.error('[trisplat-viewer] Failed to load world.glb', glbError);
    }
  );
}

loadWorldFromFBX();

// --- Input handling ---------------------------------------------------------
const pressed = new Set();
let pointerLocked = false;
const velocity = new THREE.Vector3();

window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (event.code === 'Escape' && pointerLocked) {
    document.exitPointerLock();
    return;
  }
  pressed.add(event.code);
});

window.addEventListener('keyup', (event) => {
  pressed.delete(event.code);
});

renderer.domElement.addEventListener('click', () => {
  if (!pointerLocked) {
    renderer.domElement.requestPointerLock();
  }
});

document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === renderer.domElement;
});

document.addEventListener('mousemove', (event) => {
  if (!pointerLocked) return;
  const deltaX = event.movementX;
  const deltaY = event.movementY;
  if (deltaX === 0 && deltaY === 0) return;

  const yawDelta = THREE.MathUtils.degToRad(deltaX * LOOK_SENSITIVITY);
  const pitchDelta = THREE.MathUtils.degToRad(deltaY * LOOK_SENSITIVITY);

  cameraYaw += yawDelta;
  cameraPitch = THREE.MathUtils.clamp(cameraPitch - pitchDelta, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);

  applyCameraOrientation();
});

window.addEventListener('blur', () => {
  pressed.clear();
});

// --- Animation loop ---------------------------------------------------------
function animate() {
  requestAnimationFrame(animate);
  const dt = clock.getDelta();

  if (pointerLocked) {
    updateMovement(dt);
  } else {
    velocity.lerp(ZERO, Math.min(1, CAMERA_DAMPING * dt));
  }

  stats.update();
  composer.render();
}

requestAnimationFrame(animate);

function updateMovement(dt) {
  const move = new THREE.Vector3();
  if (pressed.has('KeyW')) move.z -= 1;
  if (pressed.has('KeyS')) move.z += 1;
  if (pressed.has('KeyD')) move.x += 1;
  if (pressed.has('KeyA')) move.x -= 1;
  if (pressed.has('KeyQ')) move.y += 1;
  if (pressed.has('KeyE')) move.y -= 1;

  if (move.lengthSq() > 0) {
    move.normalize();
    move.applyQuaternion(camera.quaternion);

    const speed = pressed.has('ShiftLeft') || pressed.has('ShiftRight')
      ? CAMERA_ACCELERATION * CAMERA_SPRINT_MULTIPLIER
      : CAMERA_ACCELERATION;

    velocity.addScaledVector(move, speed * dt);
  }

  const damping = Math.min(1, CAMERA_DAMPING * dt);
  velocity.lerp(ZERO, damping);

  camera.position.addScaledVector(velocity, dt);
}

// --- Resize handling --------------------------------------------------------
window.addEventListener('resize', onWindowResize);

function onWindowResize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  updateRendererSize();
}

// --- Utilities --------------------------------------------------------------
function unityToThreePosition(vec) {
  const result = new THREE.Vector3(vec.x, vec.y, vec.z);
  return result.applyMatrix4(UNITY_TO_THREE_FLIP);
}

function unityToThreeQuaternion(quat) {
  const unityQuat = new THREE.Quaternion(quat.x, quat.y, quat.z, quat.w);
  const rotationMatrix = new THREE.Matrix4().makeRotationFromQuaternion(unityQuat);
  const converted = new THREE.Matrix4()
    .copy(UNITY_TO_THREE_FLIP)
    .multiply(rotationMatrix)
    .multiply(UNITY_TO_THREE_FLIP);
  return new THREE.Quaternion().setFromRotationMatrix(converted);
}

function colorFromTemperature(kelvin) {
  // Approximation from Tanner Helland (2012) for 1000K - 40000K
  const temp = kelvin / 100;
  let red;
  let green;
  let blue;

  if (temp <= 66) {
    red = 255;
    green = temp;
    green = 99.4708025861 * Math.log(green) - 161.1195681661;
    blue = temp <= 19 ? 0 : temp - 10;
    blue = 138.5177312231 * Math.log(blue) - 305.0447927307;
  } else {
    red = temp - 60;
    red = 329.698727446 * Math.pow(red, -0.1332047592);

    green = temp - 60;
    green = 288.1221695283 * Math.pow(green, -0.0755148492);

    blue = 255;
  }

  red = THREE.MathUtils.clamp(red, 0, 255);
  green = THREE.MathUtils.clamp(green, 0, 255);
  blue = THREE.MathUtils.clamp(blue, 0, 255);

  return new THREE.Color(red / 255, green / 255, blue / 255);
}

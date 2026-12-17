/**
 * 环境贴图预设 —— 全部程序化生成，不依赖外部 HDRI 下载。
 * 每个预设返回一个 { background: THREE.Texture, scene: THREE.Scene } 描述，
 * 由 PMREMGenerator 烘焙成环境贴图。
 */
import * as THREE from 'three';

const C = (hex) => new THREE.Color(hex);

/** 用渐变 + 若干发光面片构造一个"环境场景"，模拟真实 HDRI 的方向性亮度分布。 */
function buildEnvScene({ top, horizon, bottom, sunDir, sunColor, sunSize, ambient, blobs = [] }) {
  const scene = new THREE.Scene();

  // 天穹球：三段渐变
  const skyGeo = new THREE.SphereGeometry(50, 32, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: C(top) },
      horizonColor: { value: C(horizon) },
      bottomColor: { value: C(bottom) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vPos;
      void main() {
        vPos = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 bottomColor;
      varying vec3 vPos;
      void main() {
        float h = vPos.y;
        vec3 col = h > 0.0
          ? mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(horizonColor, bottomColor, pow(clamp(-h, 0.0, 1.0), 0.45));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  // 太阳 / 主光斑
  if (sunDir) {
    const sun = new THREE.Mesh(
      new THREE.SphereGeometry(sunSize, 16, 12),
      new THREE.MeshBasicMaterial({ color: C(sunColor), toneMapped: false })
    );
    sun.position.copy(sunDir).normalize().multiplyScalar(38);
    scene.add(sun);
  }

  // 补光面片：模拟建筑窗光、室内反弹
  for (const b of blobs) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(b.w, b.h),
      new THREE.MeshBasicMaterial({
        color: C(b.color),
        side: THREE.DoubleSide,
        toneMapped: false,
        transparent: true,
        opacity: b.opacity ?? 1,
      })
    );
    m.position.copy(b.pos);
    m.lookAt(0, 0, 0);
    scene.add(m);
  }

  if (ambient) {
    scene.add(new THREE.AmbientLight(C(ambient), 0.35));
  }

  return scene;
}

const D = (x, y, z) => new THREE.Vector3(x, y, z).normalize();

export const ENV_PRESETS = {
  studio: {
    label: '影棚柔光',
    build: () =>
      buildEnvScene({
        top: '#c9ced6', horizon: '#9aa1ab', bottom: '#3c3f45',
        sunDir: D(0.4, 0.85, 0.3), sunColor: '#ffffff', sunSize: 2.6,
        blobs: [
          { pos: D(-6, 3, 4).multiplyScalar(20), w: 18, h: 12, color: '#ffffff', opacity: 0.85 },
          { pos: D(6, 2, -3).multiplyScalar(20), w: 14, h: 10, color: '#eef2f7', opacity: 0.55 },
          { pos: D(0, -4, 0).multiplyScalar(20), w: 30, h: 30, color: '#8d9299', opacity: 0.7 },
        ],
      }),
  },

  city: {
    label: '城市黄昏',
    build: () =>
      buildEnvScene({
        top: '#2a3b6b', horizon: '#e08b4a', bottom: '#1d1712',
        sunDir: D(0.9, 0.16, -0.4), sunColor: '#ffb066', sunSize: 3.4,
        blobs: [
          { pos: D(-7, 1.5, 2).multiplyScalar(22), w: 16, h: 7, color: '#5a7bb5', opacity: 0.6 },
          { pos: D(5, 1, -6).multiplyScalar(22), w: 12, h: 6, color: '#ff9a4d', opacity: 0.5 },
          { pos: D(0, -5, 0).multiplyScalar(22), w: 30, h: 30, color: '#2a2018', opacity: 0.8 },
        ],
      }),
  },

  dawn: {
    label: '清晨微光',
    build: () =>
      buildEnvScene({
        top: '#8fb4d8', horizon: '#f3d9c4', bottom: '#4a4640',
        sunDir: D(-0.85, 0.22, 0.35), sunColor: '#ffe6c4', sunSize: 2.8,
        blobs: [
          { pos: D(-6, 2, 4).multiplyScalar(20), w: 16, h: 10, color: '#ffffff', opacity: 0.45 },
          { pos: D(0, -5, 0).multiplyScalar(20), w: 30, h: 30, color: '#6b6156', opacity: 0.7 },
        ],
      }),
  },

  night: {
    label: '夜景霓虹',
    build: () =>
      buildEnvScene({
        top: '#080c1a', horizon: '#2a1f45', bottom: '#05070c',
        sunDir: D(0.2, 0.7, -0.6), sunColor: '#9fc8ff', sunSize: 1.6,
        blobs: [
          { pos: D(6, 1, 3).multiplyScalar(20), w: 10, h: 5, color: '#ff3d7f', opacity: 0.8 },
          { pos: D(-5, 0.6, -4).multiplyScalar(20), w: 9, h: 5, color: '#25e0ff', opacity: 0.75 },
          { pos: D(0, 2, 7).multiplyScalar(20), w: 12, h: 4, color: '#7a4bff', opacity: 0.6 },
          { pos: D(0, -5, 0).multiplyScalar(20), w: 30, h: 30, color: '#0a0d16', opacity: 0.9 },
        ],
      }),
  },

  interior: {
    label: '室内暖光',
    build: () =>
      buildEnvScene({
        top: '#6b5c49', horizon: '#8f7a5e', bottom: '#2e2822',
        sunDir: D(0.3, 0.9, 0.2), sunColor: '#ffd9a0', sunSize: 2.2,
        blobs: [
          { pos: D(-5, 4, 3).multiplyScalar(18), w: 14, h: 8, color: '#ffe2b8', opacity: 0.9 },
          { pos: D(5, 4, -3).multiplyScalar(18), w: 12, h: 8, color: '#ffc98a', opacity: 0.7 },
          { pos: D(0, -5, 0).multiplyScalar(18), w: 26, h: 26, color: '#4a3f33', opacity: 0.85 },
        ],
      }),
  },

  overcast: {
    label: '阴天灰蓝',
    build: () =>
      buildEnvScene({
        top: '#a9b6c4', horizon: '#c3ccd4', bottom: '#4c5157',
        sunDir: D(0.2, 0.95, 0.1), sunColor: '#ffffff', sunSize: 5.0,
        blobs: [
          { pos: D(0, 6, 0).multiplyScalar(20), w: 26, h: 26, color: '#ffffff', opacity: 0.5 },
          { pos: D(0, -5, 0).multiplyScalar(20), w: 30, h: 30, color: '#565b61', opacity: 0.7 },
        ],
      }),
  },
};

/**
 * 自定义三段渐变环境。
 * @param {string} top 天顶色
 * @param {string} mid 地平线色
 * @param {string} bot 地面色
 */
export function buildGradientEnv(top, mid, bot) {
  return buildEnvScene({
    top, horizon: mid, bottom: bot,
    sunDir: D(0.3, 0.8, 0.5), sunColor: '#ffffff', sunSize: 2.4,
    blobs: [
      { pos: D(0, -5, 0).multiplyScalar(20), w: 30, h: 30, color: bot, opacity: 0.85 },
    ],
  });
}

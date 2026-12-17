/* ============================================================
 * GLB Studio —— 通用 GLB 截图工作台
 * 设计原则：零模型适配。模型自动发现，机位按包围盒计算，相机无碰撞穿透。
 * ==========================================================*/
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ENV_PRESETS, buildGradientEnv } from './envPresets.js';
import { kelvinToColor, sunDirection } from './lightUtils.js';

const $ = (id) => document.getElementById(id);
const Q = new URLSearchParams(location.search);

/* ---------- URL 驱动参数（自动化截图用） ---------- */
const FIXED_W = +Q.get('w') || 0;
const FIXED_H = +Q.get('h') || 0;
const LOW_FX = Q.get('fx') === 'low';
const AUTO_SHOT = Q.get('shot') === '1';
const VIEW_W = FIXED_W || window.innerWidth;
const VIEW_H = FIXED_H || window.innerHeight;

/* ---------- 自动发现模型：丢进 src/models/*.glb 即出现，零代码 ---------- */
const MODEL_FILES = import.meta.glob('./models/*.glb', { eager: true, query: '?url', import: 'default' });
const MODEL_LIST = Object.entries(MODEL_FILES)
  .map(([path, url]) => ({ url, name: path.split('/').pop() }))
  .sort((a, b) => a.name.localeCompare(b.name));

/* ---------- 状态 ---------- */
const state = {
  camMode: 'fly',                 // fly = 穿透漫游（默认）| orbit
  fov: 55,                        // 由 focal 换算得到，保留给旧 URL 参数
  focal: 24,                      // 全画幅等效焦段 mm：18~120
  moveSpeed: 3.2,
  lookSpeed: 1,
  env: 'studio',
  skyOn: true,
  skyPreset: 'clear',
  skyEnv: false,
  envIntensity: 1.0,
  envRotation: 0,
  bgBlur: 0,
  envAsBg: true,
  showBg: true,
  sunAz: 135, sunEl: 42, sunInt: 2.6, sunTemp: 5600,
  shadowRadius: 2,
  fill: 0.45,
  shadow: true,
  exposure: 1.0,
  tone: 'aces',
  pixelRatio: 1.0,
  showGrid: false,
};

const LIGHT_PRESETS = {
  daylight: { az: 135, el: 42, intensity: 2.6, temp: 5600, fill: 0.45, env: 'studio', envInt: 1.0 },
  golden:   { az: 250, el: 14, intensity: 3.0, temp: 3400, fill: 0.32, env: 'city',   envInt: 0.85 },
  night:    { az: 200, el: -12, intensity: 0.25, temp: 8200, fill: 0.12, env: 'night', envInt: 0.55 },
  studio:   { az: 300, el: 55, intensity: 1.8, temp: 6000, fill: 0.9,  env: 'studio', envInt: 1.25 },
};

/* ============================================================
 * 渲染器 / 场景 / 相机
 * ==========================================================*/
const canvas = $('viewport');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LOW_FX, preserveDrawingBuffer: true });
renderer.setPixelRatio(LOW_FX ? 1 : Math.min(window.devicePixelRatio, 2) * state.pixelRatio);
renderer.setSize(VIEW_W, VIEW_H, false);
canvas.style.width = VIEW_W + 'px';
canvas.style.height = VIEW_H + 'px';
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = LOW_FX ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
renderer.localClippingEnabled = true;   // 通用剖切平面：截图时无需另建 cut 模型
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = state.exposure;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#1a1d22');

const camera = new THREE.PerspectiveCamera(state.fov, VIEW_W / VIEW_H, 0.02, 2000);
camera.position.set(-8, 8, -12);

const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true;
orbit.dampingFactor = 0.08;
orbit.enabled = false;             // 默认穿透漫游
orbit.enableZoom = false;          // 滚轮统一由 dollyBy 接管，两种模式行为一致
orbit.target.set(0, 1, 0);

/* ============================================================
 * 天空穹顶层 —— three.js 官方 Sky（Preetham 大气散射）
 * 最外层独立一层，与模型无关；太阳方位/高度直接跟光照同步。
 * ==========================================================*/
/** 官方示例整体曝光 0.5；这里模型曝光默认 1.0，单独把天空 HDR 输出减半，避免天空过曝成白色 */
function toneSkyDown(s) {
  const needle = 'vec3 retColor = pow( texColor, vec3( 1.0 / ( 1.2 + ( 1.2 * vSunfade ) ) ) );';
  s.material.fragmentShader = s.material.fragmentShader.replace(
    needle,
    'vec3 retColor = pow( texColor, vec3( 1.0 / ( 1.2 + ( 1.2 * vSunfade ) ) ) ) * 0.5;'
  );
}

const sky = new Sky();
sky.name = 'sky_dome';
sky.scale.setScalar(Math.min(450000, camera.far * 0.9));
toneSkyDown(sky);
scene.add(sky);

const SKY_PRESETS = {
  clear:    { turbidity: 2,  rayleigh: 1.0, mieCoefficient: 0.005, mieDirectionalG: 0.80 },
  golden:   { turbidity: 8,  rayleigh: 2.2, mieCoefficient: 0.008, mieDirectionalG: 0.86 },
  overcast: { turbidity: 14, rayleigh: 0.5, mieCoefficient: 0.012, mieDirectionalG: 0.70 },
};

function applySky() {
  const p = SKY_PRESETS[state.skyPreset] || SKY_PRESETS.clear;
  const u = sky.material.uniforms;
  u.turbidity.value = p.turbidity;
  u.rayleigh.value = p.rayleigh;
  u.mieCoefficient.value = p.mieCoefficient;
  u.mieDirectionalG.value = p.mieDirectionalG;
  u.sunPosition.value.copy(sunDirection(state.sunAz, state.sunEl, 1));
  sky.visible = state.skyOn && state.showBg;
  if (state.skyEnv) bakeSkyEnv();
  else if (envRT) scene.environment = envRT.texture;
}

/** 可选：把当前天空烘焙成 PBR 环境光。拖动太阳时防抖，避免每帧重烘焙。 */
let skyEnvRT = null, skyBakeTimer = 0;
function bakeSkyEnv() {
  clearTimeout(skyBakeTimer);
  skyBakeTimer = setTimeout(() => {
    const tmp = new THREE.Scene();
    const s = new Sky();
    toneSkyDown(s);
    s.scale.copy(sky.scale);
    for (const k of Object.keys(SKY_PRESETS.clear)) {
      s.material.uniforms[k].value = sky.material.uniforms[k].value;
    }
    s.material.uniforms.sunPosition.value.copy(sky.material.uniforms.sunPosition.value);
    tmp.add(s);
    const rt = pmrem.fromScene(tmp, 0, 0.1, Math.max(5000, camera.far * 3));
    if (skyEnvRT) skyEnvRT.dispose();
    skyEnvRT = rt;
    scene.environment = rt.texture;
    disposeScene(s);
  }, 120);
}

/* ---------- 焦段 ↔ 视场角（全画幅 36×24mm 的短边） ----------
 * 焦段改的是透视压缩，滚轮改的是相机站位，两者独立。
 * 保留 fov URL 参数做兼容：old fov=40 会反推出等效焦段。
 */
const SENSOR_H = 24;
function focalToFov(mm) {
  return THREE.MathUtils.radToDeg(2 * Math.atan(SENSOR_H / (2 * Math.max(1, mm))));
}
function fovToFocal(deg) {
  const d = THREE.MathUtils.clamp(deg, 1, 170);
  return SENSOR_H / (2 * Math.tan(THREE.MathUtils.degToRad(d) / 2));
}
function setFocal(mm, syncSlider = true) {
  const f = THREE.MathUtils.clamp(Number(mm) || state.focal, 18, 120);
  state.focal = f;
  camera.fov = focalToFov(f);
  state.fov = camera.fov;
  camera.updateProjectionMatrix();
  if (syncSlider) {
    if ($('focal')) $('focal').value = String(Math.round(f));
    if ($('focalOut')) $('focalOut').textContent = `${Math.round(f)}mm · ${camera.fov.toFixed(0)}°`;
  }
}
setFocal(state.focal);

/* ---------- 光照 ---------- */
const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x4a3f33, 0);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xffffff, state.sunInt);
sun.castShadow = true;
sun.shadow.mapSize.set(LOW_FX ? 1024 : 2048, LOW_FX ? 1024 : 2048);
sun.shadow.bias = -0.0004;
scene.add(sun);
const sunTarget = new THREE.Object3D();
scene.add(sunTarget);
sun.target = sunTarget;

const grid = new THREE.GridHelper(40, 40, 0x3a4150, 0x2a303b);
grid.position.y = -0.005;
grid.visible = false;
scene.add(grid);

/* ---------- 后期 ---------- */
let composer = null;
let bloom = null;
function rebuildComposer() {
  if (composer) { composer.dispose(); composer = null; bloom = null; }
  if (LOW_FX) return;
  composer = new EffectComposer(renderer);
  composer.setSize(VIEW_W, VIEW_H);
  composer.addPass(new RenderPass(scene, camera));
  bloom = new UnrealBloomPass(new THREE.Vector2(VIEW_W, VIEW_H), 0.16, 0.4, 0.9);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
}
rebuildComposer();

/* ---------- 环境贴图（程序化，零外部依赖） ---------- */
const pmrem = new THREE.PMREMGenerator(renderer);
pmrem.compileEquirectangularShader();
let envRT = null;
let envSceneCustom = null;

function setEnv(name) {
  let envScene;
  if (name === 'gradient') {
    envScene = buildGradientEnv($('gradTop').value, $('gradMid').value, $('gradBot').value);
  } else if (name === 'file') {
    return; // 文件模式由 applyHDRI 处理
  } else {
    const preset = ENV_PRESETS[name] || ENV_PRESETS.studio;
    envScene = preset.build();
  }
  if (envSceneCustom) disposeScene(envSceneCustom);
  envSceneCustom = envScene;
  if (envRT) envRT.dispose();
  envRT = pmrem.fromScene(envScene, 0.04);
  scene.environment = envRT.texture;
  applyBackground();
}

function applyBackground() {
  if (sky) sky.visible = state.skyOn && state.showBg;
  if (!state.showBg) { scene.background = new THREE.Color('#1a1d22'); return; }
  if (state.envAsBg && envRT) {
    scene.background = envRT.texture;
    scene.backgroundBlurriness = state.bgBlur;
    scene.backgroundIntensity = 1.0;
    scene.backgroundRotation?.set(0, THREE.MathUtils.degToRad(state.envRotation), 0);
  } else {
    scene.background = new THREE.Color('#1a1d22');
  }
  if (envRT) {
    scene.environmentRotation?.set(0, THREE.MathUtils.degToRad(state.envRotation), 0);
  }
}

function disposeScene(root) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    }
  });
}

function applyHDRI(arrayBuffer) {
  new RGBELoader().load(
    URL.createObjectURL(new Blob([arrayBuffer])),
    (tex) => {
      tex.mapping = THREE.EquirectangularReflectionMapping;
      if (envRT) envRT.dispose();
      envRT = pmrem.fromEquirectangular(tex);
      tex.dispose();
      scene.environment = envRT.texture;
      applyBackground();
    },
    undefined,
    () => flash('HDRI 加载失败')
  );
}

/* ---------- 光照应用 ---------- */
function applySun() {
  const dir = sunDirection(state.sunAz, state.sunEl, 1);
  const c = kelvinToColor(state.sunTemp);
  sun.color.setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace);
  sun.intensity = state.sunInt;
  sun.castShadow = state.shadow;
  hemi.intensity = state.fill;
  sun.shadow.radius = state.shadowRadius;

  if (modelBounds.isEmpty()) { sun.position.set(10, 15, 10); applySky(); return; }
  const center = modelBounds.getCenter(new THREE.Vector3());
  const size = modelBounds.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) * 0.85 + 2;
  sun.position.copy(center).addScaledVector(dir, radius * 2);
  sunTarget.position.copy(center);
  sunTarget.updateMatrixWorld();
  const cam = sun.shadow.camera;
  cam.left = -radius; cam.right = radius; cam.top = radius; cam.bottom = -radius;
  cam.near = 0.5; cam.far = radius * 5;
  cam.updateProjectionMatrix();
  applySky();
}

/* ============================================================
 * 模型加载
 * ==========================================================*/
let modelRoot = null;
let modelBounds = new THREE.Box3();
let currentUrl = '';
let currentName = 'model';

/* ============================================================
 * 通用图层系统 —— 按 GLB 节点名自动分组，可显隐 / 剖切
 * 不写死模型坐标，也不需要为截图另存一份 cut 模型
 * ==========================================================*/
const layerSystem = {
  groups: [],
  preset: 'all',
  clipOn: false,
  clipPlane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0),
};

const LAYER_RULES = [
  [/^(ceiling|roof|top)/i,            'ceiling',   '天花 / 顶'],
  [/^(floor|ground)/i,                'floor',     '地面'],
  [/^(wall|partition)/i,              'wall',      '墙体'],
  [/^(win|window|glass|sill)/i,       'window',    '窗 / 玻璃'],
  [/^(door)/i,                        'door',      '门'],
  [/^(board|blackboard|chalk|clock|screen|tv)/i, 'board', '黑板 / 屏幕'],
  [/^(lamp|light|fan)/i,              'light',     '灯具 / 风扇'],
  [/^(desk|chair|table|seat|bookshelf|shelf|book|podium|cabinet|sofa|bed)/i, 'furniture', '家具'],
  [/^(road|street|plaza|path)/i,                         'road',     '道路 / 广场'],
  [/^(tree|bush|plant)/i,                               'tree',     '植被'],
  [/^(water|river|canal|lake|pond|stream)/i,            'water',    '水面'],
  [/^(fountain|bench|well|prop|stall|awning|banner|crate|basket|dock|sign|cart|pier|quay)/i, 'prop', '场景设施 / 道具'],
  [/^(house|home|shop|store|cafe|bakery|hall|church|market|tower|gate|pavilion)/i, 'building', '建筑'],
];
const LAYER_LABELS = {
  ceiling: '天花 / 顶', floor: '地面', wall: '墙体', window: '窗 / 玻璃',
  door: '门', board: '黑板 / 屏幕', light: '灯具 / 风扇',
  furniture: '家具', road: '道路 / 广场', tree: '植被',
  water: '水面', prop: '场景设施 / 道具', building: '建筑', other: '其他',
};
const LAYER_HIDE = {
  all: [],
  noCeiling: ['ceiling'],
  noWalls: ['ceiling', 'wall', 'window', 'door'],
  interior: ['ceiling', 'wall', 'window', 'door', 'light'],
  furniture: ['ceiling', 'wall', 'window', 'door', 'board', 'light'],
};

function layerKeyOf(name) {
  for (const [re, key] of LAYER_RULES) if (re.test(name)) return key;
  return 'other';
}

/* 节点名只做通用美化：下划线 → 空格、方位词中文化；不按某个模型硬编码 */
function prettyNodeName(name, dupIndex, dupTotal) {
  const dir = { east: '东', west: '西', north: '北', south: '南', front: '前', back: '后', left: '左', right: '右' };
  let s = String(name).replace(/_/g, ' ').trim();
  const wallDir = s.match(/^wall\s+(east|west|north|south|front|back|left|right)\b/i);
  if (wallDir) {
    s = `${dir[wallDir[1].toLowerCase()]}墙`;
  } else {
    s = s.replace(/\b(east|west|north|south|front|back|left|right)\b/gi, (m) => dir[m.toLowerCase()] || m);
  }
  if (dupTotal > 1) s += ` #${dupIndex + 1}`;
  return s;
}

function markLayersCustom() {
  layerSystem.preset = 'custom';
  document.querySelectorAll('#layerPresets button').forEach((b) => b.classList.remove('on'));
}

/** 一级勾选框：全显=checked，全隐=unchecked，部分显=indeterminate */
function syncGroupCheckbox(g) {
  const shown = g.nodes.reduce((n, node) => n + (node.visible ? 1 : 0), 0);
  g.visible = g.nodes.length > 0 && shown === g.nodes.length;
  if (!g.checkbox) return;
  g.checkbox.checked = g.visible;
  g.checkbox.indeterminate = shown > 0 && shown < g.nodes.length;
}

function buildLayers() {
  layerSystem.groups.length = 0;
  if (!modelRoot) { renderLayerList(); return; }
  const map = new Map();
  modelRoot.traverse((o) => {
    if (!o.isMesh) return;
    const name = o.name || '(未命名)';
    const key = layerKeyOf(name);
    if (!map.has(key)) {
      map.set(key, {
        key, label: LAYER_LABELS[key] || key, nodes: [], visible: true,
        expanded: key === 'wall',   // 墙体默认展开，其余分组按需展开
        checkbox: null, nodeChecks: [],
      });
    }
    map.get(key).nodes.push(o);
  });
  layerSystem.groups = [...map.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh'));
  if ($('layerCount')) $('layerCount').textContent = String(layerSystem.groups.length);
  renderLayerList();
}

function renderLayerList() {
  const list = $('layerList');
  if (!list) return;
  list.innerHTML = '';
  for (const g of layerSystem.groups) {
    const wrap = document.createElement('div');
    wrap.className = 'layer-group';

    const row = document.createElement('div');
    row.className = 'layer-row';
    const toggle = document.createElement('button');
    toggle.className = 'layer-toggle' + (g.expanded ? ' open' : '');
    toggle.type = 'button';
    toggle.textContent = g.expanded ? '▾' : '▸';
    toggle.title = g.expanded ? '收起逐项控制' : '展开逐项控制';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.addEventListener('click', () => { g.expanded = !g.expanded; renderLayerList(); });
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.addEventListener('change', () => {
      g.visible = cb.checked;
      g.nodes.forEach((n) => { n.visible = g.visible; });
      cb.indeterminate = false;
      g.nodeChecks.forEach((c) => { c.checked = g.visible; c.indeterminate = false; });
      markLayersCustom();
    });
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = g.label;
    const count = document.createElement('span');
    count.className = 'layer-count';
    count.textContent = String(g.nodes.length);
    row.append(toggle, cb, name, count);
    wrap.appendChild(row);
    g.checkbox = cb;

    if (g.expanded) {
      g.nodeChecks = [];
      const dup = new Map(), seen = new Map();
      g.nodes.forEach((n) => {
        const raw = n.name || '(未命名)';
        dup.set(raw, (dup.get(raw) || 0) + 1);
      });
      for (const node of g.nodes) {
        const raw = node.name || '(未命名)';
        const idx = seen.get(raw) || 0;
        seen.set(raw, idx + 1);
        const nr = document.createElement('label');
        nr.className = 'layer-row layer-node';
        const nc = document.createElement('input');
        nc.type = 'checkbox';
        nc.checked = node.visible;
        nc.addEventListener('change', () => {
          node.visible = nc.checked;
          syncGroupCheckbox(g);
          markLayersCustom();
        });
        const nm = document.createElement('span');
        nm.className = 'layer-name';
        nm.textContent = prettyNodeName(raw, idx, dup.get(raw));
        nr.append(nc, nm);
        wrap.appendChild(nr);
        g.nodeChecks.push(nc);
      }
    } else {
      g.nodeChecks = [];
    }
    list.appendChild(wrap);
  }
  layerSystem.groups.forEach(syncGroupCheckbox);
}

function setLayerPreset(key) {
  const hide = LAYER_HIDE[key] || LAYER_HIDE.all;
  layerSystem.preset = LAYER_HIDE[key] ? key : 'all';
  for (const g of layerSystem.groups) {
    g.visible = !hide.includes(g.key);
    g.nodes.forEach((n) => { n.visible = g.visible; });
    if (g.checkbox) { g.checkbox.checked = g.visible; g.checkbox.indeterminate = false; }
    g.nodeChecks.forEach((c) => { c.checked = g.visible; c.indeterminate = false; });
  }
  document.querySelectorAll('#layerPresets button').forEach((b) => {
    b.classList.toggle('on', b.dataset.layer === layerSystem.preset);
  });
}

/** URL 逐节点隐藏：&hide=wall_east,win2_glass（精确匹配 GLB 节点名，大小写不敏感） */
function hideNodesByNames(raw) {
  const names = new Set(String(raw || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  if (!names.size) return;
  for (const g of layerSystem.groups) {
    g.nodes.forEach((n) => {
      if (n.name && names.has(n.name.toLowerCase())) n.visible = false;
    });
    syncGroupCheckbox(g);
    g.nodeChecks.forEach((c, i) => { c.checked = g.nodes[i].visible; c.indeterminate = false; });
  }
  markLayersCustom();
}

function updateClipPlane() {
  const pct = THREE.MathUtils.clamp((+$('clipHeight')?.value || 45) / 100, 0.05, 0.95);
  if ($('clipHeightOut')) $('clipHeightOut').textContent = Math.round(pct * 100) + '%';
  const h = modelBounds.isEmpty()
    ? pct * 3
    : modelBounds.min.y + (modelBounds.max.y - modelBounds.min.y) * pct;
  layerSystem.clipPlane.constant = h;
}

function applyClip() {
  updateClipPlane();
  if (!modelRoot) return;
  const seen = new Set();
  modelRoot.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (seen.has(m)) continue;
      seen.add(m);
      m.clippingPlanes = layerSystem.clipOn ? [layerSystem.clipPlane] : null;
      m.clipShadows = layerSystem.clipOn;
      m.needsUpdate = true;
    }
  });
}

/* ============================================================
 * 通用走动人物层 —— 与任何模型解耦
 * 运行时从模型几何自动采样可行走网格；每人独立状态机：
 * 坐着/站着 → 走到随机目的地 → 停顿 → 再走。没有环形路径。
 * 不是教室专用代码：任何 GLB 都能叠加，数量由滑块或 ?agents=N 控制。
 * ==========================================================*/
const agentSystem = {
  root: new THREE.Group(),
  items: [],
  grid: null,
  baseSpeed: 0.75,
  t: 0,
};
let lastAgentCount = 6;   // 取消勾选后再打开时恢复上次人数
scene.add(agentSystem.root);
const AGENT_COLORS = [0x4a6fa5, 0xa5544a, 0x4a8a6f, 0x8a6f4a, 0x6f4a8a, 0x4a8a8a];

function clearAgents() {
  while (agentSystem.root.children.length) {
    const g = agentSystem.root.children.pop();
    g.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }
  agentSystem.items.length = 0;
  agentSystem.grid = null;
  agentSystem.t = 0;
}

const _ray = new THREE.Raycaster();
const _down = new THREE.Vector3(0, -1, 0);

/**
 * 行走采样范围：只用“地面/行走面”命名部件的包围盒，而不是整个模型的包围盒。
 * 远山、天空装饰把模型包围盒撑得很大时，固定格数的采样会被稀释到空地上，
 * 街道上反而采不到几个点，行人就没地方走。
 * 没有这类命名部件时（纯室内模型）退回模型包围盒。
 */
const WALK_SURFACE_RE = /^(ground|floor|street|road|plaza|path|sidewalk|lawn|grass|yard|quay|deck|platform|bridge|dock|pier|walkway|terrace|courtyard)/i;

function computeWalkBounds() {
  const b = new THREE.Box3();
  if (!modelRoot) return b;
  modelRoot.updateMatrixWorld(true);
  modelRoot.traverse((o) => {
    if (!o.isMesh) return;
    if (!WALK_SURFACE_RE.test(o.name || '')) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    b.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
  });
  return b;
}

/** 模型里是否存在命名行走面部件：有就按命名判定地面，没有才用纯几何判定 */
function hasNamedWalkSurfaces() {
  if (!modelRoot) return false;
  let found = false;
  modelRoot.traverse((o) => {
    if (found || !o.isMesh) return;
    if (WALK_SURFACE_RE.test(o.name || '')) found = true;
  });
  return found;
}

/**
 * 网格在世界坐标下的 Y 高度区间（three.js 是 Y-up，sculta 是 Z-up）。
 * 用于“头部空间”判定：斜屋面、栏杆这类薄而高的东西，用命中点高度判断会漏。
 */
const _yrCache = new Map();
function worldYRange(obj) {
  let r = _yrCache.get(obj.uuid);
  if (r) return r;
  if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
  const bb = obj.geometry.boundingBox.clone().applyMatrix4(obj.matrixWorld);
  r = [bb.min.y, bb.max.y];
  _yrCache.set(obj.uuid, r);
  return r;
}

/**
 * 判断某个水平位置能否站人：两段射线，室内户外通用。
 * ① 从头顶往下找脚下地表：优先取“命名行走面”网格（ground/floor/street/road/plaza/
 *    quay/deck/bridge/dock/pier…）。若模型完全没用这套命名约定，则退回“最近命中且
 *    高度在容差内”的几何判定。
 *    ——不能用“最近命中”直接当地面：房屋石基、岸顶压顶石这类高于街面的小构件
 *    会被误判成地面，人就站进了墙里。
 * ② 从模型顶上往下查该立柱是否被建筑/家具占据，天花与屋顶不算障碍。
 * 户外模型的最低点是地坪底面、行走面在其上方，单段射线会误判，故必须两段。
 */
function pointClear(x, z, grid) {
  if (grid.forceOpen) return true;
  const key = x.toFixed(2) + ',' + z.toFixed(2);
  const cached = grid.clearCache.get(key);
  if (cached !== undefined) return cached;

  _ray.ray.direction.copy(_down);
  _ray.near = 0;
  _ray.ray.origin.set(x, grid.floorY + grid.height * 0.9, z);
  _ray.ray.far = grid.height * 0.9 + 0.6;
  const low = modelRoot ? _ray.intersectObject(modelRoot, true) : [];
  if (!low.length) {
    grid.clearCache.set(key, false);
    return false;
  }
  const lowName = low[0].object.name || '';
  // 水面不可站：河/湖/渠即使低于地面也必须是障碍（桥面从上方命中时不算水）
  if (/^(water|river|canal|lake|pond|stream)/i.test(lowName)) {
    grid.clearCache.set(key, false);
    return false;
  }
  // 脚下地面：优先取“命名行走面”网格。模型完全没用这套命名约定时，
  // 退回“最近命中且高度在容差内”的几何判定。
  let groundHit = low[0];
  if (grid.namedSurfaces) {
    groundHit = low.find((h) => WALK_SURFACE_RE.test(h.object.name || '')) || null;
    if (!groundHit) {
      grid.clearCache.set(key, false);
      return false;
    }
  }
  const gy = groundHit.point.y;
  const groundName = groundHit.object.name || '';
  if (grid.namedSurfaces && gy > grid.floorY + grid.groundTol) {
    grid.clearCache.set(key, false);
    return false;   // 高于街面太多的“行走面”其实是屋顶/桥顶，不是落脚点
  }

  // 头部空间：地面之上、躯干高度范围内有实体就站不下。
  // 用该网格的世界包围盒高度区间判断，不用命中点高度——
  // 否则斜屋面、栏杆这类薄而高的东西会漏判成“没东西”。
  const stepTop = gy + 0.18;    // 齐脚高的台阶/路缘：能踩上去
  const bodyLo = gy + 0.18, bodyHi = gy + 1.75;
  let standY = gy;
  let blocked = false;
  for (const h of low) {
    if (h === groundHit) break;                 // 只看地面之上的东西
    const name = h.object.name || '';
    if (/^(ceiling|roof|top)/i.test(name)) continue;   // 天花/屋顶不算障碍
    const r = worldYRange(h.object);
    if (!r) continue;
    if (r[1] <= stepTop) {                     // 齐脚高：踩上去，不挡路
      if (r[1] > standY) standY = r[1];
      continue;
    }
    if (r[0] < bodyHi && r[1] > bodyLo) {       // 躯干高度有实体 → 站不下
      blocked = true;
      break;
    }
  }
  const ok = !blocked;
  grid.clearCache.set(key, ok);
  if (ok) {
    grid.groundY.set(key, standY);
    grid.surface.set(key, groundName);
  }
  return ok;
}

/**
 * 街道连通性剪枝：如果模型里存在 street/road/plaza/path 命名的行走面，
 * 只保留与这些街道相连的可行走节点。这样建筑背后的封闭小院、山后空地
 * 不会成为与街道隔绝的“孤岛”，人被随机投进去会走不出去。
 * 没有街道命名的模型（室内）不做任何删减。
 */
function pruneWalkComponents(grid) {
  const N = grid.nodes.length;
  const seen = new Uint8Array(N);
  const comps = [];
  for (let s = 0; s < N; s++) {
    if (!grid.nodes[s].walkable || seen[s]) continue;
    const q = [s];
    seen[s] = 1;
    const comp = [];
    while (q.length) {
      const id = q.pop();
      comp.push(id);
      const n = grid.nodes[id];
      const neigh = [];
      if (n.ix > 0) neigh.push(id - grid.nz);
      if (n.ix < grid.nx - 1) neigh.push(id + grid.nz);
      if (n.iz > 0) neigh.push(id - 1);
      if (n.iz < grid.nz - 1) neigh.push(id + 1);
      for (const ni of neigh) {
        if (ni < 0 || ni >= N || seen[ni] || !grid.nodes[ni].walkable) continue;
        seen[ni] = 1;
        q.push(ni);
      }
    }
    comps.push(comp);
  }
  const anchorRe = /^(street|road|plaza|path|sidewalk)/i;
  const walkRe = /^(street|road|plaza|path|sidewalk|bridge|dock|pier|quay|deck|platform)/i;
  const anchored = comps.filter((comp) => comp.some((id) => {
    const n = grid.nodes[id];
    return anchorRe.test(grid.surface.get(n.x.toFixed(2) + ',' + n.z.toFixed(2)) || '');
  }));
  if (!anchored.length) return;
  // 只保留与街道同属一个连通片的节点：其中命名行走面（街/路/桥/码头）全留，
  // 再向外放宽两格，收编街口、桥头坡道这类“未命名但属于街道过渡”的地面节点；
  // 建筑背后的封闭小院与远处基座空地既不在锚定连通片里、也离街道超过两格，全部不参与随机投点。
  const keep = new Uint8Array(N);
  const surfOf = (n) => grid.surface.get(n.x.toFixed(2) + ',' + n.z.toFixed(2)) || '';
  for (const comp of anchored) {
    for (const id of comp) if (walkRe.test(surfOf(grid.nodes[id]))) keep[id] = 1;
  }
  // 外扩按“米数”而不是“格数”：格距随模型尺寸变化，两格在大小镇上含义完全不同
  const dilate = Math.max(1, Math.round(2.5 / Math.max(0.2, grid.cell)));
  for (let pass = 0; pass < dilate; pass++) {
    const add = [];
    for (let id = 0; id < N; id++) {
      if (keep[id] || !grid.nodes[id].walkable) continue;
      const n = grid.nodes[id];
      const nb = [];
      if (n.ix > 0) nb.push(id - grid.nz);
      if (n.ix < grid.nx - 1) nb.push(id + grid.nz);
      if (n.iz > 0) nb.push(id - 1);
      if (n.iz < grid.nz - 1) nb.push(id + 1);
      if (nb.some((ni) => keep[ni])) add.push(id);
    }
    if (!add.length) break;
    add.forEach((id) => { keep[id] = 1; });
  }
  grid.nodes.forEach((n, id) => {
    if (n.walkable && !keep[id]) n.walkable = false;
  });
}

/** 按模型包围盒自动铺网格；不读任何模型专用坐标 */
function buildWalkGrid(bounds, height) {
  const size = new THREE.Vector3();
  bounds.getSize(size);
  // 采样框：优先用“行走面”命名部件的包围盒，远山、天空等撑大的空白区域不参与采样；
  // 没有这类部件时（纯室内模型）退回模型包围盒。
  const wb = computeWalkBounds();
  const sb = wb.isEmpty() ? bounds : wb;
  const sSize = new THREE.Vector3();
  sb.getSize(sSize);
  const minSpan = Math.max(0.01, Math.min(sSize.x, sSize.z));
  const inset = Math.min(Math.max(height * 0.3, minSpan * 0.06), minSpan * 0.25);
  const cell = THREE.MathUtils.clamp(Math.max(sSize.x, sSize.z) / 26, 0.35, 0.8);
  const innerX = Math.max(0.1, sSize.x - 2 * inset);
  const innerZ = Math.max(0.1, sSize.z - 2 * inset);
  const nx = Math.round(THREE.MathUtils.clamp(innerX / cell, 4, 26));
  const nz = Math.round(THREE.MathUtils.clamp(innerZ / cell, 4, 26));
  const grid = {
    nx, nz, cell,
    floorY: bounds.min.y + 0.02,
    topY: bounds.max.y,
    groundTol: Math.max(0.12, height * 0.2),
    height,
    stepX: innerX / (nx - 1),
    stepZ: innerZ / (nz - 1),
    idealDist: THREE.MathUtils.clamp(Math.max(size.x, size.z) * 0.35, 1.4, 4.2),
    clearCache: new Map(),
    groundY: new Map(),
    surface: new Map(),
    namedSurfaces: hasNamedWalkSurfaces(),
    forceOpen: false,
    nodes: [],
  };
  const originX = sb.min.x + inset;
  const originZ = sb.min.z + inset;
  // 先用命名约定标定行走面高度：只看 ground/floor/street/road/plaza 等地面层，
  // 忽略屋顶/建筑/树/山，避免河床、地下基座或远山把 floorY 拉偏。
  const groundRe = /^(ground|floor|street|road|plaza|path|lawn|grass|yard|sidewalk|quay|deck|platform)/i;
  const cand = [];
  if (modelRoot) {
    const rayTop = grid.topY + 1;
    for (let ix = 0; ix < nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        const x = originX + ix * grid.stepX;
        const z = originZ + iz * grid.stepZ;
        _ray.ray.origin.set(x, rayTop, z);
        _ray.ray.direction.copy(_down);
        _ray.near = 0;
        _ray.far = rayTop - bounds.min.y + 2;
        const hits = _ray.intersectObject(modelRoot, true);
        const gh = hits.find((h) => groundRe.test(h.object.name || ''));
        if (gh) cand.push(gh.point.y);
      }
    }
    if (cand.length >= 3) {
      // 同高地面成片出现才算“行走面”：取出现次数够多的最高一档（如街道 0.10 高于基座 0.0）
      const bins = new Map();
      for (const h of cand) {
        const k = Math.round(h * 50) / 50;
        bins.set(k, (bins.get(k) || 0) + 1);
      }
      const need = Math.max(3, Math.floor(nx * nz * 0.03));
      const frequent = [...bins.entries()].filter(([, n]) => n >= need).sort((a, b) => b[0] - a[0]);
      if (frequent.length) grid.floorY = frequent[0][0];
    }
  }
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      const x = originX + ix * grid.stepX;
      const z = originZ + iz * grid.stepZ;
      const node = { id: ix * nz + iz, ix, iz, x, z, walkable: pointClear(x, z, grid) };
      // 记录该点实际地面高度：街面 0.10 与地坪 0.0 有落差，
      // 行人贴着各自脚下的面走，不会整体悬空或陷进地里
      node.groundY = grid.groundY.get(x.toFixed(2) + ',' + z.toFixed(2)) ?? grid.floorY;
      grid.nodes.push(node);
    }
  }
  // 模型没有地面层命名时保留兜底：用采样到的地表高度中位数校正一次
  if (!cand.length) {
    const groundHeights = [...grid.groundY.values()].sort((a, b) => a - b);
    if (groundHeights.length > 3) {
      const median = groundHeights[Math.floor(groundHeights.length / 2)];
      if (Math.abs(median - grid.floorY) > 0.02) {
        grid.floorY = median;
        grid.clearCache.clear();
        grid.groundY.clear();
        grid.nodes.forEach((n) => { n.walkable = pointClear(n.x, n.z, grid); });
      }
    }
  }
  if (!grid.forceOpen) pruneWalkComponents(grid);
  // 模型没有地板或过于拥挤时退化为全开网格，保证人物仍可走动
  if (grid.nodes.filter((n) => n.walkable).length < 3) {
    grid.forceOpen = true;
    grid.clearCache.clear();
    grid.nodes.forEach((n) => { n.walkable = true; });
  }
  grid.isClear = (a, b) => {
    // 步长取格距的 1/4：确保两格之间的障碍（木箱、压顶石）一定被采样到
    const steps = Math.max(3, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (grid.cell * 0.25)));
    for (let s = 1; s < steps; s++) {
      const u = s / steps;
      if (!pointClear(a.x + (b.x - a.x) * u, a.z + (b.z - a.z) * u, grid)) return false;
    }
    return true;
  };
  return grid;
}

function nearestNode(grid, x, z) {
  let best = null, bd = Infinity;
  for (const n of grid.nodes) {
    if (!n.walkable) continue;
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

/** 四邻域 A*，返回从当前节点到目标节点的折线 */
function findPath(grid, start, goal) {
  if (!start || !goal || start.id === goal.id) return null;
  const N = grid.nodes.length;
  const gScore = new Float64Array(N).fill(Infinity);
  const fScore = new Float64Array(N).fill(Infinity);
  const came = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const open = [start.id];
  gScore[start.id] = 0;
  fScore[start.id] = Math.hypot(start.x - goal.x, start.z - goal.z);
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (fScore[open[i]] < fScore[open[bi]]) bi = i;
    const cur = open.splice(bi, 1)[0];
    if (cur === goal.id) {
      const path = [];
      let k = cur;
      while (k !== -1) {
        const n = grid.nodes[k];
        path.push({ x: n.x, z: n.z });
        k = came[k];
      }
      return path.reverse();
    }
    closed[cur] = 1;
    const n = grid.nodes[cur];
    const neigh = [];
    if (n.ix > 0) neigh.push(n.id - grid.nz);
    if (n.ix < grid.nx - 1) neigh.push(n.id + grid.nz);
    if (n.iz > 0) neigh.push(n.id - 1);
    if (n.iz < grid.nz - 1) neigh.push(n.id + 1);
    for (const ni of neigh) {
      if (ni < 0 || ni >= N || closed[ni] || !grid.nodes[ni].walkable) continue;
      const m = grid.nodes[ni];
      // 连线检测：只查节点本身会漏掉“正好卡在两格之间”的障碍
      // （木箱、压顶石、矮墙正好落在两格中点时，人会直接穿过去）
      if (!grid.isClear(n, m)) continue;
      const tentative = gScore[cur] + Math.hypot(m.x - n.x, m.z - n.z);
      if (tentative >= gScore[ni]) continue;
      came[ni] = cur;
      gScore[ni] = tentative;
      fScore[ni] = tentative + Math.hypot(m.x - goal.x, m.z - goal.z);
      if (!open.includes(ni)) open.push(ni);
    }
  }
  return null;
}

/** 视线可达就合并中间格点，避免走出机械的锯齿 */
function simplifyPath(grid, path) {
  if (path.length <= 2) return path;
  const out = [];
  let i = 0;
  while (i < path.length - 1) {
    let j = path.length - 1;
    while (j > i + 1 && !grid.isClear(path[i], path[j])) j--;
    out.push(path[i]);
    i = j;
  }
  out.push(path[path.length - 1]);
  return out;
}

/** 目的地偏好：中远距离，避开已有的人和其他人的目的地 */
function pickDestination(grid, self, items) {
  let best = null, bestScore = -Infinity;
  for (let k = 0; k < 20; k++) {
    const n = grid.nodes[(Math.random() * grid.nodes.length) | 0];
    if (!n.walkable) continue;
    const d = Math.hypot(n.x - self.position.x, n.z - self.position.z);
    if (d < grid.cell * 1.6) continue;
    let score = -Math.abs(d - grid.idealDist);
    for (const o of items) {
      if (o === self) continue;
      const od = Math.hypot(n.x - o.position.x, n.z - o.position.z);
      if (od < 0.8) score -= (0.8 - od) * 5;
      const otherAi = o.userData.ai;
      if (otherAi?.target) {
        const td = Math.hypot(n.x - otherAi.target.x, n.z - otherAi.target.z);
        if (td < 0.8) score -= (0.8 - td) * 3;
      }
    }
    if (score > bestScore) { bestScore = score; best = n; }
  }
  return best;
}

function pickStartNode(grid, placed) {
  let best = null, bestScore = -Infinity;
  for (let k = 0; k < 24; k++) {
    const n = grid.nodes[(Math.random() * grid.nodes.length) | 0];
    if (!n.walkable) continue;
    let score = Math.random() * 0.4;
    for (const o of placed) {
      const d = Math.hypot(n.x - o.position.x, n.z - o.position.z);
      if (d < 1.0) score -= (1.0 - d) * 4;
    }
    if (score > bestScore) { bestScore = score; best = n; }
  }
  return best || grid.nodes.find((n) => n.walkable) || grid.nodes[0];
}

function assignWalk(g) {
  const ai = g.userData.ai;
  const grid = agentSystem.grid;
  if (!grid) return false;
  const dest = pickDestination(grid, g, agentSystem.items);
  if (!dest) { ai.mode = 'idle'; ai.timer = 0.8; return false; }
  const start = nearestNode(grid, g.position.x, g.position.z);
  const raw = findPath(grid, start, dest);
  if (!raw || raw.length < 2) { ai.mode = 'idle'; ai.timer = 1; return false; }
  const path = simplifyPath(grid, raw);
  if (path.length < 2) { ai.mode = 'idle'; ai.timer = 1; return false; }
  ai.path = path;
  ai.idx = 1;
  ai.target = { x: dest.x, z: dest.z };
  ai.mode = 'walk';
  return true;
}

function buildAgents(n) {
  clearAgents();
  const toggle = $('chkAgents');
  const enabled = !toggle || toggle.checked;
  n = enabled ? Math.max(0, Math.min(24, n | 0)) : 0;
  if (enabled && n > 0) lastAgentCount = n;
  if ($('agentN')) { $('agentN').value = n; $('agentNOut').textContent = n; }
  if ($('agentCount')) $('agentCount').textContent = n;
  if (!n || !modelBounds || modelBounds.isEmpty() || !modelRoot) return;

  const s = new THREE.Vector3();
  modelBounds.getSize(s);
  const totalH = Math.max(0.5, Math.min(s.y * 0.5, 1.8));
  const headR = totalH * 0.085;
  const bodyH = totalH - 2 * headR;
  const grid = buildWalkGrid(modelBounds, totalH);
  agentSystem.grid = grid;
  agentSystem.baseSpeed = THREE.MathUtils.clamp(Math.max(s.x, s.z) * 0.085, 0.35, 0.95);
  const cx = (modelBounds.min.x + modelBounds.max.x) / 2;
  const cz = (modelBounds.min.z + modelBounds.max.z) / 2;

  for (let i = 0; i < n; i++) {
    const start = pickStartNode(grid, agentSystem.items);
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(totalH * 0.17, bodyH, totalH * 0.12),
      new THREE.MeshStandardMaterial({ color: AGENT_COLORS[i % AGENT_COLORS.length], roughness: 0.75 })
    );
    body.position.y = bodyH / 2;
    body.castShadow = true;
    g.add(body);
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(headR, 14, 10),
      new THREE.MeshStandardMaterial({ color: 0xe8c9a8, roughness: 0.8 })
    );
    head.position.y = bodyH + headR;
    head.castShadow = true;
    g.add(head);

    const walking = Math.random() < 0.6;
    const ai = {
      mode: walking ? 'walk' : 'idle',
      timer: walking ? 0 : THREE.MathUtils.randFloat(2, 9),
      speed: agentSystem.baseSpeed * THREE.MathUtils.randFloat(0.75, 1.3),
      path: [], idx: 0, target: null,
      walkPhase: Math.random() * Math.PI * 2,
    };
    g.userData.ai = ai;
    g.userData.phase = Math.random() * Math.PI * 2;
    // 立即落位：第一帧就不会堆在原点
    ai.baseY = start.groundY ?? grid.floorY;
    g.position.set(start.x, ai.baseY, start.z);
    g.rotation.y = Math.atan2(cx - start.x, cz - start.z);
    agentSystem.root.add(g);
    agentSystem.items.push(g);
    if (walking) assignWalk(g);
  }
}

function updateAgents(dt) {
  const grid = agentSystem.grid;
  if (!grid || !agentSystem.items.length) return;
  agentSystem.t += dt;
  for (const g of agentSystem.items) {
    const ai = g.userData.ai;

    if (ai.mode === 'idle') {
      ai.baseY = grid.floorY;
      g.position.y = grid.floorY;
      ai.timer -= dt;
      if (ai.timer <= 0) assignWalk(g);
      continue;
    }

    if (ai.mode === 'pause') {
      ai.baseY = grid.floorY;
      g.position.y = grid.floorY;
      ai.timer -= dt;
      if (ai.timer <= 0) {
        if (Math.random() < 0.8) assignWalk(g);
        else { ai.mode = 'idle'; ai.timer = THREE.MathUtils.randFloat(2, 7); }
      }
      continue;
    }

    if (ai.idx >= ai.path.length) {
      ai.mode = 'pause';
      ai.timer = THREE.MathUtils.randFloat(0.5, 2.2);
      ai.target = null;
      ai.baseY = grid.floorY;
      g.position.y = grid.floorY;
      continue;
    }

    const wp = ai.path[ai.idx];
    const dx = wp.x - g.position.x, dz = wp.z - g.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.06) {
      g.position.x = wp.x; g.position.z = wp.z;
      ai.idx++;
      continue;
    }
    // 与近处的人错身时减速，避免叠在一起
    let slow = 1;
    for (const o of agentSystem.items) {
      if (o === g) continue;
      const d = Math.hypot(o.position.x - g.position.x, o.position.z - g.position.z);
      if (d < 0.45) slow = Math.min(slow, 0.35);
    }
    const step = Math.min(dist, ai.speed * dt * slow);
    g.position.x += (dx / dist) * step;
    g.position.z += (dz / dist) * step;
    g.rotation.y = Math.atan2(dx, dz);
    ai.walkPhase += dt * ai.speed * 7;
    // 贴地：目标点高度就是脚下那层地面（街面 0.10 / 地坪 0.0），平滑过渡。
    // 走路摆动是叠加在基准高度上的偏移量，不能累加进 position.y，否则人会浮起来。
    const targetY = wp.groundY ?? grid.floorY;
    ai.baseY = (ai.baseY ?? grid.floorY) + (targetY - (ai.baseY ?? grid.floorY)) * Math.min(1, dt * 8);
    g.position.y = ai.baseY + Math.abs(Math.sin(ai.walkPhase)) * 0.014;
  }
}

function setLoading(on, text) {
  $('loading').style.display = on ? 'flex' : 'none';
  if (text) $('loadingText').textContent = text;
}

function loadModel(url, name) {
  setLoading(true, '加载 ' + name + ' …');
  new GLTFLoader().load(url, (gltf) => {
    if (modelRoot) { scene.remove(modelRoot); disposeScene(modelRoot); }
    modelRoot = gltf.scene;
    modelRoot.updateMatrixWorld(true);
    scene.add(modelRoot);

    modelBounds = new THREE.Box3().setFromObject(modelRoot);
    _yrCache.clear();
    currentUrl = url;
    currentName = name;
    $('modelName').textContent = name;
    setLoading(false);

    let tri = 0;
    modelRoot.traverse((o) => {
      if (!o.isMesh) return;
      tri += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
      o.castShadow = true;
      o.receiveShadow = true;
    });
    $('statTri').textContent = tri ? (tri / 1000).toFixed(1) + 'k tri' : '--';

    buildLayers();
    setLayerPreset(Q.get('layers') || 'all');
    hideNodesByNames(Q.get('hide'));
    if (Q.get('clip') === '1' && $('chkClip')) {
      $('chkClip').checked = true;
      layerSystem.clipOn = true;
    }
    if (Q.get('clipH') && $('clipHeight')) $('clipHeight').value = Q.get('clipH');
    applyClip();

    buildAgents(Q.has('agents') ? (+Q.get('agents') || 0) : (+$('agentN').value || 0));
    applySun();
    const cam = Q.get('cam');
    if (cam && CAM_PRESETS[cam]) applyCamera(cam);
    else frameModel(new THREE.Vector3(-0.62, 0.62, -0.78), 0.12);

    if (AUTO_SHOT) {
      // 等环境/阴影烘焙完成后自动下载一帧，便于批量截图
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(downloadShot, 250)));
    }
  }, undefined, (err) => {
    console.error(err);
    setLoading(false);
    flash('模型加载失败：' + name);
  });
}

/* ============================================================
 * 通用机位：全部基于包围盒计算，不含任何模型专用坐标
 * ==========================================================*/
const CAM_PRESETS = {
  overview: { dir: [-0.62, 0.72, -0.78], pad: 0.12, mode: 'orbit' },
  top:      { dir: [0, 1, 0.0001],       pad: 0.10, mode: 'orbit' },
  front:    { dir: [0, 0.12, -1],        pad: 0.12, mode: 'orbit' },
  side:     { dir: [1, 0.12, 0],         pad: 0.12, mode: 'orbit' },
  iso:      { dir: [0.72, 0.42, 0.55],   pad: 0.12, mode: 'orbit' },
  inside:   { dir: null, pad: 0, mode: 'fly' },   // 站进模型内部
};

/**
 * 精确框取：把包围盒 8 角投影到相机基，解出刚好装下所有角的距离。
 * 对任意尺寸/任意朝向模型都适用。
 */
function frameModel(dir, pad = 0.12) {
  if (modelBounds.isEmpty()) return;
  const size = modelBounds.getSize(new THREE.Vector3());
  const center = modelBounds.getCenter(new THREE.Vector3());
  const d = dir.clone().normalize();

  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(up, d).normalize();
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  const camUp = new THREE.Vector3().crossVectors(d, right).normalize();

  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const tanV = Math.tan(vFov / 2);
  const tanH = tanV * camera.aspect;

  // 对每个角点求：距离需要满足 z >= rel·d + |x|/tanH 且 z >= rel·d + |y|/tanV
  let dist = 0;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const rel = new THREE.Vector3(sx * size.x / 2, sy * size.y / 2, sz * size.z / 2);
    const along = rel.dot(d);
    const x = Math.abs(rel.dot(right));
    const y = Math.abs(rel.dot(camUp));
    dist = Math.max(dist, along + x / tanH, along + y / tanV);
  }
  dist = Math.max(dist * (1 + pad), size.length() * 0.35, 0.5);

  camera.position.copy(center).addScaledVector(d, dist);
  orbit.target.copy(center);
  camera.lookAt(center);
  syncFlyFromCamera();
}

/** 站进模型内部：高度取包围盒 30%，朝最长水平轴方向看向中心。 */
function frameInside() {
  if (modelBounds.isEmpty()) return;
  const size = modelBounds.getSize(new THREE.Vector3());
  const center = modelBounds.getCenter(new THREE.Vector3());
  const eyeY = modelBounds.min.y + Math.max(size.y * 0.45, 0.6);
  // 站在最长轴一端内侧，看向中心 —— 对房间/产品都通用
  const alongX = size.x >= size.z;
  const span = alongX ? size.x : size.z;
  const inset = Math.min(span * 0.32, 2.4);
  const pos = center.clone();
  pos.y = eyeY;
  if (alongX) pos.x -= inset; else pos.z -= inset;
  camera.position.copy(pos);
  orbit.target.copy(center);
  orbit.target.y = eyeY;
  camera.lookAt(orbit.target);
  syncFlyFromCamera();
}

function applyCamera(key) {
  const p = CAM_PRESETS[key];
  if (!p) return;
  if (key === 'inside') frameInside();
  else frameModel(new THREE.Vector3(...p.dir), p.pad);
  setCamMode(p.mode);
  document.querySelectorAll('#camPresets button').forEach((b) => b.classList.toggle('on', b.dataset.cam === key));
}

/* ============================================================
 * 相机模式：穿透漫游（无碰撞） / 轨道
 * ==========================================================*/
let yaw = 0, pitch = 0;
const keys = new Set();

function syncFlyFromCamera() {
  const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
  yaw = e.y; pitch = e.x;
}

function setCamMode(mode) {
  state.camMode = mode;
  orbit.enabled = mode === 'orbit';
  document.querySelectorAll('#segCameraMode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('modeHint').textContent = mode === 'fly'
    ? '穿透漫游：滚轮前后移动相机 · 左键拖拽转向 · 右键拖拽位移 · WASD 移动 · Q/E 升降 · Shift 加速。无碰撞。'
    : '轨道模式：滚轮前后移动相机 · 左键旋转 · 右键平移。相机绕模型外部运动。';
}

/* 鼠标拖拽（fly 模式）：左键转向，右键平移；不用 pointer lock，避免挡住面板点击 */
let dragging = false, dragButton = -1, lastX = 0, lastY = 0;

/** 右键平移：按相机到模型中心的距离把像素换算成世界位移，让画面跟着鼠标走（Blender 式手感） */
function panByPixels(dx, dy) {
  const focus = modelBounds.isEmpty()
    ? new THREE.Vector3()
    : modelBounds.getCenter(new THREE.Vector3());
  const dist = Math.max(camera.position.distanceTo(focus), 0.5);
  const h = canvas.clientHeight || VIEW_H;
  const k = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * dist / h;
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  camera.position.addScaledVector(right, -dx * k);
  camera.position.addScaledVector(up, dy * k);
}

/** 滚轮 = 相机前后移动（dolly），不是改视场角。焦段由面板滑块独立控制。 */
function dollyBy(rawDelta) {
  if (!rawDelta || !Number.isFinite(rawDelta)) return;
  const unit = THREE.MathUtils.clamp(Math.abs(rawDelta) / 100, 0.2, 4);
  const sign = Math.sign(rawDelta);
  if (state.camMode === 'fly') {
    // 拖拽刚改过的 yaw/pitch 要到下一帧才写入 quaternion，先同步，避免滚轮吞掉转向
    camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
  }
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const size = modelBounds.isEmpty()
    ? 2
    : Math.max(0.5, modelBounds.getSize(new THREE.Vector3()).length());

  if (state.camMode === 'orbit') {
    const dir = camera.position.clone().sub(orbit.target);
    const dist = Math.max(dir.length(), 1e-4);
    dir.divideScalar(dist);
    const step = Math.max(0.08, dist * 0.1) * unit;
    const next = THREE.MathUtils.clamp(dist + sign * step, Math.max(0.12, size * 0.01), 1000);
    camera.position.copy(orbit.target).addScaledVector(dir, next);
  } else {
    const step = Math.max(0.12, size * 0.015) * unit * (keys.has('shift') ? 3 : 1);
    camera.position.addScaledVector(forward, -sign * step);
    orbit.target.copy(camera.position).addScaledVector(forward, 1);
  }
}

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? VIEW_H : 1;
  dollyBy(e.deltaY * scale);
}, { passive: false });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  if (state.camMode !== 'fly') return;
  if (e.button !== 0 && e.button !== 2) return;
  dragging = true; dragButton = e.button;
  lastX = e.clientX; lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastX, dy = e.clientY - lastY;
  lastX = e.clientX; lastY = e.clientY;
  if (dragButton === 0) {
    yaw -= dx * 0.003 * state.lookSpeed;
    pitch -= dy * 0.003 * state.lookSpeed;
    pitch = THREE.MathUtils.clamp(pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
  } else if (dragButton === 2) {
    panByPixels(dx, dy);
  }
});
canvas.addEventListener('pointerup', (e) => {
  dragging = false; dragButton = -1;
  try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
});
canvas.addEventListener('pointercancel', (e) => {
  dragging = false; dragButton = -1;
  try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
});

window.addEventListener('keydown', (e) => {
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  const k = e.key.toLowerCase();
  keys.add(k);
  if (k === 'p') { downloadShot(); e.preventDefault(); }
  if (k === 'f') { frameModel(new THREE.Vector3(-0.62, 0.62, -0.78), 0.12); e.preventDefault(); }
  if (k === 'r') { applyCamera('overview'); e.preventDefault(); }
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => keys.clear());

const forward = new THREE.Vector3();
const rightV = new THREE.Vector3();
const move = new THREE.Vector3();

function updateFly(dt) {
  camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));

  const speed = state.moveSpeed * dt * (keys.has('shift') ? 3 : 1);
  forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
  rightV.set(1, 0, 0).applyQuaternion(camera.quaternion);
  move.set(0, 0, 0);

  if (keys.has('w')) move.add(forward);
  if (keys.has('s')) move.sub(forward);
  if (keys.has('d')) move.add(rightV);
  if (keys.has('a')) move.sub(rightV);
  if (keys.has('e')) move.y += 1;
  if (keys.has('q')) move.y -= 1;

  if (move.lengthSq() > 0) camera.position.addScaledVector(move.normalize(), speed);
  orbit.target.copy(camera.position).addScaledVector(forward, 1);
}

/* ============================================================
 * 渲染循环
 * ==========================================================*/
const clock = new THREE.Clock();
let frames = 0, fpsTimer = 0, lastHud = performance.now();

function renderFrame() {
  if (composer) composer.render();
  else renderer.render(scene, camera);
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  if (state.camMode === 'orbit') orbit.update();
  else updateFly(dt);
  updateAgents(dt);

  renderFrame();

  frames++; fpsTimer += dt;
  const now = performance.now();
  if (now - lastHud > 400) {
    $('statFps').textContent = fpsTimer > 0 ? Math.round(frames / fpsTimer) + ' fps' : '-- fps';
    frames = 0; fpsTimer = 0; lastHud = now;
    const p = camera.position;
    $('roPos').textContent = `x ${p.x.toFixed(2)} · y ${p.y.toFixed(2)} · z ${p.z.toFixed(2)}`;
  }
}

/* ---------- 截图 ---------- */
function downloadShot() {
  // 截屏瞬间隐藏全部 UI —— 导出的是纯 3D 画面，不带面板/HUD
  document.body.classList.add('shot-mode');
  renderFrame();
  canvas.toBlob((blob) => {
    document.body.classList.remove('shot-mode');
    if (!blob) { flash('截图失败'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const base = (currentName.replace(/\.(glb|gltf)$/i, '') || 'model').replace(/[\\/:*?"<>|]/g, '_');
    a.download = `${base}-${Date.now()}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    flash('已保存 PNG（纯画面，无 UI）');
  }, 'image/png');
}

let toastTimer = null;
function flash(msg) {
  let el = $('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#2b313c;color:#e8ecf2;padding:8px 16px;border-radius:8px;font:13px system-ui;z-index:99;opacity:0;transition:opacity .2s;pointer-events:none';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.opacity = '0'; }, 1600);
}

/* ============================================================
 * UI 绑定
 * ==========================================================*/
function bindRange(id, key, fmt, after) {
  const el = $(id), out = $(id + 'Out');
  if (!el) return;
  const apply = () => {
    const v = parseFloat(el.value);
    state[key] = v;
    if (out) out.textContent = fmt(v);
    if (after) after(v);
  };
  el.addEventListener('input', apply);
  apply();
}
function bindCheck(id, key, after) {
  const el = $(id);
  if (!el) return;
  const apply = () => { state[key] = el.checked; if (after) after(el.checked); };
  el.addEventListener('change', apply);
  apply();
}

/* 模型下拉：由自动发现列表填充 */
function populateModels() {
  const sel = $('modelSelect');
  sel.innerHTML = '';
  MODEL_LIST.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.url;
    opt.textContent = m.name;
    sel.appendChild(opt);
  });
  $('modelCount').textContent = String(MODEL_LIST.length);

  const wanted = Q.get('model');
  let initial = MODEL_LIST[0];
  if (wanted) {
    const hit = MODEL_LIST.find((m) => m.name === wanted || m.name === wanted + '.glb' || m.url.endsWith(wanted));
    if (hit) initial = hit;
    else if (/^https?:/.test(wanted)) initial = { url: wanted, name: decodeURIComponent(wanted.split('/').pop()) };
  }
  if (initial) {
    sel.value = initial.url;
    loadModel(initial.url, initial.name);
  } else {
    setLoading(false);
    flash('src/models 下没有 GLB');
  }
}
populateModels();
$('modelSelect').addEventListener('change', (e) => {
  const opt = e.target.selectedOptions[0];
  loadModel(e.target.value, opt ? opt.textContent : 'model');
});

/* 机位 */
document.querySelectorAll('#camPresets button').forEach((btn) => {
  btn.addEventListener('click', () => applyCamera(btn.dataset.cam));
});
document.querySelectorAll('#segCameraMode button').forEach((btn) => {
  btn.addEventListener('click', () => setCamMode(btn.dataset.mode));
});
$('btnReset').addEventListener('click', () => applyCamera('overview'));
$('btnFrame').addEventListener('click', () => frameModel(new THREE.Vector3(-0.62, 0.62, -0.78), 0.12));
$('btnShot').addEventListener('click', downloadShot);

$('focal')?.addEventListener('input', (e) => setFocal(+e.target.value));
bindRange('moveSpeed', 'moveSpeed', (v) => v.toFixed(1));
bindRange('lookSpeed', 'lookSpeed', (v) => v.toFixed(2));

/* 环境 */
$('envPreset').addEventListener('change', (e) => {
  state.env = e.target.value;
  $('gradEditor').style.display = state.env === 'gradient' ? 'block' : 'none';
  if (state.env === 'file') { $('hdrInput').click(); return; }
  setEnv(state.env);
});
$('chkSky')?.addEventListener('change', (e) => { state.skyOn = e.target.checked; applySky(); });
$('skyPreset')?.addEventListener('change', (e) => { state.skyPreset = e.target.value; applySky(); });
$('chkSkyEnv')?.addEventListener('change', (e) => {
  state.skyEnv = e.target.checked;
  if (!state.skyEnv && envRT) scene.environment = envRT.texture;
  applySky();
});
$('gradEditor').style.display = 'none';
['gradTop', 'gradMid', 'gradBot'].forEach((id) => $(id).addEventListener('input', () => {
  if (state.env === 'gradient') setEnv('gradient');
}));
bindRange('envIntensity', 'envIntensity', (v) => v.toFixed(2), (v) => { scene.environmentIntensity = v; });
bindRange('envRotation', 'envRotation', (v) => v.toFixed(0) + '°', () => applyBackground());
bindRange('bgBlur', 'bgBlur', (v) => v.toFixed(2), () => applyBackground());
bindCheck('chkEnvAsBg', 'envAsBg', () => applyBackground());
bindCheck('chkShowBg', 'showBg', () => applyBackground());
$('hdrInput').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (f) applyHDRI(await f.arrayBuffer());
});

/* 光源 */
document.querySelectorAll('#segLightPreset button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = LIGHT_PRESETS[btn.dataset.lp];
    if (!p) return;
    Object.assign(state, {
      sunAz: p.az, sunEl: p.el, sunInt: p.intensity, sunTemp: p.temp, fill: p.fill, envInt: p.envInt,
    });
    $('sunAzimuth').value = p.az; $('sunAzimuthOut').textContent = p.az + '°';
    $('sunElevation').value = p.el; $('sunElevationOut').textContent = p.el + '°';
    $('sunIntensity').value = p.intensity; $('sunIntensityOut').textContent = p.intensity.toFixed(2);
    $('sunTemp').value = p.temp; $('sunTempOut').textContent = p.temp + 'K';
    $('fillIntensity').value = p.fill; $('fillIntensityOut').textContent = p.fill.toFixed(2);
    $('envIntensity').value = p.envInt; $('envIntensityOut').textContent = p.envInt.toFixed(2);
    scene.environmentIntensity = p.envInt;
    setEnv(p.env);
    state.skyPreset = btn.dataset.lp === 'golden' ? 'golden' : 'clear';
    if ($('skyPreset')) $('skyPreset').value = state.skyPreset;
    applySun();
    document.querySelectorAll('#segLightPreset button').forEach((b) => b.classList.toggle('on', b === btn));
  });
});
bindRange('sunAzimuth', 'sunAz', (v) => v.toFixed(0) + '°', applySun);
bindRange('sunElevation', 'sunEl', (v) => v.toFixed(0) + '°', applySun);
bindRange('sunIntensity', 'sunInt', (v) => v.toFixed(2), applySun);
bindRange('sunTemp', 'sunTemp', (v) => v.toFixed(0) + 'K', applySun);
bindRange('shadowRadius', 'shadowRadius', (v) => v.toFixed(1), applySun);
bindRange('fillIntensity', 'fill', (v) => v.toFixed(2), applySun);
bindCheck('chkShadow', 'shadow', applySun);

/* 画面 */
$('toneMapping').addEventListener('change', (e) => {
  const map = {
    aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping,
    neutral: THREE.NeutralToneMapping, reinhard: THREE.ReinhardToneMapping,
    linear: THREE.LinearToneMapping,
  };
  renderer.toneMapping = map[e.target.value] ?? THREE.ACESFilmicToneMapping;
  state.tone = e.target.value;
});
bindRange('exposure', 'exposure', (v) => v.toFixed(2), (v) => { renderer.toneMappingExposure = v; });
bindRange('pixelRatio', 'pixelRatio', (v) => v.toFixed(1), () => {
  renderer.setPixelRatio(LOW_FX ? 1 : Math.min(window.devicePixelRatio, 2) * state.pixelRatio);
  renderer.setSize(VIEW_W, VIEW_H, false);
  rebuildComposer();
});
bindCheck('chkGrid', 'showGrid', (v) => { grid.visible = v; });

/* 本地任意 GLB：文件选择 / 拖拽共用一条入口，纳入下拉列表，可随时切回来 */
function loadLocalFile(f) {
  if (!f) return;
  if (!/\.glb$/i.test(f.name)) { flash('请选择 .glb 文件'); return; }
  const sel = $('modelSelect');
  const label = '本地 · ' + f.name;
  let opt = [...sel.options].find((o) => o.dataset.local === '1' && o.textContent === label);
  if (opt && opt.value.startsWith('blob:')) URL.revokeObjectURL(opt.value);
  const url = URL.createObjectURL(f);
  if (opt) {
    opt.value = url;
  } else {
    opt = document.createElement('option');
    opt.dataset.local = '1';
    opt.value = url;
    opt.textContent = label;
    sel.insertBefore(opt, sel.firstChild);   // 本地文件排最前，一眼可见
  }
  sel.value = url;
  loadModel(url, f.name);
}

$('btnOpenLocal').addEventListener('click', () => $('fileInput').click());

/* 拖入 GLB */
let dragOver = false;
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!dragOver) { dragOver = true; $('dropHint').style.display = 'flex'; }
});
window.addEventListener('dragleave', (e) => {
  if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= innerWidth || e.clientY >= innerHeight) {
    dragOver = false; $('dropHint').style.display = 'none';
  }
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragOver = false; $('dropHint').style.display = 'none';
  const f = [...(e.dataTransfer?.files || [])].find((x) => /\.glb$/i.test(x.name));
  if (f) loadLocalFile(f);
  else if ((e.dataTransfer?.files || []).length) flash('请选择 .glb 文件');
});
$('fileInput').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) loadLocalFile(f);
  e.target.value = '';   // 允许重复选同一个文件
});

/* 面板 / 帮助 */
$('btnTogglePanel').addEventListener('click', () => document.body.classList.toggle('panel-hidden'));
$('btnHelp').addEventListener('click', () => $('helpOverlay').classList.remove('hidden'));
$('btnCloseHelp').addEventListener('click', () => $('helpOverlay').classList.add('hidden'));

/* 窗口尺寸：固定尺寸模式不跟随窗口（保证截图分辨率稳定） */
if (!FIXED_W || !FIXED_H) {
  window.addEventListener('resize', () => {
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    if (composer) { composer.setSize(w, h); bloom?.setSize(w, h); }
  });
}

/* URL 参数覆盖初始环境/光照 */
function applyUrlOverrides() {
  // 新参数 focal=mm；旧参数 fov=度 反推等效焦段，两条都保留
  if (Q.has('focal')) setFocal(+Q.get('focal'));
  else if (Q.has('fov')) setFocal(fovToFocal(+Q.get('fov')));
  const env = Q.get('env');
  if (env && (ENV_PRESETS[env] || env === 'gradient')) {
    state.env = env;
    $('envPreset').value = env;
    $('gradEditor').style.display = env === 'gradient' ? 'block' : 'none';
    setEnv(env);
  }
  const light = Q.get('light');
  if (light && LIGHT_PRESETS[light]) {
    document.querySelector(`#segLightPreset button[data-lp="${light}"]`)?.click();
  }
  const skyQ = Q.get('sky');
  if (skyQ === '0') { state.skyOn = false; if ($('chkSky')) $('chkSky').checked = false; }
  else if (SKY_PRESETS[skyQ]) {
    state.skyPreset = skyQ;
    if ($('skyPreset')) $('skyPreset').value = skyQ;
  }
  if (Q.get('skyEnv') === '1') {
    state.skyEnv = true;
    if ($('chkSkyEnv')) $('chkSkyEnv').checked = true;
  }
  applySky();
  const tone = Q.get('tone');
  if (tone) { $('toneMapping').value = tone; $('toneMapping').dispatchEvent(new Event('change')); }
  const exp = Q.get('exposure');
  if (exp) { $('exposure').value = exp; $('exposure').dispatchEvent(new Event('input')); }
  if (Q.get('shadow') === '0') { $('chkShadow').checked = false; $('chkShadow').dispatchEvent(new Event('change')); }
}

/* ============================================================
 * 启动
 * ==========================================================*/
(async function init() {
  setEnv('studio');
  applySky();
  applyUrlOverrides();
  document.querySelectorAll('#layerPresets button').forEach((btn) => {
    btn.addEventListener('click', () => setLayerPreset(btn.dataset.layer));
  });
  $('chkClip')?.addEventListener('change', (e) => {
    layerSystem.clipOn = e.target.checked;
    applyClip();
  });
  $('clipHeight')?.addEventListener('input', updateClipPlane);
  $('agentN').addEventListener('input', (e) => buildAgents(+e.target.value));
  $('chkAgents')?.addEventListener('change', (e) => {
    buildAgents(e.target.checked ? (lastAgentCount || +$('agentN').value || 6) : 0);
  });
  $('btnRerollAgents')?.addEventListener('click', () => {
    buildAgents(+$('agentN').value || lastAgentCount || 6);
  });
  animate();

  // 暴露给自动化验证
  window.__studio = {
    THREE, camera, scene, renderer, orbit, sky, applySky, SKY_PRESETS, bakeSkyEnv,
    get modelRoot() { return modelRoot; },
    get modelBounds() { return modelBounds; },
    get state() { return state; },
    get modelList() { return MODEL_LIST; },
    applyCamera, frameModel, setCamMode, downloadShot, loadLocalFile,
    setFocal, focalToFov, fovToFocal, dollyBy,
    buildAgents, agentSystem,
    layerSystem, buildLayers, setLayerPreset, hideNodesByNames, applyClip, syncGroupCheckbox,
  };
})();

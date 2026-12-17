import * as THREE from 'three';

/**
 * 色温 -> RGB（Tanner Helland 近似），返回线性空间的 [r,g,b]。
 */
export function kelvinToColor(kelvin) {
  const t = Math.max(1000, Math.min(12000, kelvin)) / 100;
  let r, g, b;

  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  }

  if (t >= 66) b = 255;
  else if (t <= 19) b = 0;
  else b = 138.5177312231 * Math.log(t - 10) - 305.0447927307;

  const clamp = (v) => Math.min(255, Math.max(0, v)) / 255;
  const srgb = [clamp(r), clamp(g), clamp(b)];

  // sRGB -> linear
  return srgb.map((c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
}

/** 方位角(度, 0=北) + 高度角(度) -> 方向向量（从原点指向太阳）。 */
export function sunDirection(azimuthDeg, elevationDeg, radius = 1) {
  const az = THREE.MathUtils.degToRad(azimuthDeg);
  const el = THREE.MathUtils.degToRad(elevationDeg);
  const cosEl = Math.cos(el);
  return new THREE.Vector3(
    Math.sin(az) * cosEl * radius,
    Math.sin(el) * radius,
    Math.cos(az) * cosEl * radius
  );
}

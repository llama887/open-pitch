// Three.js renderer for Isaac Sim 2v2 recordings (record_team.py). Every robot
// is drawn from its recorded link positions (19 Go2 links) and base orientation,
// so what you see is the simulated motion itself, not an animation.
//
// Sim frame: metres, field centred at the origin, z up. Three.js frame: y up.
// (x, y, z)_sim -> (x, z, -y)_three; quaternions map the same way.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { IsaacData } from "../../league/isaacTypes";

export type CameraPreset = "broadcast" | "top" | "follow";
type Field = IsaacData["field"];

const RED = 0xe5484d;
const BLUE = 0x3b82f6;

export interface IsaacClip {
  frames: number;
  links: number;
  per: number;
  data: Int16Array;
  /** Seconds per stored frame. */
  dt: number;
}

export function decodeClip(buf: ArrayBuffer, links: number, stride: number): IsaacClip {
  const data = new Int16Array(buf);
  const per = 4 * (links * 3 + 4) + 7;
  return { frames: Math.floor(data.length / per), links, per, data, dt: 0.02 * stride };
}

const sim2three = (x: number, y: number, z: number, out: THREE.Vector3) => out.set(x, z, -y);

interface RobotMeshes {
  root: THREE.Group;
  trunk: THREE.Group;
  head: THREE.Mesh;
  hips: THREE.Mesh[];
  upper: THREE.Mesh[];
  thighs: THREE.Mesh[];
  calves: THREE.Mesh[];
  feet: THREE.Mesh[];
  label: THREE.Sprite;
  ring: THREE.Mesh;
}

function labelSprite(text: string, color: string) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const x = c.getContext("2d")!;
  x.fillStyle = color;
  x.beginPath();
  x.arc(32, 32, 26, 0, Math.PI * 2);
  x.fill();
  x.lineWidth = 4;
  x.strokeStyle = "rgba(255,255,255,0.95)";
  x.stroke();
  x.fillStyle = "#fff";
  x.font = "700 34px 'Barlow Condensed', sans-serif";
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillText(text, 32, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
  s.scale.set(0.22, 0.22, 1);
  s.renderOrder = 10;
  return s;
}

function turfTexture(f: Field) {
  const px = 64; // pixels per metre
  const c = document.createElement("canvas");
  c.width = f.length * px;
  c.height = f.width * px;
  const x = c.getContext("2d")!;
  const stripes = 10;
  for (let i = 0; i < stripes; i++) {
    x.fillStyle = i % 2 === 0 ? "#2f7a43" : "#368a4b";
    x.fillRect((c.width / stripes) * i, 0, c.width / stripes + 1, c.height);
  }
  x.strokeStyle = "rgba(255,255,255,0.85)";
  x.lineWidth = 0.05 * px;
  x.strokeRect(x.lineWidth / 2, x.lineWidth / 2, c.width - x.lineWidth, c.height - x.lineWidth);
  x.beginPath();
  x.moveTo(c.width / 2, 0);
  x.lineTo(c.width / 2, c.height);
  x.stroke();
  x.beginPath();
  x.arc(c.width / 2, c.height / 2, 0.6 * px, 0, Math.PI * 2);
  x.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function ballTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const x = c.getContext("2d")!;
  x.fillStyle = "#f4f4f0";
  x.fillRect(0, 0, 256, 128);
  x.fillStyle = "#1a1a1a";
  for (const [sx, sy] of [[32, 30], [96, 30], [160, 30], [224, 30], [0, 96], [64, 96], [128, 96], [192, 96], [256, 96], [64, 64], [192, 64]]) {
    x.beginPath();
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2 - Math.PI / 2;
      x.lineTo(sx + Math.cos(a) * 13, sy + Math.sin(a) * 11);
    }
    x.closePath();
    x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class IsaacScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.05, 120);
  readonly controls: OrbitControls;
  private robots: RobotMeshes[] = [];
  private ball: THREE.Mesh;
  private goals: THREE.Mesh[] = [];
  private surround: THREE.Mesh;
  private preset: CameraPreset = "broadcast";
  private f: Field;
  private idx: Record<string, number>;
  private legs: { hip: number; thigh: number; calf: number; foot: number }[];
  private v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  private ballAt = new THREE.Vector3();
  private highlight: number | null = null;

  constructor(canvas: HTMLCanvasElement, field: Field, bodyNames: string[], teams: number[]) {
    this.f = field;
    this.idx = Object.fromEntries(bodyNames.map((n, i) => [n, i]));
    this.legs = ["FL", "FR", "RL", "RR"].map((l) => ({
      hip: this.idx[`${l}_hip`], thigh: this.idx[`${l}_thigh`], calf: this.idx[`${l}_calf`], foot: this.idx[`${l}_foot`],
    }));
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 1;
    this.controls.maxDistance = 30;

    this.scene.add(new THREE.HemisphereLight(0xdff5ff, 0x1b2a1f, 1.15));
    const sun = new THREE.DirectionalLight(0xffffff, 2.1);
    sun.position.set(-3, 9, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 4.5, bottom: -4.5, near: 1, far: 30 });
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);

    const { length: L, width: W } = field;
    this.surround = new THREE.Mesh(new THREE.PlaneGeometry(L + 24, W + 24), new THREE.MeshStandardMaterial({ color: 0x13241f, roughness: 1 }));
    this.surround.rotation.x = -Math.PI / 2;
    this.surround.position.y = -0.003;
    this.surround.receiveShadow = true;
    this.scene.add(this.surround);
    const turf = new THREE.Mesh(new THREE.PlaneGeometry(L, W), new THREE.MeshStandardMaterial({ map: turfTexture(field), roughness: 0.95 }));
    turf.rotation.x = -Math.PI / 2;
    turf.receiveShadow = true;
    this.scene.add(turf);
    // Goal floors extend 0.6 m behind each line.
    for (const sx of [-1, 1]) {
      const gf = new THREE.Mesh(new THREE.PlaneGeometry(field.goalDepth, field.goalWidth), new THREE.MeshStandardMaterial({ color: 0x2c6e3d, roughness: 1 }));
      gf.rotation.x = -Math.PI / 2;
      gf.position.set(sx * (L / 2 + field.goalDepth / 2), -0.001, 0);
      gf.receiveShadow = true;
      this.scene.add(gf);
    }

    // Walls from soccer_scene_cfg.py: 0.35 m high, 0.10 m thick; end walls split around the 1.2 m goal.
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xdfe6e4, roughness: 0.6, transparent: true, opacity: 0.85 });
    const h = field.wallHeight, t = field.wallThickness, gw = field.goalWidth / 2, gd = field.goalDepth;
    const wall = (sx: number, sz: number, x: number, z: number, mat: THREE.Material = wallMat) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, h, sz), mat);
      m.position.set(x, h / 2, z);
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);
      return m;
    };
    wall(L + 2 * t, t, 0, W / 2 + t / 2);
    wall(L + 2 * t, t, 0, -W / 2 - t / 2);
    const endLen = W / 2 - gw;
    for (const sx of [-1, 1]) {
      const x = sx * (L / 2 + t / 2);
      wall(t, endLen, x, gw + endLen / 2);
      wall(t, endLen, x, -gw - endLen / 2);
      const goalMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, transparent: true, opacity: 0.55 });
      const back = wall(t, field.goalWidth + 2 * t, sx * (L / 2 + gd + t / 2), 0, goalMat);
      const s1 = wall(gd, t, sx * (L / 2 + gd / 2), gw + t / 2, goalMat);
      const s2 = wall(gd, t, sx * (L / 2 + gd / 2), -gw - t / 2, goalMat);
      this.goals.push(back, s1, s2);
    }

    for (let r = 0; r < 4; r++) this.robots.push(this.buildRobot(teams[r] === 0 ? RED : BLUE, teams.slice(0, r + 1).filter((x) => x === teams[r]).length));

    this.ball = new THREE.Mesh(new THREE.SphereGeometry(field.ballRadius, 32, 16), new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.45 }));
    this.ball.castShadow = true;
    this.scene.add(this.ball);
    this.setTheme(false);
  }

  private buildRobot(color: number, num: number): RobotMeshes {
    const root = new THREE.Group();
    const shell = new THREE.MeshStandardMaterial({ color: 0xdfe3e4, roughness: 0.45, metalness: 0.1 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x23292b, roughness: 0.6, metalness: 0.2 });
    const team = new THREE.MeshStandardMaterial({ color, roughness: 0.5, emissive: color, emissiveIntensity: 0.15 });
    const trunk = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.1, 0.19), shell);
    body.castShadow = true;
    trunk.add(body);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.025, 0.195), team);
    stripe.position.y = 0.045;
    trunk.add(stripe);
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.025, 0.13), team);
    saddle.position.set(-0.03, 0.062, 0);
    saddle.castShadow = true;
    trunk.add(saddle);
    root.add(trunk);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.08, 0.12), dark);
    head.castShadow = true;
    root.add(head);
    const seg = (r: number, mat: THREE.Material) => {
      const g = new THREE.CylinderGeometry(r, r, 1, 10);
      const m = new THREE.Mesh(g, mat);
      m.castShadow = true;
      root.add(m);
      return m;
    };
    const ball = (r: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), mat);
      m.castShadow = true;
      root.add(m);
      return m;
    };
    const hips = [0, 1, 2, 3].map(() => ball(0.04, dark));
    const upper = [0, 1, 2, 3].map(() => seg(0.026, dark));
    const thighs = [0, 1, 2, 3].map(() => seg(0.03, dark));
    const calves = [0, 1, 2, 3].map(() => seg(0.017, shell));
    const feet = [0, 1, 2, 3].map(() => ball(0.022, dark));
    const label = labelSprite(String(num), color === RED ? "#c9343a" : "#2563eb");
    root.add(label);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.48, 40), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    root.add(ring);
    this.scene.add(root);
    return { root, trunk, head, hips, upper, thighs, calves, feet, label, ring };
  }

  /** Ring one robot (global index 0-3), or none. */
  setHighlight(r: number | null) {
    this.highlight = r;
  }

  setTheme(light: boolean) {
    const token = getComputedStyle(document.documentElement).getPropertyValue("--surface-2").trim();
    const bg = light ? new THREE.Color(token || "#eef4f2").getHex() : 0x0a1c1c;
    this.scene.background = new THREE.Color(bg);
    this.scene.fog = new THREE.Fog(bg, 16, 40);
    (this.surround.material as THREE.MeshStandardMaterial).color.set(light ? 0xa9bdb5 : 0x13241f);
  }

  /** Tint each goal by the team defending it in this episode. */
  setGoalSides(redGoalSide: number) {
    // goals[0..2] are at -x, goals[3..5] at +x. Red attacks x = 4 * redGoalSide, so blue defends that goal.
    const tint = (meshes: THREE.Mesh[], color: number) => meshes.forEach((m) => (m.material as THREE.MeshStandardMaterial).color.set(color));
    const neg = this.goals.slice(0, 3), pos = this.goals.slice(3);
    tint(redGoalSide > 0 ? pos : neg, 0xbcd3ff);
    tint(redGoalSide > 0 ? neg : pos, 0xffc9cb);
  }

  private fit(halfX: number, halfZ: number) {
    const target = this.controls.target.clone();
    const dir = this.camera.position.clone().sub(target).normalize();
    const pts = [
      new THREE.Vector3(-halfX, 0, -halfZ), new THREE.Vector3(halfX, 0, -halfZ),
      new THREE.Vector3(-halfX, 0, halfZ), new THREE.Vector3(halfX, 0, halfZ),
      new THREE.Vector3(-halfX, 0.4, 0), new THREE.Vector3(halfX, 0.4, 0),
    ];
    let d = 2;
    for (let k = 0; k < 60; k++) {
      this.camera.position.copy(target).addScaledVector(dir, d);
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
      if (pts.every((p) => { const v = p.clone().project(this.camera); return Math.abs(v.x) <= 0.95 && Math.abs(v.y) <= 0.92; })) break;
      d *= 1.07;
    }
  }

  setPreset(p: CameraPreset) {
    this.preset = p;
    const hx = this.f.length / 2 + this.f.goalDepth + 0.15;
    const hz = this.f.width / 2 + 0.15;
    if (p === "broadcast") {
      this.controls.target.set(0, 0, 0.2);
      this.camera.position.set(0, Math.sin((48 * Math.PI) / 180), Math.cos((48 * Math.PI) / 180) + 0.2);
      this.fit(hx, hz);
    } else if (p === "top") {
      this.controls.target.set(0, 0, 0);
      this.camera.position.set(0, 1, 0.001);
      this.fit(hx, hz);
    } else {
      this.controls.target.copy(this.ballAt);
      this.camera.position.set(this.ballAt.x, 2.4, this.ballAt.z + 3.2);
    }
    this.controls.update();
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.preset !== "follow") this.setPreset(this.preset);
  }

  /** Draw fractional frame `f` of the clip. */
  render(clip: IsaacClip, f: number, dt: number) {
    const i = Math.max(0, Math.min(clip.frames - 1, Math.floor(f)));
    const j = Math.min(clip.frames - 1, i + 1);
    const a = Math.min(1, Math.max(0, f - i));
    const D = clip.data, P = clip.per, L = clip.links;
    const at = (frame: number, k: number) => D[frame * P + k];
    const pos = (r: number, l: number, out: THREE.Vector3) => {
      const o = r * (L * 3 + 4) + l * 3;
      const x = (at(i, o) * (1 - a) + at(j, o) * a) / 1000;
      const y = (at(i, o + 1) * (1 - a) + at(j, o + 1) * a) / 1000;
      const z = (at(i, o + 2) * (1 - a) + at(j, o + 2) * a) / 1000;
      return sim2three(x, y, z, out);
    };
    const quatAt = (frame: number, o: number, out: THREE.Quaternion) =>
      out.set(at(frame, o + 1) / 32767, at(frame, o + 3) / 32767, -at(frame, o + 2) / 32767, at(frame, o) / 32767).normalize();
    const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
    const place = (m: THREE.Mesh, p0: THREE.Vector3, p1: THREE.Vector3) => {
      const dir = new THREE.Vector3().subVectors(p1, p0);
      const len = Math.max(1e-4, dir.length());
      m.position.copy(p0).addScaledVector(dir, 0.5);
      m.scale.set(1, len, 1);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
    };
    const [p0, p1, p2, p3] = this.v;
    for (let r = 0; r < 4; r++) {
      const m = this.robots[r];
      pos(r, this.idx.base, p0);
      const qo = r * (L * 3 + 4) + L * 3;
      quatAt(i, qo, qa);
      quatAt(j, qo, qb);
      m.trunk.position.copy(p0);
      m.trunk.quaternion.slerpQuaternions(qa, qb, a);
      m.label.position.set(p0.x, p0.y + 0.32, p0.z);
      m.ring.position.set(p0.x, 0.01, p0.z);
      (m.ring.material as THREE.MeshBasicMaterial).opacity = this.highlight === r ? 0.9 : 0;
      const hu = this.idx.Head_upper ?? this.idx.base;
      pos(r, hu, p1);
      m.head.position.copy(p1);
      m.head.quaternion.copy(m.trunk.quaternion);
      this.legs.forEach((leg, k) => {
        pos(r, leg.hip, p1);
        pos(r, leg.thigh, p2);
        pos(r, leg.calf, p3);
        m.hips[k].position.copy(p1);
        place(m.upper[k], p1, p2);
        place(m.thighs[k], p2, p3);
        const foot = pos(r, leg.foot, new THREE.Vector3());
        place(m.calves[k], p3, foot);
        m.feet[k].position.copy(foot);
      });
    }
    const bo = 4 * (L * 3 + 4);
    const bx = (at(i, bo) * (1 - a) + at(j, bo) * a) / 1000;
    const by = (at(i, bo + 1) * (1 - a) + at(j, bo + 1) * a) / 1000;
    const bz = (at(i, bo + 2) * (1 - a) + at(j, bo + 2) * a) / 1000;
    sim2three(bx, by, bz, this.ball.position);
    quatAt(i, bo + 3, qa);
    quatAt(j, bo + 3, qb);
    this.ball.quaternion.slerpQuaternions(qa, qb, a);
    this.ballAt.set(this.ball.position.x, 0, this.ball.position.z);

    if (this.preset === "follow") {
      const want = new THREE.Vector3(this.ballAt.x * 0.85, 0, this.ballAt.z * 0.7);
      this.controls.target.lerp(want, Math.min(1, dt * 3));
      this.camera.position.lerp(new THREE.Vector3(want.x, 2.4, want.z + 3.2), Math.min(1, dt * 2));
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.controls.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) {
        (mat as THREE.MeshStandardMaterial).map?.dispose();
        mat.dispose();
      }
    });
    this.renderer.dispose();
  }
}

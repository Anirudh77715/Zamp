// 3D view of the seven-stage pipeline (three.js).
// "live" mode: one invoice moves gate by gate as the server finishes each stage; gates take the stage colour.
// "idle" mode: ambient loop for the dashboard hero.
// The HTML stage list beside the scene always carries the same information as text.
// Palette: steel gates on a dark floor, ivory track; only the status colours (green, amber, red, blue for
// "running") are saturated, so the eye goes to what changed.
// The host gets class "scene-ready" after the first frame and fires a "scenelost" event if the WebGL
// context is lost, so the page can swap in its static fallback.

import * as THREE from 'three';

const STAGE_COLORS = {
  pending: 0x5b6068,
  running: 0x3b82f6,
  pass: 0x22c55e,
  review: 0xf59e0b,
  block: 0xef4444,
  error: 0xef4444,
  skipped: 0x2a2e34,
};
const IVORY = 0xf5f1e6;
const OUTCOME_COLORS = { approved: 0x22c55e, review: 0xf59e0b, blocked: 0xef4444 };
const STAMP = { approved: ['APPROVED', '#15803d'], review: ['REVIEW', '#b45309'], blocked: ['BLOCKED', '#b91c1c'] };
const N = 7;
const GATE_X0 = -4.5;
const GATE_DX = 1.5;
const RING_Y = 0.66;

export function createPipelineScene(host, { mode = 'live' } = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch {
    return null;
  }
  if (!renderer.getContext()) return null;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Cap the pixel ratio: sharp enough on retina, cheap on phones.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth < 768 ? 1 : 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  host.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  const lookAt = new THREE.Vector3(0.4, 0.55, -0.3);

  scene.add(new THREE.HemisphereLight(0xf4efe6, 0x16181c, 1.25));
  const key = new THREE.DirectionalLight(0xffffff, 1.7);
  key.position.set(3, 7, 5);
  scene.add(key);
  const rim = new THREE.PointLight(0xdfe6ee, 14, 14);
  rim.position.set(-4, 3, -3);
  scene.add(rim);

  // Floor grid + glow
  const grid = new THREE.GridHelper(34, 34, 0x4a4e55, 0x2a2d32);
  grid.material.transparent = true;
  grid.material.opacity = 0.45;
  scene.add(grid);
  const glow = new THREE.Mesh(new THREE.CircleGeometry(7.5, 64), new THREE.MeshBasicMaterial({ map: radialTexture('rgba(245,240,230,0.10)'), transparent: true, depthWrite: false }));
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.005;
  scene.add(glow);

  // Path through the gates to the decision pedestal
  const gateX = (i) => GATE_X0 + i * GATE_DX;
  const zAt = (x) => -0.55 * Math.sin(((x + 6.2) / 12.6) * Math.PI);
  const pts = [];
  for (let x = -6.2; x <= 6.4; x += 0.35) pts.push(new THREE.Vector3(x, RING_Y, zAt(x)));
  const curve = new THREE.CatmullRomCurve3(pts);
  const xToT = (x) => (x + 6.2) / 12.6;
  const gateT = (i) => xToT(gateX(i));
  const END_T = xToT(6.0);

  const TUBE_SEG = 260;
  const RAD_SEG = 8;
  const trackBase = new THREE.Mesh(new THREE.TubeGeometry(curve, TUBE_SEG, 0.022, RAD_SEG), new THREE.MeshBasicMaterial({ color: 0x3a3e45 }));
  scene.add(trackBase);
  const trackProg = new THREE.Mesh(new THREE.TubeGeometry(curve, TUBE_SEG, 0.034, RAD_SEG), new THREE.MeshBasicMaterial({ color: IVORY }));
  trackProg.geometry.setDrawRange(0, 0);
  scene.add(trackProg);

  // Gates
  const gates = [];
  const ringGeo = new THREE.TorusGeometry(0.48, 0.05, 18, 72);
  const baseGeo = new THREE.CylinderGeometry(0.4, 0.46, 0.09, 40);
  const stemGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.12, 12);
  for (let i = 0; i < N; i++) {
    const g = new THREE.Group();
    const x = gateX(i);
    g.position.set(x, 0, zAt(x));
    const tangent = curve.getTangentAt(gateT(i));
    g.rotation.y = Math.atan2(-tangent.z, tangent.x) + Math.PI / 2;
    const mat = new THREE.MeshStandardMaterial({ color: STAGE_COLORS.pending, emissive: STAGE_COLORS.pending, emissiveIntensity: 0.35, metalness: 0.35, roughness: 0.32 });
    const ring = new THREE.Mesh(ringGeo, mat);
    ring.position.y = RING_Y;
    const base = new THREE.Mesh(baseGeo, new THREE.MeshStandardMaterial({ color: 0x22252a, metalness: 0.5, roughness: 0.5 }));
    base.position.y = 0.045;
    const stem = new THREE.Mesh(stemGeo, base.material);
    stem.position.y = 0.14;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: numberTexture(i + 1), transparent: true, depthWrite: false }));
    label.position.set(0, RING_Y + 0.78, 0);
    label.scale.set(0.34, 0.34, 1);
    g.add(ring, base, stem);
    scene.add(g);
    label.position.add(g.position);
    scene.add(label);
    gates.push({ group: g, ring, mat, label, status: 'pending', pulse: 0, flash: 0, flashColor: 0x22c55e });
  }

  // Decision pedestal
  const pedestal = new THREE.Group();
  const endPt = curve.getPointAt(END_T);
  pedestal.position.set(endPt.x, 0, endPt.z);
  const pedMat = new THREE.MeshStandardMaterial({ color: 0x22252a, metalness: 0.55, roughness: 0.4 });
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.72, 0.18, 56), pedMat);
  ped.position.y = 0.09;
  const haloMat = new THREE.MeshStandardMaterial({ color: 0x5b6068, emissive: 0x5b6068, emissiveIntensity: 0.5 });
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.035, 12, 80), haloMat);
  halo.rotation.x = Math.PI / 2;
  halo.position.y = 0.19;
  const beamMat = new THREE.MeshBasicMaterial({ color: 0x5b6068, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.62, 2.6, 40, 1, true), beamMat);
  beam.position.y = 1.4;
  pedestal.add(ped, halo, beam);
  scene.add(pedestal);

  // Particles
  const pCount = reduced ? 0 : 70;
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(pCount * 3);
  for (let i = 0; i < pCount; i++) {
    pPos[i * 3] = (Math.random() - 0.5) * 16;
    pPos[i * 3 + 1] = Math.random() * 4;
    pPos[i * 3 + 2] = (Math.random() - 0.5) * 8 - 1;
  }
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({ color: IVORY, size: 0.04, transparent: true, opacity: 0.32, depthWrite: false }));
  scene.add(particles);

  // Documents
  const docGeo = new THREE.PlaneGeometry(0.5, 0.65);
  function makeDoc(stamp = null, accent = '#16181c') {
    const tex = paperTexture(stamp, accent);
    const mat = new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.75, metalness: 0, emissive: 0xffffff, emissiveIntensity: 0.12, emissiveMap: tex });
    const mesh = new THREE.Mesh(docGeo, mat);
    scene.add(mesh);
    return { mesh, mat, tex, t: 0, spin: 0 };
  }

  const state = { stages: new Array(N).fill('pending'), outcome: null, targetT: 0 };
  let docs = [];
  let liveDoc = null;
  if (mode === 'live') {
    liveDoc = makeDoc();
    liveDoc.t = 0.0;
    liveDoc.mesh.position.copy(curve.getPointAt(0));
    docs = [liveDoc];
  } else {
    const plans = [
      { outcome: 'approved', stages: ['pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass'], accent: '#16181c' },
      { outcome: 'review', stages: ['pass', 'pass', 'pass', 'pass', 'pass', 'review', 'review'], accent: '#1d4ed8' },
      { outcome: 'blocked', stages: ['pass', 'pass', 'pass', 'block', 'pass', 'pass', 'block'], accent: '#0f766e' },
    ];
    docs = plans.map((p, i) => {
      const d = makeDoc(null, p.accent);
      d.plan = p;
      d.t = reduced ? 0.2 + i * 0.28 : -i * 0.36;
      d.lastGate = -1;
      return d;
    });
  }

  // --- sizing -------------------------------------------------------------------------------
  let width = 1;
  let height = 1;
  let baseDist = 12;
  let baseAng = -0.15;
  let elev = 0.34;
  // Points that must stay in frame: gate bases and labels, the start of the track and the pedestal.
  const fitPoints = [];
  for (let i = 0; i < N; i++) {
    const x = gateX(i);
    fitPoints.push(new THREE.Vector3(x, 0, zAt(x)), new THREE.Vector3(x, RING_Y + 1.0, zAt(x)));
  }
  fitPoints.push(curve.getPointAt(0.02), new THREE.Vector3(endPt.x + 0.8, 0, endPt.z), new THREE.Vector3(endPt.x, 1.5, endPt.z));
  const proj = new THREE.Vector3();

  function fits(d, ang, margin) {
    setCamera(d, ang);
    camera.updateMatrixWorld(true);
    for (const p of fitPoints) {
      proj.copy(p).project(camera);
      if (Math.abs(proj.x) > margin || Math.abs(proj.y) > margin || proj.z > 1) return false;
    }
    return true;
  }
  function setCamera(d, ang) {
    camera.position.set(lookAt.x + Math.sin(ang) * Math.cos(elev) * d, lookAt.y + Math.sin(elev) * d, lookAt.z + Math.cos(ang) * Math.cos(elev) * d);
    camera.lookAt(lookAt);
  }
  function resize() {
    const r = host.getBoundingClientRect();
    width = Math.max(1, Math.round(r.width));
    height = Math.max(1, Math.round(r.height));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // Narrow/tall panels look along the pipeline diagonally so it fills the frame with depth.
    const a = camera.aspect;
    baseAng = a < 0.9 ? -0.78 : a < 1.3 ? -0.55 : a < 1.9 ? -0.32 : -0.16;
    elev = a < 0.9 ? 0.5 : 0.44;
    let lo = 3;
    let hi = 60;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid, baseAng, 0.9)) hi = mid;
      else lo = mid;
    }
    baseDist = hi;
    placeCamera(0);
    needsRender = true;
  }
  function placeCamera(time) {
    const sway = mode === 'idle' && !reduced ? Math.sin(time * 0.12) * 0.08 : 0;
    setCamera(baseDist * (mode === 'idle' ? 1.03 : 1), baseAng + sway);
  }

  // --- state updates --------------------------------------------------------------------------
  function setStages(statuses) {
    statuses.forEach((s, i) => {
      if (i >= N) return;
      const g = gates[i];
      if (g.status !== s) {
        if (['pass', 'review', 'block', 'error'].includes(s) && g.status !== s) g.pulse = 1;
        g.status = s;
        const c = STAGE_COLORS[s] ?? STAGE_COLORS.pending;
        g.mat.color.setHex(c);
        g.mat.emissive.setHex(c);
        g.label.material.color.setHex(s === 'pending' || s === 'skipped' ? 0x9a9890 : 0xffffff);
      }
    });
    state.stages = statuses.slice(0, N);
    // where should the document be?
    let target = 0.02;
    const lastActive = state.stages.reduce((acc, s, i) => (s !== 'pending' ? i : acc), -1);
    if (lastActive >= 0) {
      const s = state.stages[lastActive];
      if (s === 'running') target = gateT(lastActive);
      else if (lastActive === N - 1) target = END_T;
      else target = gateT(lastActive) + (gateT(lastActive + 1) - gateT(lastActive)) * 0.45;
    }
    state.targetT = target;
    if (reduced && liveDoc) liveDoc.t = target;
    needsRender = true;
  }

  function setOutcome(outcome) {
    if (state.outcome === outcome) return;
    state.outcome = outcome;
    const c = OUTCOME_COLORS[outcome] ?? 0x5b6068;
    haloMat.color.setHex(c);
    haloMat.emissive.setHex(c);
    haloMat.emissiveIntensity = outcome ? 1.2 : 0.5;
    beamMat.color.setHex(c);
    beamMat.opacity = outcome ? 0.16 : 0;
    if (liveDoc && outcome) {
      const old = liveDoc.tex;
      liveDoc.tex = paperTexture(outcome);
      liveDoc.mat.map = liveDoc.tex;
      liveDoc.mat.emissiveMap = liveDoc.tex;
      liveDoc.mat.needsUpdate = true;
      old.dispose();
    }
    needsRender = true;
  }

  // --- animation loop ---------------------------------------------------------------------------
  let raf = 0;
  let last = performance.now();
  let elapsed = 0;
  let visible = true;
  let needsRender = true;
  let ready = false;
  let lost = false;
  const tmp = new THREE.Vector3();

  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    elapsed += dt;
    const animate = !reduced;

    // Track progress
    const progT = mode === 'live' && liveDoc ? liveDoc.t : 0;
    trackProg.geometry.setDrawRange(0, Math.floor(Math.min(1, progT) * TUBE_SEG) * RAD_SEG * 6);
    trackProg.visible = mode === 'live';

    if (mode === 'live' && liveDoc) {
      const k = 1 - Math.exp(-dt * 3.2);
      liveDoc.t += (state.targetT - liveDoc.t) * (animate ? k : 1);
      placeDoc(liveDoc, elapsed, state.outcome && Math.abs(liveDoc.t - END_T) < 0.01);
    } else {
      for (const d of docs) {
        if (animate) d.t += dt * 0.055;
        if (d.t > 1.15) {
          d.t = -0.25;
          d.lastGate = -1;
        }
        const tt = Math.max(0, Math.min(END_T, d.t));
        // flash gates as the document passes
        for (let i = 0; i < N; i++) {
          if (d.lastGate < i && d.t >= gateT(i)) {
            d.lastGate = i;
            const s = d.plan.stages[i];
            gates[i].flash = 1;
            gates[i].flashColor = STAGE_COLORS[s];
          }
        }
        if (d.t >= END_T && d.lastGate === N - 1) {
          d.lastGate = N;
          setOutcome(d.plan.outcome);
        }
        d.mesh.visible = d.t > -0.02 && d.t < 1.1;
        const atEnd = d.t >= END_T;
        placeDoc(d, elapsed + d.t * 10, atEnd, tt);
      }
    }

    for (const g of gates) {
      if (g.pulse > 0) g.pulse = Math.max(0, g.pulse - dt * 1.8);
      let intensity = g.status === 'running' ? 0.9 + Math.sin(elapsed * 7) * 0.45 : g.status === 'pending' || g.status === 'skipped' ? 0.3 : 0.85;
      const s = 1 + g.pulse * 0.22;
      g.ring.scale.set(s, s, s);
      if (mode === 'idle') {
        if (g.flash > 0) {
          g.flash = Math.max(0, g.flash - dt * 0.9);
          g.mat.color.setHex(g.flashColor);
          g.mat.emissive.setHex(g.flashColor);
          intensity = 0.3 + g.flash * 1.1;
        } else {
          g.mat.color.setHex(STAGE_COLORS.pending);
          g.mat.emissive.setHex(STAGE_COLORS.pending);
          intensity = 0.3;
        }
      }
      g.mat.emissiveIntensity = intensity;
    }

    if (animate && pCount) {
      const arr = pGeo.attributes.position.array;
      for (let i = 0; i < pCount; i++) {
        arr[i * 3 + 1] += dt * (0.08 + (i % 7) * 0.012);
        if (arr[i * 3 + 1] > 4) arr[i * 3 + 1] = 0;
      }
      pGeo.attributes.position.needsUpdate = true;
    }
    halo.rotation.z += animate ? dt * 0.6 : 0;
    placeCamera(elapsed);
    renderer.render(scene, camera);
    needsRender = false;
    if (!ready) {
      ready = true;
      host.classList.add('scene-ready');
    }
    schedule();
  }

  function placeDoc(d, time, atEnd, tOverride) {
    const t = Math.max(0, Math.min(END_T, tOverride ?? d.t));
    curve.getPointAt(t, tmp);
    const bob = reduced ? 0 : Math.sin(time * 2.2) * 0.04;
    if (atEnd) {
      d.mesh.position.set(pedestal.position.x, 0.62 + bob, pedestal.position.z);
      d.mesh.rotation.set(0, reduced ? -0.3 : Math.sin(time * 0.6) * 0.5 - 0.2, 0);
    } else {
      d.mesh.position.set(tmp.x, tmp.y + bob, tmp.z);
      d.mesh.rotation.set(0, -0.35 + (reduced ? 0 : Math.sin(time * 1.3) * 0.08), reduced ? 0 : Math.sin(time * 1.7) * 0.04);
    }
  }

  function schedule() {
    if (raf || !visible || lost) return;
    if (reduced && !needsRender) return;
    raf = requestAnimationFrame(frame);
  }

  const ro = new ResizeObserver(() => {
    resize();
    schedule();
  });
  ro.observe(host);
  const io = new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting && !document.hidden;
    if (lost) return;
    if (visible) {
      last = performance.now();
      needsRender = true;
      schedule();
    }
  });
  io.observe(host);
  const onVis = () => {
    visible = !document.hidden;
    if (visible) {
      last = performance.now();
      needsRender = true;
      schedule();
    }
  };
  document.addEventListener('visibilitychange', onVis);
  // A lost context (GPU reset, too many contexts) leaves a blank canvas: stop drawing and let the page
  // show its static fallback instead.
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
    cancelAnimationFrame(raf);
    raf = 0;
    host.classList.remove('scene-ready');
    host.classList.add('scene-lost');
    host.dispatchEvent(new CustomEvent('scenelost', { bubbles: true }));
  });

  resize();
  schedule();

  return {
    setStages,
    setOutcome,
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        for (const m of mats) {
          for (const k of ['map', 'emissiveMap']) if (m[k]) m[k].dispose();
          m.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
      host.classList.remove('scene-ready', 'scene-lost');
    },
  };
}

// --- canvas textures ------------------------------------------------------------------------------

function canvasTex(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function radialTexture(inner) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grd.addColorStop(0, inner);
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  return canvasTex(c);
}

function numberTexture(n) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  // Square plate, like a stencilled gate number.
  g.fillStyle = 'rgba(22,24,28,0.9)';
  g.fillRect(14, 14, 100, 100);
  g.lineWidth = 5;
  g.strokeStyle = '#f5f1e6';
  g.strokeRect(14, 14, 100, 100);
  g.fillStyle = '#ffffff';
  g.font = '600 66px Bahnschrift, "DIN Alternate", "Arial Narrow", system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(n), 64, 68);
  return canvasTex(c);
}

function paperTexture(stamp, accent = '#16181c') {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 332;
  const g = c.getContext('2d');
  g.fillStyle = '#fbfaf6';
  g.fillRect(0, 0, 256, 332);
  g.fillStyle = accent;
  g.fillRect(0, 0, 256, 10);
  g.fillStyle = '#16181c';
  g.font = '600 24px Bahnschrift, "DIN Alternate", "Arial Narrow", system-ui, sans-serif';
  g.fillText('INVOICE', 20, 46);
  g.fillStyle = '#d4d0c6';
  [[20, 64, 110], [20, 78, 80], [150, 34, 86], [150, 48, 70], [150, 62, 80]].forEach(([x, y, w]) => g.fillRect(x, y, w, 7));
  g.fillStyle = '#efece5';
  g.fillRect(16, 104, 224, 20);
  for (let i = 0; i < 5; i++) {
    g.fillStyle = '#e3e0d8';
    g.fillRect(20, 138 + i * 24, 120 - (i % 3) * 18, 8);
    g.fillRect(196, 138 + i * 24, 40, 8);
  }
  g.fillStyle = '#16181c';
  g.fillRect(140, 270, 100, 26);
  g.fillStyle = '#ffffff';
  g.fillRect(150, 280, 50, 7);
  if (stamp && STAMP[stamp]) {
    const [txt, col] = STAMP[stamp];
    g.save();
    g.translate(128, 200);
    g.rotate(-0.28);
    g.strokeStyle = col;
    g.lineWidth = 6;
    g.font = '700 34px Bahnschrift, "DIN Alternate", "Arial Narrow", system-ui, sans-serif';
    const w = g.measureText(txt).width + 30;
    g.strokeRect(-w / 2, -28, w, 54);
    g.fillStyle = col;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(txt, 0, 1);
    g.restore();
  }
  return canvasTex(c);
}

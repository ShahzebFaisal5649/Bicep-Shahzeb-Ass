// The 3D topology: a slab per network, pads for its subnets, the machines and storage on them,
// arcs for peerings and a hub for monitoring. Falls back to a flat diagram without WebGL.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const webgl = () => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } };

const vnetOf = id => /virtualNetworks\/([^/]+)\/subnets\/([^/]+)/.exec(id || '')?.slice(1) || [];

// What to draw, from the evaluated resources.
export function topology(resources) {
  const of = type => resources.filter(r => r.type === type);
  const nics = new Map(of('Microsoft.Network/networkInterfaces').map(n => [n.name, n]));
  const ips = of('Microsoft.Network/publicIPAddresses');
  const vnets = of('Microsoft.Network/virtualNetworks').map(v => ({
    name: v.name, resource: v, prefix: v.properties.addressSpace.addressPrefixes[0],
    subnets: v.properties.subnets.map(s => ({ name: s.name, prefix: s.properties.addressPrefix, guarded: !!s.properties.networkSecurityGroup })),
    vms: [], stores: [],
  }));
  const byName = new Map(vnets.map(v => [v.name, v]));
  for (const vm of of('Microsoft.Compute/virtualMachines')) {
    const nic = nics.get(vm.properties.networkProfile.networkInterfaces[0].id.split('/').pop());
    const config = nic?.properties.ipConfigurations[0].properties;
    const [net] = vnetOf(config?.subnet.id);
    const ip = config?.publicIPAddress && ips.find(p => config.publicIPAddress.id.endsWith(`/${p.name}`));
    byName.get(net)?.vms.push({ name: vm.name, resource: vm, ip, nic });
  }
  for (const account of of('Microsoft.Storage/storageAccounts')) {
    const [net] = vnetOf(account.properties.networkAcls.virtualNetworkRules[0]?.id);
    byName.get(net)?.stores.push({ name: account.name, resource: account });
  }
  const peerings = of('Microsoft.Network/virtualNetworks/virtualNetworkPeerings').map(p => ({
    resource: p, from: p.name.split('/')[0], to: p.properties.remoteVirtualNetwork.id.split('/').pop(),
  }));
  return {
    vnets, peerings,
    nsg: of('Microsoft.Network/networkSecurityGroups')[0],
    workspace: of('Microsoft.OperationalInsights/workspaces')[0],
  };
}

function flat(stage, onSelect) {
  const box = document.createElement('div');
  box.className = 'flat';
  stage.append(box);
  const item = (label, resource) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = () => onSelect(resource);
    return b;
  };
  return {
    update(model) {
      box.replaceChildren(...model.vnets.map(v => {
        const el = document.createElement('div');
        el.append(item(`${v.name}  ${v.prefix}`, v.resource), ...v.vms.map(m => item(`VM ${m.name}${m.ip ? ' with public IP' : ''}`, m.resource)), ...v.stores.map(s => item(`Storage ${s.name}`, s.resource)));
        return el;
      }), ...(model.workspace ? [item('Log Analytics workspace', model.workspace)] : []));
    },
    reset() {}, plan() {},
  };
}

export async function createScene(stage, onSelect, onHover) {
  if (!webgl()) return flat(stage, onSelect);
  let THREE, renderer;
  try {
    THREE = await import('../vendor/three.module.min.js');
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch { return flat(stage, onSelect); }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.setClearColor(0x0e2a47);
  stage.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 600);
  scene.add(new THREE.HemisphereLight(0xdcecff, 0x1a2a3f, 1.7));
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(10, 24, 14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, far: 90 });
  scene.add(sun);
  const grid = new THREE.GridHelper(80, 80, 0x2c5680, 0x1a3d60);
  grid.position.y = -0.52;
  scene.add(grid);

  const mat = color => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.1 });
  const COLORS = { slab: mat(0x1f4a74), infra: mat(0x2f6594), storage: mat(0x3d5f7e), vm: mat(0xf4f1e8), lamp: mat(0xffc533), store: mat(0x57c4b8), ip: mat(0xff7a45), hub: mat(0xffc533) };
  const lines = color => new THREE.LineBasicMaterial({ color });
  const white = lines(0xbcd7f2), amber = lines(0xffc533), teal = lines(0x57c4b8), dim = lines(0x5d86ad);
  const geometries = new Set(), textures = new Set();
  let world = new THREE.Group(), pickable = [], pulses = [], grow = [], extent = 10, born = 0;
  scene.add(world);

  const keep = g => { geometries.add(g); return g; };
  function solid(geometry, material, x, y, z, data, parent = world, edge = true) {
    const m = new THREE.Mesh(keep(geometry), material);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    if (edge) m.add(new THREE.LineSegments(keep(new THREE.EdgesGeometry(geometry, 30)), white));
    if (data) { m.userData = data; pickable.push(m); }
    parent.add(m);
    return m;
  }
  function path(points, material, parent = world) {
    const line = new THREE.Line(keep(new THREE.BufferGeometry().setFromPoints(points)), material);
    parent.add(line);
    return line;
  }
  function text(label, x, y, z, { size = 0.62, color = '#ffffff', parent = world } = {}) {
    const c = document.createElement('canvas'), ctx = c.getContext('2d');
    const font = '600 44px "Cascadia Mono", Consolas, monospace';
    ctx.font = font;
    c.width = Math.ceil(ctx.measureText(label).width) + 24;
    c.height = 64;
    ctx.font = font;
    ctx.fillStyle = 'rgba(8,28,49,.85)';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 12, 34);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    textures.add(t);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
    s.scale.set(size * c.width / c.height, size, 1);
    s.position.set(x, y, z);
    s.renderOrder = 2;
    parent.add(s);
    return s;
  }
  function arc(a, b, lift, material, speed) {
    const mid = a.clone().add(b).multiplyScalar(0.5);
    mid.y += lift;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    path(curve.getPoints(40), material);
    const dot = new THREE.Mesh(keep(new THREE.SphereGeometry(0.11, 10, 8)), new THREE.MeshBasicMaterial({ color: material.color }));
    dot.position.copy(curve.getPoint(0.5));
    world.add(dot);
    pulses.push({ dot, curve, speed, offset: pulses.length * 0.23 });
  }

  function update(model) {
    scene.remove(world);
    world.traverse(o => { o.material?.map?.dispose(); if (o.isSprite) o.material.dispose(); });
    geometries.forEach(g => g.dispose()); textures.forEach(t => t.dispose()); geometries.clear(); textures.clear();
    world = new THREE.Group(); pickable = []; pulses = []; grow = [];
    scene.add(world);
    const n = model.vnets.length;
    const cols = n > 2 ? 2 : n, rows = Math.ceil(n / cols) || 1;
    const centres = new Map();
    model.vnets.forEach((v, i) => {
      const x = (i % cols - (cols - 1) / 2) * 10.4, z = (Math.floor(i / cols) - (rows - 1) / 2) * 8.6;
      centres.set(v.name, new THREE.Vector3(x, 0, z));
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      world.add(g);
      grow.push({ g, delay: i * 110 });
      solid(new THREE.BoxGeometry(7.4, 0.4, 5.6), COLORS.slab, 0, -0.3, 0, { resource: v.resource, label: `${v.name}, ${v.prefix}` }, g);
      text(`${v.name}  ${v.prefix}`, 0, -0.1, 3.35, { parent: g });
      v.subnets.forEach(s => {
        const sx = s.name === 'infra' ? -1.8 : 1.8;
        solid(new THREE.BoxGeometry(3.1, 0.12, 4.4), COLORS[s.name] || COLORS.infra, sx, -0.04, 0,
          { resource: v.resource, label: `${v.name} / ${s.name}, ${s.prefix}` }, g);
        text(`${s.name} ${s.prefix}`, sx, 0.14, 1.85, { parent: g, size: 0.42, color: '#bcd7f2' });
        if (s.guarded && model.nsg) {
          // A low fence marks a subnet with a network security group.
          const corners = [[-1.65, -2.3], [1.65, -2.3], [1.65, 2.3], [-1.65, 2.3], [-1.65, -2.3]];
          for (const h of [0.2, 0.42]) path(corners.map(([cx, cz]) => new THREE.Vector3(sx + cx, h, cz)), amber, g);
          for (const [cx, cz] of corners.slice(0, 4)) {
            const post = solid(new THREE.BoxGeometry(0.12, 0.55, 0.12), COLORS.lamp, sx + cx, 0.28, cz, { resource: model.nsg, label: `Network security group ${model.nsg.name}` }, g, false);
            post.castShadow = false;
          }
        }
      });
      v.vms.forEach((m, k) => {
        const z0 = -0.5 + k * 1.6, data = { resource: m.resource, label: `VM ${m.name}, ${m.resource.properties.hardwareProfile.vmSize}` };
        for (let u = 0; u < 3; u++) solid(new THREE.BoxGeometry(1.5, 0.34, 1.2), COLORS.vm, -1.8, 0.22 + u * 0.4, z0, data, g);
        for (let u = 0; u < 3; u++) solid(new THREE.BoxGeometry(0.14, 0.1, 0.05), COLORS.lamp, -2.3, 0.22 + u * 0.4, z0 + 0.62, null, g, false);
        text(m.name, -1.8, 1.75, z0, { parent: g, size: 0.55 });
        if (m.ip) {
          solid(new THREE.CylinderGeometry(0.05, 0.05, 1.1, 8), COLORS.ip, -0.9, 0.9, z0 - 0.4, null, g, false);
          solid(new THREE.OctahedronGeometry(0.3), COLORS.ip, -0.9, 1.65, z0 - 0.4, { resource: m.ip, label: `Public IP ${m.ip.name}` }, g);
        }
      });
      v.stores.forEach((s, k) => {
        const data = { resource: s.resource, label: `Storage ${s.name}, ${s.resource.sku.name}` }, z0 = -0.4 + k * 1.7;
        for (let u = 0; u < 3; u++) solid(new THREE.CylinderGeometry(0.75, 0.75, 0.3, 28), COLORS.store, 1.8, 0.2 + u * 0.38, z0, data, g);
        text(`storage ${i + 1}`, 1.8, 1.65, z0, { parent: g, size: 0.45 });
      });
    });

    // One arc per pair of networks; the two one-way peerings share it.
    const done = new Set();
    for (const p of model.peerings) {
      const key = [p.from, p.to].sort().join('|');
      if (done.has(key)) continue;
      done.add(key);
      const a = centres.get(p.from), b = centres.get(p.to);
      if (a && b) arc(a.clone().setY(0.2), b.clone().setY(0.2), 4.2 + done.size * 0.25, white, 0.22);
    }
    const hubZ = -(rows * 8.6) / 2 - 1.2;
    if (model.workspace) {
      const data = { resource: model.workspace, label: 'Log Analytics workspace' };
      solid(new THREE.CylinderGeometry(1.2, 1.4, 0.5, 8), COLORS.slab, 0, -0.25, hubZ, data);
      solid(new THREE.CylinderGeometry(0.8, 0.8, 1.4, 8), COLORS.hub, 0, 0.7, hubZ, data);
      text('log analytics', 0, 2.1, hubZ, { size: 0.55, color: '#ffc533' });
      for (const [name, c] of centres) {
        const v = model.vnets.find(x => x.name === name);
        if (v.vms.length) arc(new THREE.Vector3(c.x - 1.8, 1.4, c.z - 0.5), new THREE.Vector3(0, 1.45, hubZ), 1.6, teal, 0.35);
      }
    }
    const depth = rows * 8.6 + (model.workspace ? 3.4 : 0);
    extent = Math.max(cols * 10.4, depth * 1.35, 12);
    target.set(0, 0, model.workspace ? -1.4 : 0);
    // Parts only drop into place when networks or monitoring are added or removed, not on every keystroke.
    const next = `${n}|${!!model.workspace}`;
    born = next === shape ? -1e9 : 0;
    shape = next;
    tick(performance.now());
  }

  let angle = -0.45, tilt = 0.72, zoom = 1, plan = false, frame = 0, visible = true, hovered = null, shape = '';
  const target = new THREE.Vector3();
  const now3 = { angle, tilt, zoom };
  function place(k) {
    now3.angle += ((plan ? 0 : angle) - now3.angle) * k;
    now3.tilt += ((plan ? 1.55 : tilt) - now3.tilt) * k;
    now3.zoom += (zoom - now3.zoom) * k;
    const dist = extent / (2 * Math.tan(0.28) * Math.min(1.35, camera.aspect)) * now3.zoom * 0.9;
    camera.position.set(Math.sin(now3.angle) * Math.cos(now3.tilt) * dist, Math.sin(now3.tilt) * dist, Math.cos(now3.angle) * Math.cos(now3.tilt) * dist).add(target);
    camera.lookAt(target);
  }
  function tick(time) {
    cancelAnimationFrame(frame);
    frame = 0;
    born ||= time;
    let busy = false;
    for (const { g, delay } of grow) {
      const t = reduced.matches ? 1 : Math.max(0, Math.min(1, (time - born - delay) / 650));
      if (t < 1) busy = true;
      const e = 1 - (1 - t) ** 3;
      g.scale.setScalar(0.6 + 0.4 * e);
      g.position.y = (1 - e) * 2.5;
      g.visible = t > 0;
    }
    if (!reduced.matches) for (const p of pulses) p.dot.position.copy(p.curve.getPoint((time / 1000 * p.speed + p.offset) % 1));
    place(reduced.matches ? 1 : 0.14);
    renderer.render(scene, camera);
    const moving = Math.abs(now3.zoom - zoom) > 0.002 || Math.abs(now3.tilt - (plan ? 1.55 : tilt)) > 0.002 || Math.abs(now3.angle - (plan ? 0 : angle)) > 0.002;
    if (visible && (!reduced.matches || busy || moving)) run();
  }
  function run() { frame ||= requestAnimationFrame(tick); }

  const el = renderer.domElement;
  const ray = new THREE.Raycaster();
  const pick = e => {
    const r = el.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
    return ray.intersectObjects(pickable, false)[0]?.object ?? null;
  };
  const pointers = new Map();
  let moved = 0, pinch = 0;
  el.addEventListener('pointerdown', e => { pointers.set(e.pointerId, e); if (pointers.size === 1) moved = 0; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => {
    const last = pointers.get(e.pointerId);
    if (!last) {
      const hit = pick(e);
      if (hit !== hovered) { hovered = hit; el.style.cursor = hit ? 'pointer' : 'grab'; onHover(hit?.userData.label || ''); }
      return;
    }
    pointers.set(e.pointerId, e);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch) zoom = Math.max(0.4, Math.min(1.8, zoom * pinch / d));
      pinch = d;
      moved = 99;
    } else {
      moved += Math.abs(e.clientX - last.clientX) + Math.abs(e.clientY - last.clientY);
      if (!plan) {
        angle -= (e.clientX - last.clientX) * 0.007;
        tilt = Math.max(0.18, Math.min(1.45, tilt + (e.clientY - last.clientY) * 0.005));
      }
    }
    run();
  });
  const release = e => {
    const had = pointers.delete(e.pointerId);
    pinch = 0;
    if (had && moved < 6 && e.type === 'pointerup') { const hit = pick(e); if (hit) onSelect(hit.userData.resource); }
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('wheel', e => { e.preventDefault(); zoom = Math.max(0.4, Math.min(1.8, zoom * (1 + Math.sign(e.deltaY) * 0.08))); run(); }, { passive: false });

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    place(1);
    renderer.render(scene, camera);
  }).observe(stage);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) run(); }).observe(stage);

  return {
    update,
    reset() { angle = -0.45; tilt = 0.72; zoom = 1; run(); },
    plan(on) { plan = on; run(); },
  };
}

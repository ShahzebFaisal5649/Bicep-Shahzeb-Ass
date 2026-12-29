// The topology as a small server room on a drawing sheet: a raised floor per network, racks for the
// machines and storage, a guard rail for each security group, fibre for the peerings and a desk for
// monitoring. Falls back to a flat diagram without WebGL.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const webgl = () => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } };

const vnetOf = id => /virtualNetworks\/([^/]+)\/subnets\/([^/]+)/.exec(id || '')?.slice(1) || [];
const last = id => String(id).split('/').pop();

// What to draw, from the evaluated resources.
export function topology(resources) {
  const of = type => resources.filter(r => r.type === type);
  const nics = new Map(of('Microsoft.Network/networkInterfaces').map(n => [n.name, n]));
  const ips = of('Microsoft.Network/publicIPAddresses');
  const nats = of('Microsoft.Network/natGateways');
  const vnets = of('Microsoft.Network/virtualNetworks').map(v => ({
    name: v.name, resource: v, prefix: v.properties.addressSpace.addressPrefixes[0],
    subnets: v.properties.subnets.map(s => ({ name: s.name, prefix: s.properties.addressPrefix, guarded: !!s.properties.networkSecurityGroup, endpoint: !!s.properties.serviceEndpoints?.length })),
    nat: nats.find(n => v.properties.subnets.some(s => s.properties.natGateway && last(s.properties.natGateway.id) === n.name)),
    vms: [], stores: [],
  }));
  const byName = new Map(vnets.map(v => [v.name, v]));
  for (const vm of of('Microsoft.Compute/virtualMachines')) {
    const nic = nics.get(last(vm.properties.networkProfile.networkInterfaces[0].id));
    const config = nic?.properties.ipConfigurations[0].properties;
    const [net] = vnetOf(config?.subnet.id);
    const ip = config?.publicIPAddress && ips.find(p => p.name === last(config.publicIPAddress.id));
    const stop = of('Microsoft.DevTestLab/schedules').find(s => s.name === `shutdown-computevm-${vm.name}`);
    byName.get(net)?.vms.push({ name: vm.name, resource: vm, ip, nic, stop });
  }
  for (const account of of('Microsoft.Storage/storageAccounts')) {
    const [net] = vnetOf(account.properties.networkAcls.virtualNetworkRules[0]?.id);
    byName.get(net)?.stores.push({ name: account.name, resource: account });
  }
  const peerings = of('Microsoft.Network/virtualNetworks/virtualNetworkPeerings').map(p => ({
    resource: p, from: p.name.split('/')[0], to: last(p.properties.remoteVirtualNetwork.id),
  }));
  const nsg = of('Microsoft.Network/networkSecurityGroups')[0];
  return { vnets, peerings, nsg, rules: nsg?.properties.securityRules.length || 0, workspace: of('Microsoft.OperationalInsights/workspaces')[0] };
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
    flat: true,
    update(model) {
      box.replaceChildren(...model.vnets.map(v => {
        const el = document.createElement('div');
        el.append(item(`${v.name}  ${v.prefix}`, v.resource), ...v.vms.map(m => item(`VM ${m.name}${m.ip ? ' with public IP' : ''}`, m.resource)),
          ...v.stores.map(s => item(`Storage ${s.name}`, s.resource)), ...(v.nat ? [item(`NAT gateway ${v.nat.name}`, v.nat)] : []));
        return el;
      }), ...(model.workspace ? [item('Log Analytics workspace', model.workspace)] : []));
    },
    reset() {}, plan() {}, trace() {}, snapshot: () => null,
  };
}

const BLUE = '#0B3A6E';
const CELL = { x: 9.4, z: 7.4 };
const RACK = 1.2;

export async function createScene(stage, onSelect, onHover) {
  if (!webgl()) return flat(stage, onSelect);
  let THREE, HDRLoader, RoundedBoxGeometry, renderer;
  try {
    [THREE, { HDRLoader }, { RoundedBoxGeometry }] = await Promise.all([
      import('../vendor/three.module.min.js'), import('../vendor/HDRLoader.js'), import('../vendor/RoundedBoxGeometry.js')]);
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch { return flat(stage, onSelect); }

  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(BLUE);
  stage.append(renderer.domElement);
  const overlay = document.createElement('div');
  overlay.className = 'labels';
  overlay.setAttribute('aria-hidden', 'true');
  stage.append(overlay);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.5, 400);
  scene.add(new THREE.HemisphereLight(0xe8f2ff, 0x10305a, 0.5));
  const sun = new THREE.DirectionalLight(0xfff3e2, 1.9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const rim = new THREE.DirectionalLight(0x9fd8ff, 0.7);
  rim.position.set(-14, 9, -12);
  scene.add(rim);

  // ---- lighting environment and floor textures; the scene draws without them until they arrive
  const loader = new THREE.TextureLoader();
  const tile = (file, srgb) => {
    const t = loader.load(`/assets/${file}`, () => { dirty = true; run(); });
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  new HDRLoader().load('/assets/studio.hdr', hdr => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(hdr).texture;
    scene.environmentIntensity = 1.05;
    hdr.dispose();
    pmrem.dispose();
    dirty = true;
    run();
  });

  const std = (color, roughness, metalness, more) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...more });
  const MAT = {
    plinth: std(0x2a313b, 0.45, 0.75),
    tile: std(0xbcd2f0, 1, 0.08, { map: tile('floor-diff.jpg', true), normalMap: tile('floor-nor.jpg'), roughnessMap: tile('floor-rough.jpg') }),
    rack: std(0x2b3038, 0.36, 0.78),
    rail: std(0x8d949d, 0.3, 0.9),
    steel: std(0xd4d9df, 0.28, 0.92),
    face: std(0x3a4048, 0.45, 0.7),
    panel: std(0x23272e, 0.55, 0.6),
    white: std(0xeef1f4, 0.4, 0.15),
    desk: std(0xd9dde2, 0.35, 0.3),
    cyan: std(0x35c6f4, 0.35, 0.1),
    fibre: std(0xf2f6fb, 0.4, 0.05),
    amber: std(0xf2b33d, 0.4, 0.3),
    rubber: std(0x15171a, 0.8, 0.1),
    ledG: new THREE.MeshBasicMaterial({ color: 0x5cf2a0, toneMapped: false }),
    ledC: new THREE.MeshBasicMaterial({ color: 0x35c6f4, toneMapped: false }),
    ledA: new THREE.MeshBasicMaterial({ color: 0xffc14d, toneMapped: false }),
  };
  const shared = new Map();
  const geo = (key, make) => { let g = shared.get(key); if (!g) shared.set(key, g = make()); return g; };
  const box = (w, h, d, r = 0.02) => geo(`b${w},${h},${d},${r}`, () => (r ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2)) : new THREE.BoxGeometry(w, h, d)));
  const cyl = (a, b, h, n = 16) => geo(`c${a},${b},${h},${n}`, () => new THREE.CylinderGeometry(a, b, h, n));

  // ---- painted faces (vents, drive bays, ports, screens)
  function painted(key, w, h, draw) {
    return geo(`tex${key}`, () => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      draw(c.getContext('2d'), w, h);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    });
  }
  const faceMat = (key, w, h, draw, more = {}) => geo(`mat${key}`, () => std(0xffffff, 0.42, 0.55, { map: painted(key, w, h, draw), ...more }));
  const fill = (g, color, x, y, w, h) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  const vents = (g, x, y, w, h, step = 9) => { for (let j = y; j < y + h; j += step) for (let i = x + ((j / step) % 2) * step / 2; i < x + w; i += step) { g.fillStyle = '#090b0e'; g.beginPath(); g.arc(i, j, step * 0.3, 0, 7); g.fill(); } };
  const serverFace = () => faceMat('server', 512, 128, (g, w, h) => {
    fill(g, '#3c424b', 0, 0, w, h); fill(g, '#565d68', 0, 0, w, 6); fill(g, '#22262c', 0, h - 6, w, 6);
    for (let i = 0; i < 6; i++) {
      const x = 16 + i * 62;
      fill(g, '#16181c', x, 14, 56, 100); fill(g, '#777f8b', x + 4, 18, 48, 92); fill(g, '#2a2f36', x + 8, 24, 40, 64);
      vents(g, x + 14, 30, 30, 54, 8); fill(g, '#aeb6c1', x + 8, 94, 40, 10);
    }
    fill(g, '#2b3037', 398, 14, 98, 100); vents(g, 406, 56, 84, 52, 10);
    fill(g, '#35c6f4', 410, 26, 12, 12); fill(g, '#cfd6df', 432, 28, 52, 7);
  });
  const switchFace = () => faceMat('switch', 512, 64, (g, w, h) => {
    fill(g, '#2f353d', 0, 0, w, h); fill(g, '#4a515b', 0, 0, w, 4);
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { const x = 40 + i * 24 + Math.floor(i / 8) * 14, y = 10 + j * 25; fill(g, '#9aa3ae', x, y, 20, 20); fill(g, '#0b0d10', x + 3, y + 4, 14, 12); }
    vents(g, 466, 10, 36, 48, 9);
  });
  const blankFace = () => faceMat('blank', 256, 64, (g, w, h) => { fill(g, '#262b32', 0, 0, w, h); fill(g, '#3a414a', 0, 0, w, 3); vents(g, 26, 16, 204, 40, 12); });
  const shelfFace = () => faceMat('shelf', 512, 160, (g, w, h) => {
    fill(g, '#444b55', 0, 0, w, h); fill(g, '#646c78', 0, 0, w, 5);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) {
      const x = 20 + c * 119, y = 10 + r * 49;
      fill(g, '#14161a', x, y, 112, 43); fill(g, '#8b939f', x + 3, y + 3, 106, 37); fill(g, '#30353d', x + 8, y + 8, 76, 27);
      vents(g, x + 14, y + 13, 66, 20, 7); fill(g, '#c5ccd6', x + 90, y + 8, 14, 27);
    }
  });
  const plate = (label, color = '#35c6f4') => faceMat(`plate${label}${color}`, 256, 64, (g, w, h) => {
    fill(g, '#181b20', 0, 0, w, h); fill(g, color, 10, 12, 8, 40);
    g.fillStyle = '#eef3f8'; g.font = '600 30px "Barlow Condensed", sans-serif'; g.textBaseline = 'middle'; g.fillText(label, 30, 34);
  });

  // ---- soft contact shadow under furniture
  const contactTex = painted('contact', 256, 256, g => {
    g.shadowColor = 'rgba(0,0,0,1)'; g.shadowBlur = 34; g.shadowOffsetX = 512; g.fillStyle = '#000'; g.fillRect(40 - 512, 40, 176, 176);
  });
  const contactMat = new THREE.MeshBasicMaterial({ map: contactTex, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false });
  const flatPlane = geo('plane', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));

  let world = new THREE.Group(), pickable = [], pulses = [], rising = [], anchors = [], points = new Map(), curves = [], disposables = [];
  scene.add(world);

  function mesh(geometry, material, x, y, z, parent, data, shadow = true) {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    if (data) { m.userData = data; pickable.push(m); }
    parent.add(m);
    return m;
  }
  const contact = (w, d, x, y, z, parent) => {
    const m = new THREE.Mesh(flatPlane, contactMat);
    m.scale.set(w, 1, d); m.position.set(x, y, z); parent.add(m);
  };
  // A box whose front face carries a painted texture.
  const unit = (w, h, d, face, x, y, z, parent, data) => mesh(box(w, h, d, 0), [MAT.panel, MAT.panel, MAT.face, MAT.panel, face, MAT.panel], x, y, z, parent, data);
  const led = (material, x, y, z, parent, blink) => {
    const m = mesh(box(0.035, 0.022, 0.012, 0), material, x, y, z, parent, null, false);
    if (blink) pulses.push({ led: m, rate: blink, offset: pulses.length * 0.7 });
    return m;
  };
  function cable(pts, material, radius, parent = world, data) {
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const g = new THREE.TubeGeometry(curve, 48, radius, 8, false);
    disposables.push(g);
    mesh(g, material, 0, 0, 0, parent, data);
    for (const p of [pts[0], pts[pts.length - 1]]) mesh(box(radius * 3.4, radius * 3.4, radius * 5), MAT.rail, p.x, p.y, p.z, parent);
    return curve;
  }
  function flow(curve, material, speed, count = 2) {
    for (let i = 0; i < count; i++) {
      const dot = mesh(geo('dot', () => new THREE.SphereGeometry(0.065, 12, 8)), material, 0, 0, 0, world, null, false);
      dot.position.copy(curve.getPointAt((i + 0.5) / count));
      pulses.push({ dot, curve, speed, offset: (i + 0.5) / count });
    }
  }
  const anchor = (parent, x, y, z, title, sub, rank, resource) => anchors.push({ parent, at: new THREE.Vector3(x, y, z), title, sub, rank, resource });

  // ---- furniture
  function rack(x, z, parent, data, height = 2.3) {
    const w = 1.1, d = 0.95, g = new THREE.Group();
    g.position.set(x, 0, z);
    g.scale.setScalar(RACK);
    parent.add(g);
    contact(w * 1.9, d * 1.9, 0, 0.012, 0, g);
    mesh(box(w, 0.1, d), MAT.rack, 0, 0.09, 0, g, data);
    mesh(box(w, 0.09, d), MAT.rack, 0, height, 0, g, data);
    for (const sx of [-1, 1]) {
      mesh(box(0.04, height - 0.1, d - 0.06), MAT.rack, sx * (w / 2 - 0.02), height / 2 + 0.05, 0, g, data);
      mesh(box(0.06, height - 0.1, 0.05, 0.008), MAT.rail, sx * (w / 2 - 0.09), height / 2 + 0.05, d / 2 - 0.06, g);
      for (const sz of [-1, 1]) mesh(cyl(0.05, 0.06, 0.04, 10), MAT.rubber, sx * (w / 2 - 0.1), 0.02, sz * (d / 2 - 0.1), g);
    }
    mesh(box(w - 0.1, height - 0.16, 0.03, 0), MAT.panel, 0, height / 2 + 0.04, -d / 2 + 0.04, g, data);
    for (let i = 0; i < 4; i++) mesh(cyl(0.11, 0.11, 0.015, 20), MAT.rubber, -0.3 + (i % 2) * 0.6, height + 0.052, -0.2 + Math.floor(i / 2) * 0.4, g);
    return g;
  }
  function vmRack(x, z, m, parent) {
    const data = { resource: m.resource, label: `${m.name}: ${m.resource.properties.hardwareProfile.vmSize}, Ubuntu 22.04` };
    const g = rack(x, z, parent, data);
    const front = 0.42, W = 0.94;
    let y = 0.2;
    const slot = (h, face, d = 0.06) => { unit(W, h - 0.015, d, face, 0, y + h / 2, front - d / 2 + 0.03, g, data); y += h; };
    for (let i = 0; i < 3; i++) slot(0.16, blankFace());
    slot(0.14, switchFace());
    for (let i = 0; i < 2; i++) slot(0.16, blankFace());
    const serverY = y + 0.17;
    // The virtual machine's host stands proud of the rest so it reads at a glance.
    unit(W, 0.32, 0.5, serverFace(), 0, serverY, front - 0.2 + 0.1, g, data);
    for (const sx of [-1, 1]) mesh(box(0.035, 0.24, 0.05, 0.01), MAT.steel, sx * (W / 2 + 0.012), serverY, front + 0.15, g);
    y += 0.34;
    slot(0.14, switchFace());
    slot(0.2, plate(m.name.toUpperCase()));
    while (y < 2.14) slot(0.16, blankFace());
    for (let i = 0; i < 6; i++) led(MAT.ledG, -0.39 + i * 0.114, serverY - 0.12, front + 0.156, g, i % 3 === 0 ? 2.3 + i * 0.4 : 0);
    for (let i = 0; i < 8; i++) led(i % 3 ? MAT.ledG : MAT.ledA, -0.36 + i * 0.09, 0.76, front + 0.035, g, 3 + i);
    led(MAT.ledC, 0.36, serverY + 0.11, front + 0.156, g);
    return g;
  }
  function storageRack(x, z, s, parent) {
    const data = { resource: s.resource, label: `${s.name}: ${s.resource.sku.name}, TLS 1.2, denied by default` };
    const g = rack(x, z, parent, data);
    let y = 0.24;
    for (let i = 0; i < 3; i++) { unit(0.94, 0.16, 0.06, blankFace(), 0, y + 0.08, 0.42, g, data); y += 0.17; }
    for (let i = 0; i < 3; i++) {
      unit(0.94, 0.36, 0.45, shelfFace(), 0, y + 0.19, 0.24, g, data);
      for (let k = 0; k < 4; k++) led(k % 2 ? MAT.ledC : MAT.ledG, -0.32 + k * 0.217, y + 0.045, 0.47, g, (i + k) % 3 === 0 ? 2 + k : 0);
      y += 0.39;
    }
    unit(0.94, 0.19, 0.06, plate(s.resource.sku.name.replace('Standard_', 'STORAGE '), '#eef3f8'), 0, y + 0.1, 0.42, g, data);
    return g;
  }
  function appliance(x, z, label, parent, data, height = 0.55) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    parent.add(g);
    contact(1.2, 0.9, 0, 0.012, 0, g);
    mesh(cyl(0.22, 0.26, 0.04, 24), MAT.rail, 0, 0.03, 0, g, data);
    mesh(cyl(0.05, 0.05, height, 12), MAT.steel, 0, height / 2, 0, g, data);
    mesh(box(0.86, 0.22, 0.44, 0.035), MAT.face, 0, height + 0.1, 0, g, data);
    unit(0.8, 0.15, 0.02, plate(label), 0, height + 0.1, 0.225, g, data);
    led(MAT.ledG, 0.3, height + 0.1, 0.24, g, 4);
    led(MAT.ledC, 0.35, height + 0.1, 0.24, g);
    return g;
  }
  function fence(cx, cz, w, d, parent, data) {
    const h = 0.62, x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2, gate = 0.85;
    const posts = [[x0, z0], [cx, z0], [x1, z0], [x1, cz], [x1, z1], [cx + gate / 2, z1], [cx - gate / 2, z1], [x0, z1], [x0, cz]];
    for (const [x, z] of posts) {
      mesh(cyl(0.032, 0.032, h, 10), MAT.steel, x, h / 2, z, parent, data);
      mesh(cyl(0.06, 0.06, 0.02, 12), MAT.rail, x, 0.015, z, parent);
      mesh(geo('cap', () => new THREE.SphereGeometry(0.045, 10, 8)), MAT.cyan, x, h + 0.02, z, parent, data);
    }
    const bar = (ax, az, bx, bz, y) => {
      const len = Math.hypot(bx - ax, bz - az);
      const m = mesh(cyl(0.018, 0.018, 1, 8), MAT.steel, (ax + bx) / 2, y, (az + bz) / 2, parent, data);
      m.scale.y = len;
      m.rotation.z = Math.PI / 2;
      m.rotation.y = Math.atan2(-(bz - az), bx - ax);
    };
    for (const y of [h - 0.05, h * 0.55]) {
      bar(x0, z0, x1, z0, y); bar(x1, z0, x1, z1, y); bar(x0, z0, x0, z1, y);
      bar(x0, z1, cx - gate / 2, z1, y); bar(cx + gate / 2, z1, x1, z1, y);
    }
  }
  function platform(v, model, parent) {
    const data = { resource: v.resource, label: `${v.name}: ${v.prefix}` };
    const W = 7.2, D = 4.8;
    contact(W * 1.25, D * 1.35, 0, -0.245, 0, parent);
    mesh(box(W + 0.16, 0.2, D + 0.16, 0.04), MAT.plinth, 0, -0.125, 0, parent, data);
    const nx = 12, nz = 8, tw = W / nx, td = D / nz;
    const tiles = new THREE.InstancedMesh(box(tw - 0.022, 0.035, td - 0.022, 0.006), MAT.tile, nx * nz);
    const m = new THREE.Matrix4(), c = new THREE.Color();
    for (let i = 0; i < nx * nz; i++) {
      tiles.setMatrixAt(i, m.makeTranslation(-W / 2 + tw * (i % nx + 0.5), -0.012, -D / 2 + td * (Math.floor(i / nx) + 0.5)));
      tiles.setColorAt(i, c.setScalar(0.88 + ((i * 37) % 11) / 80));
    }
    tiles.receiveShadow = true;
    tiles.userData = data;
    pickable.push(tiles);
    disposables.push(tiles);
    parent.add(tiles);
    for (const sx of [-1, 1]) mesh(box(0.03, 0.03, D, 0), MAT.ledC, sx * (W / 2 + 0.085), -0.11, 0, parent, null, false);
    anchor(parent, -W / 2 + 0.2, 0.05, D / 2 + 0.1, v.name, v.prefix, 1, v.resource);
  }

  function network(v, model, parent) {
    platform(v, model, parent);
    for (const s of v.subnets) {
      const sx = s.name === 'infra' ? -1.8 : 1.8;
      if (s.guarded && model.nsg) fence(sx, -0.2, 3.1, 3.9, parent, { resource: model.nsg, label: `${model.nsg.name} guards ${v.name}/${s.name}: ${model.rules} inbound rule${model.rules === 1 ? '' : 's'} of its own` });
      anchor(parent, sx, 0.02, 1.95, s.name, s.prefix, 5, v.resource);
    }
    v.vms.forEach((m, k) => {
      const x = -1.8, z = -1.0 - k * 1.2;
      vmRack(x, z, m, parent);
      anchor(parent, x, 3.35, z, m.name, m.resource.properties.hardwareProfile.vmSize, 2, m.resource);
      points.set(`vm:${m.name}`, new THREE.Vector3(x, 1.5, z + 0.9).add(parent.position));
      if (m.ip) {
        const data = { resource: m.ip, label: `Public IP ${m.ip.name}` };
        mesh(box(0.72, 0.13, 0.48, 0.03), MAT.white, x, 2.42 * RACK, z, parent, data);
        for (const s of [-1, 1]) mesh(cyl(0.014, 0.018, 0.34, 8), MAT.rubber, x + s * 0.28, 2.42 * RACK + 0.22, z - 0.16, parent, data);
        led(MAT.ledA, x + 0.22, 2.42 * RACK, z + 0.245, parent, 1.6);
      }
      if (m.stop) {
        // A small clock on the rack side marks a daily shutdown time.
        const t = m.stop.properties.dailyRecurrence.time;
        const data = { resource: m.stop, label: `Shuts down daily at ${t.slice(0, 2)}:${t.slice(2)} UTC` };
        const face = mesh(cyl(0.2, 0.2, 0.05, 32), MAT.white, x + 0.92, 1.3, z + 0.3, parent, data);
        face.rotation.x = Math.PI / 2;
        mesh(box(0.02, 0.13, 0.012, 0), MAT.rubber, x + 0.92, 1.35, z + 0.332, parent);
        mesh(box(0.1, 0.02, 0.012, 0), MAT.rubber, x + 0.96, 1.3, z + 0.332, parent);
        mesh(cyl(0.018, 0.018, 1.2, 8), MAT.steel, x + 0.92, 0.6, z + 0.28, parent);
      }
    });
    v.stores.forEach((s, k) => {
      const x = 1.8, z = -1.0 - k * 1.2;
      storageRack(x, z, s, parent);
      anchor(parent, x, 3.35, z, 'storage', s.resource.sku.name.replace('Standard_', ''), 3, s.resource);
      points.set(`store:${s.name}`, new THREE.Vector3(x, 1.5, z + 0.9).add(parent.position));
    });
    // The security check sits in the gate of the VM subnet.
    points.set(`nsg:${v.name}`, new THREE.Vector3(-1.8, 0.45, 1.75).add(parent.position));
    if (v.nat) {
      const data = { resource: v.nat, label: `NAT gateway ${v.nat.name}: fixed outbound address` };
      appliance(-0.2, 1.55, 'NAT', parent, data);
      cable([new THREE.Vector3(-1.45, 0.07, -0.45), new THREE.Vector3(-1.2, 0.07, 1.0), new THREE.Vector3(-0.55, 0.07, 1.55), new THREE.Vector3(-0.3, 0.6, 1.5)], MAT.cyan, 0.028, parent, data);
      anchor(parent, -0.2, 0.9, 1.55, 'NAT', 'outbound', 4, v.nat);
      points.set(`nat:${v.name}`, new THREE.Vector3(-0.2, 0.85, 1.75).add(parent.position));
    }
    // Service endpoint from the storage subnet, and from the VM subnet when it is allowed in.
    if (v.stores.length) {
      cable([new THREE.Vector3(1.8, 0.07, -0.45), new THREE.Vector3(1.55, 0.07, 0.3), new THREE.Vector3(1.8, 0.07, 1.2)], MAT.fibre, 0.022, parent);
      if (v.vms.length && v.stores[0].resource.properties.networkAcls.virtualNetworkRules.length > 1)
        cable([new THREE.Vector3(-1.55, 0.07, -0.45), new THREE.Vector3(-0.9, 0.07, 0.55), new THREE.Vector3(0.6, 0.07, 0.55), new THREE.Vector3(1.55, 0.07, -0.45)], MAT.cyan, 0.03, parent, { resource: v.stores[0].resource, label: `${v.name}: the VM subnet may reach its storage account` });
    }
  }

  function internet(z) {
    const g = new THREE.Group();
    g.position.set(0, -0.24, z);
    world.add(g);
    contact(3, 3, 0, 0.012, 0, g);
    mesh(cyl(0.7, 0.82, 0.22, 48), MAT.plinth, 0, 0.11, 0, g);
    mesh(cyl(0.1, 0.16, 0.5, 24), MAT.steel, 0, 0.45, 0, g);
    const globe = new THREE.Group();
    globe.position.y = 1.35;
    g.add(globe);
    mesh(geo('core', () => new THREE.SphereGeometry(0.62, 40, 28)), std(0x0d4a85, 0.18, 0.55), 0, 0, 0, globe);
    const ring = geo('ring', () => new THREE.TorusGeometry(0.632, 0.009, 6, 72));
    for (let i = 0; i < 6; i++) mesh(ring, MAT.fibre, 0, 0, 0, globe, null, false).rotation.y = i * Math.PI / 6;
    for (const lat of [-0.9, -0.45, 0, 0.45, 0.9]) {
      const m = mesh(ring, MAT.fibre, 0, Math.sin(lat) * 0.632, 0, globe, null, false);
      m.rotation.x = Math.PI / 2;
      m.scale.setScalar(Math.cos(lat));
    }
    pulses.push({ spin: globe });
    anchor(world, 0, 2.05, z, 'Internet', '', 2);
    points.set('internet', new THREE.Vector3(0, 1.1, z));
  }

  function desk(z, model, names) {
    const data = { resource: model.workspace, label: `Log Analytics workspace: keeps ${model.workspace.properties.retentionInDays} days` };
    const g = new THREE.Group();
    g.position.set(0, -0.24, z);
    world.add(g);
    contact(4.4, 2.2, 0, 0.012, 0, g);
    mesh(box(3, 0.08, 1.15, 0.025), MAT.desk, 0, 0.88, 0, g, data);
    for (const sx of [-1.36, 1.36]) mesh(box(0.08, 0.86, 0.95, 0.02), MAT.rail, sx, 0.43, 0, g, data);
    const screen = (key, lines) => {
      const draw = (c, w, h) => {
      fill(c, '#06223f', 0, 0, w, h); fill(c, '#35c6f4', 0, 0, w, 8);
      c.fillStyle = '#ffffff'; c.font = '600 36px "Barlow Condensed", sans-serif'; c.fillText(lines[0], 24, 58);
      c.font = '26px "IBM Plex Mono", monospace';
      lines.slice(1).forEach((line, i) => { c.fillStyle = i % 2 ? '#bfe9fb' : '#ffffff'; c.fillText(line, 24, 108 + i * 40); });
      };
      return faceMat(key, 512, 300, draw, { emissive: 0xffffff, emissiveIntensity: 0.6, emissiveMap: painted(key, 512, 300, draw), metalness: 0, roughness: 0.3 });
    };
    const screens = [
      screen(`s1|${model.workspace.properties.retentionInDays}`, ['LOG ANALYTICS', `retention ${model.workspace.properties.retentionInDays} days`, 'Syslog', 'Perf counters', 'StorageRead', 'StorageWrite']),
      screen(`s2|${names.join()}`, ['SENDING DATA', ...names.slice(0, 5)]),
    ];
    [-0.72, 0.72].forEach((x, i) => {
      const s = new THREE.Group();
      s.position.set(x, 0.92, -0.2);
      s.rotation.y = -x * 0.22;
      g.add(s);
      mesh(cyl(0.18, 0.2, 0.025, 24), MAT.rail, 0, 0.012, 0, s);
      mesh(box(0.08, 0.36, 0.05), MAT.rail, 0, 0.2, -0.03, s);
      mesh(box(1.26, 0.78, 0.06, 0.025), MAT.rubber, 0, 0.72, 0, s, data);
      unit(1.18, 0.7, 0.008, screens[i], 0, 0.72, 0.034, s, data);
      mesh(box(0.72, 0.025, 0.24, 0.008), MAT.panel, x, 0.93, 0.3, g);
    });
    anchor(world, 0, 2.35, z, 'Log Analytics', '', 3, model.workspace);
  }

  function sheet(w, d, cz, block) {
    const px = 2048, k = px / Math.max(w, d);
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(d * k);
    const g = c.getContext('2d');
    g.fillStyle = BLUE; g.fillRect(0, 0, c.width, c.height);
    const line = (x0, y0, x1, y1, a, width = 1) => { g.strokeStyle = `rgba(255,255,255,${a})`; g.lineWidth = width; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
    for (let i = 0, x = 0; x <= c.width; x += k / 2, i++) line(x, 0, x, c.height, i % 4 ? 0.055 : 0.14);
    for (let i = 0, y = 0; y <= c.height; y += k / 2, i++) line(0, y, c.width, y, i % 4 ? 0.055 : 0.14);
    const m = k * 0.45;
    g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 3; g.strokeRect(m, m, c.width - 2 * m, c.height - 2 * m);
    g.lineWidth = 1; g.strokeRect(m * 1.25, m * 1.25, c.width - 2.5 * m, c.height - 2.5 * m);
    if (block) {
    const bw = k * 4.6, bh = k * 1.15, bx = (block.right + w / 2) * k - bw, by = (block.bottom - cz + d / 2) * k - bh;
    g.fillStyle = BLUE; g.fillRect(bx, by, bw, bh);
    g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 2; g.strokeRect(bx, by, bw, bh);
    line(bx, by + bh * 0.55, bx + bw, by + bh * 0.55, 0.75, 2);
    g.fillStyle = '#fff'; g.font = `700 ${k * 0.4}px "Barlow Condensed", sans-serif`; g.fillText('AZURE NETWORK PLAN', bx + k * 0.2, by + bh * 0.4);
    g.font = `${k * 0.2}px "IBM Plex Mono", monospace`; g.fillStyle = '#35c6f4'; g.fillText('from main.bicep, not deployed', bx + k * 0.2, by + bh * 0.86);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    disposables.push(t);
    const base = new THREE.Mesh(flatPlane, new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
    base.scale.set(w, 1, d); base.position.set(0, -0.26, cz);
    const shade = new THREE.Mesh(flatPlane, new THREE.ShadowMaterial({ opacity: 0.38 }));
    shade.scale.set(w, 1, d); shade.position.set(0, -0.252, cz); shade.receiveShadow = true;
    disposables.push(base.material, shade.material);
    world.add(base, shade);
  }

  const layoutFor = () => { const a = stage.clientWidth / (stage.clientHeight || 1); return a < 0.78 ? 'tall' : a > 1.5 ? 'wide' : 'square'; };
  let builtFor = '';
  let fit = [], shape = '', born = 0, model = null;
  function update(next) {
    model = next;
    scene.remove(world);
    disposables.forEach(d => d.dispose());
    disposables = []; pickable = []; pulses = []; rising = []; anchors = []; curves = []; points = new Map();
    overlay.replaceChildren();
    clearTrace();
    world = new THREE.Group();
    scene.add(world);

    const n = model.vnets.length;
        // The grid follows the shape of the stage, so the networks stay as large as possible.
    const shapeOfStage = builtFor = layoutFor();
    const c = n === 1 ? 1 : n === 2 ? (shapeOfStage === 'tall' ? 1 : 2) : n === 3 && shapeOfStage === 'wide' ? 3 : 2, r = Math.ceil(n / c) || 1;
    const centres = new Map();
    model.vnets.forEach((v, i) => {
      const x = (i % c - (c - 1) / 2) * CELL.x, z = (Math.floor(i / c) - (r - 1) / 2) * CELL.z;
      centres.set(v.name, new THREE.Vector3(x, 0, z));
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      world.add(g);
      rising.push({ g, delay: i * 120 });
      network(v, model, g);
    });

    const front = (r * CELL.z) / 2 + 1.5, back = -(r * CELL.z) / 2 - 0.55;
    const names = model.vnets.flatMap(v => [...v.vms.map(m => `${m.name}  metrics, syslog`), ...v.stores.map((s, i) => `${v.name} blob logs`)]);
    internet(front);
    if (model.workspace) desk(back, model, names);

    // Cables to the internet for every public address and NAT gateway.
    model.vnets.forEach((v, i) => {
      const o = centres.get(v.name);
      const out = [];
      if (v.vms.some(m => m.ip)) out.push({ x: -2.7, mat: MAT.amber });
      if (v.nat) out.push({ x: -0.2, mat: MAT.cyan });
      out.forEach(({ x, mat }, k) => {
        const start = new THREE.Vector3(o.x + x, -0.19, o.z + 2.5);
        const lane = front - 0.9 - k * 0.16 - i * 0.1;
        const side = Math.sign(o.x + x) || (k ? 1 : -1);
        const curve = cable([start, new THREE.Vector3(start.x * 0.96, -0.2, Math.max(start.z + 0.25, lane - 0.3)), new THREE.Vector3(side * 1.4, -0.2, front - 0.25), new THREE.Vector3(side * 0.55, -0.1, front)], mat, 0.032);
        if (o.z === Math.max(...[...centres.values()].map(p => p.z))) flow(curve, mat === MAT.cyan ? MAT.ledC : MAT.ledA, 0.24);
      });
    });

    // One fibre per direction between each pair of peered networks.
    const done = new Set();
    let lane = 0;
    for (const p of model.peerings) {
      const key = [p.from, p.to].sort().join('|');
      if (done.has(key)) continue;
      done.add(key);
      const a = centres.get(p.from), b = centres.get(p.to);
      if (!a || !b) continue;
      const data = { resource: p.resource, label: `Peering ${p.from} and ${p.to}` };
      const horizontal = a.z === b.z, vertical = a.x === b.x;
      let pts;
      const off = lane++ % 3 * 0.22;
      if (horizontal) {
        const s = Math.sign(b.x - a.x), z = a.z + 0.95 + off;
        pts = [new THREE.Vector3(a.x + s * 3.55, -0.04, z), new THREE.Vector3(a.x + s * 4.0, -0.2, z + 0.12), new THREE.Vector3(b.x - s * 4.0, -0.2, z - 0.12), new THREE.Vector3(b.x - s * 3.55, -0.04, z)];
        if (Math.abs(b.x - a.x) > CELL.x + 1) pts = [new THREE.Vector3(a.x + s * 2.8, -0.04, a.z - 2.4), new THREE.Vector3(a.x + s * 4.2, -0.2, a.z - 3.1 - off), new THREE.Vector3(b.x - s * 4.2, -0.2, a.z - 3.1 - off), new THREE.Vector3(b.x - s * 2.8, -0.04, a.z - 2.4)];
      } else {
        const s = Math.sign(b.z - a.z), x = vertical ? a.x + (a.x > 0 ? 2.9 : 0.55) - off : a.x + Math.sign(b.x - a.x) * 2.9;
        const bx = vertical ? x : b.x - Math.sign(b.x - a.x) * 2.9;
        pts = [new THREE.Vector3(x, -0.04, a.z + s * 2.35), new THREE.Vector3(x, -0.2, a.z + s * 3.1), new THREE.Vector3(bx, -0.2, b.z - s * 3.1), new THREE.Vector3(bx, -0.04, b.z - s * 2.35)];
      }
      const curve = cable(pts, MAT.cyan, 0.05, world, data);
      flow(curve, MAT.ledC, 0.3, 3);
      cable(pts.map(v => v.clone().add(new THREE.Vector3(horizontal ? 0 : 0.13, 0, horizontal ? 0.13 : 0))), MAT.fibre, 0.028, world, data);
      if (done.size === 1) anchor(world, ...curve.getPointAt(0.5).toArray(), 'peering', '', 6, p.resource);
    }

    const w = c * CELL.x + 3.6, zMin = back - 2.1, zMax = front + 1.6;
    sheet(w, zMax - zMin, (zMin + zMax) / 2, c > 1 ? { right: (c * CELL.x) / 2 - 1.2, bottom: front + 1.1 } : null);
    fit = [];
    for (const o of centres.values()) for (const sx of [-3.7, 3.7]) for (const sz of [-2.5, 2.5]) fit.push(new THREE.Vector3(o.x + sx, 0, o.z + sz));
    for (const o of centres.values()) for (const sx of [-2.4, 2.4]) fit.push(new THREE.Vector3(o.x + sx, 3.4, o.z - 1));
    for (const sx of [-0.8, 0.8]) fit.push(new THREE.Vector3(sx, 2.3, front), new THREE.Vector3(sx, -0.24, front + 0.8));
    if (model.workspace) for (const sx of [-1.6, 1.6]) fit.push(new THREE.Vector3(sx, 1.9, back - 0.3));
    new THREE.Box3().setFromPoints(fit).getCenter(target);

    const reach = Math.max(w, zMax - zMin) * 0.75;
    sun.position.set(target.x + reach * 0.55, reach * 1.1, target.z + reach * 0.75);
    sun.target.position.copy(target);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 4 });
    sun.shadow.camera.updateProjectionMatrix();

    for (const a of anchors) {
      const el = document.createElement(a.resource ? 'button' : 'span');
      if (a.resource) { el.type = 'button'; el.tabIndex = -1; el.onclick = () => onSelect(a.resource); }
      el.className = `tag r${a.rank}`;
      el.append(Object.assign(document.createElement('b'), { textContent: a.title }));
      if (a.sub) el.append(Object.assign(document.createElement('small'), { textContent: a.sub }));
      overlay.append(el);
      a.el = el;
      a.w = a.h = 0;
    }

    const sig = `${n}|${!!model.workspace}`;
    born = sig === shape || reduced.matches ? -1e9 : performance.now();
    shape = sig;
    dirty = true;
    place(1);
    run();
  }

  // ---- camera
  const target = new THREE.Vector3();
  let angle = -0.3, tilt = 0.68, zoom = 1, plan = false, dirty = true;
  const now3 = { angle: angle - 0.5, tilt: 0.9, zoom: 1.25 };
  const dir = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), corner = new THREE.Vector3();
  function distance() {
    right.set(Math.cos(now3.angle), 0, -Math.sin(now3.angle));
    up.crossVectors(dir, right);
    const tan = Math.tan(camera.fov * Math.PI / 360), h = stage.clientHeight || 600;
    const my = Math.max(0.6, (h - 84) / h), mx = 0.96 * camera.aspect;
    let d = 4;
    for (const point of fit) {
      corner.copy(point).sub(target);
      const f = corner.dot(dir);
      d = Math.max(d, f + Math.abs(corner.dot(right)) / (tan * mx), f + Math.abs(corner.dot(up)) / (tan * my));
    }
    return d;
  }
  function place(k) {
    now3.angle += ((plan ? 0 : angle) - now3.angle) * k;
    now3.tilt += ((plan ? 1.545 : tilt) - now3.tilt) * k;
    now3.zoom += (zoom - now3.zoom) * k;
    camera.clearViewOffset();
    dir.set(Math.sin(now3.angle) * Math.cos(now3.tilt), Math.sin(now3.tilt), Math.cos(now3.angle) * Math.cos(now3.tilt));
    camera.position.copy(dir).multiplyScalar(distance() * now3.zoom).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    let low = Infinity, high = -Infinity;
    for (const point of fit) { const y = corner.copy(point).project(camera).y; low = Math.min(low, y); high = Math.max(high, y); }
    if (fit.length) { camera.setViewOffset(stage.clientWidth || 1, stage.clientHeight || 1, 0, -(low + high) / 4 * (stage.clientHeight || 1), stage.clientWidth || 1, stage.clientHeight || 1); }
  }
  const moving = () => Math.abs(now3.zoom - zoom) > 0.001 || Math.abs(now3.tilt - (plan ? 1.545 : tilt)) > 0.001 || Math.abs(now3.angle - (plan ? 0 : angle)) > 0.001;

  // ---- labels: most important first, and a label that would cover another is left out
  const screenAt = new THREE.Vector3();
  function labels() {
    const w = stage.clientWidth, h = stage.clientHeight, taken = [];
    for (const a of [...anchors].sort((x, y) => x.rank - y.rank)) {
      screenAt.copy(a.at).add(a.parent.position).project(camera);
      if (!a.w) { a.w = a.el.offsetWidth; a.h = a.el.offsetHeight; }
      const x = (screenAt.x + 1) / 2 * w - a.w / 2, y = (1 - screenAt.y) / 2 * h - a.h / 2;
      let at = null;
      for (const dy of [0, -a.h - 2, a.h + 2]) {
        const r = [x, y + dy, x + a.w, y + dy + a.h];
        if (r[0] < 2 || r[2] > w - 2 || r[1] < 44 || r[3] > h - 26) continue;
        if (!taken.some(t => r[0] < t[2] && t[0] < r[2] && r[1] < t[3] && t[1] < r[3])) { at = r; break; }
      }
      a.el.hidden = !at;
      if (at) { taken.push(at); a.el.style.transform = `translate(${Math.round(at[0])}px,${Math.round(at[1])}px)`; }
    }
  }

  // ---- reachability trace
  let trace = null;
  const traceGroup = new THREE.Group();
  scene.add(traceGroup);
  function clearTrace() {
    traceGroup.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    traceGroup.clear();
    trace = null;
    dirty = true;
  }
  function showTrace(path, verdict) {
    clearTrace();
    const stops = (path || []).map(id => points.get(id)).filter(Boolean);
    if (stops.length < 2) { run(); return; }
    const pts = [stops[0]];
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1], b = stops[i];
      pts.push(a.clone().add(b).multiplyScalar(0.5).setY(Math.max(a.y, b.y) + Math.min(5, a.distanceTo(b) * 0.36)), b);
    }
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const color = verdict === 'allowed' ? 0x5cf2a0 : verdict === 'blocked' ? 0xff6b5e : 0xffc14d;
    const basic = o => new THREE.MeshBasicMaterial({ color, toneMapped: false, depthTest: false, transparent: true, opacity: o });
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 160, 0.045, 8, false), basic(0.75));
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 20, 14), basic(1));
    const end = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.045, 8, 40), basic(1));
    end.position.copy(stops[stops.length - 1]);
    for (const m of [tube, head, end]) { m.renderOrder = 5; traceGroup.add(m); }
    head.position.copy(curve.getPointAt(1));
    trace = { curve, head, end, start: performance.now() };
    run();
  }

  // ---- loop
  let frame = 0, visible = true, hovered = null;
  function tick(time) {
    frame = 0;
    const still = reduced.matches;
    let growing = false;
    for (const { g, delay } of rising) {
      const t = still ? 1 : Math.max(0, Math.min(1, (time - born - delay) / 800));
      if (t < 1) growing = true;
      g.position.y = (1 - t) ** 3 * 1.6;
      g.visible = t > 0;
    }
    if (!still) {
      for (const p of pulses) {
        if (p.dot) p.dot.position.copy(p.curve.getPointAt((time / 1000 * p.speed + p.offset) % 1));
        else if (p.led && p.rate) p.led.visible = Math.sin(time / 1000 * p.rate + p.offset) > -0.55;
        else if (p.spin) p.spin.rotation.y = time / 9000;
      }
      if (trace) {
        // A frame's timestamp can be slightly earlier than the moment the trace was made.
        const k = Math.min(1, (Math.max(0, time - trace.start) / 2400) % 1.35);
        trace.head.position.copy(trace.curve.getPointAt(k));
        trace.end.scale.setScalar(k >= 1 ? 1.15 + Math.sin(time / 120) * 0.12 : 1);
      }
    }
    const camMoving = still ? false : moving();
    place(still ? 1 : 0.09);
    if (trace) trace.end.quaternion.copy(camera.quaternion);
    if (dirty || growing) renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    if (dirty || camMoving || growing) labels();
    dirty = false;
    if (visible && !document.hidden && (!still || camMoving)) run();
  }
  function run() { frame ||= requestAnimationFrame(tick); }

  // ---- pointer and keyboard
  const el = renderer.domElement;
  el.tabIndex = 0;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', '3D topology. Arrow keys turn it, plus and minus zoom. The Resources tab lists every part.');
  const ray = new THREE.Raycaster();
  const pick = e => {
    const r = el.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
    return ray.intersectObjects(pickable, false)[0]?.object ?? null;
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const turn = (dx, dy) => { if (plan) return; angle -= dx; tilt = clamp(tilt + dy, 0.2, 1.4); };
  const scale = f => { zoom = clamp(zoom * f, 0.35, 1.6); };
  const pointers = new Map();
  let moved = 0, pinch = 0, hoverAt = 0;
  el.addEventListener('pointerdown', e => { pointers.set(e.pointerId, e); if (pointers.size === 1) moved = 0; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => {
    const was = pointers.get(e.pointerId);
    if (!was) {
      if (e.timeStamp - hoverAt < 60) return;
      hoverAt = e.timeStamp;
      const hit = pick(e);
      if (hit !== hovered) { hovered = hit; el.style.cursor = hit ? 'pointer' : 'grab'; onHover(hit?.userData.label || ''); }
      return;
    }
    pointers.set(e.pointerId, e);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch) scale(pinch / d);
      pinch = d;
      moved = 99;
    } else {
      moved += Math.abs(e.clientX - was.clientX) + Math.abs(e.clientY - was.clientY);
      turn((e.clientX - was.clientX) * 0.006, (e.clientY - was.clientY) * 0.004);
    }
    dirty = true;
    run();
  });
  const release = e => {
    const had = pointers.delete(e.pointerId);
    pinch = 0;
    if (had && moved < 6 && e.type === 'pointerup') { const hit = pick(e); if (hit) onSelect(hit.userData.resource); }
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  stage.addEventListener('wheel', e => { e.preventDefault(); scale(1 + Math.sign(e.deltaY) * 0.09); dirty = true; run(); }, { passive: false });
  el.addEventListener('keydown', e => {
    const act = { ArrowLeft: () => turn(-0.15, 0), ArrowRight: () => turn(0.15, 0), ArrowUp: () => turn(0, 0.1), ArrowDown: () => turn(0, -0.1), '+': () => scale(0.9), '=': () => scale(0.9), '-': () => scale(1.1) }[e.key];
    if (act) { e.preventDefault(); act(); dirty = true; run(); }
  });

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    dirty = true;
    if (model && builtFor !== layoutFor()) update(model);
    else run();
  }).observe(stage);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) { dirty = true; run(); } }).observe(stage);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
  document.fonts?.ready.then(() => { if (model) { for (const k of [...shared.keys()]) if (/^(tex|mat)(plate|s1|s2)/.test(k)) shared.delete(k); update(model); } });

  return {
    update,
    reset() { angle = -0.3; tilt = 0.68; zoom = 1; dirty = true; run(); },
    plan(on) { plan = on; dirty = true; run(); },
    trace: showTrace,
    snapshot() {
      place(1);
      renderer.render(scene, camera);
      labels();
      // The saved picture carries the same names as the screen.
      const source = renderer.domElement, c = document.createElement('canvas');
      c.width = source.width; c.height = source.height;
      const g = c.getContext('2d'), k = source.width / (stage.clientWidth || source.width);
      g.drawImage(source, 0, 0);
      g.scale(k, k);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const a of anchors) {
        if (a.el.hidden) continue;
        const [x, y] = /translate\((-?\d+)px,\s*(-?\d+)px\)/.exec(a.el.style.transform)?.slice(1).map(Number) || [0, 0];
        g.fillStyle = 'rgba(7,40,80,.92)'; g.fillRect(x, y, a.w, a.h);
        g.strokeStyle = 'rgba(255,255,255,.6)'; g.strokeRect(x + 0.5, y + 0.5, a.w - 1, a.h - 1);
        g.fillStyle = '#fff'; g.font = '700 13px "Barlow Condensed", sans-serif';
        g.fillText(a.title.toUpperCase(), x + a.w / 2, y + (a.sub ? a.h * 0.32 : a.h / 2));
        if (a.sub) { g.fillStyle = '#bcd3ee'; g.font = '10px "IBM Plex Mono", monospace'; g.fillText(a.sub, x + a.w / 2, y + a.h * 0.72); }
      }
      return c.toDataURL('image/png');
    },
  };
}

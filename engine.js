'use strict';
/**
 * Reusable Full-Screen "Dead Knight" WebGL Particle Engine
 * Used by admin.html (live preview & thumbnail capture) and custom uploaded scenes.
 */
(function (global) {
  function clamp(x, a, b) {
    if (a === undefined) a = 0;
    if (b === undefined) b = 1;
    return x < a ? a : x > b ? b : x;
  }

  function detectAccentHex(img) {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data;
    let sr = 0, sg = 0, sb = 0, sw = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx > 0.05 ? (mx - mn) / mx : 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const w = sat * sat * Math.max(0, lum - 0.08) * (1.15 - Math.abs(lum - 0.55));
      if (w > 0.02) { sr += r * w; sg += g * w; sb += b * w; sw += w; }
    }
    if (sw < 0.1) return '#ffb4c8';
    const toHex = v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0');
    const r = sr / sw, g = sg / sw, b = sb / sw;
    const boost = Math.min(1.45, 0.88 / Math.max(0.25, Math.max(r, g, b)));
    return '#' + toHex(r * boost) + toHex(g * boost) + toHex(b * boost);
  }

  function mountParticleScene(canvas, img, opts) {
    opts = opts || {};
    const hueHex = String(opts.hue || '#ffb4c8').replace('#', '').padEnd(6, 'f').slice(0, 6);
    const gain = Number(opts.gain) || 1.55;
    const seedVal = Number(opts.seed) || 4201;
    const edgeSoft = Number(opts.edgeSoft) || 1.0;

    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL qo‘llab-quvvatlanmaydi.');

    let _s = (1337 + seedVal * 9187) >>> 0;
    const R = () => { _s = (_s * 1664525 + 1013904223) >>> 0; return _s / 4294967296; };
    const ACC = hueHex.match(/../g).map(v => parseInt(v, 16) / 255);

    const imgAspect = img.width / img.height;
    const targetArea = opts.lite ? 145000 : 275000;
    let GW = Math.round(Math.sqrt(targetArea * imgAspect));
    let GH = Math.round(GW / imgAspect);
    if (GW > 640) { GW = 640; GH = Math.round(GW / imgAspect); }
    if (GH > 600) { GH = 600; GW = Math.round(GH * imgAspect); }

    const oc = document.createElement('canvas'); oc.width = GW; oc.height = GH;
    const o = oc.getContext('2d'); o.imageSmoothingQuality = 'high';
    o.drawImage(img, 0, 0, GW, GH);
    const d = o.getImageData(0, 0, GW, GH).data;

    const H = 2.0, W = H * GW / GH;
    const STEP = H / GH;
    const n = GW * GH;
    const LUM = new Float32Array(n), SAT = new Float32Array(n), MASK = new Float32Array(n);
    const RA = new Float32Array(n), GA = new Float32Array(n), BA = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const r = d[i * 4] / 255, g = d[i * 4 + 1] / 255, b = d[i * 4 + 2] / 255;
      RA[i] = r; GA[i] = g; BA[i] = b;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      LUM[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      SAT[i] = mx > 0.02 ? (mx - mn) / mx : 0;
      MASK[i] = mx > 0.055 ? 1 : 0;
    }

    let bSum = 0, bCnt = 0;
    for (let x = 0; x < GW; x++) { bSum += LUM[x] + LUM[(GH - 1) * GW + x]; bCnt += 2; }
    for (let y = 0; y < GH; y++) { bSum += LUM[y * GW] + LUM[y * GW + GW - 1]; bCnt += 2; }
    const bgAvg = bSum / Math.max(1, bCnt);
    const fullCanvas = bgAvg > 0.08;

    const blur = (src, rad) => {
      const tmp = new Float32Array(n), out = new Float32Array(n);
      const inv = 1 / (2 * rad + 1);
      for (let y = 0; y < GH; y++) {
        let acc = 0; const row = y * GW;
        for (let x = -rad; x < GW + rad; x++) {
          const xa = x + rad, xr = x - rad - 1;
          if (xa < GW && xa >= 0) acc += src[row + xa];
          if (xr >= 0 && xr < GW) acc -= src[row + xr];
          if (x >= 0 && x < GW) tmp[row + x] = acc * inv;
        }
      }
      for (let x = 0; x < GW; x++) {
        let acc = 0;
        for (let y = -rad; y < GH + rad; y++) {
          const ya = y + rad, yr = y - rad - 1;
          if (ya < GH && ya >= 0) acc += tmp[ya * GW + x];
          if (yr >= 0 && yr < GH) acc -= tmp[yr * GW + x];
          if (y >= 0 && y < GH) out[y * GW + x] = acc * inv;
        }
      }
      return out;
    };

    let TH = blur(MASK, 14); TH = blur(TH, 14);
    const LB = blur(LUM, 3);
    const Z = i => -Math.sqrt(TH[i]) * 0.14 - LB[i] * 0.07;
    const KL = [-0.45, 0.6, -0.65], KLen = Math.hypot(KL[0], KL[1], KL[2]);

    const A = [], BACK = [], GLOW = [], Em = [], brightPts = [];

    for (let i = 0; i < 1400; i++) {
      const z = 0.7 + Math.pow(R(), 1.15) * 4.8;
      const x = (R() * 2 - 1) * (5.4 + z * 0.55);
      const y = (R() * 2 - 1) * (2.8 + z * 0.25);
      const fog = Math.exp(-z * 0.30);
      const tone = 0.35 + 0.65 * R();
      BACK.push(x, y, z, (0.45 * tone + ACC[0] * 0.55) * fog * 0.58, (0.45 * tone + ACC[1] * 0.55) * fog * 0.58, (0.52 * tone + ACC[2] * 0.55) * fog * 0.62, R(), 0.42 + R() * 0.85, 0, 0.25 + R() * 1.8, 0);
    }

    const gyBase = -H * 0.49;
    for (let i = 0; i < 3200; i++) {
      const z = 0.15 + Math.pow(R(), 1.25) * 4.2;
      const x = (R() * 2 - 1) * (3.8 + z * 0.9);
      const y = gyBase - R() * 0.24 + (R() - 0.5) * 0.10 + z * 0.03;
      const fog = Math.exp(-z * 0.44);
      const fadeEdge = Math.max(0, 1 - Math.abs(x) / (4.1 + z * 0.9));
      const c = (0.14 + 0.34 * R()) * fog * (0.4 + 0.6 * fadeEdge);
      BACK.push(x, y, z, c * (0.45 + ACC[0] * 0.65), c * (0.45 + ACC[1] * 0.60), c * (0.50 + ACC[2] * 0.65), R(), 0.52 + R() * 0.65, 3, 0.2 + R() * 1.6 + Math.abs(x) * 0.18, 0.35 + R() * 0.55);
    }

    for (let i = 0; i < 52; i++) {
      GLOW.push((R() * 2 - 1) * 4.2, -H * 0.42 + R() * H * 0.22, 0.9 + R() * 2.4, ACC[0] * 0.32 + 0.14, ACC[1] * 0.30 + 0.14, ACC[2] * 0.36 + 0.16, R(), 170 + R() * 170, 5, 0.5 + R() * 1.2, 0);
    }
    for (let i = 0; i < 10; i++) {
      GLOW.push((R() * 2 - 1) * 2.4, (R() * 2 - 1) * 0.95, 1.6 + R() * 1.5, ACC[0] * 0.30 + 0.08, ACC[1] * 0.28 + 0.08, ACC[2] * 0.34 + 0.10, R(), 240 + R() * 190, 5, 0.6 + R() * 1.2, 0);
    }

    if (imgAspect < 1.15) {
      for (let y = 2; y < GH - 2; y += 5) {
        for (const side of [0, 1]) {
          const i = y * GW + (side ? GW - 3 : 2);
          const r0 = RA[i], g0 = GA[i], b0 = BA[i];
          if (Math.max(r0, g0, b0) < 0.06) continue;
          const py = (0.5 - y / GH) * H;
          for (let k = 0; k < 5; k++) {
            const dist = 0.04 + Math.pow(R(), 1.45) * 2.35;
            const px = (side ? 0.5 : -0.5) * W + (side ? dist : -dist);
            const fade = Math.exp(-dist * 1.35) * 0.52;
            BACK.push(px, py + (R() - 0.5) * 0.08, 0.25 + dist * 0.45, r0 * fade * 0.85, g0 * fade * 0.85, b0 * fade * 0.90, R(), 0.55 + R() * 0.75, 3, 0.6 + dist * 0.45 + R() * 0.8, 0.25);
          }
        }
      }
    }

    const gamma = gain > 1.85 ? 0.78 : 0.86;
    const boost = Math.min(1.36, Math.max(1.04, 0.88 + gain * 0.20));
    const eu = fullCanvas ? 0.14 * edgeSoft : 0.02;
    const ev = fullCanvas ? 0.09 * edgeSoft : 0.02;

    for (let y = 1; y < GH - 1; y++) {
      const v = y / GH;
      const edgeV = Math.min(1, v / ev, (1 - v) / ev);
      for (let x = 1; x < GW - 1; x++) {
        const u = x / GW;
        const edgeU = Math.min(1, u / eu, (1 - u) / eu);
        const edgeFade = edgeU * edgeV;
        const i = y * GW + x;
        const r0 = RA[i], g0 = GA[i], b0 = BA[i];
        const maxC = Math.max(r0, g0, b0);
        const l = LUM[i];
        if (!fullCanvas && maxC < 0.032) continue;
        if (fullCanvas && maxC < 0.016) continue;
        if (edgeFade < 1 && R() > Math.pow(edgeFade, 1.35)) continue;

        const gm = Math.hypot(LUM[i + 1] - LUM[i - 1], LUM[i + GW] - LUM[i - GW]);
        const isEdge = gm > 0.22 && maxC > 0.20;
        const L = clamp(Math.pow(Math.max(0, (maxC - 0.025) / 0.975), gamma) * boost, 0, 1.35);
        const prob = isEdge ? 0.98 : fullCanvas ? 0.42 + 0.58 * Math.min(1, L * L + SAT[i] * 0.45) : 0.28 + 0.72 * Math.min(1, L * L + SAT[i] * 0.35);
        if (R() > prob) continue;

        const dzx = Z(i + 1) - Z(i - 1), dzy = Z(i - GW) - Z(i + GW);
        const nnx = -dzx * 38, nny = -dzy * 38, nnz = -1, nl = Math.hypot(nnx, nny, nnz) || 1;
        const lit = Math.max(0, (nnx * KL[0] + nny * KL[1] + nnz * KL[2]) / (nl * KLen));
        const shade = 0.78 + 0.42 * lit;

        let cr = Math.pow(clamp(l + (r0 - l) * 1.15), gamma) * boost * shade;
        let cg = Math.pow(clamp(l + (g0 - l) * 1.15), gamma) * boost * shade;
        let cb = Math.pow(clamp(l + (b0 - l) * 1.15), gamma) * boost * shade;
        let size = 0.40 + Math.min(1, L) * 0.34;
        if (isEdge) { cr = Math.min(1, cr + 0.14 * (0.5 + 0.5 * ACC[0])); cg = Math.min(1, cg + 0.14 * (0.5 + 0.5 * ACC[1])); cb = Math.min(1, cb + 0.14 * (0.5 + 0.5 * ACC[2])); size = 0.48; }
        if (L > 0.86 && R() < 0.045) { cr = Math.min(1, cr * 0.65 + 0.38); cg = Math.min(1, cg * 0.65 + 0.38); cb = Math.min(1, cb * 0.65 + 0.38); size = 0.76; }
        const tone = c => Math.min(1, c / (1 + Math.max(0, c - 0.86) * 0.7));
        cr = tone(cr); cg = tone(cg); cb = tone(cb);

        const px = (u - 0.5) * W + (R() - 0.5) * STEP * 0.78;
        const py = (0.5 - v) * H + (R() - 0.5) * STEP * 0.78;
        const pz = Z(i) + (R() - 0.5) * 0.008;
        const birth = 0.15 + (1 - v) * 2.0 + R() * 0.55;
        const kind = isEdge ? 1 : (v > 0.74 ? 3 : 0);
        const w = kind === 3 ? Math.max(0, (v - 0.74) / 0.26) : (1 - v) * 0.42;
        A.push(px, py, pz, cr, cg, cb, R(), size, kind, birth, w);
        if (maxC > 0.60 && R() < 0.015) GLOW.push(px, py, pz, cr * 0.85, cg * 0.85, cb * 0.90, R(), 1.9 + R() * 1.3, 5, birth + 0.45, 0);
        if (maxC > 0.46 && R() < 0.012 && brightPts.length < 1800) brightPts.push([px, py, pz, cr, cg, cb]);
      }
    }

    for (let i = 0; i < 420; i++) {
      const bp = i < 180 && brightPts.length > 0 ? brightPts[Math.floor(R() * brightPts.length)] : null;
      const ex = bp ? bp[0] + (R() - 0.5) * 0.35 : (R() * 2 - 1) * 4.2;
      const ey = bp ? bp[1] + (R() - 0.5) * 0.20 : -H * 0.60 + R() * H * 0.55;
      const ez = bp ? bp[2] : (R() - 0.5) * 1.4;
      const ec = bp ? [clamp(bp[3] * 0.62 + ACC[0] * 0.45), clamp(bp[4] * 0.62 + ACC[1] * 0.45), clamp(bp[5] * 0.62 + ACC[2] * 0.45)] : [clamp(ACC[0] * 0.82 + 0.18), clamp(ACC[1] * 0.82 + 0.18), clamp(ACC[2] * 0.82 + 0.18)];
      Em.push(ex, ey, ez, ec[0], ec[1], ec[2], R(), 0.55 + R() * 0.85, 4, 0.8 + R() * 3.0, 0);
    }

    const ALL = BACK.concat(A), N = ALL.length / 11;
    const bA = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bA); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ALL), gl.STATIC_DRAW);
    const EM_ALL = Em.concat(GLOW), NE = EM_ALL.length / 11;
    const bE = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bE); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(EM_ALL), gl.STATIC_DRAW);

    const vs = `attribute vec3 aP;attribute vec4 aC;attribute vec4 aD;
uniform float uT,uYaw,uPitch,uAsp,uF,uPx,uZoom;varying vec4 vC;varying float vS;
void main(){
  vS=(aD.y>4.5&&aD.y<5.5&&aD.x>20.)?1.:0.;
  vec3 p=aP;float k=aD.y,rnd=aC.a,w=aD.w,age=uT-aD.z;
  float g=clamp(age/1.35,0.,1.),e=1.-pow(1.-g,3.);
  if(k>4.5&&k<5.5){g=clamp(age/.65,0.,1.);e=1.;vC=vec4(aC.rgb,g*(aD.x>20.?.065:.30*(.72+.28*sin(uT*2.4+rnd*20.))));}
  else if(k>3.5&&k<4.5){float life=2.6+fract(rnd*7.3)*3.4,tt=mod(uT+rnd*10.,life);p.y+=tt*(.08+.09*fract(rnd*13.));p.x+=sin(uT*.65+rnd*30.)*.05*tt;g=uT>aD.z?1.:0.;e=1.;vC=vec4(aC.rgb,g*smoothstep(0.,.45,tt)*(1.-smoothstep(life*.58,life,tt))*(.45+.55*sin(uT*6.2+rnd*50.)));}
  else{vec3 st=p+vec3(sin(rnd*91.)*.45,-.40-fract(rnd*17.)*.42,cos(rnd*53.)*.28);if(k>2.5)st=p-vec3(0.,.20*fract(rnd*7.),0.);p=mix(st,p,e);if(k>.5&&k<1.5)p+=vec3(sin(uT*.9+p.y*3.),cos(uT*.7+p.x*3.6),0.)*.0048*w*g;if(k>2.5&&k<3.5){p.x+=sin(uT*1.15+p.x*2.+p.z*1.3)*.018*w*g;p.z+=cos(uT*.85+p.x*1.5)*.006*w*g;}float tw=.89+.11*sin(uT*1.6+rnd*40.);vC=vec4(aC.rgb*tw+(1.-g)*vec3(.32,.28,.32),smoothstep(0.,.22,age)*(.88+.12*e));}
  float cy=cos(uYaw),sy=sin(uYaw);p=vec3(cy*p.x+sy*p.z,p.y,-sy*p.x+cy*p.z);
  float cp=cos(uPitch),sp=sin(uPitch);p=vec3(p.x,cp*p.y-sp*p.z,sp*p.y+cp*p.z);
  float wd=p.z+3.0;float orbit=1.-smoothstep(0.,2.2,uT);float phase=dot(p.xy,vec2(5.7,3.1))+uT*.83;
  p.xy+=orbit*vec2(cos(phase),sin(phase))*.18;p.xy+=.0032*vec2(sin(phase),cos(phase*.83));p.y+=.0022*sin(phase*1.8+uT);
  gl_Position=vec4(p.x*uF*uZoom/uAsp,p.y*uF*uZoom,.5*wd,wd);
  gl_PointSize=aD.x*uPx*sqrt(uZoom)*3.0/wd*(1.+.65*sin(g*3.1416)*(1.-step(3.5,k)*(1.-step(5.5,k))));
}`;
    const fs = `precision mediump float;varying vec4 vC;varying float vS;
void main(){float d=length(gl_PointCoord-.5);if(d>.5||vC.a<.004)discard;float a=vS>.5?pow(1.-2.*d,2.):smoothstep(.5,.16,d);gl_FragColor=vec4(pow(max(vC.rgb,vec3(0.)),vec3(.91))*1.09,vC.a*a);}`;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
    const pg = gl.createProgram();
    gl.attachShader(pg, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pg, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(pg); gl.useProgram(pg);
    const U = {}; ['uT', 'uYaw', 'uPitch', 'uAsp', 'uF', 'uPx', 'uZoom'].forEach(k => U[k] = gl.getUniformLocation(pg, k));
    const aP = gl.getAttribLocation(pg, 'aP'), aC = gl.getAttribLocation(pg, 'aC'), aD = gl.getAttribLocation(pg, 'aD');
    const bind = b => {
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(aP); gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 44, 0);
      gl.enableVertexAttribArray(aC); gl.vertexAttribPointer(aC, 4, gl.FLOAT, false, 44, 12);
      gl.enableVertexAttribArray(aD); gl.vertexAttribPointer(aD, 4, gl.FLOAT, false, 44, 28);
    };

    let t = opts.startTime !== undefined ? opts.startTime : 0, last = performance.now(), paused = false, raf = 0, alive = true;
    let yaw = 0, pitch = 0, yawT = 0, pitchT = 0, vx = 0, vy = 0, userMoved = false, drag = null, zoom = 1, zoomT = 1, F = 1;
    const pts = new Map(); let pinchDist = 0;

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
      const asp = canvas.width / canvas.height;
      const WW = 2.0 * imgAspect;
      F = imgAspect >= 1.25 ? Math.min(3.6, Math.max(2.95, 2.95 * asp / (WW * 0.56)) * 0.96) : Math.min(3.05, 3.05 * asp / Math.max(0.56, WW * 0.50));
      gl.uniform1f(U.uAsp, asp); gl.uniform1f(U.uF, F); gl.uniform1f(U.uPx, Math.max(1.3, STEP * canvas.height * 0.5 * F * 1.38));
    }

    function drawOnce(timeVal) {
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(U.uT, timeVal); gl.uniform1f(U.uYaw, yaw); gl.uniform1f(U.uPitch, pitch); gl.uniform1f(U.uZoom, zoom);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); bind(bA); gl.drawArrays(gl.POINTS, 0, N);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE); bind(bE); gl.drawArrays(gl.POINTS, 0, NE);
    }

    function onDown(e) {
      canvas.setPointerCapture?.(e.pointerId);
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 1) { drag = [e.clientX, e.clientY]; vx = 0; vy = 0; canvas.style.cursor = 'grabbing'; }
      else if (pts.size === 2) { const a = [...pts.values()]; pinchDist = Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]); drag = null; }
    }
    function onMove(e) {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2) {
        const a = [...pts.values()], dd = Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]);
        if (pinchDist > 5) zoomT = clamp(zoomT * (dd / pinchDist), 0.72, 2.8);
        pinchDist = dd; return;
      }
      if (!drag) return;
      const m = Math.max(100, Math.min(canvas.clientWidth, canvas.clientHeight));
      const dx = (e.clientX - drag[0]) / m, dy = (e.clientY - drag[1]) / m;
      drag = [e.clientX, e.clientY];
      yawT = clamp(yawT + dx * 2.4, -0.95, 0.95); pitchT = clamp(pitchT + dy * 1.8, -0.58, 0.58);
      vx = dx * 1.6; vy = dy * 1.2; userMoved = true;
    }
    function onEnd(e) { pts.delete(e.pointerId); if (pts.size < 2) pinchDist = 0; if (!pts.size) { drag = null; canvas.style.cursor = 'grab'; } }
    function onWheel(e) { e.preventDefault(); zoomT = clamp(zoomT * Math.exp(-e.deltaY * 0.0014), 0.72, 2.8); }
    function onDbl() { yawT = 0; pitchT = 0; zoomT = 1; vx = 0; vy = 0; userMoved = false; t = 0; paused = false; }

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onEnd);
    canvas.addEventListener('pointercancel', onEnd);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDbl);
    window.addEventListener('resize', resize);

    gl.enable(gl.BLEND);
    resize();

    function frame(now) {
      if (!alive) return;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      if (!paused) t += dt;
      if (!drag) { yawT = clamp(yawT + vx * 0.06, -0.95, 0.95); pitchT = clamp(pitchT + vy * 0.06, -0.58, 0.58); vx *= 0.88; vy *= 0.88; }
      yaw += (yawT + (userMoved ? 0 : Math.sin(t * 0.20) * 0.035) - yaw) * 0.10;
      pitch += (pitchT + (userMoved ? 0 : Math.sin(t * 0.15 + 1.0) * 0.015) - pitch) * 0.10;
      zoom += (zoomT - zoom) * 0.10;
      drawOnce(t);
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);

    return {
      captureThumb() {
        const prevYaw = yaw, prevPitch = pitch, prevZoom = zoom;
        yaw = 0; pitch = 0; zoom = 1;
        drawOnce(6.5);
        const tw = 500, th = 480;
        const tc = document.createElement('canvas'); tc.width = tw; tc.height = th;
        const tx = tc.getContext('2d');
        const sr = canvas.width / canvas.height, tr = tw / th;
        let sx = 0, sy = 0, sw = canvas.width, sh = canvas.height;
        if (sr > tr) { sw = Math.round(sh * tr); sx = Math.round((canvas.width - sw) / 2); }
        else { sh = Math.round(sw / tr); sy = Math.round((canvas.height - sh) / 2); }
        tx.drawImage(canvas, sx, sy, sw, sh, 0, 0, tw, th);
        yaw = prevYaw; pitch = prevPitch; zoom = prevZoom;
        return tc.toDataURL('image/jpeg', 0.88);
      },
      replay() { t = 0; paused = false; },
      destroy() {
        alive = false; cancelAnimationFrame(raf);
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerup', onEnd);
        canvas.removeEventListener('pointercancel', onEnd);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('dblclick', onDbl);
        window.removeEventListener('resize', resize);
      }
    };
  }

  function buildStandaloneHtml(title, imgDataUrl, opts) {
    const cfg = {
      idx: Number(opts.seed) || 99,
      mode: 0,
      hue: String(opts.hue || '#ffb4c8').replace('#', '').slice(0, 6),
      fx: 0.5, fy: 0.5,
      gain: Number(opts.gain) || 1.55,
      edgeSoft: Number(opts.edgeSoft) || 1.0
    };
    const escTitle = String(title || 'Zarralar sahna').replace(/[<>]/g, '');
    return `<!doctype html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escTitle}</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}canvas{position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab}</style>
</head>
<body>
<canvas id="c"></canvas>
<script>
${global.GardenEngineSource || ''}
const im = new Image();
im.onload = () => GardenEngine.mountParticleScene(document.getElementById('c'), im, ${JSON.stringify(cfg)});
im.src = ${JSON.stringify(imgDataUrl)};
</script>
</body>
</html>`;
  }

  // IndexedDB store for custom uploaded scenes (works offline + instantly inside browser!)
  const DB_NAME = 'GardenCustomDB', STORE = 'scenes';
  function openDB() {
    return new Promise((res, rej) => {
      const rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains(STORE)) rq.result.createObjectStore(STORE, { keyPath: 'id' }); };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    });
  }
  async function listCustom() {
    try {
      const db = await openDB();
      return await new Promise((res, rej) => {
        const tx = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
        tx.onsuccess = () => res((tx.result || []).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.created - a.created));
        tx.onerror = () => rej(tx.error);
      });
    } catch { return []; }
  }
  async function saveCustom(item) {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(STORE, 'readwrite').objectStore(STORE).put(item);
      tx.onsuccess = () => res(item);
      tx.onerror = () => rej(tx.error);
    });
  }
  async function getCustom(id) {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      tx.onsuccess = () => res(tx.result || null);
      tx.onerror = () => rej(tx.error);
    });
  }
  async function deleteCustom(id) {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id);
      tx.onsuccess = () => res(true);
      tx.onerror = () => rej(tx.error);
    });
  }

  global.GardenEngine = {
    detectAccentHex,
    mountParticleScene,
    buildStandaloneHtml,
    customDB: { list: listCustom, save: saveCustom, get: getCustom, remove: deleteCustom }
  };
})(window);

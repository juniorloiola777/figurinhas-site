// Globo de particulas em Three.js para a pagina de links de @juniowjr.
// Continentes formados por pontos, rede luminosa, atmosfera azul, poeira estelar
// e onda de interacao ao tocar. Ajusta a qualidade ao aparelho.
import * as THREE from 'three';
import TERRA from './terra.js';

const canvas = document.getElementById('universo');
const reduz = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- qualidade ----------
const fraco = (navigator.hardwareConcurrency || 4) <= 4 || (navigator.deviceMemory || 4) <= 3;
const celular = Math.min(innerWidth, innerHeight) < 700;
let nivel = fraco ? 0 : celular ? 1 : 2;               // 0 baixo, 1 medio, 2 alto
const Q = [
  { terra: 6500, oceano: 1400, poeira: 500, estrelas: 400, arcos: 50, dpr: 1.0 },
  { terra: 11000, oceano: 2400, poeira: 900, estrelas: 700, arcos: 80, dpr: 1.5 },
  { terra: 16180, oceano: 3600, poeira: 1400, estrelas: 1000, arcos: 120, dpr: 2.0 },
];
let q = Q[nivel];

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'low-power' });
} catch (e) {
  canvas.style.background = 'radial-gradient(circle at 50% 45%, #0a2a55, #000 60%)';
  throw e;
}
renderer.setClearColor(0x000000, 1);
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, q.dpr));

const cena = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
camera.position.set(0, 0, 4.2);

const mundo = new THREE.Group();        // inclinacao + reacao ao mouse
const globo = new THREE.Group();        // gira no proprio eixo
mundo.add(globo);
cena.add(mundo);
mundo.rotation.z = 0.32;

// ---------- uniforms compartilhados ----------
const MAX_ONDAS = 4;
const U = {
  uTempo: { value: 0 },
  uPixel: { value: renderer.getPixelRatio() },
  uOndas: { value: Array.from({ length: MAX_ONDAS }, () => new THREE.Vector4(0, 0, 0, -99)) },
  uMouse: { value: new THREE.Vector4(0, 0, 0, 0) },   // xyz no espaco do globo, w forca
};

const vertPontos = /* glsl */`
  uniform float uTempo; uniform float uPixel;
  uniform vec4 uOndas[${MAX_ONDAS}];
  uniform vec4 uMouse;
  attribute float aTam; attribute float aBrilho; attribute float aFase;
  varying float vAlpha; varying float vQuente;
  void main() {
    vec3 p = position;
    vec3 n = normalize(position);
    float quente = 0.0;
    // ondas: anel que corre pela superficie a partir do ponto tocado
    for (int i = 0; i < ${MAX_ONDAS}; i++) {
      vec4 o = uOndas[i];
      float idade = uTempo - o.w;
      if (idade > 0.0 && idade < 2.4) {
        float ang = acos(clamp(dot(n, normalize(o.xyz)), -1.0, 1.0));
        float raio = idade * 1.35;
        float faixa = exp(-pow((ang - raio) * 7.0, 2.0)) * (1.0 - idade / 2.4);
        vec3 lado = normalize(n - normalize(o.xyz) * dot(n, normalize(o.xyz)) + 1e-4);
        p += n * faixa * 0.22 + lado * faixa * 0.10;
        quente += faixa;
      }
    }
    // cursor: afasta de leve os pontos perto dele
    if (uMouse.w > 0.0) {
      float d = distance(p, uMouse.xyz);
      float f = smoothstep(0.45, 0.0, d) * uMouse.w;
      p += normalize(p - uMouse.xyz + 1e-4) * f * 0.07 + n * f * 0.05;
      quente += f * 0.6;
    }
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    // lado de tras do globo fica mais apagado (profundidade)
    vec3 nv = normalize(normalMatrix * n);
    float frente = smoothstep(-0.55, 0.35, nv.z);
    float pisca = 0.82 + 0.18 * sin(uTempo * 1.6 + aFase);
    vAlpha = aBrilho * mix(0.16, 1.0, frente) * pisca;
    vQuente = clamp(quente, 0.0, 1.0);
    gl_PointSize = aTam * uPixel * (1.0 + quente * 0.8) * (3.6 / -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;
const fragPontos = /* glsl */`
  varying float vAlpha; varying float vQuente;
  uniform vec3 uCor; uniform vec3 uCor2;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float nucleo = smoothstep(0.5, 0.0, d);
    float a = pow(nucleo, 1.6) * vAlpha;
    vec3 cor = mix(uCor, uCor2, nucleo * 0.6 + vQuente * 0.6);
    gl_FragColor = vec4(cor, a);
  }`;

function materialPontos(cor, cor2) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uCor: { value: new THREE.Color(cor) }, uCor2: { value: new THREE.Color(cor2) } },
    vertexShader: vertPontos, fragmentShader: fragPontos,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

function nuvem(posicoes, tam, brilho, cor, cor2, faixaTam = 0.6) {
  const n = posicoes.length / 3;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(posicoes, 3));
  const aTam = new Float32Array(n), aBrilho = new Float32Array(n), aFase = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    aTam[i] = tam * (1 - faixaTam / 2 + Math.random() * faixaTam);
    aBrilho[i] = brilho * (0.6 + Math.random() * 0.4);
    aFase[i] = Math.random() * 6.283;
  }
  g.setAttribute('aTam', new THREE.BufferAttribute(aTam, 1));
  g.setAttribute('aBrilho', new THREE.BufferAttribute(aBrilho, 1));
  g.setAttribute('aFase', new THREE.BufferAttribute(aFase, 1));
  return new THREE.Points(g, materialPontos(cor, cor2));
}

// ---------- oceano: esfera fina de pontos discretos (da forma ao globo) ----------
function esferaFib(n, r) {
  const out = new Float32Array(n * 3), ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - 2 * (i + 0.5) / n, rr = Math.sqrt(1 - y * y), th = ga * i;
    out[i * 3] = Math.cos(th) * rr * r; out[i * 3 + 1] = y * r; out[i * 3 + 2] = Math.sin(th) * rr * r;
  }
  return out;
}
const oceano = nuvem(esferaFib(q.oceano, 0.995), 1.6, 0.32, 0x0E4FA8, 0x2FA8FF, 0.2);
globo.add(oceano);

// ---------- atmosfera (brilho azul na borda) ----------
const atmosfera = new THREE.Mesh(
  new THREE.SphereGeometry(1.0, 64, 48),
  new THREE.ShaderMaterial({
    uniforms: { uCor: { value: new THREE.Color(0x2FA8FF) } },
    vertexShader: `varying vec3 vN; varying vec3 vV;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform vec3 uCor; varying vec3 vN; varying vec3 vV;
      void main(){ float f = 1.0 - abs(dot(vN, vV)); float a = pow(f, 2.6) * 0.75; gl_FragColor = vec4(uCor * (0.7 + f * 0.6), a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.BackSide,
  })
);
atmosfera.scale.setScalar(1.17);
mundo.add(atmosfera);
const aura = new THREE.Mesh(
  new THREE.SphereGeometry(1.0, 64, 48),
  new THREE.ShaderMaterial({
    uniforms: { uCor: { value: new THREE.Color(0x3FB6FF) } },
    vertexShader: `varying vec3 vN; varying vec3 vV;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform vec3 uCor; varying vec3 vN; varying vec3 vV;
      void main(){ float f = 1.0 - max(dot(vN, vV), 0.0); float a = pow(f, 2.4) * 0.32; gl_FragColor = vec4(uCor, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  })
);
aura.scale.setScalar(1.005);
mundo.add(aura);

// ---------- poeira ao redor e estrelas ----------
function casca(n, r0, r1) {
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = Math.random() * 2 - 1, t = Math.random() * 6.283, r = r0 + Math.pow(Math.random(), 1.6) * (r1 - r0);
    const s = Math.sqrt(1 - u * u);
    out[i * 3] = Math.cos(t) * s * r; out[i * 3 + 1] = u * r * 0.75; out[i * 3 + 2] = Math.sin(t) * s * r;
  }
  return out;
}
const poeira = nuvem(casca(q.poeira, 1.18, 2.6), 1.7, 0.55, 0x7FD3FF, 0xFFFFFF, 1.0);
mundo.add(poeira);
const estrelas = nuvem(casca(q.estrelas, 6, 14), 2.2, 0.5, 0x9CCBFF, 0xFFFFFF, 1.2);
cena.add(estrelas);

// ---------- terra + arcos (carregados do arquivo de pontos) ----------
let terra = null;
Promise.resolve().then(() => {
  const bin = atob(TERRA), buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  const raw = new Int16Array(buf.buffer);
  const total = Math.min(raw.length / 3, q.terra);
  const pos = new Float32Array(total * 3);
  for (let i = 0; i < total * 3; i++) pos[i] = raw[i] / 32767;
  terra = nuvem(pos, 2.4, 0.95, 0x2FA8FF, 0xFFFFFF, 0.7);
  globo.add(terra);
  criarArcos(pos, total);
}).catch(() => {});

let arcos = null;
function criarArcos(pos, total) {
  const SEG = 28, verts = [], prog = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3(), p = new THREE.Vector3();
  let feitos = 0, tent = 0;
  while (feitos < q.arcos && tent < q.arcos * 40) {
    tent++;
    const i = (Math.random() * total) | 0, j = (Math.random() * total) | 0;
    a.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    b.set(pos[j * 3], pos[j * 3 + 1], pos[j * 3 + 2]);
    const ang = a.angleTo(b);
    if (ang < 0.25 || ang > 1.1) continue;
    m.copy(a).add(b).normalize().multiplyScalar(1 + ang * 0.28);
    const off = Math.random();
    for (let s = 0; s < SEG; s++) {
      for (const k of [s, s + 1]) {
        const t = k / SEG;
        // bezier quadratica levantada da superficie
        p.copy(a).multiplyScalar((1 - t) * (1 - t)).addScaledVector(m, 2 * (1 - t) * t).addScaledVector(b, t * t);
        verts.push(p.x, p.y, p.z); prog.push(t + off * 3.0);
      }
    }
    feitos++;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('aProg', new THREE.Float32BufferAttribute(prog, 1));
  arcos = new THREE.LineSegments(g, new THREE.ShaderMaterial({
    uniforms: { uTempo: U.uTempo },
    vertexShader: `attribute float aProg; varying float vProg; varying float vFrente;
      void main(){ vProg = aProg; vec4 mv = modelViewMatrix*vec4(position,1.0);
        vFrente = smoothstep(-0.4, 0.5, normalize(normalMatrix*normalize(position)).z);
        gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform float uTempo; varying float vProg; varying float vFrente;
      void main(){ float t = fract(vProg - uTempo * 0.22);
        float pulso = smoothstep(0.0, 0.08, t) * smoothstep(0.32, 0.08, t);
        float a = (0.10 + pulso * 0.85) * vFrente;
        gl_FragColor = vec4(mix(vec3(0.18,0.62,1.0), vec3(1.0), pulso*0.6), a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  globo.add(arcos);
}

// ---------- tamanho e enquadramento ----------
function ajustar() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // no celular o globo fica maior que a largura da tela (passa das bordas); no PC ocupa o centro
  const tg = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.z = w < h ? 1 / (1.2 * tg * camera.aspect) : 1 / (0.86 * tg);
  camera.updateProjectionMatrix();
  U.uPixel.value = renderer.getPixelRatio() * (w < h ? 1.0 : 1.15);
}
addEventListener('resize', ajustar);
ajustar();

// ---------- interacao ----------
const ray = new THREE.Raycaster();
const esferaHit = new THREE.Sphere(new THREE.Vector3(), 1);
const ponteiro = new THREE.Vector2(), alvoInclina = new THREE.Vector2(), inclina = new THREE.Vector2();
let mouseDentro = false, forcaMouse = 0, proxOnda = 0;
const tmp = new THREE.Vector3(), inv = new THREE.Matrix4();

function pontoNoGlobo(cx, cy) {
  ponteiro.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(ponteiro, camera);
  globo.updateMatrixWorld();
  const hit = ray.ray.intersectSphere(esferaHit, tmp);
  if (!hit) {
    // fora do globo: usa o ponto do globo mais proximo do raio
    ray.ray.closestPointToPoint(new THREE.Vector3(), tmp); tmp.setLength(1);
  }
  inv.copy(globo.matrixWorld).invert();
  return tmp.clone().applyMatrix4(inv);
}
addEventListener('pointermove', e => {
  alvoInclina.set((e.clientX / innerWidth - 0.5), (e.clientY / innerHeight - 0.5));
  if (e.pointerType === 'mouse') { mouseDentro = true; const p = pontoNoGlobo(e.clientX, e.clientY); U.uMouse.value.set(p.x, p.y, p.z, U.uMouse.value.w); }
}, { passive: true });
addEventListener('pointerleave', () => { mouseDentro = false; }, { passive: true });
addEventListener('pointerdown', e => {
  if (reduz) return;
  const p = pontoNoGlobo(e.clientX, e.clientY);
  U.uOndas.value[proxOnda].set(p.x, p.y, p.z, U.uTempo.value);
  proxOnda = (proxOnda + 1) % MAX_ONDAS;
}, { passive: true });

// ---------- loop ----------
const relogio = new THREE.Clock(); // (Timer exige import extra; Clock basta aqui)
let rodando = true, quadros = 0, tempoAmostra = 0, ajustado = false;
const velGiro = reduz ? 0.02 : 0.06;     // radianos por segundo: sempre girando devagar

function quadro() {
  if (!rodando) return;
  const dt = Math.min(relogio.getDelta(), 0.05);
  U.uTempo.value += dt;
  const t = U.uTempo.value;

  globo.rotation.y += velGiro * dt;
  poeira.rotation.y -= velGiro * 0.45 * dt;
  poeira.rotation.x = Math.sin(t * 0.05) * 0.08;
  estrelas.rotation.y += velGiro * 0.08 * dt;

  // reacao discreta ao mouse/dedo
  const k = reduz ? 0 : 1;
  inclina.lerp(alvoInclina, 0.035);
  mundo.rotation.x = inclina.y * 0.22 * k;
  mundo.rotation.y = inclina.x * 0.30 * k;
  camera.position.x = inclina.x * 0.12 * k;
  camera.position.y = -inclina.y * 0.08 * k;
  camera.lookAt(0, 0, 0);
  forcaMouse += ((mouseDentro && !reduz ? 1 : 0) - forcaMouse) * 0.08;
  U.uMouse.value.w = forcaMouse;

  renderer.render(cena, camera);

  // reduz a qualidade sozinho se o aparelho estiver sofrendo
  if (!ajustado) {
    quadros++; tempoAmostra += dt;
    if (tempoAmostra > 2.5) {
      const fps = quadros / tempoAmostra;
      if (fps < 40 && nivel > 0) {
        nivel--; q = Q[nivel];
        renderer.setPixelRatio(Math.min(devicePixelRatio || 1, q.dpr * 0.75));
        ajustar();
        if (terra) terra.geometry.setDrawRange(0, q.terra);
        oceano.geometry.setDrawRange(0, q.oceano);
        poeira.geometry.setDrawRange(0, q.poeira);
        quadros = 0; tempoAmostra = 0;
      } else ajustado = true;
    }
  }
  requestAnimationFrame(quadro);
}
document.addEventListener('visibilitychange', () => {
  rodando = !document.hidden;
  if (rodando) { relogio.getDelta(); requestAnimationFrame(quadro); }
});
requestAnimationFrame(quadro);

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import * as THREE from "three";
import { assetUrl } from "../lib/assetUrl";
import logoSmallUrl from "../assets/logo-small.png";

export type Booster3DPhase = "sealed" | "tearing" | "emerging" | "stack" | "grid";

interface BoosterPack3DProps {
  phase: Booster3DPhase;
  tearProgress: number;
  accentRgb: string;
  secondaryRgb: string;
  categoryLabel: string;
  edition: string;
  libraryName: string;
  count: number;
  tearBadge: string;
  previewPoster: string | null;
  previewTitle: string;
  ariaLabel: string;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onActivateKeyboard: () => void;
}

const PACK_W = 2.15;
const PACK_H = 3.38;
const TEAR_Y = 1.12; // Ligne de séparation entre le corps gonflé et la bande supérieure

function parseRgb(rgb: string, fallback: [number, number, number]): [number, number, number] {
  const parts = rgb.split(",").map((s) => Number(s.trim()));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return [parts[0], parts[1], parts[2]];
  }
  return fallback;
}

function rgba(rgb: [number, number, number], a: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

/**
 * Génère la géométrie volumétrique 3D d'une pochette booster scellée :
 * - soudures haute & basse pincées et striées en Z
 * - plateau central fin et régulier épousant la pile de cartes (sans effet ballon)
 * - plis de tension diagonaux réalistes près des soudures et bords pincés à 0
 */
function buildPouchBodyGeometry(isFront: boolean): THREE.BufferGeometry {
  const segX = 52;
  const segY = 68;
  const yMin = -PACK_H * 0.5;
  const yMax = TEAR_Y;
  const bodyH = yMax - yMin;

  const geo = new THREE.PlaneGeometry(PACK_W, bodyH, segX, segY);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  const centerOffset = (yMin + yMax) * 0.5;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const localY = pos.getY(i);
    const y = localY + centerOffset;
    pos.setY(i, y);

    // Coordonnées normalisées dans le sachet
    const nx = x / (PACK_W * 0.5); // -1 .. 1
    const absNx = Math.abs(nx);
    const nyBottom = (y - yMin) / bodyH; // 0 (bas) .. 1 (ligne de déchirure)

    // Bords extérieurs pincés à 0 pour fermer hermétiquement le volume entre face avant et face arrière
    const sidePinch = Math.max(0, Math.min(1, (1 - absNx) / 0.055));
    const bottomEdgePinch = Math.max(0, Math.min(1, nyBottom / 0.035));

    // Profil d'épaisseur réaliste d'un booster de cartes :
    // - bords latéraux fins (~6 % extérieurs pincés)
    // - plateau central quasi plat épousant les cartes (~0.072 de demi-épaisseur)
    // - transition douce vers les soudures haute et basse
    const xDeck = Math.max(0, Math.min(1, (0.93 - absNx) / 0.22));
    const xSmooth = xDeck * xDeck * (3 - 2 * xDeck);
    const yBottomRise = Math.max(0, Math.min(1, (nyBottom - 0.115) / 0.11));
    const yTopFall = Math.max(0, Math.min(1, (0.955 - nyBottom) / 0.10));
    const yDeck =
      yBottomRise * yBottomRise * (3 - 2 * yBottomRise) *
      (yTopFall * yTopFall * (3 - 2 * yTopFall));

    // Légère souplesse du film aluminium au centre (+0.022 max) sans déformer le visuel
    const slightFoilCurve =
      Math.cos(nx * Math.PI * 0.5) *
      Math.sin(Math.max(0, Math.min(1, (nyBottom - 0.11) / 0.85)) * Math.PI) *
      0.022;

    let z = (0.006 + 0.068 * xSmooth * yDeck + slightFoilCurve) * sidePinch;

    // Micro-plis de tension diagonaux près des coins haut/bas de la soudure
    const cornerZone = (1 - xSmooth * 0.8) * (1 - yDeck * 0.65);
    const tension = Math.sin(absNx * 16.0 - nyBottom * 9.0) * 0.0045 * cornerZone * sidePinch;
    z += tension;

    // Stries verticales réelles sur la soudure inférieure et léger relief en haut
    if (nyBottom < 0.112) {
      const crimpTooth = Math.sin(x * 84.0) * 0.0065 + Math.sin(y * 120.0) * 0.002;
      z = (0.009 + crimpTooth) * bottomEdgePinch * sidePinch;
    } else if (nyBottom > 0.945) {
      const topRidge = Math.sin(x * 78.0) * 0.004;
      z = (Math.max(0.008, z * 0.55) + topRidge) * sidePinch;
    }

    // Dos : rabat central vertical caractéristique des sachets scellés à chaud
    if (!isFront) {
      const seam = Math.exp(-Math.pow(nx / 0.045, 2)) * 0.018 * yDeck;
      z += seam;
    }

    pos.setZ(i, z);
  }

  if (!isFront) {
    geo.rotateY(Math.PI);
  }

  geo.computeVertexNormals();
  return geo;
}

/**
 * Bande supérieure déchirable 3D avec bord supérieur dentelé et épaisseur foil.
 */
function buildTearStripGeometry(isFront: boolean): THREE.BufferGeometry {
  const segX = 48;
  const segY = 12;
  const yMin = TEAR_Y;
  const yMax = PACK_H * 0.5;
  const stripH = yMax - yMin;

  const geo = new THREE.PlaneGeometry(PACK_W, stripH, segX, segY);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const centerOffset = (yMin + yMax) * 0.5;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const localY = pos.getY(i);
    const ny = (localY + stripH * 0.5) / stripH; // 0 .. 1

    // Bords dentelés tout en haut du sachet
    const toothOffset = ny > 0.85 ? Math.abs(((x * 11.5) % 1 + 1) % 1 - 0.5) * 0.06 : 0;
    const y = localY + centerOffset - toothOffset;
    pos.setY(i, y);

    // Sertissage strié fin sur la bande
    const crimp = Math.sin(x * 84.0) * 0.0065 + Math.sin(ny * 18.0) * 0.0025;
    pos.setZ(i, 0.009 + crimp);
  }

  if (!isFront) {
    geo.rotateY(Math.PI);
  }

  geo.computeVertexNormals();
  return geo;
}

function drawFrontPouchTexture(
  accentRgb: [number, number, number],
  secondaryRgb: [number, number, number],
  categoryLabel: string,
  edition: string,
  libraryName: string,
  count: number,
  logoImg: HTMLImageElement | null
): THREE.CanvasTexture {
  const w = 1024;
  const h = 1408;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  // Fond métallisé foil profond
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#10121e");
  bg.addColorStop(0.28, rgba(accentRgb, 0.72));
  bg.addColorStop(0.55, "#19182b");
  bg.addColorStop(0.8, rgba(secondaryRgb, 0.65));
  bg.addColorStop(1, "#0b0d17");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Halo lumineux central
  const radial = ctx.createRadialGradient(w * 0.5, h * 0.44, 40, w * 0.5, h * 0.44, 520);
  radial.addColorStop(0, "rgba(255,255,255,0.22)");
  radial.addColorStop(0.45, rgba(accentRgb, 0.16));
  radial.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = radial;
  ctx.fillRect(0, 0, w, h);

  // Micro-texture métallique brossée horizontale & plis foil
  for (let y = 0; y < h; y += 6) {
    ctx.fillStyle = y % 12 === 0 ? "rgba(255,255,255,0.025)" : "rgba(0,0,0,0.04)";
    ctx.fillRect(0, y, w, 2);
  }

  // Bande de soudure haute (sous la déchirure) et basse
  const crimpH = 155;
  const drawCrimp = (yStart: number) => {
    const cg = ctx.createLinearGradient(0, yStart, w, yStart);
    cg.addColorStop(0, "#171926");
    cg.addColorStop(0.5, "#2b2f45");
    cg.addColorStop(1, "#171926");
    ctx.fillStyle = cg;
    ctx.fillRect(0, yStart, w, crimpH);
    for (let x = 0; x < w; x += 14) {
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.fillRect(x, yStart, 4, crimpH);
      ctx.fillStyle = "rgba(0,0,0,0.34)";
      ctx.fillRect(x + 4, yStart, 4, crimpH);
    }
  };
  drawCrimp(h - crimpH);

  // Ligne de déchirure pointillée tout en haut du corps
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.58)";
  ctx.lineWidth = 4;
  ctx.setLineDash([18, 12]);
  ctx.beginPath();
  ctx.moveTo(20, 12);
  ctx.lineTo(w - 20, 12);
  ctx.stroke();
  ctx.restore();

  // Anneaux / rayons géométriques discrets
  ctx.save();
  ctx.translate(w * 0.5, h * 0.44);
  ctx.strokeStyle = "rgba(255,255,255,0.13)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, 340, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = rgba(accentRgb, 0.35);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 290, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Pilule d'édition en haut
  const pillText = `${categoryLabel.toUpperCase()} · ${edition}`;
  ctx.font = "800 32px system-ui, -apple-system, sans-serif";
  const pillW = Math.min(w - 140, ctx.measureText(pillText).width + 86);
  const pillX = (w - pillW) * 0.5;
  const pillY = 185;
  ctx.fillStyle = rgba(accentRgb, 0.36);
  ctx.strokeStyle = rgba(accentRgb, 0.85);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, 64, 32);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(pillText, w * 0.5, pillY + 33);

  // Marque AetherVault Media
  ctx.font = "900 54px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "rgba(255,255,255,0.96)";
  ctx.shadowColor = "rgba(0,0,0,0.65)";
  ctx.shadowBlur = 18;
  ctx.fillText("AETHERVAULT", w * 0.5, 420);
  ctx.font = "800 36px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = rgba(secondaryRgb, 0.95);
  ctx.fillText("MEDIA COLLECTOR", w * 0.5, 480);

  // Compteur central (+N)
  ctx.font = "900 148px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "#ffffff";
  ctx.fillText(`+${count}`, w * 0.5, 650);

  // Nom de bibliothèque
  ctx.font = "600 34px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = "rgba(235, 238, 250, 0.84)";
  const trimmedLib = libraryName.length > 28 ? `${libraryName.slice(0, 27)}…` : libraryName;
  ctx.fillText(trimmedLib, w * 0.5, 765);
  ctx.shadowBlur = 0;

  // Sceau circulaire bas façon booster collector
  const sealX = w * 0.5;
  const sealY = 1020;
  const sealR = 112;
  const sealGrad = ctx.createRadialGradient(sealX, sealY, 16, sealX, sealY, sealR);
  sealGrad.addColorStop(0, "rgba(18, 20, 34, 0.98)");
  sealGrad.addColorStop(0.78, "rgba(12, 13, 22, 0.95)");
  sealGrad.addColorStop(1, rgba(accentRgb, 0.55));
  ctx.fillStyle = sealGrad;
  ctx.beginPath();
  ctx.arc(sealX, sealY, sealR, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(255,255,255,0.42)";
  ctx.stroke();

  if (logoImg && logoImg.complete && logoImg.naturalWidth > 0) {
    const s = 122;
    ctx.drawImage(logoImg, sealX - s * 0.5, sealY - s * 0.5, s, s);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function drawBackPouchTexture(
  accentRgb: [number, number, number],
  secondaryRgb: [number, number, number]
): THREE.CanvasTexture {
  const w = 512;
  const h = 704;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#121422");
  bg.addColorStop(0.5, rgba(accentRgb, 0.4));
  bg.addColorStop(1, rgba(secondaryRgb, 0.35));
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Rabat central arrière
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.fillRect(w * 0.48, 0, w * 0.04, h);
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.fillRect(0, h - 78, w, 78);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawTearStripTexture(
  secondaryRgb: [number, number, number],
  tearBadge: string
): THREE.CanvasTexture {
  const w = 1024;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const bg = ctx.createLinearGradient(0, 0, w, 0);
  bg.addColorStop(0, "#1b1d2e");
  bg.addColorStop(0.5, rgba(secondaryRgb, 0.72));
  bg.addColorStop(1, "#1b1d2e");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  for (let x = 0; x < w; x += 14) {
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(x, 0, 4, h);
    ctx.fillStyle = "rgba(0,0,0,0.34)";
    ctx.fillRect(x + 4, 0, 4, h);
  }

  ctx.fillStyle = "rgba(255,255,255,0.86)";
  ctx.font = "900 40px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("»»»", 56, h * 0.56);
  ctx.textAlign = "right";
  ctx.fillText("«««", w - 56, h * 0.56);

  // Pilule centrale
  const label = `✂ ${tearBadge.toUpperCase()}`;
  ctx.font = "800 32px system-ui, -apple-system, sans-serif";
  const tw = Math.min(w - 280, ctx.measureText(label).width + 76);
  ctx.fillStyle = "rgba(8, 9, 16, 0.88)";
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect((w - tw) * 0.5, h * 0.56 - 32, tw, 64, 32);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.fillText(label, w * 0.5, h * 0.56 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function drawPreviewCardTexture(title: string, posterImg: HTMLImageElement | null): THREE.CanvasTexture {
  const w = 512;
  const h = 768;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const border = ctx.createLinearGradient(0, 0, w, h);
  border.addColorStop(0, "#ff6bcb");
  border.addColorStop(0.25, "#ffd166");
  border.addColorStop(0.5, "#34d399");
  border.addColorStop(0.75, "#38bdf8");
  border.addColorStop(1, "#a855f7");
  ctx.fillStyle = border;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = "#0d0e17";
  ctx.beginPath();
  ctx.roundRect(18, 18, w - 36, h - 36, 20);
  ctx.fill();

  if (posterImg && posterImg.complete && posterImg.naturalWidth > 0) {
    // Bandeau supérieur identique au rendu final pour une transition fluide
    ctx.fillStyle = "rgba(11, 12, 20, 0.96)";
    ctx.fillRect(20, 20, w - 40, 46);
    ctx.fillStyle = "#fde047";
    ctx.font = "800 18px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("BOOSTER", 36, 43);

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(22, 68, w - 44, h - 156, 12);
    ctx.clip();
    ctx.drawImage(posterImg, 22, 68, w - 44, h - 156);
    ctx.restore();
  } else {
    ctx.fillStyle = "#181a2b";
    ctx.fillRect(22, 68, w - 44, h - 156);
  }

  ctx.fillStyle = "#f8fafc";
  ctx.font = "700 28px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const shortTitle = title.length > 26 ? `${title.slice(0, 25)}…` : title;
  ctx.fillText(shortTitle, w * 0.5, h - 52);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Pochette Booster volumétrique 3D rendue en WebGL (Three.js) :
 * épaisseur coussin centrale, soudures striées haut/bas, reflets foil irisés,
 * bande déchirable en 3D et pile de cartes sortant littéralement du sachet ouvert.
 */
export function BoosterPack3D({
  phase,
  tearProgress,
  accentRgb,
  secondaryRgb,
  categoryLabel,
  edition,
  libraryName,
  count,
  tearBadge,
  previewPoster,
  previewTitle,
  ariaLabel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onActivateKeyboard,
}: BoosterPack3DProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Booster3DPhase>(phase);
  const tearRef = useRef(tearProgress);
  const pointerTiltRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const phaseStartMsRef = useRef<number>(performance.now());

  useEffect(() => {
    if (phaseRef.current !== phase) {
      phaseRef.current = phase;
      phaseStartMsRef.current = performance.now();
    }
  }, [phase]);

  useEffect(() => {
    tearRef.current = tearProgress;
  }, [tearProgress]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }

    const width = Math.max(host.clientWidth, 440);
    const height = Math.max(host.clientHeight, 480);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 30);
    camera.position.set(0, 0.08, 6.4);

    // Éclairage studio diffus mettant en valeur les stries et bords sans point chaud plastique
    const ambient = new THREE.AmbientLight(0xe4e8ff, 1.05);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
    keyLight.position.set(2.8, 2.2, 4.2);
    scene.add(keyLight);

    const accentArr = parseRgb(accentRgb, [124, 92, 255]);
    const secArr = parseRgb(secondaryRgb, [236, 72, 153]);

    const rimLeft = new THREE.PointLight(
      new THREE.Color(accentArr[0] / 255, accentArr[1] / 255, accentArr[2] / 255),
      7.5,
      13
    );
    rimLeft.position.set(-3.4, 1.2, 2.6);
    scene.add(rimLeft);

    const rimRight = new THREE.PointLight(
      new THREE.Color(secArr[0] / 255, secArr[1] / 255, secArr[2] / 255),
      7,
      13
    );
    rimRight.position.set(3.4, -0.8, 2.4);
    scene.add(rimRight);

    const topSpot = new THREE.DirectionalLight(0x9be7ff, 0.85);
    topSpot.position.set(-1.6, 3.6, 2.2);
    scene.add(topSpot);

    // Groupe racine du booster 3D
    const root = new THREE.Group();
    scene.add(root);

    const pouchGroup = new THREE.Group();
    root.add(pouchGroup);

    const frontGeo = buildPouchBodyGeometry(true);
    const backGeo = buildPouchBodyGeometry(false);
    const stripFrontGeo = buildTearStripGeometry(true);
    const stripBackGeo = buildTearStripGeometry(false);

    const logoImg = new Image();
    logoImg.src = logoSmallUrl;
    const frontTex = drawFrontPouchTexture(
      accentArr,
      secArr,
      categoryLabel,
      edition,
      libraryName,
      count,
      logoImg
    );
    const backTex = drawBackPouchTexture(accentArr, secArr);
    const stripTex = drawTearStripTexture(secArr, tearBadge);

    const frontMat = new THREE.MeshPhysicalMaterial({
      map: frontTex,
      metalness: 0.56,
      roughness: 0.36,
      clearcoat: 0.42,
      clearcoatRoughness: 0.34,
      iridescence: 0.78,
      iridescenceIOR: 1.38,
      side: THREE.FrontSide,
    });
    const backMat = new THREE.MeshPhysicalMaterial({
      map: backTex,
      metalness: 0.62,
      roughness: 0.36,
      iridescence: 0.7,
      side: THREE.FrontSide,
    });

    const frontMesh = new THREE.Mesh(frontGeo, frontMat);
    const backMesh = new THREE.Mesh(backGeo, backMat);
    pouchGroup.add(frontMesh, backMesh);

    // Cavité intérieure sombre visible dès que la bande supérieure se déchire
    const cavityGeo = new THREE.PlaneGeometry(PACK_W * 0.92, 0.26);
    const cavityMat = new THREE.MeshBasicMaterial({ color: 0x05060b, side: THREE.DoubleSide });
    const cavityMesh = new THREE.Mesh(cavityGeo, cavityMat);
    cavityMesh.position.set(0, TEAR_Y - 0.04, 0);
    cavityMesh.rotation.x = Math.PI * 0.5;
    pouchGroup.add(cavityMesh);

    // Bande déchirable supérieure 3D (avec envers argenté)
    const stripGroup = new THREE.Group();
    const stripFrontMat = new THREE.MeshPhysicalMaterial({
      map: stripTex,
      metalness: 0.65,
      roughness: 0.24,
      clearcoat: 0.7,
      iridescence: 0.85,
      transparent: true,
      opacity: 1,
    });
    const stripBackMat = new THREE.MeshPhysicalMaterial({
      color: 0xdbe2ee,
      metalness: 0.92,
      roughness: 0.16,
      transparent: true,
      opacity: 1,
      side: THREE.DoubleSide,
    });
    const stripFront = new THREE.Mesh(stripFrontGeo, stripFrontMat);
    const stripBack = new THREE.Mesh(stripBackGeo, stripBackMat);
    // Décalage autour du bord droit pour déchirer la bande de gauche à droite en 3D
    stripGroup.position.set(PACK_W * 0.5, 0, 0);
    stripFront.position.x = -PACK_W * 0.5;
    stripBack.position.x = -PACK_W * 0.5;
    stripGroup.add(stripFront, stripBack);
    pouchGroup.add(stripGroup);

    // Pile de cartes 3D à l'intérieur du booster qui s'extrait vers le haut à l'ouverture
    const deckGroup = new THREE.Group();
    deckGroup.position.set(0, -0.2, 0);
    deckGroup.scale.setScalar(0.84);
    deckGroup.visible = false;
    root.add(deckGroup);

    const cardGeo = new THREE.BoxGeometry(1.78, 2.66, 0.028);
    const posterSrc = assetUrl(previewPoster);
    const posterImg = posterSrc ? new Image() : null;
    if (posterImg) {
      posterImg.crossOrigin = "anonymous";
      posterImg.src = posterSrc!;
    }
    const cardTex = drawPreviewCardTexture(previewTitle, posterImg);

    const edgeMat = new THREE.MeshStandardMaterial({
      color: 0xc4b5fd,
      metalness: 0.5,
      roughness: 0.35,
    });
    const faceMat = new THREE.MeshPhysicalMaterial({
      map: cardTex,
      metalness: 0.28,
      roughness: 0.24,
      clearcoat: 0.85,
      iridescence: 0.7,
    });
    const backCardMat = new THREE.MeshStandardMaterial({ color: 0x181b2e });

    const cardMeshes: THREE.Mesh[] = [];
    const stackDepth = Math.min(4, Math.max(2, count));
    for (let i = 0; i < stackDepth; i++) {
      const mats = i === 0 ? [edgeMat, edgeMat, edgeMat, edgeMat, faceMat, backCardMat] : edgeMat;
      const card = new THREE.Mesh(cardGeo, mats);
      card.position.set(i * 0.04, -i * 0.03, -i * 0.045);
      card.rotation.z = -i * 0.02;
      deckGroup.add(card);
      cardMeshes.push(card);
    }

    logoImg.onload = () => {
      const updated = drawFrontPouchTexture(
        accentArr,
        secArr,
        categoryLabel,
        edition,
        libraryName,
        count,
        logoImg
      );
      frontMat.map?.dispose();
      frontMat.map = updated;
      frontMat.needsUpdate = true;
    };

    if (posterImg) {
      posterImg.onload = () => {
        const updated = drawPreviewCardTexture(previewTitle, posterImg);
        faceMat.map?.dispose();
        faceMat.map = updated;
        faceMat.needsUpdate = true;
      };
    }

    const onResize = () => {
      if (!host) return;
      const w = Math.max(host.clientWidth, 320);
      const h = Math.max(host.clientHeight, 360);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(host);

    let rafId = 0;
    let smoothRotX = 0;
    let smoothRotY = 0;
    const t0 = performance.now();

    const tick = (now: number) => {
      const elapsed = (now - t0) * 0.001;
      const ph = phaseRef.current;
      const phaseElapsed = Math.max(0, (now - phaseStartMsRef.current) * 0.001);

      // Oscillation douce mettant en évidence le volume 3D + suivi fluide du curseur
      const idleRotY = Math.sin(elapsed * 1.15) * 0.14;
      const idleRotX = Math.cos(elapsed * 0.9) * 0.05;
      const targetRotY = idleRotY + pointerTiltRef.current.x * 0.42;
      const targetRotX = idleRotX - pointerTiltRef.current.y * 0.30;
      smoothRotX += (targetRotX - smoothRotX) * 0.12;
      smoothRotY += (targetRotY - smoothRotY) * 0.12;

      root.rotation.x = smoothRotX;
      root.rotation.y = smoothRotY;
      root.position.y = Math.sin(elapsed * 1.7) * 0.045;

      // Éclairage subtil réactif à l'angle pour faire briller les stries
      keyLight.position.x = 2.4 + smoothRotY * 3.0;
      keyLight.position.y = 3.2 - smoothRotX * 2.5;

      if (ph === "sealed") {
        const tp = tearRef.current;
        stripGroup.position.set(PACK_W * 0.5 + tp * 0.45, tp * 0.08, tp * 0.25);
        stripGroup.rotation.set(tp * 0.22, -tp * 0.55, -tp * 0.26);
        stripFrontMat.opacity = 1;
        stripBackMat.opacity = 1;
        pouchGroup.position.y = 0;
        pouchGroup.rotation.x = 0;
        deckGroup.visible = false;
      } else if (ph === "tearing") {
        const p = Math.min(1, phaseElapsed / 0.43);
        const ease = 1 - Math.pow(1 - p, 3);
        stripGroup.position.set(PACK_W * 0.5 + 0.35 + ease * 2.1, ease * 0.22, 0.2 + ease * 0.85);
        stripGroup.rotation.set(0.2 + ease * 0.55, -0.45 - ease * 0.9, -0.22 - ease * 0.45);
        stripFrontMat.opacity = Math.max(0, 1 - ease * 1.25);
        stripBackMat.opacity = Math.max(0, 1 - ease * 1.25);
        // Léger recul du sachet lors de la déchirure
        pouchGroup.rotation.x = -Math.sin(ease * Math.PI) * 0.12;
        deckGroup.visible = true;
        deckGroup.position.set(0, -0.22 + ease * 0.32, 0.05);
      } else if (ph === "emerging") {
        const p = Math.min(1, phaseElapsed / 0.62);
        const ease = 1 - Math.pow(1 - p, 3);
        stripGroup.visible = false;
        deckGroup.visible = true;
        // La pile sort vers le haut pendant que le sachet glisse vers le bas
        deckGroup.position.set(0, 0.1 + ease * 0.28, 0.18 * ease);
        deckGroup.scale.setScalar(0.84 + ease * 0.18);
        pouchGroup.position.set(0, -ease * 1.45, -ease * 0.35);
        pouchGroup.rotation.x = ease * 0.22;
        frontMat.transparent = true;
        backMat.transparent = true;
        frontMat.opacity = Math.max(0, 1 - Math.max(0, ease - 0.35) * 1.6);
        backMat.opacity = frontMat.opacity;
      }

      renderer.render(scene, camera);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      frontGeo.dispose();
      backGeo.dispose();
      stripFrontGeo.dispose();
      stripBackGeo.dispose();
      cavityGeo.dispose();
      cardGeo.dispose();
      frontMat.map?.dispose();
      frontMat.dispose();
      backMat.map?.dispose();
      backMat.dispose();
      stripFrontMat.map?.dispose();
      stripFrontMat.dispose();
      stripBackMat.dispose();
      cavityMat.dispose();
      faceMat.map?.dispose();
      faceMat.dispose();
      edgeMat.dispose();
      backCardMat.dispose();
      cardMeshes.length = 0;
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [accentRgb, secondaryRgb, categoryLabel, edition, libraryName, count, tearBadge, previewPoster, previewTitle]);

  const updateTiltFromPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    pointerTiltRef.current = {
      x: Math.max(-1, Math.min(1, nx)),
      y: Math.max(-1, Math.min(1, ny)),
    };
  };

  return (
    <div className="avm-booster-3d-wrap">
      <div
        ref={hostRef}
        role="button"
        tabIndex={0}
        className="avm-booster-3d-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={(e) => {
          updateTiltFromPointer(e);
          onPointerMove(e);
        }}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={() => {
          pointerTiltRef.current = { x: 0, y: 0 };
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onActivateKeyboard();
          }
        }}
        aria-label={ariaLabel}
      />
      <span className="avm-booster-shadow" aria-hidden="true" />
    </div>
  );
}

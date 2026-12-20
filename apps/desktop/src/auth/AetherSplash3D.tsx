import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { useI18n } from "../i18n";

interface LayerSpec {
  points: [number, number][];
  gradP0: [number, number];
  gradP1: [number, number];
  colors: [string, string, string];
  alpha: number;
  closedAngle: number;
}

const LAYER_SPECS: LayerSpec[] = [
  {
    points: [
      [146, 651],
      [985, 1561],
      [1359, 373],
    ],
    gradP0: [60, 600],
    gradP1: [990, 1690],
    colors: ["#004aad", "#2f95ca", "#5de0e6"],
    alpha: 0.93,
    closedAngle: -0.22,
  },
  {
    points: [
      [442, 639],
      [992, 1561],
      [1505, 622],
    ],
    gradP0: [340, 600],
    gradP1: [1610, 600],
    colors: ["#5b3be3", "#4f9be6", "#b4f0f4"],
    alpha: 0.7,
    closedAngle: -0.02,
  },
  {
    points: [
      [763, 523],
      [1001, 1561],
      [1788, 836],
    ],
    gradP0: [700, 450],
    gradP1: [1850, 900],
    colors: ["#0cc0df", "#5e70ee", "#eaaafc"],
    alpha: 0.76,
    closedAngle: 0.31,
  },
];

const VERTEX_SHADER = `
varying vec3 vP, vW, vN, vV;
varying float vFlat;
void main() {
  vP = position;
  vFlat = abs(normal.z);
  vW = (modelMatrix * vec4(position, 1.)).xyz;
  vec4 mv = modelViewMatrix * vec4(position, 1.);
  vN = normalMatrix * normal;
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`;

const FRAGMENT_SHADER = `
uniform vec3 c0, c1, c2;
uniform vec2 p0, p1;
uniform float alpha, fade, time, sweep, side;
varying vec3 vP, vW, vN, vV;
varying float vFlat;
void main() {
  vec2 d = p1 - p0;
  float t = clamp(dot(vP.xy - p0, d) / dot(d, d), 0., 1.);
  vec3 col = t < .5 ? mix(c0, c1, t * 2.) : mix(c1, c2, t * 2. - 1.);
  vec3 N = normalize(vN);
  vec3 V = normalize(vV);
  if (!gl_FrontFacing) N = -N;
  float fres = pow(1. - abs(dot(N, V)), 2.);
  float edge = 1. - vFlat;
  vec3 r = reflect(-V, N);
  float box = smoothstep(.25, .5, r.y) * smoothstep(.85, .55, r.y);
  float spec = pow(max(dot(N, normalize(vec3(-.5, .7, .6))), 0.), 50.)
             + .6 * pow(max(dot(N, normalize(vec3(.8, -.1, .5))), 0.), 30.);
  float s = dot(vW.xy, vec2(.83, .55)) - sweep;
  float band = exp(-s * s * 5.);
  vec3 holo = .5 + .5 * cos(6.2832 * (vW.x * .28 + vW.y * .2 + fres * 1.4 + time * .07 + vec3(0., .33, .67)));
  col += holo * (band * .38 + edge * .45 + fres * .5);
  col += edge * (spec * .9 + box * .35) + band * .08;
  float a = alpha * side + edge * .3 + band * .08;
  gl_FragColor = vec4(col, clamp(a, 0., 1.) * fade);
}
`;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOutBack = (x: number) => 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2;
const toWorldPt = ([x, y]: [number, number]) => new THREE.Vector2((x - 966) / 400, (967 - y) / 400);
const toRgbVec = (hex: string) =>
  new THREE.Vector3(
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255
  );

const CORNER_RADIUS = 86 / 400;
const PIVOT_Q = toWorldPt([993, 1600]);
const EXIT_DURATION_MS = 800;

interface AetherSplash3DProps {
  onDone: () => void;
  /** Si défini (ex. client Diffuser sans souris), déclenche la transition
   * automatiquement après ce délai. Sur desktop, reste indéfini afin que
   * l'utilisateur clique explicitement sur le logo 3D pour continuer. */
  autoExitMs?: number;
}

/**
 * Écran de démarrage interactif 3D holographique (extrusion prismatique Three.js
 * + parallaxe au pointeur + transition de sortie zoomée au clic sur le logo).
 */
export function AetherSplash3D({ onDone, autoExitMs }: AetherSplash3DProps) {
  const { t } = useI18n();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLParagraphElement | null>(null);
  const hintRef = useRef<HTMLParagraphElement | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    const stage = stageRef.current;
    const titleEl = titleRef.current;
    const hintEl = hintRef.current;
    if (!stage || !titleEl) return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "default",
      });
    } catch {
      setWebglFailed(true);
      const timer = autoExitMs ? window.setTimeout(() => onDoneRef.current(), autoExitMs) : null;
      return () => {
        if (timer !== null) window.clearTimeout(timer);
      };
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.domElement.className = "avm-intro__canvas";
    stage.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    let baseZ = 13;

    const updateSize = () => {
      const width = stage.clientWidth || window.innerWidth;
      const height = stage.clientHeight || window.innerHeight;
      if (width <= 0 || height <= 0) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      baseZ = Math.max(13, 11 / camera.aspect);
    };

    updateSize();
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateSize) : null;
    resizeObserver?.observe(stage);
    window.addEventListener("resize", updateSize);

    const root = new THREE.Group();
    scene.add(root);

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.ShaderMaterial[] = [];
    const logoMeshes: THREE.Mesh[] = [];

    const angleBetween = (a: THREE.Vector2, b: THREE.Vector2) =>
      Math.atan2(a.x - b.x, b.y - a.y);

    const layers = LAYER_SPECS.map((spec, layerIndex) => {
      const pts = spec.points.map(toWorldPt);
      const shape = new THREE.Shape();
      pts.forEach((p, i) => {
        shape.absarc(
          p.x,
          p.y,
          CORNER_RADIUS,
          angleBetween(pts[(i + 2) % 3], p),
          angleBetween(p, pts[(i + 1) % 3]),
          false
        );
      });

      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: 0.08,
        curveSegments: 24,
        bevelThickness: 0.07,
        bevelSize: 0.055,
        bevelOffset: -0.055,
        bevelSegments: 6,
      });
      geometry.translate(0, 0, -0.04);
      geometries.push(geometry);

      const hinge = new THREE.Group();
      hinge.position.set(PIVOT_Q.x, PIVOT_Q.y, 0);
      root.add(hinge);

      const sides = [THREE.BackSide, THREE.FrontSide] as const;
      const layerMats = sides.map((side, sideIdx) => {
        const mat = new THREE.ShaderMaterial({
          vertexShader: VERTEX_SHADER,
          fragmentShader: FRAGMENT_SHADER,
          side,
          transparent: true,
          depthWrite: false,
          depthTest: false,
          uniforms: {
            c0: { value: toRgbVec(spec.colors[0]) },
            c1: { value: toRgbVec(spec.colors[1]) },
            c2: { value: toRgbVec(spec.colors[2]) },
            p0: { value: toWorldPt(spec.gradP0) },
            p1: { value: toWorldPt(spec.gradP1) },
            alpha: { value: spec.alpha },
            side: { value: sideIdx ? 1.0 : 0.3 },
            fade: { value: 0.0 },
            time: { value: 0.0 },
            sweep: { value: -9.0 },
          },
        });
        materials.push(mat);

        const mesh = new THREE.Mesh(geometry, mat);
        mesh.position.set(-PIVOT_Q.x, -PIVOT_Q.y, 0);
        mesh.renderOrder = layerIndex * 2 + sideIdx;
        hinge.add(mesh);
        if (sideIdx === 1) logoMeshes.push(mesh);
        return mat;
      });

      return {
        hinge,
        mats: layerMats,
        closedAngle: spec.closedAngle,
        zOffset: (layerIndex - 1) * 0.24,
      };
    });

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const startTime = performance.now();
    let exitStart: number | null = null;
    let completed = false;
    let hoveringLogo = false;

    // Interaction curseur : inclinaison douce vers le pointeur + détection précise du logo 3D.
    let targetTiltX = 0;
    let targetTiltY = 0;
    let currentTiltX = 0;
    let currentTiltY = 0;
    let currentHoverBoost = 1;

    const isPointOnLogo = (clientX: number, clientY: number): boolean => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      return raycaster.intersectObjects(logoMeshes, false).length > 0;
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (exitStart !== null) return;
      hoveringLogo = isPointOnLogo(e.clientX, e.clientY);
      renderer.domElement.style.cursor = hoveringLogo ? "pointer" : "default";
      if (reducedMotion) return;
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      targetTiltY = nx * 0.28;
      targetTiltX = ny * 0.16;
    };

    const triggerExit = () => {
      if (completed) return;
      if (exitStart === null) {
        if (reducedMotion) {
          completed = true;
          onDoneRef.current();
          return;
        }
        renderer.domElement.style.cursor = "default";
        exitStart = performance.now();
      } else {
        // Second clic / touche pendant l'envolée : passe directement à l'écran suivant.
        completed = true;
        onDoneRef.current();
      }
    };

    const handleCanvasPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (exitStart !== null || isPointOnLogo(e.clientX, e.clientY)) {
        triggerExit();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        triggerExit();
      }
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    renderer.domElement.addEventListener("pointerdown", handleCanvasPointerDown);
    window.addEventListener("keydown", handleKeyDown);

    const autoTimer =
      typeof autoExitMs === "number" && autoExitMs > 0
        ? window.setTimeout(() => {
            if (exitStart === null && !completed) {
              triggerExit();
            }
          }, autoExitMs)
        : null;

    let lastFrameMs = 0;
    renderer.setAnimationLoop((now) => {
      if (completed || document.hidden) return;
      if (exitStart === null && now - lastFrameMs < 15.5) return;
      lastFrameMs = now;
      const elapsedSec = Math.max(0, (now - startTime) / 1000);
      const motionTime = reducedMotion ? 10 : elapsedSec;
      const exitProgress = exitStart !== null ? clamp01((now - exitStart) / EXIT_DURATION_MS) : 0;
      const unfoldProgress = clamp01((motionTime - 0.35) / 1.3);
      const introReveal = 1 - (1 - clamp01(motionTime / 1.4)) ** 3;

      layers.forEach((layer, idx) => {
        layer.hinge.rotation.z = layer.closedAngle * (1 - easeOutBack(unfoldProgress));
        layer.hinge.position.z = layer.zOffset * (1 + exitProgress * 5);
        const layerFade = clamp01((elapsedSec - idx * 0.12) / 0.5) * (1 - exitProgress);
        const sweepPos = reducedMotion ? -9 : -4 + ((motionTime + 2.2) % 3.2) * 4;
        layer.mats.forEach((mat) => {
          mat.uniforms.fade.value = layerFade;
          mat.uniforms.time.value = motionTime;
          mat.uniforms.sweep.value = sweepPos;
        });
      });

      const active = reducedMotion ? 0 : 1;
      currentTiltX += (targetTiltX * (1 - exitProgress) - currentTiltX) * 0.08;
      currentTiltY += (targetTiltY * (1 - exitProgress) - currentTiltY) * 0.08;
      const targetHoverBoost = hoveringLogo && exitStart === null ? 1.045 : 1.0;
      currentHoverBoost += (targetHoverBoost - currentHoverBoost) * 0.1;

      root.rotation.y =
        active * (-1.5 * (1 - introReveal) + 0.36 * Math.sin((motionTime - 1.4) * 0.9) * introReveal) +
        currentTiltY;
      root.rotation.x = active * 0.08 * Math.sin(motionTime * 0.6) + currentTiltX;
      root.position.y = 0.3 + active * 0.05 * Math.sin(motionTime * 1.3);
      root.scale.setScalar(0.8 * (0.7 + 0.3 * introReveal) * currentHoverBoost);

      camera.position.z = baseZ * (1 - 0.55 * exitProgress ** 3);
      titleEl.style.opacity = String(clamp01((elapsedSec - 1.4) / 0.8) * (1 - exitProgress));
      if (hintEl) {
        const hintAppear = clamp01((elapsedSec - 1.9) / 0.8);
        const pulse = reducedMotion ? 0.65 : 0.45 + 0.25 * (0.5 + 0.5 * Math.sin(elapsedSec * 2.2));
        hintEl.style.opacity = String(hintAppear * pulse * (1 - exitProgress));
      }
      stage.style.opacity = String(1 - clamp01((exitProgress - 0.5) * 2));

      renderer.render(scene, camera);

      if (exitProgress >= 1 && !completed) {
        completed = true;
        onDoneRef.current();
      }
    });

    return () => {
      completed = true;
      if (autoTimer !== null) window.clearTimeout(autoTimer);
      window.removeEventListener("pointermove", handlePointerMove);
      renderer.domElement.removeEventListener("pointerdown", handleCanvasPointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", updateSize);
      resizeObserver?.disconnect();
      renderer.setAnimationLoop(null);
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [autoExitMs]);

  return (
    <div ref={stageRef} className="avm-intro avm-intro--3d">
      {webglFailed ? (
        <button
          type="button"
          className="avm-intro__fallback-hit"
          onClick={() => onDoneRef.current()}
          aria-label={t("auth.splash.clickLogoHint")}
        >
          <div className="avm-intro__halo" />
        </button>
      ) : null}
      <p
        ref={titleRef}
        className="avm-intro__name avm-brand-app"
        style={webglFailed ? { opacity: 1 } : undefined}
      >
        AetherVault Media
      </p>
      {!autoExitMs ? (
        <p
          ref={hintRef}
          className="avm-intro__hint"
          style={webglFailed ? { opacity: 0.7 } : undefined}
        >
          {t("auth.splash.clickLogoHint")}
        </p>
      ) : null}
    </div>
  );
}

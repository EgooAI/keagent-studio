import { useEffect, useRef, useState } from "react";

interface PanoramaViewerProps {
  src: string;
  targetYaw: number;
  targetPitch?: number;
  fov?: number;
  autoPan?: boolean;
  onTelemetry?: (yawDeg: number, pitchDeg: number) => void;
  className?: string;
}

const VERT_SRC = `
  attribute vec2 a_pos;
  varying vec2 v_uv;
  void main() {
    v_uv = a_pos;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

// Rectilinear perspective spherical projection (same optical math as FFmpeg v360=e:flat)
const FRAG_SRC = `
  precision highp float;
  varying vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_yaw;
  uniform float u_pitch;
  uniform float u_fov;
  uniform float u_aspect;

  const float PI = 3.14159265359;

  void main() {
    float tanHalfFov = tan(radians(u_fov) * 0.5);
    vec3 ray = normalize(vec3(
      v_uv.x * tanHalfFov * u_aspect,
      v_uv.y * tanHalfFov,
      1.0
    ));

    // Rotate by pitch around X
    float cp = cos(u_pitch);
    float sp = sin(u_pitch);
    vec3 rPitch = vec3(
      ray.x,
      ray.y * cp - ray.z * sp,
      ray.y * sp + ray.z * cp
    );

    // Rotate by yaw around Y
    float cy = cos(u_yaw);
    float sy = sin(u_yaw);
    vec3 dir = vec3(
      rPitch.x * cy + rPitch.z * sy,
      rPitch.y,
      -rPitch.x * sy + rPitch.z * cy
    );

    float lon = atan(dir.x, dir.z);
    float lat = asin(clamp(dir.y, -1.0, 1.0));

    float u = 0.5 + lon / (2.0 * PI);
    float v = 0.5 - lat / PI;

    gl_FragColor = texture2D(u_tex, vec2(u, v));
  }
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export default function PanoramaViewer({
  src,
  targetYaw,
  targetPitch = -4,
  fov = 76,
  autoPan = true,
  onTelemetry,
  className = "",
}: PanoramaViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  // Mutable animation state (no React re-render overhead on 60fps loop)
  const stateRef = useRef({
    yaw: targetYaw,
    pitch: targetPitch,
    goalYaw: targetYaw,
    goalPitch: targetPitch,
    userOffsetYaw: 0,
    userOffsetPitch: 0,
    autoPan,
    fov,
    dragging: false,
    lastX: 0,
    lastY: 0,
    lastTelemetryTs: 0,
  });

  useEffect(() => {
    stateRef.current.goalYaw = targetYaw;
    stateRef.current.goalPitch = targetPitch;
    stateRef.current.userOffsetYaw = 0;
    stateRef.current.userOffsetPitch = 0;
  }, [targetYaw, targetPitch, src]);

  useEffect(() => {
    stateRef.current.autoPan = autoPan;
    stateRef.current.fov = fov;
  }, [autoPan, fov]);

  const onTelemetryRef = useRef(onTelemetry);
  onTelemetryRef.current = onTelemetry;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext("webgl", {
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });

    if (!gl) {
      setWebglFailed(true);
      return;
    }

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vert || !frag) {
      setWebglFailed(true);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      setWebglFailed(true);
      return;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      setWebglFailed(true);
      return;
    }

    gl.useProgram(program);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uYaw = gl.getUniformLocation(program, "u_yaw");
    const uPitch = gl.getUniformLocation(program, "u_pitch");
    const uFov = gl.getUniformLocation(program, "u_fov");
    const uAspect = gl.getUniformLocation(program, "u_aspect");

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    let destroyed = false;
    let textureReady = false;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (destroyed) return;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      textureReady = true;
      setIsLoaded(true);
    };
    img.src = src;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    let startTime = performance.now();

    function resize() {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    }

    function frame(now: number) {
      if (destroyed || !gl || !canvas) return;
      resize();

      const s = stateRef.current;
      const elapsedSec = (now - startTime) / 1000;

      // Cinema sinusoidal 48-degree horizontal sweep when autoPan is active
      const autoSweep =
        s.autoPan && !s.dragging && !reducedMotion
          ? Math.sin(elapsedSec * 0.36) * 24
          : 0;

      const desiredYaw = s.goalYaw + s.userOffsetYaw + autoSweep;
      const desiredPitch = Math.max(
        -32,
        Math.min(28, s.goalPitch + s.userOffsetPitch),
      );

      s.yaw += (desiredYaw - s.yaw) * 0.08;
      s.pitch += (desiredPitch - s.pitch) * 0.1;

      if (textureReady) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform1f(uYaw, (s.yaw * Math.PI) / 180);
        gl.uniform1f(uPitch, (s.pitch * Math.PI) / 180);
        gl.uniform1f(uFov, s.fov);
        gl.uniform1f(uAspect, canvas.width / Math.max(1, canvas.height));
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      if (onTelemetryRef.current && now - s.lastTelemetryTs > 120) {
        s.lastTelemetryTs = now;
        onTelemetryRef.current(s.yaw, s.pitch);
      }

      rafId = requestAnimationFrame(frame);
    }

    rafId = requestAnimationFrame(frame);

    return () => {
      destroyed = true;
      cancelAnimationFrame(rafId);
      gl.deleteTexture(texture);
      gl.deleteBuffer(buf);
      gl.deleteProgram(program);
      gl.deleteShader(vert);
      gl.deleteShader(frag);
    };
  }, [src]);

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    stateRef.current.dragging = true;
    stateRef.current.lastX = e.clientX;
    stateRef.current.lastY = e.clientY;
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!stateRef.current.dragging) return;
    const dx = e.clientX - stateRef.current.lastX;
    const dy = e.clientY - stateRef.current.lastY;
    stateRef.current.lastX = e.clientX;
    stateRef.current.lastY = e.clientY;

    stateRef.current.userOffsetYaw -= dx * 0.24;
    stateRef.current.userOffsetPitch = Math.max(
      -26,
      Math.min(24, stateRef.current.userOffsetPitch + dy * 0.18),
    );
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    stateRef.current.dragging = false;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  if (webglFailed) {
    return (
      <div className={`relative overflow-hidden bg-slate-950 ${className}`}>
        <img
          src="/media/interior-1.jpg"
          alt="VR 全景房源预览"
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden bg-slate-900 ${className}`}>
      {!isLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900 text-xs text-slate-300">
          正在初始化 360° 全景透视镜头…
        </div>
      )}
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        aria-label="可拖拽 360 度 VR 房源全景取景视窗"
        className={`h-full w-full touch-none select-none transition-opacity duration-500 ${
          isLoaded ? "opacity-100" : "opacity-0"
        } ${isDragging ? "cursor-grabbing" : "cursor-grab"}`}
      />
    </div>
  );
}

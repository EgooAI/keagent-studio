import { vertexShader, fragmentShader } from "./stationProjection";
export const faces = ["right", "left", "up", "down", "front", "back"] as const;
export type Pano =
  | { kind: "cubemap"; faces: Record<(typeof faces)[number], string> }
  | { kind: "equirect"; url: string };
export async function stationRenderer(
  canvas: HTMLCanvasElement,
  pano: Pano,
  signal: AbortSignal,
) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
  if (!gl)
    throw Error(
      "当前电脑显卡暂不支持 3D 全景预览，您可以直接选图制作，或更新显卡驱动后重试",
    );
  const program = gl.createProgram()!;
  const shaders: WebGLShader[] = [];
  const textures: WebGLTexture[] = [];
  function dispose() {
    for (const texture of textures) gl!.deleteTexture(texture);
    for (const shader of shaders) gl!.deleteShader(shader);
    gl!.deleteProgram(program);
  }
  signal.addEventListener("abort", dispose, { once: true });
  try {
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertexShader],
      [gl.FRAGMENT_SHADER, fragmentShader],
    ] as const) {
      const shader = gl.createShader(type)!;
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(
        "3D 全景预览暂时无法启动，您可以直接选图制作，或更新显卡驱动后重试",
      );
    const urls =
      pano.kind === "cubemap" ? faces.map((f) => pano.faces[f]) : [pano.url];
    const images = await Promise.all(
      urls.map(async (url) => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.src = url;
        try {
          await image.decode();
        } catch {
          throw Error("全景画面加载失败（可能素材仍在下载中），请稍后重试");
        }
        return image;
      }),
    );
    signal.throwIfAborted();
    gl.useProgram(program);
    const cube = pano.kind === "cubemap";
    const target = cube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D;
    gl.activeTexture(cube ? gl.TEXTURE0 : gl.TEXTURE1);
    const texture = gl.createTexture()!;
    textures.push(texture);
    gl.bindTexture(target, texture);
    images.forEach((image, i) =>
      gl.texImage2D(
        cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + i : target,
        0,
        gl.RGB,
        gl.RGB,
        gl.UNSIGNED_BYTE,
        image,
      ),
    );
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(
      target,
      gl.TEXTURE_WRAP_S,
      cube ? gl.CLAMP_TO_EDGE : gl.REPEAT,
    );
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(program, "cube"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "panorama"), 1);
    gl.uniform1i(gl.getUniformLocation(program, "isCube"), cube ? 1 : 0);
    const angles = gl.getUniformLocation(program, "angles"),
      lens = gl.getUniformLocation(program, "lens");
    return (yaw: number, pitch: number, hFov: number) => {
      const x = Math.tan((hFov * Math.PI) / 360);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(angles, (yaw * Math.PI) / 180, (pitch * Math.PI) / 180);
      gl.uniform2f(lens, x, (x * canvas.height) / canvas.width);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

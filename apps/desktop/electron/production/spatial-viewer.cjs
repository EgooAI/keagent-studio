// These functions execute in the original public viewer, using its existing SDK.
// They do not load, alter, or bypass the SDK's signed Work validation.
async function prepareViewer(shot, expected) {
  const deadline = Date.now() + 60000;
  let five;
  while (!five) {
    const instances = Object.values(window.__FIVE_DEBUG__?.instances || {});
    five = instances.find(
      (instance) => instance.work?.workCode === expected.code,
    );
    if (Date.now() > deadline)
      throw new Error("房源 VR 页面未加载完成或内容已变更，请稍后重试");
    if (!five) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const previous = window.__keagentSpatial;
  if (previous) previous.manual = false;
  five.play();
  await five.ready({ tile: true });
  await five.model.loadedReady;
  if (!five.model.loaded || five.model.empty)
    throw new Error("房源 VR 画面未加载完成，请稍后重试");
  const close = (a, b) =>
    a.length === b.length &&
    a.every((value, i) => Math.abs(value - b[i]) < 0.000001);
  const equalNodes = (a, b) =>
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (
    five.work.observers.length !== expected.observers.length ||
    five.work.getURL(five.work.model?.file) !== expected.modelURL
  )
    throw new Error("线上房源 VR 内容已更新，请重新获取 VR 素材");
  if (
    !equalNodes(
      five.work.model.textures.map((url) => five.work.getURL(url)),
      expected.textureURLs,
    )
  )
    throw new Error("线上房源 VR 内容已更新，请重新获取 VR 素材");
  const indices = new Set(expected.observers.map((point) => point.index));
  const knownNodes = (nodes) =>
    [...new Set(nodes)].filter((index) => indices.has(index));
  for (const point of expected.observers) {
    const live = five.work.observers.find(
      (observer) => observer.panoIndex === point.index,
    );
    const q = point.quaternion;
    const quaternion = [q.x, q.y, q.z, q.w];
    if (
      !live ||
      !close(live.position.toArray(), point.position) ||
      (!close(live.quaternion.toArray(), quaternion) &&
        !close(
          live.quaternion.toArray(),
          quaternion.map((value) => -value),
        )) ||
      !equalNodes(
        knownNodes(live.accessibleNodes),
        knownNodes(point.accessible_nodes),
      )
    )
      throw new Error("线上房源 VR 拍摄点已更新，请重新获取 VR 素材");
    const images = expected.panoramas.find(
      (pano) => pano.index === point.index,
    );
    for (const face of ["right", "left", "up", "down", "front", "back"]) {
      if (five.work.getURL(live.images[face]) !== images[face])
        throw new Error("线上房源 VR 画面已更新，请重新获取 VR 素材");
    }
  }
  five.updateConfiguration({ panorama: { minFov: 30, maxFov: 140 } });
  await five.ready({ tile: true });
  await five.moveToPano(shot.from, {
    effect: "instant",
    longitude: (shot.yaw * Math.PI) / 180,
    latitude: 0,
    fov: shot.vFov,
  });
  await five.ready({ tile: true });
  await five.preloadPano({ workCode: five.work.workCode, panoIndex: shot.to });
  five.pause();
  const nativeNow = previous?.nativeNow || performance.now.bind(performance);
  const state = {
    five,
    nativeNow,
    clock: nativeNow(),
    epoch: Date.now() - nativeNow(),
    manual: true,
    started: false,
    start: 0,
    lastFrame: -1,
    shot,
    error: null,
  };
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => (state.manual ? state.clock : nativeNow()),
  });
  window.__keagentSpatial = state;
  void five
    .moveToPano(shot.to, {
      effect: "fly",
      duration: (shot.frames / shot.fps) * 1000,
      longitude: (shot.yaw * Math.PI) / 180,
      latitude: 0,
      fov: shot.vFov,
      moveStartCallback: () => {
        state.started = true;
        state.start = state.clock;
      },
      moveCancelCallback: () => {
        state.error = new Error("VR 运镜画面制作中断，请重试");
      },
    })
    .catch((error) => {
      state.error = error;
    });
  while (!state.started) {
    if (state.error) throw state.error;
    if (Date.now() > deadline) throw new Error("VR 运镜画面加载超时，请重试");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return {
    position: five.camera.position.toArray(),
    fov: five.getCurrentState().fov,
  };
}

function captureFrame(index) {
  const state = window.__keagentSpatial;
  const { five, shot } = state;
  if (state.error) throw state.error;
  if (index !== state.lastFrame + 1 || index >= shot.frames)
    throw new Error("空间视频帧顺序无效");
  const time = (((index / (shot.frames - 1)) * shot.frames) / shot.fps) * 1000;
  const delta = state.start + time - state.clock;
  state.clock = state.start + time;
  five.updateTime(state.epoch + state.clock, delta);
  five.model.show();
  five.model.parameter.set({ opacity: 1, onlyDepth: false, modelAlpha: 1 });
  const pixels = five.getPixels({
    x: 0,
    y: 0,
    width: shot.width,
    height: shot.height,
    pixelRatio: 1,
    flipY: true,
    helperVisible: false,
    skipPanorama: true,
  });
  state.lastFrame = index;
  const buffer =
    pixels.byteOffset === 0 && pixels.byteLength === pixels.buffer.byteLength
      ? pixels.buffer
      : pixels.buffer.slice(
          pixels.byteOffset,
          pixels.byteOffset + pixels.byteLength,
        );
  return { pixels: buffer, position: five.camera.position.toArray() };
}

function assertFrameVisible(pixels) {
  const stride = Math.max(1, Math.floor(pixels.length / 4 / 4096)) * 4;
  let samples = 0;
  let visible = 0;
  for (let offset = 0; offset < pixels.length; offset += stride) {
    samples++;
    if (Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]) > 8)
      visible++;
  }
  if (!samples || visible / samples < 0.01)
    throw new Error("空间模型输出了空白画面，请检查模型加载后重试");
}

async function startWebCodecsCapture(
  options = {},
  step = captureFrame,
  assertVisible = assertFrameVisible,
) {
  if (typeof VideoEncoder !== "function") return { supported: false };
  const state = window.__keagentSpatial;
  const { width, height, fps } = state.shot;
  for (const hardwareAcceleration of options.encoderModes || [
    "prefer-hardware",
    "prefer-software",
  ]) {
    for (const latencyMode of ["quality", "realtime"]) {
      const config = {
        codec: "avc1.640028",
        avc: { format: "annexb" },
        width,
        height,
        framerate: fps,
        bitrate: Math.min(width, height) >= 1080 ? 3500000 : 2000000,
        bitrateMode: "variable",
        hardwareAcceleration,
        latencyMode,
      };
      const support = await VideoEncoder.isConfigSupported(config).catch(
        () => null,
      );
      if (!support?.supported) continue;
      const capture = {
        step,
        assertVisible,
        chunks: [],
        chunkCount: 0,
        doneFrames: 0,
        positions: [],
        error: null,
        drain() {
          const bytes = new Uint8Array(
            this.chunks.reduce((sum, chunk) => sum + chunk.length, 0),
          );
          let offset = 0;
          for (const chunk of this.chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
          }
          this.chunks.length = 0;
          return {
            bytes,
            doneFrames: this.doneFrames,
            positions: this.positions,
          };
        },
      };
      const encoder = new VideoEncoder({
        output(chunk) {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          capture.chunks.push(bytes);
          capture.chunkCount++;
        },
        error(error) {
          capture.error = error;
        },
      });
      try {
        encoder.configure(config);
      } catch {
        if (encoder.state !== "closed") encoder.close();
        continue;
      }
      state.capture = Object.assign(capture, { encoder });
      return { supported: true, hardwareAcceleration, latencyMode };
    }
  }
  return { supported: false };
}

// Both paths use the same serialized frame step and visibility check.
async function encodeWebCodecsBatch(count) {
  const { shot, capture } = window.__keagentSpatial;
  const { encoder } = capture;
  const end = Math.min(capture.doneFrames + count, shot.frames);
  while (capture.doneFrames < end) {
    while (encoder.encodeQueueSize > 8 && !capture.error)
      await new Promise((resolve) => setTimeout(resolve, 1));
    if (capture.error) throw capture.error;
    if (encoder.state !== "configured") throw new Error("空间视频编码器已关闭");
    const index = capture.doneFrames;
    const frameData = capture.step(index);
    const pixels = new Uint8Array(frameData.pixels);
    if (pixels.byteLength !== shot.width * shot.height * 4)
      throw new Error("空间视频帧无效");
    if (
      index === 0 ||
      index === Math.floor(shot.frames / 2) ||
      index === shot.frames - 1
    ) {
      capture.assertVisible(pixels);
      capture.positions.push(frameData.position);
    }
    const timestamp = Math.round((index * 1000000) / shot.fps);
    const frame = new VideoFrame(pixels, {
      format: "RGBA",
      codedWidth: shot.width,
      codedHeight: shot.height,
      timestamp,
      duration: Math.round(((index + 1) * 1000000) / shot.fps) - timestamp,
    });
    try {
      encoder.encode(frame, { keyFrame: index % (shot.fps * 2) === 0 });
    } finally {
      frame.close();
    }
    capture.doneFrames++;
  }
  if (capture.error) throw capture.error;
  return capture.drain();
}

async function finishWebCodecsCapture() {
  const state = window.__keagentSpatial;
  const { capture, shot } = state;
  try {
    await capture.encoder.flush();
    if (capture.error) throw capture.error;
    if (capture.chunkCount !== shot.frames)
      throw new Error("空间视频编码帧数不匹配");
    return capture.drain();
  } finally {
    if (capture.encoder.state !== "closed") capture.encoder.close();
    delete state.capture;
  }
}

function cleanupWebCodecsCapture() {
  const state = window.__keagentSpatial;
  if (!state?.capture) return;
  const { encoder } = state.capture;
  if (encoder.state !== "closed") encoder.close();
  state.capture.chunks.length = 0;
  delete state.capture;
}

module.exports = {
  prepareViewer,
  captureFrame,
  assertFrameVisible,
  startWebCodecsCapture,
  encodeWebCodecsBatch,
  finishWebCodecsCapture,
  cleanupWebCodecsCapture,
};

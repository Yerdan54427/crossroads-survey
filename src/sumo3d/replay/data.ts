// Replay 数据解码与校验（仅校验与解压，不加载任何资源）

export type Body = 'car' | 'van' | 'truck' | 'bus' | 'walk';

export type Dot = [number, number, number, number, number];

export type Replay = {
  format: 'sumo3d.replay';
  version: 1;
  network: string;
  bodies: [Body, number, number][];
  frames: [number, Dot[]][];
  signals: [number, string, string][];
  warnings: string[];
};

const FORMAT = 'sumo3d.replay';
const VERSION = 1;
const MAX_PAYLOAD_BYTES = 128 * 1024 * 1024; // 解压后 / 未压缩上限
const MAX_NETWORK_CHARS = 12 * 1024 * 1024;
const BODIES = new Set<string>(['car', 'van', 'truck', 'bus', 'walk']);
const DTD_PATTERN = /<!(DOCTYPE|ENTITY)\b/i;

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 读取数据流并限制总字节数。 */
async function readLimited(stream: ReadableStream<Uint8Array>, maxBytes: number, what: string): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) fail(`${what}超过上限 ${maxBytes} 字节`);
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('超过上限')) throw error;
    fail(`${what}读取失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** 将字节流解压为上限内的字节数组；`gzip` 时按 gzip 流式解压。 */
async function inflate(stream: ReturnType<Blob['stream']>, gzip: boolean): Promise<Uint8Array> {
  if (!gzip) return readLimited(stream, MAX_PAYLOAD_BYTES, '数据');
  if (typeof DecompressionStream === 'undefined') fail('当前环境不支持 DecompressionStream，无法解压 gzip 数据');
  let decompressed: ReadableStream<Uint8Array>;
  try {
    decompressed = stream.pipeThrough(new DecompressionStream('gzip'));
  } catch (error) {
    fail(`gzip 解压初始化失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return readLimited(decompressed, MAX_PAYLOAD_BYTES, '解压后数据');
}

function validateBody(item: unknown, index: number): [Body, number, number] {
  const where = `bodies[${index}]`;
  if (!Array.isArray(item) || item.length !== 3) fail(`${where} 必须是 [body, length, width] 三项数组`);
  const [body, length, width] = item as unknown[];
  if (typeof body !== 'string' || !BODIES.has(body)) fail(`${where} 的 body 必须是 car/van/truck/bus/walk 之一`);
  if (!isFiniteNumber(length) || length <= 0) fail(`${where} 的 length 必须是正数`);
  if (!isFiniteNumber(width) || width <= 0) fail(`${where} 的 width 必须是正数`);
  return [body as Body, length, width];
}

function validateDot(item: unknown, where: string, bodyCount: number): Dot {
  if (!Array.isArray(item) || item.length !== 5) fail(`${where} 必须是 [id, x, y, yaw, speed] 五项数组`);
  const [id, x, y, yaw, speed] = item as unknown[];
  if (typeof id !== 'number' || !Number.isInteger(id)) fail(`${where} 的对象序号必须是整数`);
  if (id < 0 || id >= bodyCount) fail(`${where} 的对象序号 ${id} 超出 bodies 范围`);
  if (!isFiniteNumber(x)) fail(`${where} 的 x 必须是有限数`);
  if (!isFiniteNumber(y)) fail(`${where} 的 y 必须是有限数`);
  if (!isFiniteNumber(yaw)) fail(`${where} 的 yaw 必须是有限数`);
  if (!isFiniteNumber(speed)) fail(`${where} 的 speed 必须是有限数`);
  if (speed < 0) fail(`${where} 的 speed 不能为负数`);
  return [id, x, y, yaw, speed];
}

function validateFrame(item: unknown, index: number, bodyCount: number): [number, Dot[]] {
  const where = `frames[${index}]`;
  if (!Array.isArray(item) || item.length !== 2) fail(`${where} 必须是 [时间, 点数组] 两项数组`);
  const [time, dots] = item as unknown[];
  if (!isFiniteNumber(time)) fail(`${where} 的仿真时间必须是有限数`);
  if (time < 0) fail(`${where} 的仿真时间不能为负数`);
  if (!Array.isArray(dots)) fail(`${where} 的点数组必须是数组`);
  const seen = new Set<number>();
  const out: Dot[] = [];
  for (let i = 0; i < dots.length; i++) {
    const dot = validateDot(dots[i], `${where}[${i}]`, bodyCount);
    if (seen.has(dot[0])) fail(`${where} 的对象序号 ${dot[0]} 重复`);
    seen.add(dot[0]);
    out.push(dot);
  }
  return [time, out];
}

function validateSignal(item: unknown, index: number): [number, string, string] {
  const where = `signals[${index}]`;
  if (!Array.isArray(item) || item.length !== 3) fail(`${where} 必须是 [时间, 控制器ID, state] 三项数组`);
  const [time, controller, state] = item as unknown[];
  if (!isFiniteNumber(time)) fail(`${where} 的仿真时间必须是有限数`);
  if (time < 0) fail(`${where} 的仿真时间不能为负数`);
  if (typeof controller !== 'string' || controller.length === 0) fail(`${where} 的控制器ID 必须是非空字符串`);
  if (typeof state !== 'string' || state.length === 0) fail(`${where} 的 state 必须是非空字符串`);
  return [time, controller, state];
}

function validateReplay(value: unknown, classic: boolean): Replay {
  if (!isRecord(value)) fail('回放数据必须是 JSON 对象');
  if (value.format !== FORMAT) fail(`format 必须为 "${FORMAT}"`);
  if (value.version !== VERSION) fail(`version 必须为 ${VERSION}`);

  const network = value.network;
  if (typeof network !== 'string') fail('network 必须是字符串');
  if (classic) {
    if (network.length !== 0) fail('classic 模式下 network 必须为空字符串');
  } else {
    if (network.trim().length === 0) fail('network 不能为空');
    if (network.length > MAX_NETWORK_CHARS) fail(`network 长度超过上限 ${MAX_NETWORK_CHARS} 字符`);
    if (DTD_PATTERN.test(network)) fail('network 不得包含 DTD（DOCTYPE/ENTITY）');
  }

  if (!Array.isArray(value.bodies)) fail('bodies 必须是数组');
  const bodies: [Body, number, number][] = [];
  for (let i = 0; i < value.bodies.length; i++) bodies.push(validateBody(value.bodies[i], i));

  if (!Array.isArray(value.frames)) fail('frames 必须是数组');
  const frames: [number, Dot[]][] = [];
  for (let i = 0; i < value.frames.length; i++) {
    const frame = validateFrame(value.frames[i], i, bodies.length);
    if (i > 0 && frame[0] <= frames[i - 1][0]) fail(`frames 时间必须严格升序：frames[${i}] 时间 ${frame[0]} 不大于上一帧 ${frames[i - 1][0]}`);
    frames.push(frame);
  }

  if (!Array.isArray(value.signals)) fail('signals 必须是数组');
  const signals: [number, string, string][] = [];
  for (let i = 0; i < value.signals.length; i++) {
    const signal = validateSignal(value.signals[i], i);
    if (i > 0 && signal[0] < signals[i - 1][0]) fail(`signals 时间必须非降序：signals[${i}] 时间 ${signal[0]} 小于上一条 ${signals[i - 1][0]}`);
    signals.push(signal);
  }

  // 同控制器时间严格递增；信号与轨迹各自起止时间互不约束
  const lastByController = new Map<string, { time: number; index: number }>();
  for (let i = 0; i < signals.length; i++) {
    const [time, controller] = signals[i];
    const prev = lastByController.get(controller);
    if (prev && time <= prev.time) {
      fail(`signals 同一控制器 ${controller} 的时间必须严格递增：signals[${i}] 时间 ${time} 不大于 signals[${prev.index}] 时间 ${prev.time}`);
    }
    lastByController.set(controller, { time, index: i });
  }

  if (!Array.isArray(value.warnings)) fail('warnings 必须是数组');
  const warnings: string[] = [];
  for (let i = 0; i < value.warnings.length; i++) {
    const warning = value.warnings[i];
    if (typeof warning !== 'string') fail(`warnings[${i}] 必须是字符串`);
    warnings.push(warning);
  }

  if (frames.length === 0 && signals.length === 0) fail('frames 与 signals 不能同时为空');

  return {
    format: FORMAT,
    version: VERSION,
    network,
    bodies,
    frames,
    signals,
    warnings,
  };
}

export async function decodeReplay(blob: Blob, classic = false): Promise<Replay> {
  if (!(blob instanceof Blob)) fail('decodeReplay 的参数必须是 Blob');
  const stream = blob.stream();
  const reader = stream.getReader();
  let first: Uint8Array;
  try {
    const { done, value } = await reader.read();
    first = done || !value ? new Uint8Array(0) : value;
  } finally {
    reader.releaseLock();
  }
  const gzip = first.byteLength >= 2 && first[0] === 0x1f && first[1] === 0x8b;
  const full = blob.stream();
  const bytes = await inflate(full, gzip);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    fail(`数据不是有效的 UTF-8 文本：${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    fail(`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return validateReplay(parsed, classic);
}

export async function decodeBase64(text: string, classic = false): Promise<Replay> {
  if (typeof text !== 'string') fail('decodeBase64 的参数必须是字符串');
  let binary: string;
  try {
    binary = atob(text.trim());
  } catch (error) {
    fail(`Base64 解码失败：${error instanceof Error ? error.message : String(error)}`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return decodeReplay(new Blob([bytes]), classic);
}

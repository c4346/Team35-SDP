/* =====================================================================
   Setup
   ===================================================================== */

const $ = (selector) => document.querySelector(selector);

const SAMPLE_RATE_HZ = 20;
const HISTORY_LENGTH = 30 * SAMPLE_RATE_HZ; // 30 s window of trace samples
const RAW_LINES_SHOWN = 8;
const STALE_AFTER_MS = 1000;
const SERIAL_BAUD_RATE = 115200;

// 270° arc used by every gauge.
const GAUGE_ARC = 'M30.72 140A80 80 0 1 1 169.28 140';

// Display channels. `hi` / `lo` are alarm thresholds; `decimals` is display precision.
// `view` picks how a channel is drawn:
//   (none)  270° dial                     'bar'   vertical bar with a latched peak marker
//   'gear'  big gear number + N–6 strip   'fuel'  horizontal E→F gradient bar
//   'tyre'  full-circle ring; every tyre channel shares one card, laid out like the car
//   'trace' full-width scrolling line chart
// `big: true` makes a dial or fuel gauge span two grid columns.
const CHANNELS = [
  { key: 'rpm', name: 'Engine speed',  unit: 'rpm', min: 0,  max: 12000, hi: 10500, decimals: 0, big: true },
  { key: 'spd', name: 'Vehicle speed', unit: 'mph', min: 0,  max: 80,               decimals: 0, big: true },
  { key: 'gear', name: 'Gear',         unit: '',    min: 0,  max: 6,                decimals: 0, view: 'gear' },
  { key: 'tfl', name: 'Front left',    unit: 'psi', min: 0,  max: 40,    lo: 22, hi: 36, decimals: 1, view: 'tyre', pos: 'FL' },
  { key: 'tfr', name: 'Front right',   unit: 'psi', min: 0,  max: 40,    lo: 22, hi: 36, decimals: 1, view: 'tyre', pos: 'FR' },
  { key: 'trl', name: 'Rear left',     unit: 'psi', min: 0,  max: 40,    lo: 22, hi: 36, decimals: 1, view: 'tyre', pos: 'RL' },
  { key: 'trr', name: 'Rear right',    unit: 'psi', min: 0,  max: 40,    lo: 22, hi: 36, decimals: 1, view: 'tyre', pos: 'RR' },
  { key: 'thr', name: 'Throttle',      unit: '%',   min: 0,  max: 100,              decimals: 0 },
  { key: 'brk', name: 'Brake pressure', unit: 'psi', min: 0, max: 1200,             decimals: 0, view: 'bar' },
  { key: 'fuel', name: 'Fuel level',   unit: '%',   min: 0,  max: 100,   lo: 15,    decimals: 0, view: 'fuel', big: true },
  { key: 'clt', name: 'Coolant temp',  unit: '°C',  min: 40, max: 130,   hi: 105,   decimals: 0, view: 'trace' },
  { key: 'bat', name: 'Battery',       unit: 'V',   min: 10, max: 14.6,  lo: 11.5,  decimals: 1 },
  { key: 'oil', name: 'Oil pressure',  unit: 'psi', min: 0,  max: 90,    lo: 15,    decimals: 0 },
];

for (const ch of CHANNELS) {
  ch.value = 0;
  ch.history = [];
  ch.peak = null;                    // highest value since the page was opened
}

const SIGNAL_MAP = JSON.parse($('#channel-file').textContent);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmt = (ch, v) => v.toFixed(ch.decimals);

/** Returns 'bad', 'warn', or '' for a channel value. */
function statusOf(ch, v) {
  const overHi = ch.hi != null && v >= ch.hi;
  const underLo = ch.lo != null && v <= ch.lo;
  if (overHi || underLo) return 'bad';

  const nearHi = ch.hi != null && v >= ch.hi * 0.93;
  const nearLo = ch.lo != null && v <= ch.lo * 1.1;
  if (nearHi || nearLo) return 'warn';

  return '';
}

const statusColor = (s) => (s === 'bad' ? 'var(--bad)' : s === 'warn' ? 'var(--warn)' : 'var(--ok)');

/* =====================================================================
   Build the DOM: cards in channel order, then full-width traces
   ===================================================================== */

const byView = (view) => CHANNELS.filter((ch) => (ch.view ?? 'dial') === view);
const DIAL_CHANNELS = byView('dial');
const BAR_CHANNELS = byView('bar');
const GEAR_CHANNELS = byView('gear');
const FUEL_CHANNELS = byView('fuel');
const TYRE_CHANNELS = byView('tyre');
const TRACE_CHANNELS = byView('trace');

const gearLabel = (g) => (Math.round(g) === 0 ? 'N' : String(Math.round(g)));

// Arc fill colour runs green → amber → red from the left end of the dial to the right.
// Channels that only alarm when LOW (battery, oil) are reversed so red is always the danger end.
const ARC_STOPS = ['var(--ok)', 'var(--mid)', 'var(--warn)', 'var(--bad)'];
const gradientStops = (ch) => (ch.lo != null && ch.hi == null ? [...ARC_STOPS].reverse() : ARC_STOPS);

const arcGradient = (ch) => {
  const stops = gradientStops(ch);
  return `
    <linearGradient id="grad-${ch.key}" gradientUnits="userSpaceOnUse" x1="20" y1="0" x2="180" y2="0">
      ${stops.map((c, i) => `<stop offset="${i / (stops.length - 1)}" style="stop-color:${c}"/>`).join('')}
    </linearGradient>`;
};

const dialCard = (ch) => `
  <div class="card${ch.big ? ' big' : ''}">
    <h3>${ch.name}</h3>
    <svg class="gauge" id="gauge-${ch.key}" viewBox="0 0 200 170">
      <path class="track" pathLength="100" d="${GAUGE_ARC}"/>
      <defs>${arcGradient(ch)}</defs>
      <path class="fill"  pathLength="100" d="${GAUGE_ARC}" stroke-dasharray="0 100" stroke="url(#grad-${ch.key})"/>
      <text class="value" x="100" y="112">0</text>
      <text class="unit"  x="100" y="132">${ch.unit}</text>
      <text class="limit" x="36"  y="162">${ch.min}</text>
      <text class="limit" x="164" y="162">${ch.max}</text>
    </svg>
  </div>`;

const barCard = (ch) => `
  <div class="card bar-card">
    <h3>${ch.name}</h3>
    <div class="bar" id="bar-${ch.key}">
      <div class="bar-scale"><span>${ch.max}</span><span>${ch.max / 2}</span><span>${ch.min}</span></div>
      <div class="bar-track">
        <div class="bar-fill"></div>
        <div class="bar-peak"></div>
      </div>
      <div class="bar-readout">
        <b class="bar-value">0</b>
        <span>${ch.unit}</span>
        <small class="bar-peak-label">peak 0</small>
      </div>
    </div>
  </div>`;

const gearCard = (ch) => `
  <div class="card gear-card" id="gear-${ch.key}">
    <h3>${ch.name}</h3>
    <b class="gear-value">N</b>
    <div class="gear-strip">
      ${Array.from({ length: ch.max + 1 }, (_, g) => `<span>${gearLabel(g)}</span>`).join('')}
    </div>
  </div>`;

const fuelCard = (ch) => `
  <div class="card fuel-card${ch.big ? ' big' : ''}" id="fuel-${ch.key}">
    <h3>${ch.name}</h3>
    <b class="fuel-value">0<small>${ch.unit}</small></b>
    <div class="fuel-bar" style="--grad: linear-gradient(90deg, ${gradientStops(ch).join(', ')})"></div>
    <div class="fuel-scale"><span>E</span><span>½</span><span>F</span></div>
  </div>`;

// Full 360° ring, starting at 12 o'clock and filling clockwise. The ring itself is a CSS
// conic gradient (green → red around the circle) on .ring-band; the SVG only holds the text.
const tyreRing = (ch) => `
  <div class="ring" id="ring-${ch.key}" aria-label="${ch.name} tyre pressure">
    <div class="ring-band"></div>
    <svg viewBox="0 0 120 120">
      <text class="pos"   x="60" y="44">${ch.pos}</text>
      <text class="value" x="60" y="72">0</text>
      <text class="unit"  x="60" y="88">${ch.unit}</text>
    </svg>
  </div>`;

const tyreCard = (tyres) => `
  <div class="card tyre-card big">
    <h3>Tyre pressure</h3>
    <div class="tyre-front">▲ Front</div>
    <div class="tyre-grid">${tyres.map(tyreRing).join('')}</div>
  </div>`;

const traceCard = (ch) => `
  <div class="card trace-card">
    <div class="trace-head">
      <h3>${ch.name} <span class="trace-span">· last ${HISTORY_LENGTH / SAMPLE_RATE_HZ} s</span></h3>
      <b id="trace-value-${ch.key}"></b>
    </div>
    <canvas id="trace-canvas-${ch.key}"></canvas>
  </div>`;

const CARD_BUILDERS = { dial: dialCard, bar: barCard, gear: gearCard, fuel: fuelCard };

$('#gauge-grid').innerHTML =
  CHANNELS.map((ch) => {
    const view = ch.view ?? 'dial';
    if (view === 'tyre') return ch === TYRE_CHANNELS[0] ? tyreCard(TYRE_CHANNELS) : '';
    return CARD_BUILDERS[view]?.(ch) ?? '';
  }).join('') + TRACE_CHANNELS.map(traceCard).join('');

/* =====================================================================
   Real side — COBS + CRC-16 binary telemetry decoder & Web Serial reader
   ===================================================================== */

const link = {
  mode: 'demo', // 'demo' | 'live'
  dropped: false,
  frames: 0,
  framesLastSecond: 0,
  rate: 0,
  crcErrors: 0,
  missed: 0,
  lastSeq: null,
  lastFrameAt: performance.now(),
};

const rawLines = [];

function pushRawLog(line) {
  const rawFeed = $('#raw-feed');
  if (!rawFeed) return;
  rawLines.push(line);
  if (rawLines.length > RAW_LINES_SHOWN) rawLines.shift();
  rawFeed.textContent = rawLines.join('\n');
}

function resetTelemetry() {
  for (const ch of CHANNELS) {
    ch.value = 0;
    ch.history.length = 0;
    ch.peak = null;
  }
  link.frames = 0;
  link.framesLastSecond = 0;
  link.rate = 0;
  link.crcErrors = 0;
  link.missed = 0;
  link.lastSeq = null;
  link.lastFrameAt = 0;
  rawLines.length = 0;
  const rawFeed = $('#raw-feed');
  if (rawFeed) rawFeed.textContent = '';
}

/** Store decoded values into channels. */
function feed(values) {
  for (const ch of CHANNELS) {
    const v = values[ch.key];
    if (v == null) continue;

    ch.value = v;
    ch.history.push(v);
    if (ch.history.length > HISTORY_LENGTH) ch.history.shift();
    ch.peak = ch.peak == null ? v : Math.max(ch.peak, v);
  }
  link.frames++;
  link.lastFrameAt = performance.now();
}

/** Decode one CAN frame (numeric ID + Uint8Array payload) using SIGNAL_MAP. */
function decodeFrameBytes(id, bytes) {
  const signals = SIGNAL_MAP['0x' + id.toString(16)];
  if (!signals) return null;

  const out = {};
  for (const sig of signals) {
    if (sig.start + sig.bytes > bytes.length) continue;
    // Little-endian unsigned read
    let raw = 0;
    for (let i = sig.bytes - 1; i >= 0; i--) raw = raw * 256 + bytes[sig.start + i];

    if (sig.signed && raw >= 2 ** (8 * sig.bytes - 1)) raw -= 2 ** (8 * sig.bytes);

    out[sig.name] = raw * sig.scale + sig.offset;
  }
  return out;
}

/** Compute CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF). */
function crc16Ccitt(bytes, len) {
  let crc = 0xFFFF;
  for (let i = 0; i < len; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return crc;
}

/** Decode a COBS-encoded frame (without trailing 0x00 delimiter), or null if malformed. */
function cobsDecode(src) {
  const out = [];
  let idx = 0;
  while (idx < src.length) {
    const code = src[idx++];
    if (code === 0) return null;
    const copyLen = code - 1;
    if (idx + copyLen > src.length) return null;
    for (let i = 0; i < copyLen; i++) out.push(src[idx++]);
    if (code < 0xFF && idx < src.length) out.push(0);
  }
  return new Uint8Array(out);
}

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Decode one COBS-stripped frame: [seq(1), ts_ms(4), can_id(2), dlc(1), data(0..8), crc16(2)]. */
function onBinaryFrame(frameBytes) {
  if (frameBytes.length === 0 || link.dropped) return;

  const raw = cobsDecode(frameBytes);
  if (!raw || raw.length < 10) {
    link.crcErrors++;
    return;
  }

  const dlc = raw[7];
  if (dlc > 8 || raw.length !== 10 + dlc) {
    link.crcErrors++;
    return;
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const expectedCrc = view.getUint16(8 + dlc, true);
  if (crc16Ccitt(raw, 8 + dlc) !== expectedCrc) {
    link.crcErrors++;
    return;
  }

  const seq = raw[0];
  const tsMs = view.getUint32(1, true);
  const id = view.getUint16(5, true);

  if (link.lastSeq !== null) {
    const gap = (seq - link.lastSeq - 1) & 0xFF;
    if (gap > 0) link.missed += gap;
  }
  link.lastSeq = seq;

  const payload = raw.subarray(8, 8 + dlc);
  pushRawLog(`t=${tsMs} seq=${seq} id=0x${id.toString(16)} d=${toHex(payload)}`);

  const values = decodeFrameBytes(id, payload);
  if (values) feed(values);
}

/* =====================================================================
   Web Serial transport (connects directly to Rx ESP32 USB-CDC)
   ===================================================================== */

const serialState = {
  port: null,
  reader: null,
  reading: false,
};

function updateModeButtons() {
  const serialBtn = $('#serial-btn');
  const modeBtn = $('#mode-btn');
  if (!('serial' in navigator)) {
    serialBtn.disabled = true;
    serialBtn.textContent = 'USB unsupported';
    serialBtn.title = 'Web Serial requires Chrome or Edge over http://localhost or https://';
  } else {
    serialBtn.disabled = false;
    serialBtn.textContent = serialState.port ? 'Disconnect USB' : 'Connect USB';
    serialBtn.title = '';
  }
  modeBtn.textContent = link.mode === 'live' ? 'Mode: Live USB' : 'Mode: Demo';
}

async function disconnectSerial() {
  serialState.reading = false;
  if (serialState.reader) {
    try { await serialState.reader.cancel(); } catch {}
    try { serialState.reader.releaseLock(); } catch {}
    serialState.reader = null;
  }
  if (serialState.port) {
    try { await serialState.port.close(); } catch {}
    serialState.port = null;
  }
  updateModeButtons();
}

async function readSerialLoop(port) {
  serialState.reading = true;
  let rxBuf = [];
  let synced = false; // Discard initial partial bytes until first 0x00 frame delimiter

  while (serialState.reading && port.readable) {
    const reader = port.readable.getReader();
    serialState.reader = reader;
    try {
      while (serialState.reading) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;

        for (let i = 0; i < value.length; i++) {
          const b = value[i];
          if (b === 0x00) {
            if (synced && rxBuf.length > 0) {
              onBinaryFrame(new Uint8Array(rxBuf));
            }
            synced = true;
            rxBuf.length = 0;
          } else if (synced) {
            rxBuf.push(b);
            if (rxBuf.length > 64) {
              // Guard against runaway frame without delimiter
              rxBuf.length = 0;
              link.crcErrors++;
            }
          }
        }
      }
    } catch (err) {
      if (serialState.reading) console.warn('Serial read error:', err);
      break;
    } finally {
      try { reader.releaseLock(); } catch {}
      if (serialState.reader === reader) serialState.reader = null;
    }
  }

  await disconnectSerial();
}

async function connectSerial() {
  if (!('serial' in navigator)) return;
  try {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: SERIAL_BAUD_RATE });

    serialState.port = port;
    link.mode = 'live';
    resetTelemetry();
    updateModeButtons();

    port.addEventListener('disconnect', () => {
      if (serialState.port === port) disconnectSerial();
    });

    readSerialLoop(port);
  } catch (err) {
    if (err?.name !== 'NotFoundError') console.warn('Serial open failed:', err);
    await disconnectSerial();
  }
}

/* =====================================================================
   Demo side — simulated CAN traffic when not connected to live hardware
   ===================================================================== */

const sim = { t: 0, throttle: 0, speed: 0, seq: 0, bad: 0, missed: 0 };

const u16le = (v) => {
  v = Math.max(0, Math.round(v));
  return [v & 255, (v >> 8) & 255];
};

/** Emit one simulated CAN frame, mimicking occasional CRC/missed faults. */
function emitSimFrame(id, bytes) {
  const r = Math.random();
  if (r < 0.004) { link.crcErrors++; return; }
  if (r < 0.007) { link.missed++; sim.seq++; return; }

  sim.seq = (sim.seq + 1) & 0xFF;
  const payload = new Uint8Array(bytes);
  pushRawLog(`t=${Math.round(performance.now())} seq=${sim.seq} id=0x${id.toString(16)} d=${toHex(payload)}`);
  const values = decodeFrameBytes(id, payload);
  if (values) feed(values);
}

function fakeTick() {
  const dt = 1 / SAMPLE_RATE_HZ;
  sim.t += dt;
  const t = sim.t;

  const pedal = 55 + 48 * Math.sin(t * 0.9) + 14 * Math.sin(t * 3.1);
  sim.throttle = clamp(pedal, 0, 100);
  const brake = pedal < 10 ? clamp((10 - pedal) * 60 + Math.random() * 25, 0, 1200) : 0;
  const stepScale = dt / 0.05;
  sim.speed += (8 + sim.throttle * 0.62 - sim.speed) * 0.04 * stepScale;
  sim.speed = Math.max(0, sim.speed - brake * 0.0004 * stepScale);

  // Gear from road speed: N when stopped, then up-shift points in mph.
  const gear = sim.speed < 1 ? 0 : 1 + [12, 22, 34, 46, 60].filter((s) => sim.speed >= s).length;

  // Fuel burns with throttle; small random slosh on top.
  sim.fuel = Math.max(0, (sim.fuel ?? 85) - (0.002 + sim.throttle * 0.00006) * stepScale);
  const fuel = clamp(sim.fuel + (Math.random() - 0.5) * 0.8, 0, 100);

  // Tyres warm up a little; rear-right has a slow leak so the alarm shows.
  const warm = Math.min(3, t * 0.01);
  const tyre = (base, leak) => clamp(base + warm - t * leak + (Math.random() - 0.5) * 0.2, 0, 40);
  const tyres = [tyre(28, 0), tyre(28.4, 0), tyre(27.6, 0), tyre(28, 0.012)];

  const baseRpm = 1800 + sim.speed * 112;
  const rpm     = baseRpm + sim.throttle * 14 + Math.random() * 80;
  const coolant = 82 + Math.min(30, t * 0.03) + sim.throttle * 0.05 + Math.random() * 0.4;
  const battery = 13.6 - sim.throttle * 0.012 + Math.random() * 0.04;
  const oil     = 20 + baseRpm * 0.0055 + Math.random() * 1.5;

  emitSimFrame(0x100, [...u16le(rpm), ...u16le(sim.speed * 10), Math.round(sim.throttle), ...u16le(brake), gear]);
  emitSimFrame(0x101, [...u16le((coolant + 40) * 10), ...u16le(battery * 1000), ...u16le(oil * 10)]);
  emitSimFrame(0x102, [Math.round(fuel * 2), ...tyres.map((p) => Math.round(p * 5))]);
}

setInterval(() => {
  if (link.mode === 'demo' && !link.dropped) fakeTick();
}, 1000 / SAMPLE_RATE_HZ);

setInterval(() => {
  link.rate = link.frames - link.framesLastSecond;
  link.framesLastSecond = link.frames;
}, 1000);

/* =====================================================================
   Rendering
   ===================================================================== */

function drawDials() {
  for (const ch of DIAL_CHANNELS) {
    const svg = $('#gauge-' + ch.key);
    const pct = clamp((ch.value - ch.min) / (ch.max - ch.min), 0, 1);

    svg.querySelector('.fill').setAttribute('stroke-dasharray', `${pct * 100} 100`);
    svg.querySelector('.value').textContent = fmt(ch, ch.value);
    svg.setAttribute('class', 'gauge ' + statusOf(ch, ch.value));
  }

  for (const ch of BAR_CHANNELS) {
    const bar = $('#bar-' + ch.key);
    const pct = (v) => clamp((v - ch.min) / (ch.max - ch.min), 0, 1);
    const peak = ch.peak ?? ch.min;

    bar.querySelector('.bar-fill').style.transform = `scaleY(${pct(ch.value)})`;
    bar.querySelector('.bar-peak').style.bottom = `${pct(peak) * 100}%`;
    bar.querySelector('.bar-peak').style.opacity = peak > ch.min ? 1 : 0;
    bar.querySelector('.bar-value').textContent = fmt(ch, ch.value);
    bar.querySelector('.bar-peak-label').textContent = 'peak ' + fmt(ch, peak);
  }

  for (const ch of GEAR_CHANNELS) {
    const card = $('#gear-' + ch.key);
    const g = clamp(Math.round(ch.value), ch.min, ch.max);
    card.querySelector('.gear-value').textContent = gearLabel(g);
    [...card.querySelector('.gear-strip').children].forEach((cell, i) => {
      cell.className = i === g ? 'on' : '';
    });
  }

  for (const ch of FUEL_CHANNELS) {
    const card = $('#fuel-' + ch.key);
    const pct = clamp((ch.value - ch.min) / (ch.max - ch.min), 0, 1);
    card.classList.toggle('warn', statusOf(ch, ch.value) === 'warn');
    card.classList.toggle('bad', statusOf(ch, ch.value) === 'bad');
    card.querySelector('.fuel-value').firstChild.textContent = fmt(ch, ch.value);
    card.querySelector('.fuel-bar').style.setProperty('--p', pct);
  }

  for (const ch of TYRE_CHANNELS) {
    const ring = $('#ring-' + ch.key);
    const pct = clamp((ch.value - ch.min) / (ch.max - ch.min), 0, 1);
    ring.style.setProperty('--p', pct);
    ring.querySelector('.value').textContent = fmt(ch, ch.value);
    ring.className = 'ring ' + statusOf(ch, ch.value);
  }

  // Shift light: starts at 6500 rpm, one segment per 450 rpm.
  const lit = clamp(Math.round((CHANNELS[0].value - 6500) / 450), 0, 10);
  [...$('#shift-light').children].forEach((seg, i) => {
    seg.className = i >= lit ? '' : i < 5 ? 'on' : i < 8 ? 'hot' : 'max';
  });
}

function drawTraces() {
  const css = getComputedStyle(document.documentElement);
  const dpr = devicePixelRatio || 1;

  for (const ch of TRACE_CHANNELS) {
    const canvas = $('#trace-canvas-' + ch.key);
    const W = Math.round(canvas.clientWidth * dpr);
    const H = Math.round(canvas.clientHeight * dpr);
    if (!W || !H) continue;
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    const yOf = (v) => H - ((v - ch.min) / (ch.max - ch.min)) * H * 0.9 - H * 0.05;

    // Grid lines
    ctx.strokeStyle = css.getPropertyValue('--grid');
    ctx.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      ctx.beginPath();
      ctx.moveTo(0, (H * k) / 4);
      ctx.lineTo(W, (H * k) / 4);
      ctx.stroke();
    }

    // Dashed alarm thresholds
    ctx.strokeStyle = css.getPropertyValue('--bad');
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    for (const limit of [ch.hi, ch.lo]) {
      if (limit == null) continue;
      ctx.beginPath();
      ctx.moveTo(0, yOf(limit));
      ctx.lineTo(W, yOf(limit));
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Signal line, right-aligned so the newest sample is at the right edge.
    // Whatever is past a dashed alarm line is drawn red; the rest is green.
    const hist = ch.history;
    const status = statusOf(ch, ch.value);
    ctx.lineWidth = 2 * dpr;
    const linePath = new Path2D();
    hist.forEach((v, j) => {
      const x = W - ((hist.length - 1 - j) / (HISTORY_LENGTH - 1)) * W;
      j ? linePath.lineTo(x, yOf(v)) : linePath.moveTo(x, yOf(v));
    });

    // Bands of the canvas, top to bottom, with the colour the line takes inside each.
    const hiY = ch.hi != null ? yOf(ch.hi) : 0;
    const loY = ch.lo != null ? yOf(ch.lo) : H;
    const bands = [
      [0, hiY, '--bad'],              // above the high limit
      [hiY, loY, '--ok'],             // inside the limits
      [loY, H, '--bad'],              // below the low limit
    ];
    for (const [top, bottom, color] of bands) {
      if (bottom <= top) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, W, bottom - top);
      ctx.clip();
      ctx.strokeStyle = css.getPropertyValue(color);
      ctx.stroke(linePath);
      ctx.restore();
    }

    const label = $('#trace-value-' + ch.key);
    label.textContent = `${fmt(ch, ch.value)} ${ch.unit}`;
    label.style.color = status ? statusColor(status) : '';
  }
}

function drawStatusBar() {
  const age = link.lastFrameAt ? performance.now() - link.lastFrameAt : STALE_AFTER_MS + 1;
  const stale = age > STALE_AFTER_MS;

  $('#main').classList.toggle('stale', stale);
  $('#link-dot').style.background = stale ? 'var(--bad)' : 'var(--ok)';
  $('#link-label').textContent = stale ? 'No data' : link.mode === 'live' ? 'Live' : 'Demo';
  $('#frame-rate').textContent = `${link.rate} frames/s`;
  //$('#error-count').textContent = `${link.crcErrors} CRC errors, ${link.missed} missed`;
  $('#error-count').textContent = `${link.missed} missed`;
  $('#data-age').textContent = link.lastFrameAt ? `${Math.round(age)} ms old` : '—';
}

setInterval(() => {
  drawStatusBar();
  drawDials();
  drawTraces();
}, 50);

/* =====================================================================
   Controls
   ===================================================================== */

$('#serial-btn').onclick = () => {
  if (serialState.port) {
    disconnectSerial();
  } else {
    connectSerial();
  }
};

$('#mode-btn').onclick = async () => {
  if (link.mode === 'live') {
    await disconnectSerial();
    link.mode = 'demo';
    resetTelemetry();
    link.lastFrameAt = performance.now();
  } else {
    link.mode = 'live';
    resetTelemetry();
  }
  updateModeButtons();
};

$('#drop-link').onclick = () => {
  link.dropped = !link.dropped;
  $('#drop-link').textContent = link.dropped ? 'Restore link' : 'Drop link';
};

updateModeButtons();

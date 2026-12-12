/**
 * Stand-in for sd-cli.exe in tests (docs/ai-studio.md, 개발·테스트). Takes the same arguments, prints the same kind of
 * log and writes a warm-tinted copy of the input PNG, so a result keeps the input's geometry but not its colours.
 * The word SLOWTEST in the prompt makes it take about 5 seconds.
 */
import { Buffer } from 'node:buffer'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { crc32, deflateSync, inflateSync } from 'node:zlib'

const out = text => process.stdout.write(text)
const fail = text => { process.stderr.write(`[E] ${text} --- main.cpp:700\n`); process.exit(1) }

const args = process.argv.slice(2), options = {}
const known = ['--diffusion-model', '--llm', '--vae', '-r', '-p', '-W', '-H', '--steps', '--cfg-scale', '--seed', '-o']
for (let i = 0; i < args.length; i += 2) {
  if (!known.includes(args[i]) || args[i + 1] === undefined) fail(`error: unknown argument: ${args[i]}`)
  options[args[i]] = args[i + 1]
}
for (const name of known) if (options[name] === undefined) fail(`error: the following arguments are required: ${name}`)
for (const name of ['--diffusion-model', '--llm', '--vae', '-r']) if (!existsSync(options[name])) fail(`failed to open '${options[name]}'`)
const width = Number(options['-W']), height = Number(options['-H']), steps = Number(options['--steps'])
const pause = options['-p'].includes('SLOWTEST') ? 1000 : 10

/** 8-bit RGB/RGBA, not interlaced: what canvases and pngjs write. */
function decode(png) {
  const size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }, channels = { 2: 3, 6: 4 }[png[25]]
  if (png[24] !== 8 || !channels || png[28] !== 0) fail('unsupported PNG')
  const parts = []
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at)
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = size.width * channels, pixels = Buffer.alloc(stride * size.height)
  for (let y = 0; y < size.height; y++) {
    const filter = raw[y * (stride + 1)], row = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[row + x - channels] : 0, b = y ? pixels[row + x - stride] : 0, c = x >= channels && y ? pixels[row + x - stride - channels] : 0
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
      pixels[row + x] = raw[y * (stride + 1) + 1 + x] + guess
    }
  }
  return { ...size, channels, pixels }
}
function encode(size, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), length = Buffer.alloc(4), crc = Buffer.alloc(4)
    length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size.width, 0); header.writeUInt32BE(size.height, 4); header.set([8, 2, 0, 0, 0], 8)
  const stride = size.width * 3, raw = Buffer.alloc((stride + 1) * size.height)
  for (let y = 0; y < size.height; y++) rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('tEXt', Buffer.from(`parameters\0${options['-p']}`)), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const bar = (done, total, speed) => `\r  |${'='.repeat(Math.round(done / total * 50)).padEnd(50)}| ${done}/${total} - ${speed}\x1b[K`

out('[V] version: stable-diffusion.cpp (fake engine for tests) --- main.cpp:607\n')
out(`[I] loading 108/251 tensors from ${options['--vae']} --- model_loader.cpp:1226\n\n`)
out(bar(2, 4, '326.68MB/s')); await delay(pause / 2); out(bar(4, 4, '326.68MB/s') + '\n\n')
out('[I] loading tensors completed, taking 0.20s --- model_loader.cpp:1490\n')
const input = decode(readFileSync(options['-r']))
if (input.width !== width || input.height !== height) fail('reference image size mismatch')
out(`[I] sampling started: method=euler, steps=${steps} --- sampling.cpp:59\n\n`)
out(bar(149, 149, '  3.81GB/s') + '\n\n')
for (let step = 1; step <= steps; step++) { await delay(pause); out(bar(step, steps, '  1.99it/s')) }
out('\n\n[I] sample completed in 2.94 s --- executor.cpp:249\n')
await delay(pause / 2)
const tint = [255, 176, 96], rgb = Buffer.alloc(width * height * 3)
for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round(input.pixels[i * input.channels + c] * 0.7 + tint[c] * 0.3)
writeFileSync(options['-o'], encode({ width, height }, rgb))
out(`[I] save result image 0 to '${options['-o']}' (success) --- main.cpp:481\n`)

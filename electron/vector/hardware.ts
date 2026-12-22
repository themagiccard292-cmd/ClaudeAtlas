import { execFile } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { arch, cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { GpuInfo, HardwareInfo } from './types'

const exec = promisify(execFile)
const MIB = 2 ** 20
const cell = (v: string | undefined) => { const n = Number(v?.trim() || NaN); return Number.isFinite(n) ? n : undefined }

/** NVIDIA's own tool, installed with every NVIDIA driver on Windows and Linux. */
async function nvidia(): Promise<GpuInfo[]> {
  const { stdout } = await exec('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true })
  return stdout.trim().split('\n').filter(Boolean).map((line) => {
    const c = line.split(',')
    const total = cell(c[1]), used = cell(c[2])
    return { name: c[0].trim(), total: total && total * MIB, used: used === undefined ? undefined : used * MIB, usage: cell(c[3]), temperature: cell(c[4]) }
  })
}

/** AMD on Linux: the driver publishes its counters as files. */
export async function amdLinux(root = '/sys/class/drm'): Promise<GpuInfo[]> {
  const read = async (p: string) => (await readFile(p, 'utf8').catch(() => '')).trim()
  const out: GpuInfo[] = []
  for (const card of (await readdir(root)).filter((n) => /^card\d+$/.test(n))) {
    const at = join(root, card, 'device')
    if (await read(join(at, 'vendor')) !== '0x1002') continue
    out.push({ name: await read(join(at, 'product_name')) || 'AMD graphics', total: cell(await read(join(at, 'mem_info_vram_total'))), used: cell(await read(join(at, 'mem_info_vram_used'))), usage: cell(await read(join(at, 'gpu_busy_percent'))) })
  }
  return out
}

/** Windows without NVIDIA: the card's name and memory from the driver's registry entry, live numbers from Windows' own performance counters. */
const WINDOWS = `$ErrorActionPreference='SilentlyContinue'
$c=Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | ? {$_.'HardwareInformation.qwMemorySize'} | sort 'HardwareInformation.qwMemorySize' -Descending | select -First 1
$m=(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | measure DedicatedUsage -Maximum).Maximum
$u=(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | ? {$_.Name -match 'engtype_(3D|Compute)'} | group {$_.Name -replace '^pid_\\d+_',''} | % {($_.Group | measure UtilizationPercentage -Sum).Sum} | measure -Maximum).Maximum
@{name=$c.DriverDesc;total=$c.'HardwareInformation.qwMemorySize';used=$m;usage=$u} | ConvertTo-Json -Compress`
async function windows(): Promise<GpuInfo[]> {
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS], { timeout: 9000, windowsHide: true })
  const v = JSON.parse(stdout) as { name?: string; total?: number; used?: number; usage?: number }
  return v.name ? [{ name: v.name, total: v.total ?? undefined, used: v.used ?? undefined, usage: typeof v.usage === 'number' ? Math.min(100, v.usage) : undefined }] : []
}

export class Hardware {
  private cpu?: { idle: number; total: number }
  private last?: { at: number; gpus: GpuInfo[] }
  private asking?: Promise<GpuInfo[]>

  /** What each graphics card reports. A number the driver doesn't give stays undefined: it is never estimated. */
  async gpus(maxAge = 4000): Promise<GpuInfo[]> {
    if (this.last && Date.now() - this.last.at < maxAge) return this.last.gpus
    return this.asking ??= (async () => {
      let gpus = await nvidia().catch(() => [] as GpuInfo[])
      if (!gpus.length && process.platform === 'linux') gpus = await amdLinux().catch(() => [])
      if (!gpus.length && process.platform === 'win32') gpus = await windows().catch(() => [])
      this.last = { at: Date.now(), gpus }
      return gpus
    })().finally(() => { this.asking = undefined })
  }

  async memory(): Promise<{ ram: number; vram: number }> {
    const gpus = await this.gpus(600_000)
    return { ram: totalmem(), vram: gpus.reduce((n, g) => n + (g.total ?? 0), 0) }
  }

  async info(gpuReady: boolean): Promise<HardwareInfo> {
    const cores = cpus()
    const now = cores.reduce((s, c) => ({ idle: s.idle + c.times.idle, total: s.total + Object.values(c.times).reduce((n, ms) => n + ms, 0) }), { idle: 0, total: 0 })
    const span = this.cpu ? now.total - this.cpu.total : 0
    const cpuUsage = this.cpu && span > 0 ? Math.max(0, Math.min(100, 100 * (1 - (now.idle - this.cpu.idle) / span))) : undefined
    this.cpu = now
    return { cpu: cores[0]?.model.trim() || 'Processor', threads: cores.length, arch: arch(), ram: totalmem(), free: freemem(), cpuUsage, gpus: await this.gpus(), gpuReady }
  }
}

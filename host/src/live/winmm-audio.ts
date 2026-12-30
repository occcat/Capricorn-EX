import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";

export function computePcm16AudioLevel(pcmBytes: Buffer): number {
  const sampleCount = Math.floor(pcmBytes.length / 2);
  if (sampleCount === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = pcmBytes.readInt16LE(i * 2) / 32768;
    sumSquares += sample * sample;
  }
  const rms = Math.sqrt(sumSquares / sampleCount);
  return Math.min(1, Number((rms * 3.2).toFixed(3)));
}

const POWERSHELL_WINMM_BRIDGE_CS = `
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public class CapricornWinMmBridge {
  [StructLayout(LayoutKind.Sequential)]
  public struct WAVEFORMATEX {
    public ushort wFormatTag;
    public ushort nChannels;
    public uint nSamplesPerSec;
    public uint nAvgBytesPerSec;
    public ushort nBlockAlign;
    public ushort wBitsPerSample;
    public ushort cbSize;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct WAVEHDR {
    public IntPtr lpData;
    public uint dwBufferLength;
    public uint dwBytesRecorded;
    public IntPtr dwUser;
    public uint dwFlags;
    public uint dwLoops;
    public IntPtr lpNext;
    public IntPtr reserved;
  }

  public delegate void WaveCallback(IntPtr hvr, uint uMsg, IntPtr dwInstance, IntPtr dwParam1, IntPtr dwParam2);

  [DllImport("winmm.dll")] public static extern int waveInOpen(out IntPtr hWaveIn, int uDeviceID, ref WAVEFORMATEX lpFormat, WaveCallback dwCallback, IntPtr dwInstance, int dwFlags);
  [DllImport("winmm.dll")] public static extern int waveInPrepareHeader(IntPtr hWaveIn, IntPtr lpWaveInHdr, int uSize);
  [DllImport("winmm.dll")] public static extern int waveInAddBuffer(IntPtr hWaveIn, IntPtr lpWaveInHdr, int uSize);
  [DllImport("winmm.dll")] public static extern int waveInStart(IntPtr hWaveIn);
  [DllImport("winmm.dll")] public static extern int waveInStop(IntPtr hWaveIn);
  [DllImport("winmm.dll")] public static extern int waveInClose(IntPtr hWaveIn);

  [DllImport("winmm.dll")] public static extern int waveOutOpen(out IntPtr hWaveOut, int uDeviceID, ref WAVEFORMATEX lpFormat, IntPtr dwCallback, IntPtr dwInstance, int dwFlags);
  [DllImport("winmm.dll")] public static extern int waveOutPrepareHeader(IntPtr hWaveOut, IntPtr lpWaveOutHdr, int uSize);
  [DllImport("winmm.dll")] public static extern int waveOutWrite(IntPtr hWaveOut, IntPtr lpWaveOutHdr, int uSize);
  [DllImport("winmm.dll")] public static extern int waveOutReset(IntPtr hWaveOut);
  [DllImport("winmm.dll")] public static extern int waveOutClose(IntPtr hWaveOut);

  [DllImport("winmm.dll")] public static extern int waveOutUnprepareHeader(IntPtr device, IntPtr header, int size);
  [DllImport("winmm.dll")] public static extern int waveInUnprepareHeader(IntPtr device, IntPtr header, int size);
  [DllImport("winmm.dll")] public static extern int waveInReset(IntPtr device);
  private static readonly Queue<IntPtr> playing = new Queue<IntPtr>();
  private static readonly List<IntPtr> recording = new List<IntPtr>();
  private static int queuedBytes;

  private static void FreeBuffer(IntPtr ptr) {
    Marshal.FreeHGlobal(Marshal.PtrToStructure<WAVEHDR>(ptr).lpData);
    Marshal.FreeHGlobal(ptr);
  }

  private static void Reclaim() {
    while (playing.Count > 0) {
      var ptr = playing.Peek();
      var header = Marshal.PtrToStructure<WAVEHDR>(ptr);
      if ((header.dwFlags & 1) == 0 || waveOutUnprepareHeader(hOut, ptr, Marshal.SizeOf<WAVEHDR>()) != 0) return;
      queuedBytes -= (int)header.dwBufferLength;
      FreeBuffer(playing.Dequeue());
    }
  }

  private static IntPtr hIn = IntPtr.Zero;
  private static IntPtr hOut = IntPtr.Zero;
  private static WaveCallback inCb;
  private static volatile bool running = true;

  public static void Run() {
    WAVEFORMATEX fmt = new WAVEFORMATEX();
    fmt.wFormatTag = 1;
    fmt.nChannels = 1;
    fmt.nSamplesPerSec = 24000;
    fmt.wBitsPerSample = 16;
    fmt.nBlockAlign = 2;
    fmt.nAvgBytesPerSec = 48000;
    fmt.cbSize = 0;

    waveOutOpen(out hOut, -1, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);

    inCb = new WaveCallback((IntPtr h, uint msg, IntPtr inst, IntPtr p1, IntPtr p2) => {
      if (!running || msg != 0x3C0) return;
      WAVEHDR hdr = Marshal.PtrToStructure<WAVEHDR>(p1);
      if (hdr.dwBytesRecorded > 0) {
        byte[] buf = new byte[hdr.dwBytesRecorded];
        Marshal.Copy(hdr.lpData, buf, 0, (int)hdr.dwBytesRecorded);
        Console.Out.WriteLine("MIC:" + Convert.ToBase64String(buf));
        Console.Out.Flush();
      }
      if (running) waveInAddBuffer(hIn, p1, Marshal.SizeOf<WAVEHDR>());
    });

    if (waveInOpen(out hIn, -1, ref fmt, inCb, IntPtr.Zero, 0x00030000) == 0) {
      int chunkBytes = 960;
      for (int i = 0; i < 4; i++) {
        IntPtr dataPtr = Marshal.AllocHGlobal(chunkBytes);
        WAVEHDR hdr = new WAVEHDR();
        hdr.lpData = dataPtr;
        hdr.dwBufferLength = (uint)chunkBytes;
        IntPtr hdrPtr = Marshal.AllocHGlobal(Marshal.SizeOf<WAVEHDR>());
        Marshal.StructureToPtr(hdr, hdrPtr, false);
        if (waveInPrepareHeader(hIn, hdrPtr, Marshal.SizeOf<WAVEHDR>()) != 0) { FreeBuffer(hdrPtr); continue; }
        recording.Add(hdrPtr);
        waveInAddBuffer(hIn, hdrPtr, Marshal.SizeOf<WAVEHDR>());
      }
      waveInStart(hIn);
    }

    Console.Out.WriteLine("READY");
    Console.Out.Flush();

    var lines = new System.Collections.Concurrent.BlockingCollection<string>(64);
    var reader = new Thread(() => {
      string input;
      while ((input = Console.In.ReadLine()) != null) lines.Add(input);
      lines.CompleteAdding();
    });
    reader.IsBackground = true;
    reader.Start();
    while (!lines.IsCompleted) {
      Reclaim();
      string line;
      if (!lines.TryTake(out line, 40)) continue;
      if (line == "QUIT") break;
      if (line == "FLUSH") {
        if (hOut != IntPtr.Zero) waveOutReset(hOut);
        continue;
      }
      if (line.StartsWith("PLAY:") && hOut != IntPtr.Zero) {
        byte[] pcm = Convert.FromBase64String(line.Substring(5));
        if (pcm.Length == 0 || queuedBytes + pcm.Length > 96000) continue;
        IntPtr dataPtr = Marshal.AllocHGlobal(pcm.Length);
        Marshal.Copy(pcm, 0, dataPtr, pcm.Length);
        WAVEHDR hdr = new WAVEHDR();
        hdr.lpData = dataPtr;
        hdr.dwBufferLength = (uint)pcm.Length;
        IntPtr hdrPtr = Marshal.AllocHGlobal(Marshal.SizeOf<WAVEHDR>());
        Marshal.StructureToPtr(hdr, hdrPtr, false);
        if (waveOutPrepareHeader(hOut, hdrPtr, Marshal.SizeOf<WAVEHDR>()) != 0) { FreeBuffer(hdrPtr); continue; }
        if (waveOutWrite(hOut, hdrPtr, Marshal.SizeOf<WAVEHDR>()) != 0) {
          if (waveOutUnprepareHeader(hOut, hdrPtr, Marshal.SizeOf<WAVEHDR>()) == 0) FreeBuffer(hdrPtr);
          continue;
        }
        queuedBytes += pcm.Length;
        playing.Enqueue(hdrPtr);
      }
    }

    running = false;
    if (hIn != IntPtr.Zero) {
      waveInStop(hIn);
      waveInReset(hIn);
      foreach (var ptr in recording) if (waveInUnprepareHeader(hIn, ptr, Marshal.SizeOf<WAVEHDR>()) == 0) FreeBuffer(ptr);
      waveInClose(hIn);
    }
    if (hOut != IntPtr.Zero) { waveOutReset(hOut); Reclaim(); waveOutClose(hOut); }
  }
}
"@
[CapricornWinMmBridge]::Run()
`;

export class WinMmDuplexAudioBridge {
  private child: ChildProcessWithoutNullStreams | undefined;
  private readonly onMicChunk: (base64Pcm: string) => void;

  constructor(onMicChunk: (base64Pcm: string) => void) {
    this.onMicChunk = onMicChunk;
  }

  start(): boolean {
    if (process.platform !== "win32" || this.child) return false;

    const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "-"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    this.child = proc;
    proc.stdin.on("error", () => proc.kill());
    proc.once("exit", () => { if (this.child === proc) this.child = undefined; });

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => {
      if (line.startsWith("MIC:")) {
        this.onMicChunk(line.slice(4));
      }
    });

    proc.stdin.write(POWERSHELL_WINMM_BRIDGE_CS + "\n");
    return true;
  }

  playPcmBase64(base64Pcm: string): void {
    if (!this.child || this.child.killed) return;
    if (this.child.stdin.writableLength > 128000) return;
    this.child.stdin.write(`PLAY:${base64Pcm}\n`);
  }

  flushPlayback(): void {
    if (!this.child || this.child.killed) return;
    this.child.stdin.write("FLUSH\n");
  }

  stop(): void {
    if (!this.child) return;
    const proc = this.child;
    this.child = undefined;
    proc.stdin.end("QUIT\n");
    const timeout = setTimeout(() => proc.kill(), 1200);
    timeout.unref();
    proc.once("exit", () => clearTimeout(timeout));
  }
}

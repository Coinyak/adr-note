import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export const CONSOLE_WINDOW_CLASSES = new Set([
  'ConsoleWindowClass',
  'CASCADIA_HOSTING_WINDOW_CLASS',
  'VirtualConsoleClass',
]);

export function parseWatcherLine(line) {
  if (typeof line !== 'string' || !line.startsWith('POPUP:')) return null;
  try {
    const parsed = JSON.parse(line.slice('POPUP:'.length));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.className !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const WATCHER_CSHARP = String.raw`
$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class AdrConsoleWatcher {
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
    private delegate void WinEventDelegate(
        IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
        int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG {
        public IntPtr hwnd;
        public uint message;
        public UIntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWinEventHook(
        uint eventMin, uint eventMax, IntPtr hmodWinEventProc,
        WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);

    [DllImport("user32.dll")]
    private static extern bool UnhookWinEvent(IntPtr hWinEventHook);

    [DllImport("user32.dll")]
    private static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    private static readonly HashSet<string> TargetClasses = new HashSet<string>(StringComparer.Ordinal) {
        "ConsoleWindowClass",
        "CASCADIA_HOSTING_WINDOW_CLASS",
        "VirtualConsoleClass"
    };

    private static readonly HashSet<long> Baseline = new HashSet<long>();
    private static readonly HashSet<long> Reported = new HashSet<long>();
    private static readonly Stopwatch Sw = Stopwatch.StartNew();
    private static volatile bool StopRequested = false;
    private static WinEventDelegate ActiveHookDelegate;

    private static string EscapeJson(string value) {
        if (string.IsNullOrEmpty(value)) return "";
        var sb = new StringBuilder(value.Length + 8);
        foreach (char c in value) {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }

    private static string ReadClassName(IntPtr hwnd) {
        var buf = new StringBuilder(256);
        int len = GetClassName(hwnd, buf, buf.Capacity);
        return len > 0 ? buf.ToString() : "";
    }

    private static void CheckWindow(IntPtr hwnd, bool requireVisible) {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return;
        if (requireVisible && !IsWindowVisible(hwnd)) return;
        long key = hwnd.ToInt64();
        if (Baseline.Contains(key) || Reported.Contains(key)) return;
        string className = ReadClassName(hwnd);
        if (!TargetClasses.Contains(className)) return;
        Reported.Add(key);
        uint pid = 0;
        GetWindowThreadProcessId(hwnd, out pid);
        string procName = "";
        try {
            if (pid > 0) procName = Process.GetProcessById((int)pid).ProcessName;
        } catch { }
        var titleBuf = new StringBuilder(256);
        GetWindowText(hwnd, titleBuf, titleBuf.Capacity);
        Console.WriteLine(
            "POPUP:{\"hwnd\":" + key +
            ",\"className\":\"" + EscapeJson(className) + "\"" +
            ",\"pid\":" + pid +
            ",\"processName\":\"" + EscapeJson(procName) + "\"" +
            ",\"title\":\"" + EscapeJson(titleBuf.ToString()) + "\"" +
            ",\"elapsedMs\":" + Sw.ElapsedMilliseconds + "}"
        );
        Console.Out.Flush();
    }

    private static void WinEventCallback(
        IntPtr hook, uint eventType, IntPtr hwnd,
        int idObject, int idChild, uint dwEventThread, uint dwmsEventTime) {
        if (idObject == 0 && hwnd != IntPtr.Zero) {
            CheckWindow(hwnd, false);
        }
    }

    public static void Run() {
        EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
            if (IsWindowVisible(hwnd) && TargetClasses.Contains(ReadClassName(hwnd))) {
                Baseline.Add(hwnd.ToInt64());
            }
            return true;
        }, IntPtr.Zero);

        ActiveHookDelegate = new WinEventDelegate(WinEventCallback);
        IntPtr hook = SetWinEventHook(0x8002u, 0x8002u, IntPtr.Zero, ActiveHookDelegate, 0u, 0u, 0u);
        if (hook == IntPtr.Zero) {
            throw new InvalidOperationException("SetWinEventHook failed with Win32 error " + Marshal.GetLastWin32Error());
        }

        var stdinThread = new Thread(delegate() {
            try {
                while (Console.In.ReadLine() != null) { }
            } catch { }
            StopRequested = true;
        });
        stdinThread.IsBackground = true;
        stdinThread.Start();

        Console.WriteLine("READY");
        Console.Out.Flush();

        try {
            while (!StopRequested) {
                MSG msg;
                while (PeekMessage(out msg, IntPtr.Zero, 0u, 0u, 1u)) {
                    TranslateMessage(ref msg);
                    DispatchMessage(ref msg);
                }
                EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
                    CheckWindow(hwnd, true);
                    return true;
                }, IntPtr.Zero);
                Thread.Sleep(20);
            }
            EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
                CheckWindow(hwnd, true);
                return true;
            }, IntPtr.Zero);
        } finally {
            if (hook != IntPtr.Zero) UnhookWinEvent(hook);
            GC.KeepAlive(ActiveHookDelegate);
        }
    }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
[AdrConsoleWatcher]::Run()
`;

export async function startWindowsConsoleWatcher({ timeoutMs = 15000 } = {}) {
  if (process.platform !== 'win32') {
    return { stop: async () => [] };
  }

  const encoded = Buffer.from(WATCHER_CSHARP, 'utf16le').toString('base64');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );

  const events = [];
  const stderrChunks = [];
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString('utf8')));

  let stopped = false;
  let stopRequested = false;
  let readyResolved = false;
  let exitInfo = null;
  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const rlClosed = new Promise((resolve) => rl.once('close', resolve));
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed === 'READY' && !readyResolved) {
      readyResolved = true;
      resolveReady();
      return;
    }
    const popup = parseWatcherLine(trimmed);
    if (popup && CONSOLE_WINDOW_CLASSES.has(popup.className)) {
      events.push(popup);
    }
  });

  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
  });

  child.once('error', (error) => {
    if (!readyResolved) rejectReady(error);
  });
  child.once('exit', (code, signal) => {
    if (!readyResolved && !stopped) {
      const detail = stderrChunks.join('').trim();
      rejectReady(new Error(`Windows console watcher exited prematurely (${code ?? signal}): ${detail}`));
    }
  });

  const timer = setTimeout(() => {
    if (!readyResolved) {
      const detail = stderrChunks.join('').trim();
      rejectReady(new Error(`Timed out waiting for Windows console watcher readiness${detail ? `: ${detail}` : ''}`));
    }
  }, timeoutMs);
  try {
    await readyPromise;
  } catch (error) {
    stopped = true;
    try { child.kill(); } catch { /* ignore cleanup failure */ }
    rl.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }

  return {
    stop: async () => {
      if (stopped) return [...events];
      stopped = true;
      const exitedBeforeStop = exitInfo !== null;
      stopRequested = true;
      try {
        if (!child.stdin.destroyed) child.stdin.end();
      } catch { /* ignore pipe close error */ }
      const exitWait = Promise.race([
        exitPromise,
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 5000)),
      ]);
      const outcome = await exitWait;
      let timedOutOnStop = false;
      if (outcome === 'timeout' && child.exitCode === null) {
        timedOutOnStop = true;
        try { child.kill(); } catch { /* ignore kill failure */ }
        await exitPromise;
      }
      await Promise.race([
        rlClosed,
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      rl.close();
      const detail = stderrChunks.join('').trim();
      if (exitedBeforeStop) {
        throw new Error(
          `Windows console watcher exited prematurely before stop (${exitInfo?.code ?? exitInfo?.signal})${detail ? `: ${detail}` : ''}`,
        );
      }
      if (stopRequested && !timedOutOnStop && exitInfo && (exitInfo.code !== 0 || exitInfo.signal !== null)) {
        throw new Error(
          `Windows console watcher exited abnormally (${exitInfo.code ?? exitInfo.signal})${detail ? `: ${detail}` : ''}`,
        );
      }
      return [...events];
    },
  };
}

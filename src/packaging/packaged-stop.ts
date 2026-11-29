export const CONTROLLER_WINDOW_TITLE = 'High Hand Control';

const WM_CLOSE = '0x0010';

export type StopCommand = { file: string; args: string[] };

/**
 * Graceful Windows stop posts WM_CLOSE to the controller window.
 * `taskkill /T` without `/F` walks Electron's helper processes, which have
 * no windows and refuse the close. The main process then stays up, and the
 * smoke's 15s fallback reports exit code 1. Force still kills the tree.
 */
export function windowsStopCommand(pid: number, force: boolean): StopCommand {
  const id = pidText(pid);
  if (force) return { file: 'taskkill', args: ['/pid', id, '/t', '/f'] };
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', controllerCloseScript(id)],
  };
}

export function packagedStopFailure(status: number | null): string | null {
  if (status !== 0 && status !== null) return `packaged app exited ${status}`;
  return null;
}

function controllerCloseScript(pid: string): string {
  return `$ErrorActionPreference = 'Stop'
$targetPid = ${pid}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class ControllerClose {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  private static EnumProc callback;
  public static int ClosePid(int pid, string title) {
    int posted = 0;
    callback = delegate(IntPtr hWnd, IntPtr lParam) {
      uint windowPid;
      GetWindowThreadProcessId(hWnd, out windowPid);
      if (windowPid != (uint)pid) return true;
      StringBuilder text = new StringBuilder(512);
      GetWindowText(hWnd, text, text.Capacity);
      if (text.ToString() != title) return true;
      if (PostMessage(hWnd, ${WM_CLOSE}, IntPtr.Zero, IntPtr.Zero)) posted++;
      return true;
    };
    EnumWindows(callback, IntPtr.Zero);
    return posted;
  }
}
'@
$deadline = (Get-Date).AddSeconds(5)
$posted = 0
while ($posted -lt 1 -and (Get-Date) -lt $deadline) {
  $posted = [ControllerClose]::ClosePid($targetPid, '${CONTROLLER_WINDOW_TITLE}')
  if ($posted -lt 1) { Start-Sleep -Milliseconds 200 }
}
if ($posted -lt 1) { exit 1 }
`;
}

function pidText(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('stop pid must be a positive integer');
  return String(pid);
}

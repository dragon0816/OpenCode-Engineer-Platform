# Prints 'dialog' when classic Outlook (OUTLOOK.EXE) shows a visible dialog window (class #32770), such as its security
# prompt "A program is trying to access e-mail address information", otherwise 'none'. Read-only: it only lists
# windows. apps/adapter/src/runs/outlook-com.ts runs it after an Outlook operation timed out, to tell a prompt that waits
# for the owner apart from an operation that was only slow.
$ErrorActionPreference = 'Stop'
try {
    $ids = @(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if (!$ids.Count) { 'none'; exit 0 }
    Add-Type -Namespace OepProbe -Name Windows -MemberDefinition @'
public delegate bool EnumProc(System.IntPtr window, System.IntPtr data);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, System.IntPtr data);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint process);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int GetClassName(System.IntPtr window, System.Text.StringBuilder name, int size);
'@
    $script:found = $false
    $callback = [OepProbe.Windows+EnumProc]{
        param($window, $data)
        if (![OepProbe.Windows]::IsWindowVisible($window)) { return $true }
        $process = [uint32]0
        [void][OepProbe.Windows]::GetWindowThreadProcessId($window, [ref]$process)
        if ($ids -notcontains [int]$process) { return $true }
        $name = [Text.StringBuilder]::new(64)
        [void][OepProbe.Windows]::GetClassName($window, $name, 64)
        if ($name.ToString() -ceq '#32770') { $script:found = $true; return $false }
        return $true
    }
    [void][OepProbe.Windows]::EnumWindows($callback, [IntPtr]::Zero)
    if ($script:found) { 'dialog' } else { 'none' }
} catch { 'unknown' }

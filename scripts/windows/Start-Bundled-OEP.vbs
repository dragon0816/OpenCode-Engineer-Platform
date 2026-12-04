Option Explicit
Dim shell, fso, folder, script, powerShell, arguments, result
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(folder, "Start-OEP.ps1")
powerShell = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
arguments = """" & powerShell & """ -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File """ & script & """"
If WScript.Arguments.Count > 0 Then arguments = arguments & " -DataRoot """ & WScript.Arguments(0) & """"
result = shell.Run(arguments, 0, True)
If result <> 0 Then
  MsgBox "OEP could not start or stop. Open the OEP colleague guide for troubleshooting.", 16, "OEP"
End If
WScript.Quit result

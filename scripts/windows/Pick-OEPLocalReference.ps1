param(
    [ValidateSet('file', 'folder')][string]$Kind,
    [ValidateSet('en', 'zh-TW')][string]$Locale,
    [ValidateSet('reference', 'bi-export', 'bi-schema', 'bi-sources')][string]$Purpose = 'reference'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$owner = [Windows.Forms.Form]::new()
$owner.StartPosition = 'CenterScreen'
$owner.Size = [Drawing.Size]::new(1, 1)
$owner.FormBorderStyle = 'None'
$owner.ShowInTaskbar = $false
$owner.TopMost = $true
$owner.Opacity = 0
$dialog = $null
try {
    if ($Kind -eq 'file') {
        $dialog = [Windows.Forms.OpenFileDialog]::new()
        $dialog.Title = if ($Purpose -eq 'bi-sources') {
            if ($Locale -eq 'en') { 'Choose files to convert' } else { -join ([char[]]@(36984,25799,35201,36681,27284,30340,27284,26696)) }
        } elseif ($Locale -eq 'en') { 'Attach local files to OEP' } else { -join ([char[]]@(38468,21152,26412,27231,27284,26696)) }
        if ($Purpose -eq 'bi-sources') {
            $supported = if ($Locale -eq 'en') { 'Supported files' } else { -join ([char[]]@(25903,25588,30340,27284,26696)) }
            $all = if ($Locale -eq 'en') { 'All files' } else { -join ([char[]]@(25152,26377,27284,26696)) }
            $dialog.Filter = $supported + '|*.pdf;*.png;*.jpg;*.jpeg;*.html;*.htm;*.txt;*.md;*.markdown;*.csv;*.docx;*.doc;*.pptx;*.ppt;*.xlsx|' + $all + '|*.*'
        }
        $dialog.Multiselect = $true
        $dialog.CheckFileExists = $true
        $dialog.RestoreDirectory = $true
    } else {
        $title = switch ($Purpose) {
            'bi-export' {
                if ($Locale -eq 'en') { 'Select a BI export folder (containing schemas)' }
                else { -join ([char[]]@(36984,25799,32,66,73,32,21295,20986,36039,26009,22846,65288,20839,21547,32,115,99,104,101,109,97,115,65289)) }
            }
            'bi-sources' {
                if ($Locale -eq 'en') { 'Choose a folder to convert (subfolders included)' }
                else { -join ([char[]]@(36984,25799,35201,36681,27284,30340,36039,26009,22846,65288,21547,23376,36039,26009,22846,65289)) }
            }
            'bi-schema' {
                if ($Locale -eq 'en') { 'Select the BI export root or its schemas folder' }
                else { -join ([char[]]@(36984,25799,32,66,73,32,21295,20986,26681,30446,37636,25110,32,115,99,104,101,109,97,115,32,36039,26009,22846)) }
            }
            default {
                if ($Locale -eq 'en') { 'Attach a read-only folder to OEP' }
                else { -join ([char[]]@(38468,21152,21807,35712,36039,26009,22846)) }
            }
        }
        # Windows PowerShell 5.1's WinForms folder chooser is the legacy tree dialog.
        # IFileOpenDialog uses Explorer navigation, including its address bar.
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class OepFolderDialog {
    [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr specs);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint kind, out IntPtr name);
    }

    public static string Choose(IntPtr owner, string title) {
        const int Cancelled = unchecked((int)0x800704C7);
        const uint PickFolders = 0x20, ForceFileSystem = 0x40, PathMustExist = 0x800;
        const uint FileSystemPath = 0x80058000;
        Type type = Type.GetTypeFromCLSID(new Guid("dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7"));
        var dialog = (IFileOpenDialog)Activator.CreateInstance(type);
        try {
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | PickFolders | ForceFileSystem | PathMustExist);
            dialog.SetTitle(title);
            int result = dialog.Show(owner);
            if (result == Cancelled) return null;
            Marshal.ThrowExceptionForHR(result);
            IShellItem item;
            dialog.GetResult(out item);
            try {
                IntPtr name;
                item.GetDisplayName(FileSystemPath, out name);
                try { return Marshal.PtrToStringUni(name); }
                finally { Marshal.FreeCoTaskMem(name); }
            } finally { Marshal.ReleaseComObject(item); }
        } finally { Marshal.ReleaseComObject(dialog); }
    }
}
'@
    }
    $owner.Show()
    $owner.Activate()
    [Windows.Forms.Application]::DoEvents()
    [string[]]$paths = @()
    if ($Kind -eq 'folder') {
        $path = [OepFolderDialog]::Choose($owner.Handle, $title)
        if ($path) { $paths = @($path) }
    } elseif ($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) {
        $paths = $dialog.FileNames
    }
    ConvertTo-Json -InputObject $paths -Compress
} finally {
    if ($dialog) { $dialog.Dispose() }
    $owner.Dispose()
}

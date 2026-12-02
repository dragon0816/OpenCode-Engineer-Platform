// The Windows side of system-proxy.ts: one hidden Windows PowerShell 5.1 process that answers line-delimited JSON on
// stdin/stdout. It asks Windows itself (WinHTTP) which proxy applies to a URL, so Internet Options (static proxy,
// PAC script, WPAD auto-detect) and the Edge proxy policy are honoured exactly as Edge would. It also produces
// Negotiate (Kerberos) and NTLM tokens for the signed-in Windows user through SSPI, so OEP never sees a password.
//
// Requests:  {"id":1,"op":"config"}
//            {"id":2,"op":"auto","url":"https://...","pac":"http://...","detect":true}
//            {"id":3,"op":"auth","ctx":"c1","package":"Negotiate","target":"HTTP/proxy.example.invalid","challenge":"<base64>"}
//            {"id":4,"op":"free","ctx":"c1"}
// Replies carry the same id and either the result fields or {"error":"<code>"}.

const csharp = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

public static class OepSystemNet {
  [StructLayout(LayoutKind.Sequential)]
  struct IEConfig { public int fAutoDetect; public IntPtr lpszAutoConfigUrl; public IntPtr lpszProxy; public IntPtr lpszProxyBypass; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct AutoProxyOptions { public uint dwFlags; public uint dwAutoDetectFlags; public string lpszAutoConfigUrl; public IntPtr lpvReserved; public uint dwReserved; public int fAutoLogonIfChallenged; }
  [StructLayout(LayoutKind.Sequential)]
  struct ProxyInfo { public uint dwAccessType; public IntPtr lpszProxy; public IntPtr lpszProxyBypass; }
  [StructLayout(LayoutKind.Sequential)]
  struct SecBuffer { public int cbBuffer; public int BufferType; public IntPtr pvBuffer; }
  [StructLayout(LayoutKind.Sequential)]
  struct SecBufferDesc { public int ulVersion; public int cBuffers; public IntPtr pBuffers; }

  [DllImport("winhttp.dll", SetLastError = true)] static extern bool WinHttpGetIEProxyConfigForCurrentUser(ref IEConfig config);
  [DllImport("winhttp.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr WinHttpOpen(string agent, uint access, string proxy, string bypass, uint flags);
  [DllImport("winhttp.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool WinHttpGetProxyForUrl(IntPtr session, string url, ref AutoProxyOptions options, out ProxyInfo info);
  [DllImport("winhttp.dll", SetLastError = true)] static extern bool WinHttpSetTimeouts(IntPtr handle, int resolve, int connect, int send, int receive);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr pointer);
  [DllImport("secur32.dll", CharSet = CharSet.Unicode)] static extern int AcquireCredentialsHandle(string principal, string package, int use, IntPtr logon, IntPtr data, IntPtr fn, IntPtr arg, IntPtr credential, out long expiry);
  [DllImport("secur32.dll", CharSet = CharSet.Unicode)] static extern int InitializeSecurityContext(IntPtr credential, IntPtr context, string target, int flags, int reserved1, int representation, IntPtr input, int reserved2, IntPtr newContext, IntPtr output, out int attributes, out long expiry);
  [DllImport("secur32.dll")] static extern int FreeCredentialsHandle(IntPtr credential);
  [DllImport("secur32.dll")] static extern int DeleteSecurityContext(IntPtr context);
  [DllImport("secur32.dll")] static extern int FreeContextBuffer(IntPtr buffer);

  static IntPtr session = IntPtr.Zero;

  static string Take(IntPtr pointer) {
    if (pointer == IntPtr.Zero) return null;
    string value = Marshal.PtrToStringUni(pointer);
    GlobalFree(pointer);
    return value;
  }

  static string Quote(string value) {
    if (value == null) return "null";
    var text = new StringBuilder("\"");
    foreach (char c in value) {
      if (c == '"' || c == '\\') text.Append('\\').Append(c);
      else if (c < 0x20) text.Append("\\u").Append(((int)c).ToString("x4"));
      else text.Append(c);
    }
    return text.Append('"').ToString();
  }

  static string Policy(string name) {
    foreach (RegistryKey root in new[] { Registry.LocalMachine, Registry.CurrentUser }) {
      using (RegistryKey key = root.OpenSubKey(@"SOFTWARE\Policies\Microsoft\Edge")) {
        object value = key == null ? null : key.GetValue(name);
        if (value != null) return value.ToString();
      }
    }
    return null;
  }

  public static string Config(long id) {
    var config = new IEConfig();
    bool read = WinHttpGetIEProxyConfigForCurrentUser(ref config);
    string pac = Take(config.lpszAutoConfigUrl), proxy = Take(config.lpszProxy), bypass = Take(config.lpszProxyBypass);
    return "{\"id\":" + id + ",\"read\":" + (read ? "true" : "false") + ",\"autoDetect\":" + (config.fAutoDetect != 0 ? "true" : "false") +
      ",\"autoConfigUrl\":" + Quote(pac) + ",\"proxy\":" + Quote(proxy) + ",\"bypass\":" + Quote(bypass) +
      ",\"edge\":{\"mode\":" + Quote(Policy("ProxyMode")) + ",\"pacUrl\":" + Quote(Policy("ProxyPacUrl")) +
      ",\"server\":" + Quote(Policy("ProxyServer")) + ",\"bypass\":" + Quote(Policy("ProxyBypassList")) +
      ",\"settings\":" + Quote(Policy("ProxySettings")) + "}}";
  }

  public static string Auto(long id, string url, string pac, bool detect) {
    if (session == IntPtr.Zero) {
      session = WinHttpOpen("OEP", 1, null, null, 0);
      if (session == IntPtr.Zero) return "{\"id\":" + id + ",\"error\":\"winhttp-" + Marshal.GetLastWin32Error() + "\"}";
      WinHttpSetTimeouts(session, 4000, 4000, 4000, 4000);
    }
    var options = new AutoProxyOptions();
    if (!string.IsNullOrEmpty(pac)) { options.dwFlags |= 2; options.lpszAutoConfigUrl = pac; }
    if (detect) { options.dwFlags |= 1; options.dwAutoDetectFlags = 3; }
    options.fAutoLogonIfChallenged = 1;
    ProxyInfo info;
    if (!WinHttpGetProxyForUrl(session, url, ref options, out info)) {
      return "{\"id\":" + id + ",\"error\":\"winhttp-" + Marshal.GetLastWin32Error() + "\"}";
    }
    string list = Take(info.lpszProxy), bypass = Take(info.lpszProxyBypass);
    return "{\"id\":" + id + ",\"list\":" + Quote(info.dwAccessType == 3 ? list : "DIRECT") + ",\"bypass\":" + Quote(bypass) + "}";
  }

  class Context { public IntPtr Credential; public IntPtr Handle; public bool Started; }
  static Dictionary<string, Context> contexts = new Dictionary<string, Context>();

  public static string Free(long id, string name) {
    Context context;
    if (contexts.TryGetValue(name, out context)) {
      if (context.Started) DeleteSecurityContext(context.Handle);
      FreeCredentialsHandle(context.Credential);
      Marshal.FreeHGlobal(context.Handle);
      Marshal.FreeHGlobal(context.Credential);
      contexts.Remove(name);
    }
    return "{\"id\":" + id + ",\"freed\":true}";
  }

  public static string Auth(long id, string name, string package, string target, string challenge) {
    Context context;
    if (!contexts.TryGetValue(name, out context)) {
      if (package != "Negotiate" && package != "NTLM") return "{\"id\":" + id + ",\"error\":\"package\"}";
      context = new Context { Credential = Marshal.AllocHGlobal(16), Handle = Marshal.AllocHGlobal(16) };
      long expiry;
      int acquired = AcquireCredentialsHandle(null, package, 2, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, context.Credential, out expiry);
      if (acquired != 0) {
        Marshal.FreeHGlobal(context.Handle);
        Marshal.FreeHGlobal(context.Credential);
        return "{\"id\":" + id + ",\"error\":\"credentials-" + acquired.ToString("x8") + "\"}";
      }
      contexts[name] = context;
    }
    IntPtr inputDesc = IntPtr.Zero, inputBuffer = IntPtr.Zero, inputData = IntPtr.Zero;
    IntPtr outputDesc = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecBufferDesc)));
    IntPtr outputBuffer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecBuffer)));
    try {
      if (!string.IsNullOrEmpty(challenge)) {
        byte[] bytes = Convert.FromBase64String(challenge);
        inputData = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, inputData, bytes.Length);
        inputBuffer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecBuffer)));
        Marshal.StructureToPtr(new SecBuffer { cbBuffer = bytes.Length, BufferType = 2, pvBuffer = inputData }, inputBuffer, false);
        inputDesc = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecBufferDesc)));
        Marshal.StructureToPtr(new SecBufferDesc { ulVersion = 0, cBuffers = 1, pBuffers = inputBuffer }, inputDesc, false);
      }
      Marshal.StructureToPtr(new SecBuffer { cbBuffer = 0, BufferType = 2, pvBuffer = IntPtr.Zero }, outputBuffer, false);
      Marshal.StructureToPtr(new SecBufferDesc { ulVersion = 0, cBuffers = 1, pBuffers = outputBuffer }, outputDesc, false);
      int attributes; long expiry;
      // ISC_REQ_ALLOCATE_MEMORY, native data representation.
      int status = InitializeSecurityContext(context.Credential, context.Started ? context.Handle : IntPtr.Zero, target, 0x100, 0, 0x10,
        inputDesc, 0, context.Handle, outputDesc, out attributes, out expiry);
      if (status != 0 && status != 0x00090312) return "{\"id\":" + id + ",\"error\":\"context-" + status.ToString("x8") + "\"}";
      context.Started = true;
      var output = (SecBuffer)Marshal.PtrToStructure(outputBuffer, typeof(SecBuffer));
      string token = "";
      if (output.pvBuffer != IntPtr.Zero) {
        byte[] data = new byte[output.cbBuffer];
        Marshal.Copy(output.pvBuffer, data, 0, output.cbBuffer);
        FreeContextBuffer(output.pvBuffer);
        token = Convert.ToBase64String(data);
      }
      return "{\"id\":" + id + ",\"token\":" + Quote(token) + ",\"done\":" + (status == 0 ? "true" : "false") + "}";
    } catch (FormatException) {
      return "{\"id\":" + id + ",\"error\":\"challenge\"}";
    } finally {
      if (inputData != IntPtr.Zero) Marshal.FreeHGlobal(inputData);
      if (inputBuffer != IntPtr.Zero) Marshal.FreeHGlobal(inputBuffer);
      if (inputDesc != IntPtr.Zero) Marshal.FreeHGlobal(inputDesc);
      Marshal.FreeHGlobal(outputBuffer);
      Marshal.FreeHGlobal(outputDesc);
    }
  }
}
`;

export const systemProxyHelperScript = String.raw`$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
${csharp}
'@
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $id = 0
  try {
    $request = ConvertFrom-Json $line
    $id = [long]$request.id
    $reply = switch ([string]$request.op) {
      'config' { [OepSystemNet]::Config($id) }
      'auto' { [OepSystemNet]::Auto($id, [string]$request.url, [string]$request.pac, [bool]$request.detect) }
      'auth' { [OepSystemNet]::Auth($id, [string]$request.ctx, [string]$request.package, [string]$request.target, [string]$request.challenge) }
      'free' { [OepSystemNet]::Free($id, [string]$request.ctx) }
      default { '{"id":' + $id + ',"error":"op"}' }
    }
  } catch { $reply = '{"id":' + $id + ',"error":"helper"}' }
  [Console]::Out.WriteLine($reply)
  [Console]::Out.Flush()
}
`;

# 媒体桥体检（不打印令牌）：桥是否在、鉴权是否通过、上游 worker 是否在线。
# exit 0 = 全部可用；2 = 桥在但 worker 离线（生成会 504/排队）；3 = 令牌无效；1 = 桥没起。
param(
    [string]$BaseUrl = 'http://127.0.0.1:8792',
    [string]$Target = 'YunZhang/MediaBridge',
    # 真正的出图探针：默认等 120 秒（媒体桥实测 70-95 秒，火山约 10 秒）。
    # 只要 5 秒就判「离线」是错的——504 只代表「这段时间没出图」。
    [int]$WaitSec = 120
)
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class CredReadShim {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredReadW(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr buf);
  public static byte[] ReadBytes(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return null;
    var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
    var bytes = new byte[c.CredentialBlobSize];
    Marshal.Copy(c.CredentialBlob, bytes, 0, bytes.Length);
    CredFree(p);
    return bytes;
  }
}
"@

# 1) 桥在不在
try {
    $h = Invoke-RestMethod "$BaseUrl/health" -TimeoutSec 5
    Write-Output "桥：在线（$($h.service)）"
} catch {
    Write-Output "桥：没起（$BaseUrl 不可达）"
    exit 1
}

# 2) 令牌
$bytes = [CredReadShim]::ReadBytes($Target)
if (-not $bytes -or $bytes.Length -eq 0) {
    Write-Output "令牌：未配置（Windows 凭据里没有 $Target）"
    exit 3
}
$utf8 = [Text.Encoding]::UTF8.GetString($bytes).TrimEnd([char]0)
$bad = ($utf8.ToCharArray() | Where-Object { [int]$_ -lt 32 -or [int]$_ -gt 126 }).Count
$token = if ($bad -eq 0) { $utf8 } else { [Text.Encoding]::Unicode.GetString($bytes).TrimEnd([char]0) }
Write-Output "令牌：已读取（$($token.Length) 字符，不显示内容）"

# 3) 鉴权 + 上游 worker（wait=5：worker 离线时桥会很快回 504）
$body = @{ prompt = 'bridge health probe'; n = 1; size = '1024x1024'; wait = $WaitSec } | ConvertTo-Json -Compress
try {
    $r = Invoke-WebRequest "$BaseUrl/v1/images/generations" -Method Post -Headers @{ 'X-Bridge-Token' = $token } `
        -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec ($WaitSec + 90)
    $j = $r.Content | ConvertFrom-Json
    $len = ($j.data[0].b64_json ?? '').Length
    Write-Output "生成：成功（b64 $len 字符）"
    exit 0
} catch {
    $code = 0
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    if ($code -eq 401) {
        Write-Output "生成：401 鉴权失败（令牌不对或已失效）"
        exit 3
    }
    if ($code -eq 504 -or $code -eq 202) {
        Write-Output "生成：HTTP $code —— ${WaitSec}s 内没出图（worker 离线，或任务排队中；用 -WaitSec 300 再试）"
        exit 2
    }
    Write-Output "生成：失败（HTTP $code / $($_.Exception.Message)）"
    exit 1
}


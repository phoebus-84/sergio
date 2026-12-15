// Windows mode bits do not describe who can read a file. Refuse broad ACLs
// rather than silently skipping the operator-key privacy boundary.
import { execFileSync } from "node:child_process";

export function assertPrivateWindowsAcl(acl) {
  const privileged = new Set([acl?.current, "S-1-5-18", "S-1-5-32-544"]); // SYSTEM, Administrators
  if (typeof acl?.current !== "string" || !/^S-1-/.test(acl.current) || acl.owner !== acl.current || !Array.isArray(acl.access)) throw new Error("Operator key permissions: cannot verify the Windows owner/ACL");
  for (const entry of acl.access) {
    if (typeof entry?.sid !== "string" || typeof entry.allow !== "boolean" || (entry.allow && !privileged.has(entry.sid))) throw new Error("Operator key permissions: Windows ACL grants access to another identity. Restrict it to the current user, SYSTEM and Administrators with icacls.");
  }
}
export function checkWindowsKeyAcl(file) {
  // The path is an environment value, never interpolated into PowerShell code.
  const script = `$ErrorActionPreference = 'Stop'; try {
    $a = Get-Acl -LiteralPath $env:AVG_ACL_CHECK_FILE;
    $sid = [System.Security.Principal.SecurityIdentifier];
    $owner = ([System.Security.Principal.NTAccount]$a.Owner).Translate($sid).Value;
    $access = @($a.Access | ForEach-Object { @{ sid = $_.IdentityReference.Translate($sid).Value; allow = ($_.AccessControlType -eq 'Allow') } });
    @{ owner = $owner; current = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; access = $access } | ConvertTo-Json -Depth 5 -Compress
  } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`;
  // PowerShell 7 puts its own module directories first in PSModulePath, and a
  // process started from it passes them on. Windows PowerShell then finds the
  // 7.x Microsoft.PowerShell.Security, cannot load it, and Get-Acl fails, so a
  // gateway launched from pwsh refused every key. Without the variable,
  // powershell.exe builds its own default path.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath"));
  let acl;
  try { acl = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf-8", timeout: 10_000, windowsHide: true, env: { ...env, AVG_ACL_CHECK_FILE: file } })); }
  catch (error) { throw new Error(`Operator key permissions: Windows ACL verification failed (${aclCheckFailure(error)}); refusing to read the key`); }
  assertPrivateWindowsAcl(acl);
}

/**
 * Why the ACL could not be read, in a few words: a refusal that does not say
 * leaves a person with a gateway that will not start and nothing to try.
 */
export function aclCheckFailure(error) {
  if (error?.code === "ENOENT") return "powershell.exe was not found on PATH";
  if (error?.code === "ETIMEDOUT" || error?.signal) return "powershell.exe did not answer in 10 seconds";
  if (error instanceof SyntaxError) return "powershell.exe's answer was not understood";
  const said = String(error?.stderr ?? "").trim().split(/\r?\n/).filter(Boolean).at(-1);
  return `powershell.exe ended with ${error?.status ?? "an error"}${said ? `: ${said.slice(0, 300)}` : ""}`;
}

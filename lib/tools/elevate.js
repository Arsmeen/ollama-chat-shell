// Symbolic links need administrator rights on Windows (without Developer Mode). Like the .bat
// scripts do, this asks for them with the usual UAC question, only for creating the links.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const encode = script => Buffer.from(script, 'utf16le').toString('base64');
const quoted = s => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;   // PowerShell also takes curly quotes

// runs as administrator. The list is a file; its hash is in the command, so nobody can swap it.
const elevatedScript = (plan, hash) => `$ErrorActionPreference = 'Stop'
$plan = ${quoted(plan)}
$bytes = [IO.File]::ReadAllBytes($plan)
$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '')
if ($hash -ne '${hash}') { exit 2 }
Add-Type -Namespace SoulChat -Name Links -MemberDefinition '[DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool CreateSymbolicLinkW(string link, string target, int flags);'
foreach ($p in ([Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json)) {
  if (-not (Test-Path -LiteralPath $plan)) { exit 3 }
  [void][SoulChat.Links]::CreateSymbolicLinkW($p.link, $p.target, 0)
}`;

const askScript = inner => `$ErrorActionPreference = 'Stop'
try { Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encode(inner)}' }
catch { exit 1 }`;

// pairs: [[existing file, link to make]]. false = the question was declined or nobody answered.
// The caller checks which links exist afterwards.
async function linkAsAdmin(pairs, signal) {
  const plan = path.join(os.tmpdir(), `soulchat-links-${crypto.randomBytes(8).toString('hex')}.json`);
  const data = Buffer.from(JSON.stringify(pairs.map(([target, link]) => ({ target, link }))));
  fs.writeFileSync(plan, data, { flag: 'wx' });
  // without the list the elevated script does nothing: that stops it after Cancel or a late "Yes"
  const remove = () => fs.rmSync(plan, { force: true });
  signal?.addEventListener('abort', remove);
  try {
    if (signal?.aborted) return false;
    const hash = crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
    return await new Promise(done => execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(askScript(elevatedScript(plan, hash)))],
      { windowsHide: true, timeout: 300000, signal }, e => done(!e)));
  } finally {
    signal?.removeEventListener('abort', remove);
    remove();
  }
}

module.exports = { linkAsAdmin, elevatedScript, askScript };

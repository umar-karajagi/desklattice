import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ResolvedShell } from "../profiles.ts";

/**
 * Shell integration adapter: integration reports only prompts, execution boundaries, exit codes, and the current directory (OSC 133/633 semantics); the shell still handles command editing.
 * Script content is fixed and shared by all terminals; the instance nonce is passed through an environment variable, which the script immediately unsets after reading.
 */
export type IntegrationMode = "injected" | "native" | "none";
export interface ShellLaunch { args: string[]; env: Record<string, string>; mode: IntegrationMode }

const mark = (body: string) => `printf '\\033]${body}\\007'`;
const zshFiles = {
  ".zshenv": `DESKLATTICE_INTEGRATION_DIR="$ZDOTDIR"
if [[ -n "\${DESKLATTICE_USER_ZDOTDIR-}" ]]; then ZDOTDIR="$DESKLATTICE_USER_ZDOTDIR"; else ZDOTDIR="$HOME"; _asterism_zdotdir_default=1; fi
[[ -f "$ZDOTDIR/.zshenv" ]] && source "$ZDOTDIR/.zshenv"
# User .zshenv may change ZDOTDIR (XDG layouts); subsequent startup files are read from it.
DESKLATTICE_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$DESKLATTICE_INTEGRATION_DIR"
`,
  ".zprofile": `ZDOTDIR="$DESKLATTICE_USER_ZDOTDIR"
[[ -f "$ZDOTDIR/.zprofile" ]] && source "$ZDOTDIR/.zprofile"
DESKLATTICE_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$DESKLATTICE_INTEGRATION_DIR"
`,
  ".zshrc": `ZDOTDIR="$DESKLATTICE_USER_ZDOTDIR"
[[ -f "$ZDOTDIR/.zshrc" ]] && source "$ZDOTDIR/.zshrc"
DESKLATTICE_USER_ZDOTDIR="$ZDOTDIR"
if [[ -o login ]]; then ZDOTDIR="$DESKLATTICE_INTEGRATION_DIR"; else source "$DESKLATTICE_INTEGRATION_DIR/integration.zsh"; fi
`,
  ".zlogin": `ZDOTDIR="$DESKLATTICE_USER_ZDOTDIR"
[[ -f "$ZDOTDIR/.zlogin" ]] && source "$ZDOTDIR/.zlogin"
DESKLATTICE_USER_ZDOTDIR="$ZDOTDIR"
source "$DESKLATTICE_INTEGRATION_DIR/integration.zsh"
`,
  "integration.zsh": `ZDOTDIR="$DESKLATTICE_USER_ZDOTDIR"
if [[ -n "\${_asterism_zdotdir_default-}" && "$ZDOTDIR" == "$HOME" ]]; then unset ZDOTDIR; fi
typeset -g _asterism_nonce="$DESKLATTICE_NONCE" _asterism_ran=0
unset DESKLATTICE_NONCE DESKLATTICE_LOGIN DESKLATTICE_USER_ZDOTDIR DESKLATTICE_INTEGRATION_DIR _asterism_zdotdir_default
_asterism_precmd() {
  local code=$?
  if (( _asterism_ran )); then ${mark('133;D;%s;%s')} "$code" "$_asterism_nonce"; fi
  _asterism_ran=0
  ${mark('633;P;%s;Cwd=%s')} "$_asterism_nonce" "$PWD"
  ${mark('133;A;%s')} "$_asterism_nonce"
}
_asterism_preexec() {
  _asterism_ran=1
  ${mark('133;C;%s')} "$_asterism_nonce"
}
# Only the first precmd reads the foreground command's exit code from $?.
precmd_functions=(_asterism_precmd "\${precmd_functions[@]}")
preexec_functions+=(_asterism_preexec)
`,
};
const bashRc = `_asterism_nonce="$DESKLATTICE_NONCE"
_asterism_login="$DESKLATTICE_LOGIN"
unset DESKLATTICE_NONCE DESKLATTICE_LOGIN
# bash login mode ignores --rcfile; this script reads startup files in login-shell order.
if [[ "$_asterism_login" == 1 ]]; then
  [[ -r /etc/profile ]] && source /etc/profile
  if [[ -r ~/.bash_profile ]]; then source ~/.bash_profile
  elif [[ -r ~/.bash_login ]]; then source ~/.bash_login
  elif [[ -r ~/.profile ]]; then source ~/.profile
  fi
else
  [[ -r ~/.bashrc ]] && source ~/.bashrc
fi
unset _asterism_login
_asterism_ran=0
_asterism_ready=0
if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
  _asterism_user_prompt=""
  for _asterism_item in "\${PROMPT_COMMAND[@]}"; do _asterism_user_prompt="\${_asterism_user_prompt:+$_asterism_user_prompt
}$_asterism_item"; done
  unset _asterism_item
else
  _asterism_user_prompt="\${PROMPT_COMMAND-}"
fi
_asterism_status() { return "$1"; }
_asterism_prompt() {
  local code=$?
  if [[ "$_asterism_ran" == 1 ]]; then ${mark('133;D;%s;%s')} "$code" "$_asterism_nonce"; fi
  _asterism_ran=0
  if [[ -n "$_asterism_user_prompt" ]]; then _asterism_status "$code"; eval "$_asterism_user_prompt"; fi
  ${mark('633;P;%s;Cwd=%s')} "$_asterism_nonce" "$PWD"
  ${mark('133;A;%s')} "$_asterism_nonce"
  _asterism_ready=1
}
# DEBUG also supports macOS Bash 3.2; preserve the user's existing DEBUG handler.
_asterism_previous_debug=$(trap -p DEBUG)
_asterism_previous_debug=\${_asterism_previous_debug#trap -- }
_asterism_previous_debug=\${_asterism_previous_debug% DEBUG}
if [[ -n "$_asterism_previous_debug" ]]; then eval "_asterism_previous_debug=$_asterism_previous_debug"; fi
_asterism_debug() {
  if [[ "$_asterism_ready" == 1 && "$1" != _asterism_prompt* ]]; then
    _asterism_ready=0; _asterism_ran=1
    ${mark('133;C;%s')} "$_asterism_nonce"
  fi
  if [[ -n "$_asterism_previous_debug" ]]; then eval "$_asterism_previous_debug"; fi
}
trap '_asterism_debug "$BASH_COMMAND"' DEBUG
unset PROMPT_COMMAND
PROMPT_COMMAND=_asterism_prompt
`;
const pwshScript = `$global:__DeskLatticeNonce = $env:DESKLATTICE_NONCE
Remove-Item Env:DESKLATTICE_NONCE -ErrorAction SilentlyContinue
Remove-Item Env:DESKLATTICE_LOGIN -ErrorAction SilentlyContinue
$global:__DeskLatticeRan = $false
Import-Module PSReadLine -ErrorAction SilentlyContinue
$global:__DeskLatticeOriginalPrompt = $function:prompt
function global:prompt {
  $ok = $global:?
  $exit = $global:LASTEXITCODE
  $e = [char]27; $b = [char]7; $n = $global:__DeskLatticeNonce
  $marks = ""
  if ($global:__DeskLatticeRan) {
    $code = if ($ok) { 0 } elseif ($exit) { $exit } else { 1 }
    $marks += "$e]133;D;$code;$n$b"
  }
  $global:__DeskLatticeRan = $false
  $marks += "$e]633;P;$n;Cwd=$($executionContext.SessionState.Path.CurrentLocation.ProviderPath)$b$e]133;A;$n$b"
  $text = if ($global:__DeskLatticeOriginalPrompt) { & $global:__DeskLatticeOriginalPrompt } else { "PS $($executionContext.SessionState.Path.CurrentLocation)> " }
  $global:LASTEXITCODE = $exit
  return $marks + $text
}
if (Get-Module PSReadLine) {
  $global:__DeskLatticeHistory = (Get-PSReadLineOption).AddToHistoryHandler
  Set-PSReadLineOption -AddToHistoryHandler {
    param([string]$line)
    $global:__DeskLatticeRan = $true
    [Console]::Write("$([char]27)]133;C;$($global:__DeskLatticeNonce)$([char]7)")
    if ($global:__DeskLatticeHistory) { return $global:__DeskLatticeHistory.Invoke($line) }
    return $true
  }
}
`;

const written = new Map<string, Promise<string>>();
/** Writes the fixed scripts once per application run, replacing old contents; returns the integration directory. */
export function ensureIntegration(root: string): Promise<string> {
  let pending = written.get(root);
  if (!pending) {
    pending = (async () => {
      const zsh = join(root, "zsh");
      await mkdir(zsh, { recursive: true });
      await Promise.all([
        ...Object.entries(zshFiles).map(([name, content]) => writeFile(join(zsh, name), content)),
        writeFile(join(root, "bashrc"), bashRc),
        writeFile(join(root, "integration.ps1"), pwshScript),
      ]);
      return root;
    })();
    pending.catch(() => written.delete(root));
    written.set(root, pending);
  }
  return pending;
}

const loginFlags = ["-l", "--login", "-Login", "-login"];
/** Builds startup arguments and environment by shell type; macOS defaults to a login shell, matching the system terminal. */
export async function prepareLaunch(shell: ResolvedShell, root: string, nonce: string, platform: NodeJS.Platform = process.platform): Promise<ShellLaunch> {
  const kind = basename(shell.executable).replace(/\.exe$/i, "").toLowerCase();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(shell.env)) if (value !== undefined) env[key] = value;
  Object.assign(env, { TERM: "xterm-256color", TERM_PROGRAM: "DeskLattice", COLORTERM: "truecolor" });
  const requested = shell.profile.args.some(arg => loginFlags.includes(arg));
  const login = requested || platform === "darwin";
  const others = shell.profile.args.filter(arg => !loginFlags.includes(arg));
  if (kind === "zsh") {
    const dir = join(await ensureIntegration(root), "zsh");
    if (env.ZDOTDIR) env.DESKLATTICE_USER_ZDOTDIR = env.ZDOTDIR; else delete env.DESKLATTICE_USER_ZDOTDIR;
    Object.assign(env, { ZDOTDIR: dir, DESKLATTICE_NONCE: nonce });
    return { args: [...login ? ["-l"] : [], "-i", ...others.filter(arg => arg !== "-i")], env, mode: "injected" };
  }
  if (kind === "bash") {
    const rc = join(await ensureIntegration(root), "bashrc");
    Object.assign(env, { DESKLATTICE_NONCE: nonce, DESKLATTICE_LOGIN: login ? "1" : "0" });
    // Long options must precede single-character options; the script simulates login mode.
    return { args: ["--rcfile", rc, ...others.filter(arg => arg !== "-i"), "-i"], env, mode: "injected" };
  }
  if (kind === "pwsh" || kind === "powershell") {
    const script = join(await ensureIntegration(root), "integration.ps1");
    env.DESKLATTICE_NONCE = nonce;
    const loginArgs = kind === "pwsh" && platform !== "win32" && login ? ["-Login"] : [];
    return { args: [...loginArgs, ...others, "-NoExit", "-Command", `. '${script.replaceAll("'", "''")}'`], env, mode: "injected" };
  }
  if (kind === "fish" || kind === "nu") {
    // Both provide OSC 133 natively; no script injection.
    return { args: [...login && platform !== "win32" ? ["-l"] : [], ...others], env, mode: "native" };
  }
  return { args: shell.profile.args, env, mode: "none" };
}

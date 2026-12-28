<#
.SYNOPSIS
    Creative AI Studio - first-run backend provisioning for Windows.

.DESCRIPTION
    The desktop installer ships the UI shell only (see docs/release/installer.md).
    This script provisions the Python generation backend ("Studio runtime") into a
    per-user directory and points the installed desktop shell at it.

    What it does, idempotently:
      1. locate a supported CPython (3.10 - 3.14);
      2. materialise the Studio runtime tree (from a local checkout, a release
         tarball, or the GitHub release for this version);
      3. create venv/ and install requirements.txt into it, pinned by constraints.txt;
      4. create the runtime directories and the root .env (same content as setup.sh);
      5. publish the endpoint and the runtime location to the desktop shell:
         <AppConfig>\.env (API_PORT and CREATIVE_AI_STUDIO_ROOT) plus the
         CREATIVE_AI_STUDIO_ROOT user environment variable;
      6. drop start-backend.cmd and a Start Menu shortcut for it.

    It never installs Python itself and never touches anything outside the user's
    own profile.

.PARAMETER Source
    A Studio checkout directory, or a creative-ai-studio-v<VERSION>.tar.gz release
    tarball. Omit to download the release tarball from GitHub.

.PARAMETER Target
    Where to provision the runtime. Default: %LOCALAPPDATA%\CreativeAIStudio\runtime

.PARAMETER Version
    Release version to download when -Source is omitted. Defaults to the bundled
    VERSION when present, or the latest release for the standalone script.

.PARAMETER SkipDependencies
    Create the venv but skip the dependency install (requirements.txt pinned by
    constraints.txt). Useful for a quick smoke test; the backend will not start
    without the dependencies.
#>
[CmdletBinding()]
param(
    [string]$Source,
    [string]$Target = (Join-Path $env:LOCALAPPDATA 'CreativeAIStudio\runtime'),
    [string]$Version,
    [switch]$SkipDependencies
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$AppIdentifier = 'com.creativeaistudio.desktop'
$RepoSlug = 'codetea-ping999/komatsumugi-studio'
$MinPython = [version]'3.10'
$MaxPythonExclusive = [version]'3.15'

# The installer bundles the repository VERSION next to this script
# (tauri.conf.json bundle.resources). Without -Version, download that release
# rather than GitHub's "latest": pre-releases and drafts never become "latest",
# so a 1.1.0 shell would otherwise silently provision the v1.0.0 backend.
$BundledVersionFile = Join-Path $PSScriptRoot 'VERSION'
$BundledVersion = if (Test-Path $BundledVersionFile) {
    (Get-Content -Raw $BundledVersionFile).Trim()
} else { $null }

function Write-Step($message) { Write-Host "==> $message" -ForegroundColor Cyan }
function Write-Ok($message) { Write-Host "    OK: $message" -ForegroundColor Green }
function Write-Warn($message) { Write-Host "    ! $message" -ForegroundColor Yellow }

function Stop-WithGuidance($message, $guidance) {
    Write-Host ""
    Write-Host "FAILED: $message" -ForegroundColor Red
    if ($guidance) {
        Write-Host ""
        Write-Host $guidance
    }
    Write-Host ""
    if ($Host.UI.RawUI -and -not [Console]::IsInputRedirected) {
        Read-Host "Enter キーで終了します / Press Enter to close"
    }
    exit 1
}

# --- 1. Python ---------------------------------------------------------------

# Native tools on this path (py.exe above all) write to stderr as a matter of
# course; with $ErrorActionPreference = 'Stop' that would abort the probe
# instead of letting us try the next candidate. Every native call below is
# therefore made through this helper, which swallows stderr and the exit code.
function Invoke-Probe([string]$exe, [string[]]$probeArgs) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'SilentlyContinue'
    try {
        $output = & $exe @probeArgs 2>$null
        if ($LASTEXITCODE -ne 0) { return $null }
        if (-not $output) { return $null }
        return ([string]($output | Select-Object -First 1)).Trim()
    } catch {
        return $null
    } finally {
        $ErrorActionPreference = $previous
        $global:LASTEXITCODE = 0
    }
}

function Get-PythonVersion($exe) {
    # No double quotes in the -c snippet on purpose: Windows PowerShell 5.1
    # re-quotes native-command arguments without escaping embedded `"`, so a
    # snippet like print("%d.%d" % ...) reaches python.exe as a syntax error.
    # chr(46) is '.', which keeps the whole argument quote-free.
    $raw = Invoke-Probe $exe @('-c', 'import sys;print(sys.version_info.major,sys.version_info.minor,sep=chr(46))')
    if (-not $raw) { return $null }
    try { return [version]$raw } catch { return $null }
}

function Find-Python {
    $candidates = New-Object System.Collections.Generic.List[string]
    # The py launcher knows about every installed CPython, including ones that
    # are deliberately kept off PATH. Prefer the newest supported minor.
    if (Get-Command py -ErrorAction SilentlyContinue) {
        foreach ($minor in 14, 13, 12, 11, 10) {
            $path = Invoke-Probe 'py' @("-3.$minor", '-c', 'import sys; print(sys.executable)')
            if ($path) { $candidates.Add($path) }
        }
    }
    foreach ($name in 'python3', 'python') {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        # The Microsoft Store alias stub is a 0-byte reparse point that only
        # opens the Store; it would pass a naive "is python on PATH" check.
        if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source) -and (Get-Item $cmd.Source).Length -gt 0) {
            $candidates.Add($cmd.Source)
        }
    }
    foreach ($exe in $candidates) {
        $found = Get-PythonVersion $exe
        if ($found -and $found -ge $MinPython -and $found -lt $MaxPythonExclusive) {
            return [pscustomobject]@{ Path = $exe; Version = $found }
        }
    }
    return $null
}

# --- 2. Runtime payload ------------------------------------------------------

function Test-StudioRoot($dir) {
    # Same predicate the desktop shell uses (apps/desktop/src-tauri/src/lib.rs).
    return (Test-Path (Join-Path $dir 'scripts\run_api_dev.sh')) -and `
           (Test-Path (Join-Path $dir 'apps\api'))
}

function Expand-Tarball($tarball, $destination) {
    # Windows 11 ships bsdtar as tar.exe, so no extra tooling is needed.
    if (-not (Get-Command tar -ErrorAction SilentlyContinue)) {
        Stop-WithGuidance "tar コマンドが見つかりません。" `
            "Windows 10 1803 以降には tar.exe が同梱されています。展開済みのチェックアウトを -Source で指定してください。"
    }
    $staging = Join-Path ([System.IO.Path]::GetTempPath()) ("cas-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging -Force | Out-Null
    # bsdtar reports progress//warnings on stderr; with $ErrorActionPreference =
    # 'Stop' that alone would abort an otherwise successful extraction.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & tar -xzf $tarball -C $staging 2>&1 | Write-Verbose
    $tarExit = $LASTEXITCODE
    $ErrorActionPreference = $previous
    if ($tarExit -ne 0) { Stop-WithGuidance "tarball の展開に失敗しました: $tarball" $null }
    $root = Get-ChildItem -Path $staging -Directory | Where-Object { Test-StudioRoot $_.FullName } | Select-Object -First 1
    if (-not $root) {
        if (Test-StudioRoot $staging) { $root = Get-Item $staging }
        else { Stop-WithGuidance "tarball の中に Studio のチェックアウトが見つかりません: $tarball" $null }
    }
    Copy-StudioTree $root.FullName $destination
    Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue
}

function Copy-StudioTree($from, $to) {
    # venv/, node_modules/ and target/ are build artefacts (a developer checkout's
    # Rust target/ alone is several GB); data/ and outputs/ belong to the user and
    # must survive a re-run of this script. apps/web/dist is deliberately NOT
    # excluded: it is the prebuilt UI run_studio.sh serves.
    $excludeDirs = @(
        'venv', '.venv', 'node_modules', 'target', '.git',
        'data', 'outputs', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache'
    )
    # Not $args: that is an automatic variable inside a function.
    $roboArgs = @($from, $to, '/E', '/NJH', '/NJS', '/NP', '/NDL', '/R:1', '/W:1', '/XD') + $excludeDirs
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & robocopy @roboArgs 2>&1 | Out-Null
    $ErrorActionPreference = $previous
    # robocopy uses a bit field: < 8 means success (files copied / nothing to do).
    if ($LASTEXITCODE -ge 8) { Stop-WithGuidance "ランタイムのコピーに失敗しました (robocopy exit $LASTEXITCODE)" $null }
    $global:LASTEXITCODE = 0
}

function Resolve-ReleaseTarball($version) {
    $uri = if ($version) {
        "https://api.github.com/repos/$RepoSlug/releases/tags/v$version"
    } else {
        "https://api.github.com/repos/$RepoSlug/releases/latest"
    }
    Write-Step "GitHub リリースを問い合わせています: $uri"
    # Windows PowerShell 5.1 still negotiates SSL3/TLS1.0 by default; github.com
    # requires TLS 1.2, so without this the request fails with a bare
    # "connection was closed" that looks nothing like a protocol problem.
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    try {
        $release = Invoke-RestMethod -Uri $uri -Headers @{ 'User-Agent' = 'creative-ai-studio-bootstrap' } -UseBasicParsing
    } catch {
        Stop-WithGuidance "GitHub リリース情報を取得できませんでした ($($_.Exception.Message))" @"
ネットワーク/プロキシの制限が考えられます。次のいずれかで続行してください:

  1. リリース tarball を手動でダウンロードし、パスを渡す
       bootstrap.ps1 -Source C:\path\to\creative-ai-studio-v<VERSION>.tar.gz
  2. 既存のチェックアウトを使う
       bootstrap.ps1 -Source C:\path\to\komatsumugi-studio
"@
    }
    $asset = $release.assets | Where-Object { $_.name -like 'creative-ai-studio-*.tar.gz' } | Select-Object -First 1
    if (-not $asset) { Stop-WithGuidance "リリース $($release.tag_name) に tarball が見つかりません。" $null }
    $destination = Join-Path ([System.IO.Path]::GetTempPath()) $asset.name
    Write-Step "ダウンロード中: $($asset.name) ($([math]::Round($asset.size / 1MB, 1)) MB)"
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $destination -UseBasicParsing

    # Every release publishes SHA256SUMS next to the tarball (release.yml).
    # Refuse to unpack anything that does not match it.
    $sums = $release.assets | Where-Object { $_.name -eq 'SHA256SUMS' } | Select-Object -First 1
    if (-not $sums) {
        Remove-Item -Force $destination -ErrorAction SilentlyContinue
        Stop-WithGuidance "リリース $($release.tag_name) に SHA256SUMS が見つからないため、検証できません。" $null
    }
    $sumsText = (Invoke-WebRequest -Uri $sums.browser_download_url -UseBasicParsing).Content
    if ($sumsText -is [byte[]]) { $sumsText = [System.Text.Encoding]::UTF8.GetString($sumsText) }
    $expected = $null
    foreach ($line in ($sumsText -split "`n")) {
        $parts = $line.Trim() -split '\s+', 2
        if ($parts.Count -eq 2 -and $parts[1].TrimStart('*') -eq $asset.name) { $expected = $parts[0].ToLowerInvariant() }
    }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $destination).Hash.ToLowerInvariant()
    if (-not $expected -or $expected -ne $actual) {
        Remove-Item -Force $destination -ErrorAction SilentlyContinue
        Stop-WithGuidance "ダウンロードした $($asset.name) のチェックサムが SHA256SUMS と一致しません。" `
            "通信の途中で壊れたか、別のファイルの可能性があります。もう一度実行するか、手動で取得して -Source で指定してください。"
    }
    Write-Ok "SHA256 を確認しました"
    return $destination
}

# --- 3. .env -----------------------------------------------------------------

# Kept byte-for-byte in step with the heredoc in setup.sh.
$DotEnvTemplate = @'
# Creative AI Studio 環境設定

# API
API_HOST=127.0.0.1
API_PORT=8000
WEB_PORT=5173
API_RELOAD=true

# Database
DB_PATH=./data/jobs.db

# Models
MODELS_ROOT=./models
MODELS_MANIFEST_ROOT=./models/manifests

# Output
OUTPUT_DIR=./outputs
OUTPUT_IMAGE_DIR=./outputs/images
OUTPUT_AUDIO_DIR=./outputs/audio
OUTPUT_VIDEO_DIR=./outputs/videos

# Local asset catalogs
LORA_ROOT=./models/loras

# Optional semantic judge
QUALITY_ENABLE_SEMANTIC_JUDGE=false
QUALITY_SEMANTIC_LOCAL_ONLY=true
QUALITY_SEMANTIC_IMAGE_MODEL=openai/clip-vit-base-patch32
QUALITY_SEMANTIC_AUDIO_MODEL=laion/clap-htsat-unfused

# Logging
LOG_LEVEL=INFO

# Runtime
MAX_CACHED_MODELS=1
'@

function Get-ApiPort($envPath) {
    if (-not (Test-Path $envPath)) { return 8000 }
    $last = 8000
    foreach ($line in Get-Content $envPath) {
        # Accept the same dotenv syntax the shell's dotenv_api_port does
        # (optional `export `, single OR double quotes), or setup and the shell
        # would disagree about the port for a checkout using API_PORT='8123'.
        if ($line -match '^\s*(?:export\s+)?API_PORT\s*=\s*[''"]?([0-9]+)[''"]?') {
            $value = [int]$Matches[1]
            if ($value -gt 0 -and $value -le 65535) { $last = $value }
        }
    }
    return $last
}

# --- main --------------------------------------------------------------------

Write-Host ""
Write-Host "Creative AI Studio - バックエンドのセットアップ" -ForegroundColor White
Write-Host "-----------------------------------------------"
Write-Host "インストール先: $Target"
Write-Host ""

Write-Step "Python を探しています (3.10 - 3.14)"
$python = Find-Python
if (-not $python) {
    Stop-WithGuidance "対応する Python (3.10 - 3.14) が見つかりませんでした。" @"
Python をインストールしてから、このセットアップをもう一度実行してください。

  winget install --id Python.Python.3.12 --source winget

インストーラーを使う場合は python.org/downloads から入手し、
"Add python.exe to PATH" を有効にしてください。
"@
}
Write-Ok "Python $($python.Version) : $($python.Path)"

New-Item -ItemType Directory -Path $Target -Force | Out-Null
$Target = (Resolve-Path $Target).Path

# Reuse what is already there only when the caller named no particular payload.
# -Version asks for a specific release, so it must re-provision even over an
# existing runtime; otherwise an upgrade or rollback would silently no-op.
if ((Test-StudioRoot $Target) -and (-not $Source) -and (-not $Version)) {
    if ($BundledVersion) {
        $installedVersionFile = Join-Path $Target 'VERSION'
        $installedVersion = try {
            ([string](Get-Content -Raw -LiteralPath $installedVersionFile -ErrorAction Stop)).Trim()
        } catch { '' }
        if ($installedVersion -cne $BundledVersion) {
            $found = if ($installedVersion) { $installedVersion } else { '不明' }
            Stop-WithGuidance "既存ランタイムの版 ($found) が同梱版 ($BundledVersion) と一致しません。" `
                "既存のランタイムは変更していません。作品と設定のバックアップを取り、-Source または -Version を明示してセットアップしてください。"
        }
    }
    Write-Step "既存のランタイムを再利用します (再取得するには -Source か -Version を指定)"
} else {
    if ($Source) {
        if (-not (Test-Path $Source)) { Stop-WithGuidance "-Source が見つかりません: $Source" $null }
        $resolved = (Resolve-Path $Source).Path
        if (Test-Path $resolved -PathType Container) {
            if (-not (Test-StudioRoot $resolved)) {
                Stop-WithGuidance "-Source は Studio のチェックアウトではありません: $resolved" `
                    "scripts\run_api_dev.sh と apps\api を含むディレクトリを指定してください。"
            }
            Write-Step "チェックアウトからコピーしています: $resolved"
            Copy-StudioTree $resolved $Target
        } else {
            Write-Step "tarball を展開しています: $resolved"
            Expand-Tarball $resolved $Target
        }
    } else {
        $downloadVersion = if ($Version) { $Version } else { $BundledVersion }
        $tarball = Resolve-ReleaseTarball $downloadVersion
        Write-Step "tarball を展開しています"
        Expand-Tarball $tarball $Target
    }
}

if (-not (Test-StudioRoot $Target)) {
    Stop-WithGuidance "ランタイムの配置に失敗しました: $Target" $null
}
Write-Ok "ランタイムを配置しました: $Target"

Write-Step "データ/出力ディレクトリを作成しています"
foreach ($dir in 'outputs\images', 'outputs\audio', 'outputs\videos', 'outputs\models3d', 'data\projects', 'data\feedback') {
    New-Item -ItemType Directory -Path (Join-Path $Target $dir) -Force | Out-Null
}
Write-Ok "作成しました"

$rootEnv = Join-Path $Target '.env'
if (-not (Test-Path $rootEnv)) {
    Set-Content -Path $rootEnv -Value $DotEnvTemplate -Encoding UTF8 -NoNewline
    Write-Ok ".env を作成しました"
} else {
    Write-Warn ".env は既に存在するため変更しません"
}

$venvPython = Join-Path $Target 'venv\Scripts\python.exe'
if (-not (Test-Path $venvPython)) {
    Write-Step "仮想環境を作成しています (venv)"
    & $python.Path -m venv (Join-Path $Target 'venv')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $venvPython)) {
        Stop-WithGuidance "venv の作成に失敗しました。" "Python のインストールが壊れている可能性があります。再インストールをお試しください。"
    }
    Write-Ok "venv を作成しました"
} else {
    Write-Ok "venv は既にあります"
}

if ($SkipDependencies) {
    Write-Warn "-SkipDependencies が指定されたため依存関係をインストールしません"
} else {
    Write-Step "依存関係をインストールしています (数 GB・十数分かかることがあります)"
    & $venvPython -m pip install --upgrade pip
    if ($LASTEXITCODE -ne 0) { Stop-WithGuidance "pip の更新に失敗しました。" "プロキシ環境では HTTPS_PROXY / HTTP_PROXY を設定してから再実行してください。" }
    # constraints.txt pins every package to the version tested for this release.
    # A runtime reused from a release older than v1.1.0 has no such file, so
    # fall back to requirements.txt alone rather than failing there.
    $pipArgs = @('-m', 'pip', 'install', '-r', (Join-Path $Target 'requirements.txt'))
    $constraints = Join-Path $Target 'constraints.txt'
    if (Test-Path $constraints) { $pipArgs += @('-c', $constraints) }
    & $venvPython @pipArgs
    if ($LASTEXITCODE -ne 0) {
        Stop-WithGuidance "依存関係のインストールに失敗しました。" @"
通信エラーの場合は、このセットアップをもう一度実行すると途中から再開できます。
プロキシ環境では HTTPS_PROXY / HTTP_PROXY を設定してから再実行してください。
"@
    }
    Write-Ok "依存関係をインストールしました"
}

$apiPort = Get-ApiPort $rootEnv

Write-Step "デスクトップアプリから見えるようにしています"
# 1. The shell reads <app config dir>\.env for API_PORT when the executable is
#    not inside a checkout (locate_dotenv candidate 3). The same file names the
#    runtime for the backend supervisor (locate_studio_root candidate 3), so an
#    app started from a shell opened before this setup, whose environment block
#    predates the variable below, still finds the backend to start.
$appConfigDir = Join-Path $env:APPDATA $AppIdentifier
New-Item -ItemType Directory -Path $appConfigDir -Force | Out-Null
Set-Content -Path (Join-Path $appConfigDir '.env') -Value @(
    "API_PORT=$apiPort",
    "CREATIVE_AI_STUDIO_ROOT=`"$Target`""
) -Encoding UTF8
# 2. The backend supervisor also accepts CREATIVE_AI_STUDIO_ROOT from the
#    process environment (locate_studio_root candidate 1), which wins over the
#    file above.
[Environment]::SetEnvironmentVariable('CREATIVE_AI_STUDIO_ROOT', $Target, 'User')
Write-Ok "CREATIVE_AI_STUDIO_ROOT = $Target"

Write-Step "バックエンド起動用のショートカットを作成しています"
$startCmd = Join-Path $Target 'start-backend.cmd'
$startCmdBody = @"
@echo off
rem Creative AI Studio - start the generation backend (generated by bootstrap.ps1).
setlocal
set "PYTHONUTF8=1"
cd /d "%~dp0"
rem Nothing in the Python code calls load_dotenv(): scripts/run_api_dev.sh applies
rem the root .env with `set -a; source .env`, and the backend then reads plain
rem os.getenv. Without this loop DB_PATH, OUTPUT_DIR, MODELS_ROOT and friends
rem would silently fall back to their defaults, so an existing installation
rem would look like it had lost its projects and models.
if exist "%~dp0.env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%~dp0.env") do (
    if not "%%~A"=="" set "%%~A=%%~B"
  )
)
"%~dp0venv\Scripts\python.exe" -m uvicorn apps.api.main:app --host 127.0.0.1 --port $apiPort
endlocal
"@
Set-Content -Path $startCmd -Value $startCmdBody -Encoding ASCII

$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'Creative AI Studio Backend.lnk'))
$lnk.TargetPath = $startCmd
$lnk.WorkingDirectory = $Target
$lnk.Description = 'Creative AI Studio generation backend (FastAPI)'
$lnk.Save()
Write-Ok "スタートメニューに「Creative AI Studio Backend」を追加しました"

Write-Host ""
Write-Host "セットアップが完了しました。" -ForegroundColor Green
Write-Host ""
Write-Host "  バックエンド : スタートメニューの「Creative AI Studio Backend」"
Write-Host "                 (http://127.0.0.1:$apiPort)"
Write-Host "  アプリ       : スタートメニューの「Creative AI Studio」"
Write-Host ""
Write-Host "  モデルの重みは含まれていません。docs/model-download-guide.md を参照してください。"
Write-Host ""
if ($Host.UI.RawUI -and -not [Console]::IsInputRedirected) {
    Read-Host "Enter キーで終了します / Press Enter to close" | Out-Null
}

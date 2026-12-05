#Requires -Version 5.1
[CmdletBinding()]
param(
  [ValidateSet('all', 'frontend', 'rust', 'quick')]
  [string]$Scope = 'all',

  [string]$TestFilter = ''
)

$ErrorActionPreference = 'Stop'

# Ensure User PATH, local Node.js, and Cargo bin are available even before shell/app restart
$extraPaths = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\nodejs'),
  (Join-Path $env:APPDATA 'npm'),
  (Join-Path $env:USERPROFILE '.cargo\bin')
)
$userRegPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($userRegPath) {
  $extraPaths += ($userRegPath -split ';' | Where-Object { $_ -and $_.Trim() -ne '' })
}
$currentEntries = @($env:Path -split ';' | Where-Object { $_ -and $_.Trim() -ne '' })
foreach ($p in $extraPaths) {
  if ((Test-Path $p) -and -not ($currentEntries | Where-Object { $_.TrimEnd('\').ToLowerInvariant() -eq $p.TrimEnd('\').ToLowerInvariant() })) {
    $env:Path = "$p;$env:Path"
    $currentEntries = @($p) + $currentEntries
  }
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')
Push-Location $repoRoot

$results = [System.Collections.Generic.List[object]]::new()
$failed = $false

function Invoke-Step {
  param(
    [string]$Name,
    [scriptblock]$Action
  )
  Write-Host "`n==> $Name" -ForegroundColor Cyan
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    & $Action
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
      throw "Exit code $LASTEXITCODE"
    }
    $sw.Stop()
    $results.Add([pscustomobject]@{
      Step = $Name
      Status = 'PASS'
      Duration = ('{0:N1}s' -f $sw.Elapsed.TotalSeconds)
    })
  } catch {
    $sw.Stop()
    $script:failed = $true
    $results.Add([pscustomobject]@{
      Step = $Name
      Status = "FAIL ($($_.Exception.Message))"
      Duration = ('{0:N1}s' -f $sw.Elapsed.TotalSeconds)
    })
  }
}

try {
  $head = git log -1 --oneline 2>$null
  $branch = git rev-parse --abbrev-ref HEAD 2>$null
  Write-Host "ADR Note Verification | Branch: $branch | HEAD: $head" -ForegroundColor Green
  Write-Host ("Node: {0} | npm: {1} | Cargo: {2}" -f (node -v 2>$null), (npm -v 2>$null), (cargo -V 2>$null))

  $pkg = Get-Content (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json
  $pkgTag = "v$($pkg.version)"

  if ($Scope -eq 'quick') {
    Invoke-Step 'Frontend unit tests (Vitest)' {
      if ($TestFilter) {
        npx vitest run $TestFilter
      } else {
        npm test
      }
    }
    Invoke-Step 'TypeScript typecheck (tsc --noEmit)' {
      npx tsc --noEmit
    }
  }

  if ($Scope -eq 'frontend' -or $Scope -eq 'all') {
    Invoke-Step "Version consistency ($pkgTag)" {
      node .github/check-release-version.mjs $pkgTag
    }
    Invoke-Step 'Frontend tests (Vitest)' {
      if ($TestFilter) {
        npx vitest run $TestFilter
      } else {
        npm test
      }
    }
    Invoke-Step 'Frontend build (tsc && vite build)' {
      npm run build
    }
  }

  if ($Scope -eq 'rust' -or $Scope -eq 'all') {
    Invoke-Step 'Rust tests (cargo test)' {
      cargo test --manifest-path src-tauri/Cargo.toml
    }
    Invoke-Step 'Rust lint (cargo clippy -D warnings)' {
      cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
    }
  }

  Write-Host "`n=== Verification Summary ===" -ForegroundColor Yellow
  $results | Format-Table -AutoSize
} finally {
  Pop-Location
}

if ($failed) {
  exit 1
}

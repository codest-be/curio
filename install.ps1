# Installs curio on Windows, then starts its setup. Run it again to update. No administrator needed.
#   irm https://raw.githubusercontent.com/codest-be/curio/main/install.ps1 | iex
# Environment: CURIO_REPO=owner/curio  INSTALL_DIR  CURIO_VERSION=v0.1.0 (skip the lookup)
#              CURIO_DOWNLOAD_BASE=<folder or URL holding the files> (for testing from disk)
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repo = if ($env:CURIO_REPO) { $env:CURIO_REPO } else { 'codest-be/curio' }
  $dir = if ($env:INSTALL_DIR) { $env:INSTALL_DIR } else { Join-Path $HOME '.local\bin' }
  $asset = 'curio-windows-x64.exe'   # also runs on Windows on Arm

  $version = $env:CURIO_VERSION
  if (-not $version) {
    # The releases/latest page redirects to .../releases/tag/<version>; the API would be rate limited.
    $page = Invoke-WebRequest -UseBasicParsing "https://github.com/$repo/releases/latest"
    $address = if ($page.BaseResponse.ResponseUri) { $page.BaseResponse.ResponseUri } else { $page.BaseResponse.RequestMessage.RequestUri }
    if ("$address" -notmatch '/releases/tag/([^/]+)$') { throw "No release found for $repo." }
    $version = $Matches[1]
  }
  Write-Host "==> Installing curio $version"
  $base = if ($env:CURIO_DOWNLOAD_BASE) { $env:CURIO_DOWNLOAD_BASE } else { "https://github.com/$repo/releases/download/$version" }

  $staging = Join-Path ([IO.Path]::GetTempPath()) "curio-$([guid]::NewGuid())"
  New-Item -ItemType Directory $staging | Out-Null
  try {
    foreach ($file in $asset, 'SHA256SUMS') {
      if (Test-Path -LiteralPath $base) { Copy-Item -LiteralPath (Join-Path $base $file) $staging }
      else { Invoke-WebRequest -UseBasicParsing "$base/$file" -OutFile (Join-Path $staging $file) }
    }
    $line = Get-Content (Join-Path $staging 'SHA256SUMS') | Where-Object { $_ -match "^([0-9a-f]{64}) [ *]$([regex]::Escape($asset))$" }
    if (-not $line) { throw "SHA256SUMS has no line for $asset. Nothing was installed." }
    $expected = ($line -split ' ')[0]
    $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $staging $asset)).Hash
    if ($actual -ne $expected) { throw "Checksum mismatch for $asset (expected $expected, got $actual). Nothing was installed." }

    $ran = $false
    try { & (Join-Path $staging $asset) version; $ran = $LASTEXITCODE -eq 0 } catch { Write-Host $_ }
    if (-not $ran) { throw 'The downloaded curio does not run on this machine. Smart App Control in Windows Security blocks programs without a signature, and curio has none yet. Nothing was changed.' }

    New-Item -ItemType Directory -Force $dir | Out-Null
    $target = Join-Path $dir 'curio.exe'
    $update = Test-Path -LiteralPath $target
    for ($try = 1; ; $try++) {   # Windows can hold a program for a moment after it ran
      try { Move-Item -Force -LiteralPath (Join-Path $staging $asset) $target; break }
      catch { if ($try -eq 20) { throw "Could not replace $target. If curio is running, wait until it is done and try again. ($_)" } }
      Start-Sleep -Milliseconds 500
    }
    Write-Host "==> Installed $target"
  } finally { Remove-Item -Recurse -Force -LiteralPath $staging -ErrorAction SilentlyContinue }   # a leftover in the temp folder is no failed install

  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $userPath = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')   # keeps entries such as %USERPROFILE%\bin as they are
  if (($userPath -split ';') -notcontains $dir) {
    $key.SetValue('Path', ((@($userPath, $dir) | Where-Object { $_ }) -join ';'), 'ExpandString')
    [Environment]::SetEnvironmentVariable('CURIO_INSTALLED', $null, 'User')   # tells open programs that the settings changed
    Write-Host "==> Added $dir to your PATH. New terminals know the word curio."
  }
  $env:Path = "$dir;$env:Path"

  if ($update) {
    if (Get-Command claude -ErrorAction SilentlyContinue) {
      Write-Host '==> Updating the Claude skill'
      $ErrorActionPreference = 'Continue'   # a line on stderr is no reason to stop
      claude plugin marketplace update curio
      claude plugin update curio@curio
      if ($LASTEXITCODE) { Write-Host "The Claude skill is not updated. To add it: claude plugin marketplace add $repo, then claude plugin install curio@curio" }
    }
    Write-Host '==> Updated. Your folder is as it was, and the next page is made by the new version.'
    Write-Host "Not set up yet, or more sites to add?  $target setup"
    return
  }

  $skill = $false
  if (Get-Command claude -ErrorAction SilentlyContinue) {
    Write-Host '==> Adding the Claude skill'
    $ErrorActionPreference = 'Continue'   # a line on stderr is no reason to stop
    claude plugin marketplace add $repo 2>&1 | Out-Null
    claude plugin install curio@curio
    $skill = $LASTEXITCODE -eq 0
  }
  if (-not $skill) {
    Write-Host 'The Claude skill is not added. When claude works, run:'
    Write-Host "  claude plugin marketplace add $repo"
    Write-Host '  claude plugin install curio@curio'
  }
  & $target setup
}

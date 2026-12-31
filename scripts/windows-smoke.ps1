# Only for an ephemeral GitHub-hosted Windows runner.
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
    throw "Requires a disposable GitHub-hosted runner"
}
$setup = Get-ChildItem release -Filter "*-setup.exe"
$installer = Start-Process -FilePath $setup.FullName -ArgumentList "/S" -PassThru -Wait
if ($installer.ExitCode -ne 0) { throw "Installation failed" }
$installed = Get-ChildItem "$env:LOCALAPPDATA\Programs" -Filter "NwkBox.exe" -Recurse | Select-Object -First 1
if (!$installed) { throw "Executable missing after installation" }
$env:NWKBOX_EXECUTABLE = $installed.FullName
pnpm e2e
if ($LASTEXITCODE -ne 0) { throw "Installed application failed E2E" }

# The portable wrapper asks the user to confirm the data directory.
$portable = Get-ChildItem release -Filter "*-portable.exe"
$launcher = Start-Process -FilePath $portable.FullName -PassThru
$database = Join-Path $portable.Directory.FullName "NwkBoxData\nwkbox.sqlite"
$automation = New-Object -ComObject WScript.Shell
$deadline = (Get-Date).AddSeconds(100)
$accepted = $false
while ((Get-Date) -lt $deadline) {
    if ($launcher.HasExited) { throw "Portable exited before opening its profile" }
    $child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($launcher.Id) AND Name='NwkBox.exe'" | Select-Object -First 1
    if ($child) {
        $window = Get-Process -Id $child.ProcessId
        if (!$accepted -and $window.MainWindowHandle -and $automation.AppActivate($window.Id)) {
            $automation.SendKeys("{ENTER}")
            $accepted = $true
        }
        if ((Test-Path $database) -and $window.MainWindowTitle -eq "NwkBox") {
            Write-Output "Portable opened a separate database and desktop window"
            $window.CloseMainWindow() | Out-Null
            if (!$launcher.WaitForExit(30000)) { throw "Portable shutdown timed out" }
            exit 0
        }
    }
    Start-Sleep -Milliseconds 500
}
throw "Portable launch timed out"

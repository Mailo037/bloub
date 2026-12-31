# Compiles Host.cs with the C# compiler that is part of Windows and runs it. It reads
# one JSON request per line from stdin and answers on stdout. It ends with its stdin.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  Add-Type -Path (Join-Path $PSScriptRoot 'Host.cs') -ReferencedAssemblies @(
    'System', 'System.Core', 'System.Web.Extensions', 'WindowsBase', 'UIAutomationClient', 'UIAutomationTypes'
  )
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  foreach ($line in @($_.TargetObject)) { [Console]::Error.WriteLine($line) }
  exit 3
}
[Bloub.Host]::Run()

$ErrorActionPreference = 'Stop'
$target = 'C:\Windows\SoftwareDistribution\Download'
$log = 'C:\agente_ia_ocullare\resultado-limpeza-update.json'
$restart = @()
$failures = @()
$removed = 0
try {
    if ((Resolve-Path -LiteralPath $target).ProviderPath -ne $target) { throw 'Caminho inesperado' }
    if ((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Link recusado' }
    foreach ($name in @('wuauserv','bits')) {
        if ((Get-Service $name).Status -eq 'Running') {
            Stop-Service -Name $name -Force
            $restart += $name
        }
    }
    foreach ($child in @(Get-ChildItem -LiteralPath $target -Force)) {
        if (-not $child.FullName.StartsWith($target + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Item fora do alvo' }
        try {
            Remove-Item -LiteralPath $child.FullName -Recurse -Force
            $removed++
        } catch { $failures += $_.Exception.Message }
    }
} catch { $failures += $_.Exception.Message }
finally {
    foreach ($name in $restart) {
        try { Start-Service -Name $name } catch { $failures += $_.Exception.Message }
    }
    [pscustomobject]@{RemovedChildren=$removed;RemainingChildren=@(Get-ChildItem -LiteralPath $target -Force -ErrorAction SilentlyContinue).Count;Errors=$failures;FreeBytes=[IO.DriveInfo]::new('C:\').AvailableFreeSpace} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $log -Encoding UTF8
}

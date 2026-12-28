# .\build.ps1                       compile la demo          -> demo\demo.elf
# .\build.ps1 11-feu-tricolore      compile un programme     -> build\11-feu-tricolore.elf
param([string]$Nom = 'demo', [string]$Toolchain = 'C:\ST')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

$gcc = Get-Command 'arm-none-eabi-gcc' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
if (-not $gcc) {
    $gcc = Get-ChildItem $Toolchain -Recurse -Filter 'arm-none-eabi-gcc.exe' -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}
if (-not $gcc) { throw "arm-none-eabi-gcc introuvable (ni dans le PATH, ni dans $Toolchain)" }

if ($Nom -eq 'demo') {
    $inc = "$root\demo\Core\Inc"
    $app = Get-ChildItem "$root\demo\Core\Src" -Filter *.c
    $elf = "$root\demo\demo.elf"
} else {
    $main = "$root\programmes\$Nom\main.c"
    if (-not (Test-Path $main)) { $main = "$root\solutions\$Nom\main.c" }
    if (-not (Test-Path $main)) { throw "programme inconnu : $Nom" }
    $inc = "$root\programmes\commun\Inc"
    $app = @(Get-Item $main) + @(Get-ChildItem "$root\programmes\commun\Src" -Filter *.c)
    $elf = "$root\build\$Nom.elf"
}

$cpu = '-mcpu=cortex-m4', '-mthumb', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard'
$cflags = $cpu + @('-std=gnu11', '-O1', '-Wall', '-ffunction-sections', '-fdata-sections',
    '-DSTM32F407xx', '-DUSE_HAL_DRIVER', "-ffile-prefix-map=$root=.", "-I$inc",
    "-I$root\Drivers\STM32F4xx_HAL_Driver\Inc",
    "-I$root\Drivers\CMSIS\Device\ST\STM32F4xx\Include", "-I$root\Drivers\CMSIS\Include")

function Build-Object($source, $folder, $flags) {
    New-Item -ItemType Directory -Force $folder | Out-Null
    $o = Join-Path $folder ($source.BaseName + '.o')
    $conf = Get-Item "$inc\stm32f4xx_hal_conf.h"
    $date = if (Test-Path $o) { (Get-Item $o).LastWriteTime } else { [datetime]::MinValue }
    if ($date -lt $source.LastWriteTime -or $date -lt $conf.LastWriteTime) {
        & $gcc @flags -c $source.FullName -o $o
        if ($LASTEXITCODE -ne 0) { throw "erreur de compilation : $($source.Name)" }
    }
    $o
}

# La HAL depend de stm32f4xx_hal_conf.h : un cache pour la demo, un pour les programmes
$hal = if ($Nom -eq 'demo') { "$root\build\hal-demo" } else { "$root\build\hal" }
$objects = @(Get-ChildItem "$root\Drivers\STM32F4xx_HAL_Driver\Src" -Filter *.c | ForEach-Object { Build-Object $_ $hal $cflags })
$objects += @($app | ForEach-Object { Build-Object $_ "$root\build\$Nom" $cflags })
$objects += Build-Object (Get-Item "$root\demo\Core\Startup\startup_stm32f407vgtx.s") "$root\build\$Nom" ($cpu + @('-x', 'assembler-with-cpp'))

& $gcc @cpu @objects -T "$root\demo\STM32F407VGTX_FLASH.ld" '--specs=nano.specs' '--specs=nosys.specs' `
    '-Wl,--gc-sections' '-Wl,--strip-debug' -o $elf
if ($LASTEXITCODE -ne 0) { throw "erreur d'edition de liens" }
Write-Host "OK : $elf"

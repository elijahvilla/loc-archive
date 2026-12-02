<#
.SYNOPSIS
  Bulk-import reference files from a Windows folder into loc-archive, normalizing names and metadata.

.DESCRIPTION
  Walks a folder (recursively), infers each file's language and asset type from its
  folder and file name, builds a normalized name
      <game>_<lang>_<type>_<title-slug>.<ext>
  and uploads it through the loc-archive API (each upload becomes a Git commit).
  Optionally renames the files on disk to the normalized name. Writes a CSV log of
  every file: original name, normalized name, inferred metadata, result, commit.

  Works in Windows PowerShell 5.1 and PowerShell 7.

.EXAMPLE
  .\scripts\Import-Assets.ps1 -Path .\samples\incoming -Username editor -WhatIf
  Shows what would be imported and how each file would be named, without uploading.

.EXAMPLE
  .\scripts\Import-Assets.ps1 -Path .\samples\incoming -Username editor -Game general -RenameOnDisk
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)] [string] $Path,
  # 127.0.0.1 rather than localhost: on some machines localhost resolves to IPv6 ::1 first,
  # and the archive server listens on IPv4 loopback only.
  [string] $Server = 'http://127.0.0.1:3000',
  [Parameter(Mandatory = $true)] [string] $Username,
  [string] $Password,
  [ValidateSet('wesnoth', 'supertuxkart', 'general')] [string] $Game = 'general',
  [ValidateSet('public', 'internal', 'restricted')] [string] $Classification = 'internal',
  [string[]] $Tags = @(),
  [switch] $RenameOnDisk,
  [string] $LogPath = (Join-Path (Get-Location) ("import-log_{0:yyyyMMdd_HHmmss}.csv" -f (Get-Date)))
)

$ErrorActionPreference = 'Stop'
$AllowedExt = @('csv', 'json', 'md', 'txt', 'po')

# Keywords found in folder or file names -> language code
$LanguageHints = [ordered]@{
  ja = @('ja', 'jp', 'jpn', 'japanese', 'nihongo')
  fr = @('fr', 'fra', 'french', 'francais')
  es = @('es', 'spa', 'spanish', 'espanol')
  de = @('de', 'deu', 'ger', 'german', 'deutsch')
  en = @('en', 'eng', 'english', 'source')
}
# Keywords -> asset type code
$TypeHints = [ordered]@{
  style_guide    = @('style guide', 'styleguide', 'style-guide', 'style_guide')
  glossary       = @('glossary', 'termbase', 'terms')
  script_excerpt = @('script', 'dialogue', 'dialog', 'scenario')
  ui_strings     = @('ui', 'strings', 'menu')
}
# Words that describe the file's state, not its content: dropped from titles
$NoiseWords = @('final', 'draft', 'copy', 'of', 'new', 'latest', 'v\d+', '\(\d+\)')

function Get-Tokens([string] $text) {
  return @(($text.ToLowerInvariant() -replace '[_\-\.\(\)]', ' ') -split '\s+' | Where-Object { $_ })
}

function Find-Language([System.IO.FileInfo] $file, [string] $root) {
  # Look at the file name first, then each parent folder up to the import root.
  $relativeDir = $file.DirectoryName.Substring($root.Length)
  $candidates = @($file.BaseName) + @($relativeDir -split '[\\/]' | Where-Object { $_ })
  foreach ($candidate in $candidates) {
    $tokens = Get-Tokens $candidate
    foreach ($code in $LanguageHints.Keys) {
      foreach ($hint in $LanguageHints[$code]) {
        if ($tokens -contains $hint) { return $code }
      }
    }
  }
  return $null
}

function Find-AssetType([System.IO.FileInfo] $file, [string] $root) {
  # Only the part of the path below the import root, matched on whole words
  # (so "guide" doesn't match the "ui" hint).
  $relative = $file.FullName.Substring($root.Length)
  $haystack = ' ' + (($relative.ToLowerInvariant() -replace '[_\-\.\\/\(\)]', ' ') -replace '\s+', ' ') + ' '
  foreach ($code in $TypeHints.Keys) {
    foreach ($hint in $TypeHints[$code]) {
      $phrase = ' ' + ($hint -replace '[_\-]', ' ') + ' '
      if ($haystack.Contains($phrase)) { return $code }
    }
  }
  return $null
}

function Get-CleanTitle([System.IO.FileInfo] $file, [string] $lang) {
  $words = Get-Tokens $file.BaseName | Where-Object {
    $w = $_
    -not ($NoiseWords | Where-Object { $w -match "^$_$" }) -and
    -not ($LanguageHints[$lang] -contains $w)
  }
  $title = (Get-Culture).TextInfo.ToTitleCase((($words -join ' ') -replace '\bstyleguide\b', 'style guide'))
  $langName = @{ en = 'English'; ja = 'Japanese'; fr = 'French'; es = 'Spanish'; de = 'German' }[$lang]
  if ($title -notmatch $langName) { $title = "$title - $langName" }
  return $title.Trim()
}

function ConvertTo-Slug([string] $text) {
  $normalized = $text.Normalize([Text.NormalizationForm]::FormD) -replace '\p{Mn}', ''
  return (($normalized.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-'))
}

# ------------------------------------------------------------------ main
$root = (Resolve-Path $Path).Path.TrimEnd('\', '/')
$files = Get-ChildItem -Path $root -File -Recurse | Sort-Object FullName
Write-Host "Found $($files.Count) files under $root"

$session = $null
if (-not $WhatIfPreference) {
  if (-not $Password) {
    $secure = Read-Host "Password for $Username" -AsSecureString
    $Password = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  }
  $loginBody = @{ username = $Username; password = $Password } | ConvertTo-Json
  $null = Invoke-RestMethod -Uri "$Server/api/login" -Method Post -ContentType 'application/json' `
    -Body $loginBody -SessionVariable session
  Write-Host "Signed in to $Server as $Username"
}

$log = New-Object System.Collections.Generic.List[object]
foreach ($file in $files) {
  $ext = $file.Extension.TrimStart('.').ToLowerInvariant()
  $row = [ordered]@{
    original = $file.FullName.Substring($root.Length + 1); normalized = ''; language = ''; type = ''
    title = ''; status = ''; asset_id = ''; commit = ''; message = ''
  }

  if ($AllowedExt -notcontains $ext) {
    $row.status = 'skipped'; $row.message = "unsupported file type .$ext"
    $log.Add([pscustomobject]$row); continue
  }
  $lang = Find-Language $file $root
  $type = Find-AssetType $file $root
  if (-not $lang -or -not $type) {
    $row.status = 'needs-review'
    $row.message = "could not infer $(if (-not $lang) { 'language ' })$(if (-not $type) { 'type' })".Trim()
    $log.Add([pscustomobject]$row); continue
  }

  $title = Get-CleanTitle $file $lang
  $normalized = '{0}_{1}_{2}_{3}.{4}' -f $Game, $lang, $type, (ConvertTo-Slug $title), $ext
  $row.language = $lang; $row.type = $type; $row.title = $title; $row.normalized = $normalized

  if ($PSCmdlet.ShouldProcess($file.Name, "Upload as '$title' ($lang, $type) and name it $normalized")) {
    try {
      $body = @{
        title          = $title
        language       = $lang
        type           = $type
        game           = $Game
        classification = $Classification
        tags           = @($Tags + 'bulk-import')
        filename       = $normalized
        contentBase64  = [Convert]::ToBase64String([IO.File]::ReadAllBytes($file.FullName))
        note           = "Imported from $($row.original)"
      } | ConvertTo-Json -Depth 4
      # Send UTF-8 bytes so non-ASCII titles survive Windows PowerShell 5.1.
      $asset = Invoke-RestMethod -Uri "$Server/api/assets" -Method Post -WebSession $session `
        -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
      $row.status = 'imported'
      $row.asset_id = $asset.asset_id
      $row.commit = $asset.versions[0].commit_hash.Substring(0, 10)

      if ($RenameOnDisk -and $file.Name -ne $normalized) {
        Rename-Item -LiteralPath $file.FullName -NewName $normalized
        $row.message = 'renamed on disk'
      }
    } catch {
      $row.status = 'failed'
      $row.message = $_.ErrorDetails.Message
      if (-not $row.message) { $row.message = $_.Exception.Message }
    }
  } else {
    $row.status = 'whatif'
  }
  $log.Add([pscustomobject]$row)
}

$log | Format-Table original, normalized, status, asset_id, commit -AutoSize | Out-String -Width 220 | Write-Host
if (-not $WhatIfPreference) {
  $log | Export-Csv -Path $LogPath -NoTypeInformation -Encoding UTF8
  Write-Host "Log written to $LogPath"
}
$summary = $log | Group-Object status | ForEach-Object { "$($_.Name)=$($_.Count)" }
Write-Host ("Summary: " + ($summary -join '  '))

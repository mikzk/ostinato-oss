# 引数を cmd に渡すと改行や ^ が壊れるので、PowerShell からはこちらが使われる。
# 引用符の無い a,b を PowerShell は配列にするので、1 つの引数に戻す。
$words = @($args | ForEach-Object { if ($_ -is [array]) { $_ -join ',' } else { $_ } })
& node "$PSScriptRoot\..\bin\guard.mjs" git @words
exit $LASTEXITCODE
